// Offline end-to-end test of collect mode's private network checks, in real
// Chrome: links and redirects on a public page that lead to a private address.
// Made-up *.example names resolve to servers on this computer, and Chrome is
// told to treat one of them as public. The other stands in for a router or a
// local app: a check fails if it gets a request it should not get.
// Setup: npm install && python3 make_fixtures.py   Run: node collect-private-offline.mjs
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { E2E_DIR, createRunner, launchExtension, openPanel, recordClips, requireChrome, serveByteRange, sleep } from './harness.mjs';

const CHROME = await requireChrome();
const runner = createRunner();
const { check } = runner;

// ------------------------------------------------------------ servers
const image = await fs.readFile(path.join(E2E_DIR, 'fixtures', 'house1.jpg'));
// Enough for the extension to see an MP4; Chrome can't play it.
const video = Buffer.concat([Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex'), Buffer.alloc(2000)]);
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

/** Requests that reached the private server. */
const reached = [];
const privateServer = http.createServer((req, res) => {
  reached.push(req.url + (req.headers.cookie ? ' (with cookies)' : ''));
  res.writeHead(200, { 'content-type': 'image/jpeg' });
  res.end(image);
});
const PRIVATE = `http://127.0.0.1:${await listen(privateServer)}`;

/** Requests the extension made to the public server, per path. */
const asked = {};
const cookiesSeen = [];
let playableVideo = null;
const publicServer = http.createServer((req, res) => {
  const send = (type, body, extra = {}) => { res.writeHead(200, { 'content-type': type, ...extra }); res.end(body); };
  const redirect = (to) => { res.writeHead(302, { location: to }); res.end(); };
  if (req.url === '/page') return send('text/html', '<!doctype html><title>Public page</title><body style="margin:0"></body>');
  // The page's own <img> always gets the picture; only the extension/in-tab fetch is redirected.
  // no-store keeps the <img> stub out of Chrome's HTTP cache so in-tab fallback still hits the server.
  if ((req.headers.accept || '').startsWith('image/')) return send('image/jpeg', image, { 'cache-control': 'no-store' });
  asked[req.url] = (asked[req.url] || 0) + 1;
  if (req.headers.cookie) cookiesSeen.push(`${req.headers.host}${req.url}`);
  if (req.url === '/moved') return redirect(`${CDN}/picture`);
  if (req.url === '/to-private') return redirect(`${PRIVATE}/first`);
  if (req.url === '/chain') return redirect(`${CDN}/to-private`);
  if (req.url === '/later') {
    if (asked['/later'] > 1) return redirect(`${PRIVATE}/later`);
    res.writeHead(403);
    return res.end();
  }
  if (req.url === '/preview') return asked['/preview'] > 1 ? redirect(`${PRIVATE}/preview`) : send('video/mp4', video);
  if (req.url === '/playable-video' && playableVideo) {
    if (serveByteRange(req, res, playableVideo.body, playableVideo.type)) return;
    return send(playableVideo.type, playableVideo.body, {
      'content-length': playableVideo.body.length,
      'accept-ranges': 'bytes',
    });
  }
  send('image/jpeg', image);
});
const publicPort = await listen(publicServer);
const SITE = `http://site.example:${publicPort}`;
const CDN = `http://cdn.example:${publicPort}`;

// A proxy on this computer. Chrome's own background requests get an error.
const proxy = http.createServer((req, res) => {
  const u = new URL(req.url);
  if (!u.hostname.endsWith('.example')) {
    res.writeHead(502);
    return res.end();
  }
  http.get({ host: '127.0.0.1', port: u.port, path: u.pathname, headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
});
proxy.on('connection', (socket) => socket.on('error', () => {}));
proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
const PROXY = `http://127.0.0.1:${await listen(proxy)}`;

// ------------------------------------------------------------ browser
async function withPanel(extraArgs, run) {
  const { browser, sw, extId, close } = await launchExtension({
    chrome: CHROME,
    tempPrefix: 'bulkfetch-collect-private-',
    extraArgs,
  });
  try {
    await browser.setCookie(
      { name: 'login', value: '1', domain: '127.0.0.1', path: '/', sameSite: 'Strict' },
      { name: 'cdn_auth', value: '1', domain: 'cdn.example', path: '/' },
    );
    const windowId = await sw.evaluate(async (u) => (await chrome.windows.create({ url: u, width: 900, height: 800 })).id, `${SITE}/page`);
    const site = await (await browser.waitForTarget((t) => t.url() === `${SITE}/page`)).page();
    const panel = await openPanel(browser, sw, extId, windowId, { height: 900, viewport: null });
    await site.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 });

    /** Alt+clicks a picture or video with this address, and returns its tile once it has loaded. */
    async function collect(url, tag = 'img') {
      reached.length = 0;
      await site.bringToFront();
      await site.evaluate(async (u, t) => {
        const el = Object.assign(document.createElement(t), { src: u });
        el.style.cssText = 'display:block;width:400px;height:300px';
        document.body.replaceChildren(el);
        await new Promise((r) => { el.onload = el.onerror = r; setTimeout(r, 1500); });
      }, url, tag);
      if (tag === 'video') for (const k of Object.keys(asked)) delete asked[k]; // the page's own player
      await site.keyboard.down('Alt');
      await site.mouse.click(100, 100);
      await site.keyboard.up('Alt');
      const tile = await panel.waitForFunction((key) => {
        const el = [...document.querySelectorAll('#grid .tile')].find((e) => e.dataset.key === key);
        return el && !el.classList.contains('loading') && { status: ['ready', 'error', 'not-image'].find((c) => el.classList.contains(c)), info: el.querySelector('.info').textContent };
      }, { timeout: 15000 }, `pick:${url}`);
      await sleep(400); // a preview, or a request that should not come
      return tile.jsonValue();
    }
    await run(collect, panel, site, browser);
  } finally {
    await close();
  }
}
const got = (tile) => `${tile.status}: ${tile.info}; reached the private server: ${reached.join(', ') || 'nothing'}`;

try {
  await withPanel([
    '--host-resolver-rules=MAP *.example 127.0.0.1', `--ip-address-space-overrides=127.0.0.1:${publicPort}=public`,
  ], async (collect, panel, site) => {
    let tile = await collect(`${SITE}/picture`);
    check('a picture on a public site is collected', tile.status === 'ready' && asked['/picture'] === 1, got(tile));
    tile = await collect(`${SITE}/moved`);
    check('a link that redirects to another public site is collected', tile.status === 'ready' && asked['/moved'] === 1, got(tile));
    tile = await collect(`${SITE}/to-private`);
    check('a redirect to a private address is never requested', tile.status === 'error' && /leads to another address/.test(tile.info) && asked['/to-private'] >= 1 && !reached.length, got(tile));
    tile = await collect(`${SITE}/chain`);
    check('… nor one that goes by way of another public site', tile.status === 'error' && asked['/chain'] >= 1 && !reached.length, got(tile));
    tile = await collect(`${SITE}/later`);
    check('… nor one that only the request with cookies gets', tile.status === 'error' && asked['/later'] >= 2 && !reached.length, got(tile));
    tile = await collect(`${SITE}/preview`, 'video');
    check('… nor one that only the preview of a video gets', tile.status === 'ready' && asked['/preview'] >= 2 && !reached.length, got(tile));

    // Item 1: Pick from page thumbnails go through previewAddress without cookies and refuse redirects.
    await site.bringToFront();
    await site.evaluate(async (u) => {
      const el = Object.assign(document.createElement('img'), { src: u, alt: 'Redirecting thumbnail' });
      el.style.cssText = 'display:block;width:400px;height:300px';
      document.body.replaceChildren(el);
      await new Promise((r) => { el.onload = el.onerror = r; setTimeout(r, 1500); });
    }, `${CDN}/to-private`);
    reached.length = 0;
    cookiesSeen.length = 0;
    delete asked['/to-private'];
    await panel.bringToFront();
    await panel.click('#page-picker-toggle');
    await panel.waitForSelector('#page-picker-list .picker-item-btn', { timeout: 10000 });
    await panel.waitForFunction(() => {
      const img = document.querySelector('#page-picker-list .picker-thumb img');
      return img && !img.hasAttribute('src');
    }, { timeout: 10000 }).catch(() => {});
    await sleep(300);
    const thumbHasSrc = await panel.$eval('#page-picker-list .picker-thumb img', (el) => el.hasAttribute('src'));
    await panel.click('#page-picker-toggle');
    check('… nor a thumbnail in Pick from page (no cookies, no redirect, and broken src is removed)',
      asked['/to-private'] >= 1 && !reached.length && !cookiesSeen.some((c) => c.includes('/to-private')) && !thumbHasSrc,
      `asked=${asked['/to-private'] || 0}; reached=${reached.join(', ') || 'nothing'}; cookies=${cookiesSeen.join(', ') || 'none'}; thumbHasSrc=${thumbHasSrc}`);
  });

  for (const k of Object.keys(asked)) delete asked[k];
  cookiesSeen.length = 0;
  await withPanel([`--proxy-server=${PROXY}`, '--proxy-bypass-list=<-loopback>'], async (collect, panel, site, browser) => {
    // With Local proxy fallback off (default):
    let tile = await collect(`${CDN}/picture`);
    check('behind a local proxy with fallback off, a cross-origin picture fails and names the setting', tile.status === 'error' && /Local proxy fallback/.test(tile.info), got(tile));
    tile = await collect(`${SITE}/picture`);
    check('… while a same-origin picture still loads through the page', tile.status === 'ready', got(tile));
    tile = await collect(`${SITE}/moved`);
    check('… and a link that redirects is blocked', tile.status === 'error' && /open it in a tab of its own/.test(tile.info), got(tile));
    tile = await collect(`${SITE}/to-private`);
    check('… and a redirect to a private address is never requested', tile.status === 'error' && !reached.length, got(tile));

    // Turn on Local proxy fallback in Settings:
    await panel.bringToFront();
    await panel.click('#numbering-button');
    await panel.waitForSelector('#numbering:popover-open');
    await panel.click('label:has(#allow-local-proxy-fallback)');
    const enabled = await panel.$eval('#allow-local-proxy-fallback', (el) => el.checked);
    await panel.click('#numbering-button');
    await panel.click('#picks-clear');
    for (const k of Object.keys(asked)) delete asked[k];
    cookiesSeen.length = 0;

    tile = await collect(`${CDN}/picture`);
    check('behind a local proxy with fallback on, a cross-origin picture is collected without cookies', enabled && tile.status === 'ready' && asked['/picture'] >= 1 && !cookiesSeen.some((c) => c.startsWith('cdn.example')), `${got(tile)}; cookies: ${cookiesSeen.join(', ') || 'none'}`);
    tile = await collect(`${CDN}/moved`);
    check('… and a link that redirects still gets an error that says what to do', tile.status === 'error' && /open it in a tab of its own/.test(tile.info), got(tile));
    tile = await collect(`${SITE}/to-private`);
    check('… and a redirect to a private address is still never requested', tile.status === 'error' && !reached.length, got(tile));

    const { clip } = await recordClips(browser, `${SITE}/page`, {
      clip: ['video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm'],
    }, { durationMs: 600 });
    playableVideo = { type: clip.mimeType.split(';')[0], body: clip.buffer };
    for (const k of Object.keys(asked)) delete asked[k];
    cookiesSeen.length = 0;
    tile = await collect(`${CDN}/playable-video`, 'video');
    await panel.waitForFunction((key) => {
      const el = [...document.querySelectorAll('#grid .tile')].find((e) => e.dataset.key === key);
      const vid = el?.querySelector('video');
      return vid && vid.videoWidth > 0 && vid.videoHeight > 0;
    }, { timeout: 10000 }, `pick:${CDN}/playable-video`).catch(() => {});
    const videoTile = await panel.evaluate((key) => {
      const el = [...document.querySelectorAll('#grid .tile')].find((e) => e.dataset.key === key);
      const vid = el?.querySelector('video');
      return {
        info: el?.querySelector('.info')?.textContent || '',
        width: vid?.videoWidth || 0,
        height: vid?.videoHeight || 0,
      };
    }, `pick:${CDN}/playable-video`);
    check('… and a cross-origin video tile previews its first frame and size without cookies',
      tile.status === 'ready' && videoTile.width > 0 && videoTile.height > 0 && !/no preview/.test(videoTile.info) && /\d+\s*×\s*\d+/.test(videoTile.info) && !cookiesSeen.some((c) => c.startsWith('cdn.example')),
      `${videoTile.info} (${videoTile.width}x${videoTile.height}); cookies: ${cookiesSeen.join(', ') || 'none'}`);

    await site.bringToFront();
    await site.evaluate(async (u) => {
      const el = Object.assign(document.createElement('img'), { src: u, alt: 'Cross-site thumbnail' });
      el.style.cssText = 'display:block;width:400px;height:300px';
      document.body.replaceChildren(el);
      await new Promise((r) => { el.onload = el.onerror = r; setTimeout(r, 1500); });
    }, `${CDN}/picture`);
    delete asked['/picture'];
    cookiesSeen.length = 0;
    await panel.bringToFront();
    await panel.click('#page-picker-toggle');
    await panel.waitForSelector('#page-picker-list .picker-item-btn', { timeout: 10000 });
    await panel.waitForFunction(() => {
      const img = document.querySelector('#page-picker-list .picker-thumb img');
      return img && img.complete && img.naturalWidth > 0;
    }, { timeout: 10000 }).catch(() => {});
    const thumbState = await panel.$eval('#page-picker-list .picker-thumb img', (el) => ({
      hasSrc: el.hasAttribute('src'),
      width: el.naturalWidth,
      height: el.naturalHeight,
    }));
    await panel.click('#page-picker-toggle');
    check('… and a cross-origin thumbnail in Pick from page loads without cookies',
      thumbState.hasSrc && thumbState.width > 0 && thumbState.height > 0 && asked['/picture'] >= 1 && !cookiesSeen.some((c) => c.startsWith('cdn.example')),
      `thumb=${thumbState.width}x${thumbState.height} (hasSrc=${thumbState.hasSrc}); asked=${asked['/picture'] || 0}; cookies=${cookiesSeen.join(', ') || 'none'}`);
  });
} finally {
  for (const s of [privateServer, publicServer, proxy]) {
    s.close();
    s.closeAllConnections();
  }
}
runner.finish({ exit: false });
