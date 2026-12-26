// Offline end-to-end test of collect mode's private network checks, in real
// Chrome: links and redirects on a public page that lead to a private address.
// Made-up *.example names resolve to servers on this computer, and Chrome is
// told to treat one of them as public. The other stands in for a router or a
// local app: a check fails if it gets a request it should not get.
// Setup: npm install   Run: node collect-private-offline.mjs   (Windows: set CHROME_PATH)
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '../../extension');
const CHROME = process.env.CHROME_PATH || await firstExisting([
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
]);
async function firstExisting(paths) {
  for (const p of paths) {
    try { await fs.access(p); return p; } catch { /* not installed */ }
  }
  return null;
}
if (!CHROME) {
  console.error('No Chrome found. Set CHROME_PATH to the Chrome executable.');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

// ------------------------------------------------------------ servers
const image = await fs.readFile(path.join(HERE, 'fixtures', 'house1.jpg'));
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
async function withPanel(args, run) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'bulkfetch-collect-private-'));
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true, pipe: true, enableExtensions: [EXT], userDataDir: profile, defaultViewport: null,
    args: ['--no-first-run', '--no-default-browser-check', ...args],
  });
  try {
    console.log(`Testing ${await browser.version()} (${CHROME})`);
    await browser.setCookie(
      { name: 'login', value: '1', domain: '127.0.0.1', path: '/', sameSite: 'Strict' },
      { name: 'cdn_auth', value: '1', domain: 'cdn.example', path: '/' },
    );
    const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
    const sw = await swTarget.worker();
    const windowId = await sw.evaluate(async (u) => (await chrome.windows.create({ url: u, width: 900, height: 800 })).id, `${SITE}/page`);
    const site = await (await browser.waitForTarget((t) => t.url() === `${SITE}/page`)).page();
    const panelUrl = `chrome-extension://${new URL(swTarget.url()).host}/sidepanel/sidepanel.html?windowId=${windowId}`;
    await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 900 }), panelUrl);
    const panel = await (await browser.waitForTarget((t) => t.url() === panelUrl)).page();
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
    await run(collect, panel);
  } finally {
    await browser.close();
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
const got = (tile) => `${tile.status}: ${tile.info}; reached the private server: ${reached.join(', ') || 'nothing'}`;

try {
  await withPanel([
    '--host-resolver-rules=MAP *.example 127.0.0.1', `--ip-address-space-overrides=127.0.0.1:${publicPort}=public`,
  ], async (collect) => {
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
  });

  for (const k of Object.keys(asked)) delete asked[k];
  cookiesSeen.length = 0;
  await withPanel([`--proxy-server=${PROXY}`, '--proxy-bypass-list=<-loopback>'], async (collect, panel) => {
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
  });
} finally {
  for (const s of [privateServer, publicServer, proxy]) {
    s.close();
    s.closeAllConnections();
  }
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exitCode = failures ? 1 : 0;
