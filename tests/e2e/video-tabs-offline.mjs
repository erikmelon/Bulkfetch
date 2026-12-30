// Offline end-to-end test of tabs that show a video file. Chrome records its
// own test clips (MP4 and WebM, with MediaRecorder); a local server serves
// them with Range support next to an image and a normal page.
// Setup: npm install && python3 make_fixtures.py   Run: node video-tabs-offline.mjs
import http from 'node:http';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { E2E_DIR, createRunner, launchExtension, nextFrame as waitNextFrame, openPanel, readOpfsHashes, recordClips, requireChrome, seedOpfsFolder, serveByteRange, sleep } from './harness.mjs';

// Outside the repo: a synced folder (Dropbox) can lock a profile and fail the next run's cleanup.
const SHOTS = path.join(E2E_DIR, 'shots');
const CHROME = await requireChrome();
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const runner = createRunner();
const { check } = runner;

// ------------------------------------------------------------ server
const media = {}; // path -> { type, body }
const image = await fs.readFile(path.join(E2E_DIR, 'fixtures', 'house1.jpg'));
/** Bytes sent to fetch() requests (the extension), per path. Players use Range requests with dest "video". */
const fetchedBytes = {};
/** fetch() requests the client closed before the whole body was sent, per path. */
const cutOff = {};
const fetches = {};
let flakyFetches = 0;
let cutFetches = 0;
/** When each whole file was last asked for, per path. */
const fetchedAt = {};

function serveMedia(req, res, file, { slow = false } = {}) {
  const { body, type } = file;
  if (serveByteRange(req, res, body, type)) return;
  res.writeHead(200, { 'content-type': type, 'content-length': body.length, 'accept-ranges': 'bytes' });
  const key = new URL(req.url, 'http://x').pathname;
  const countIt = req.headers['sec-fetch-dest'] === 'empty';
  let at = 0;
  if (countIt) {
    fetches[key] = (fetches[key] || 0) + 1;
    fetchedAt[key] = Date.now();
  }
  if (countIt) res.on('close', () => { if (at < body.length) cutOff[key] = (cutOff[key] || 0) + 1; });
  const step = slow ? 1024 * 1024 : body.length;
  // Waits for 'drain', so the count is what the client took, not what queued up in Node.
  const next = () => {
    if (res.destroyed) return;
    if (at >= body.length) return res.end();
    const chunk = body.subarray(at, at += step);
    if (countIt) fetchedBytes[key] = (fetchedBytes[key] || 0) + chunk.length;
    const later = () => setTimeout(next, slow ? 25 : 0);
    if (res.write(chunk)) later();
    else res.once('drain', later);
  };
  next();
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (status, type, body, headers = {}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(body); };
  if (u.pathname === '/recorder') return send(200, 'text/html', '<!doctype html><title>recorder</title>');
  if (u.pathname === '/img.jpg') return send(200, 'image/jpeg', image);
  if (u.pathname === '/page.html') return send(200, 'text/html', '<!doctype html><title>A normal page</title><h1>Hello</h1>');
  if (u.pathname === '/login') return send(200, 'text/html', '<title>logged in</title>ok', { 'set-cookie': 'auth=1; Path=/' });
  if (u.pathname === '/v/private.mp4' && !/auth=1/.test(req.headers.cookie || '')) return send(403, 'text/plain', 'forbidden');
  if (u.pathname === '/v/flaky.mp4' && req.headers['sec-fetch-dest'] === 'empty' && ++flakyFetches > 1) {
    return send(200, 'text/html', '<!doctype html><title>Sign in</title>');
  }
  // Loads as a video, but the connection breaks half way when it is saved. (Players send a Range.)
  if (u.pathname === '/v/cut.mp4' && req.headers['sec-fetch-dest'] === 'empty' && !req.headers.range && ++cutFetches > 1) {
    const { body, type } = media['/v/cut.mp4'];
    res.writeHead(200, { 'content-type': type, 'content-length': body.length });
    res.write(body.subarray(0, body.length / 2));
    return setTimeout(() => res.destroy(), 200);
  }
  if (u.pathname === '/v/proxy-redirect.mp4') {
    if (req.headers.accept === '*/*' && !req.headers.range) {
      res.writeHead(302, { location: `http://site.example:${server.address().port}/v/clip.mp4` });
      return res.end();
    }
    const file = media['/v/clip.mp4'];
    if (file) {
      if (serveByteRange(req, res, file.body, file.type)) return;
      res.writeHead(200, { 'content-type': file.type, 'content-length': file.body.length, 'accept-ranges': 'bytes', 'cache-control': 'no-store' });
      return res.end(file.body);
    }
  }
  const file = media[u.pathname];
  if (file) return serveMedia(req, res, file, { slow: u.pathname === '/v/long.mp4' });
  send(404, 'text/plain', 'not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const PROXY_SITE = `http://site.example:${server.address().port}`;

// Local HTTP proxy so Chrome's public-only extension fetch fails while tabs still load through it.
const proxy = http.createServer((req, res) => {
  const u = new URL(req.url);
  if (!u.hostname.endsWith('.example')) {
    res.writeHead(502);
    return res.end();
  }
  const up = http.request({ host: '127.0.0.1', port: u.port, path: u.pathname + u.search, method: req.method, headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
  up.on('error', () => { res.writeHead(502); res.end(); });
  req.pipe(up);
});
proxy.on('connection', (socket) => socket.on('error', () => {}));
proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const PROXY = `http://127.0.0.1:${proxy.address().port}`;

// ------------------------------------------------------------ browser
await fs.mkdir(SHOTS, { recursive: true });
const { browser, sw, extId, close } = await launchExtension({ chrome: CHROME, extraArgs: ['--autoplay-policy=no-user-gesture-required'] });

try {
  // Record two real clips in Chrome: 2.5 s of changing colours, 320 × 240.
  const clips = await recordClips(browser, `${BASE}/recorder`, {
    mp4: ['video/mp4;codecs=avc1', 'video/mp4'],
    webm: ['video/webm;codecs=vp9', 'video/webm'],
  });
  const mp4 = clips.mp4.buffer;
  const webm = clips.webm.buffer;
  // A long one: the clip plus a 20 MB 'free' box, which players skip.
  const PAD = 20 * 1024 * 1024;
  const freeBox = Buffer.alloc(PAD);
  freeBox.writeUInt32BE(PAD, 0);
  freeBox.write('free', 4, 'latin1');
  const long = Buffer.concat([mp4, freeBox]);
  Object.assign(media, {
    '/v/clip.mp4': { type: 'video/mp4', body: mp4 },
    '/v/clip.webm': { type: 'video/webm', body: webm },
    '/v/long.mp4': { type: 'video/mp4', body: long },
    '/v/private.mp4': { type: 'video/mp4', body: mp4 },
    '/v/flaky.mp4': { type: 'video/mp4', body: mp4 },
    '/v/cut.mp4': { type: 'video/mp4', body: long },
  });
  console.log(`  recorded ${clips.mp4.mimeType} (${mp4.length} B) and ${clips.webm.mimeType} (${webm.length} B)`);

  const login = await browser.newPage();
  await login.goto(`${BASE}/login`);
  await login.close();

  const urls = ['/img.jpg', '/v/clip.mp4?sig=1', '/v/clip.webm', '/v/long.mp4', '/v/private.mp4', '/page.html', '/v/flaky.mp4', '/v/cut.mp4'].map((p) => BASE + p);
  const windowId = await sw.evaluate(async (list) => {
    const w = await chrome.windows.create({ url: list[0], width: 1000, height: 800 });
    for (const u of list.slice(1)) await chrome.tabs.create({ windowId: w.id, url: u, active: false });
    return w.id;
  }, urls);
  for (let i = 0; i < 100; i++) {
    const pending = await sw.evaluate(async (w) => (await chrome.tabs.query({ windowId: w })).filter((t) => t.status !== 'complete').length, windowId);
    if (!pending) break;
    await sleep(100);
  }
  const highlight = (idx) => sw.evaluate((w, i) => chrome.tabs.highlight({ windowId: w, tabs: i }), windowId, idx);
  await highlight([0, 1, 2, 3, 4, 5]);

  const panel = await openPanel(browser, sw, extId, windowId, { logConsole: true });
  await seedOpfsFolder(panel, 'Videos', { prefix: 'House', separator: '_', start: 1, digits: 2 });

  const tiles = () => panel.$$eval('#grid .tile', (els) => els.map((e) => {
    const v = e.querySelector('video');
    return {
      status: ['loading', 'ready', 'not-image', 'error'].find((c) => e.classList.contains(c)),
      video: e.classList.contains('video'),
      fname: e.querySelector('.fname').textContent,
      info: e.querySelector('.info').textContent,
      frame: v.getAttribute('src') ? { readyState: v.readyState, width: v.videoWidth } : null,
    };
  }));
  const nextFrame = () => waitNextFrame(panel);
  async function settled(count) {
    let t = [];
    for (let i = 0; i < 150; i++) {
      t = await tiles();
      const framesIn = t.every((x) => !x.video || !x.frame || x.frame.readyState >= 2 || /no preview/.test(x.info));
      if (t.length === count && t.every((x) => x.status !== 'loading') && framesIn) break;
      await sleep(100);
    }
    await nextFrame();
    return tiles();
  }
  const readFolder = () => readOpfsHashes(panel, 'Videos');
  async function download() {
    const seen = new Set();
    let watching = true;
    const watcher = (async () => {
      while (watching) {
        seen.add(await panel.$eval('#progress-text', (e) => e.textContent).catch(() => ''));
        await sleep(40);
      }
    })();
    await panel.click('#download');
    await panel.waitForSelector('#summary-dialog[open]', { timeout: 60000 });
    watching = false;
    await watcher;
    const summary = await panel.$eval('#summary-dialog', (d) => d.innerText);
    await panel.click('#summary-dialog button[value=close]');
    return { summary, progress: [...seen] };
  }

  // ---------------------------------------------------------------- loading
  let t = await settled(6);
  check('video tabs become video tiles; image and page tabs as before',
    t.map((x) => (x.video ? 'video' : x.status)).join(',') === 'ready,video,video,video,video,not-image', t.map((x) => `${x.status}${x.video ? '/video' : ''}`).join(','));
  check('MP4 tile shows a frame from the video', t[1].frame?.readyState >= 2 && t[1].frame.width === 320, JSON.stringify(t[1].frame));
  check('MP4 tile info: size in pixels, file size and container', /^320 × 240 · (\d+:\d\d · )?\d+ KB · MP4$/.test(t[1].info), t[1].info);
  check('WebM tile shows a frame and says WEBM', t[2].frame?.readyState >= 2 && /· WEBM$/.test(t[2].info), t[2].info);
  check('long video tile shows its size', /20\.\d MB · MP4$/.test(t[3].info), t[3].info);
  // Chrome reads ahead 2–6 MB before the cancel lands, more on a slow machine; the point is that each request is cut off.
  // (The panel loaded twice: once before and once after the reload above.)
  const n = fetches['/v/long.mp4'] || 0;
  check('loading a video tab cancels the download after the first bytes',
    n >= 1 && cutOff['/v/long.mp4'] === n && (fetchedBytes['/v/long.mp4'] || 0) / n < long.length / 2,
    `${n} request(s), ${fetchedBytes['/v/long.mp4'] || 0} B in all of ${long.length} B each, cut off ${cutOff['/v/long.mp4'] || 0}×`);
  check('video tab that needs the site\'s cookies is ready', t[4].status === 'ready' && t[4].video, t[4].info);
  check('names: videos share the sequence and keep their container',
    t.slice(0, 5).map((x) => x.fname).join(',') === 'House_01.jpg,House_02.mp4,House_03.webm,House_04.mp4,House_05.mp4', t.map((x) => x.fname).join(','));
  check('counts line counts images and videos', (await panel.$eval('#counts', (e) => e.textContent)) === '6 tabs · 1 image · 4 videos · 1 not an image',
    await panel.$eval('#counts', (e) => e.textContent));
  check('download button says files for a mix', (await panel.$eval('#download', (b) => b.textContent)) === 'Download 5 files');
  await panel.screenshot({ path: path.join(SHOTS, 'video-tabs-1.png'), fullPage: true });

  // ---------------------------------------------------------------- saving
  let r = await download();
  let files = await readFolder();
  check('summary: 5 files saved', /Saved 5 files/.test(r.summary), r.summary.replace(/\n+/g, ' | '));
  check('image saved as before', files['House_01.jpg'] === sha(image));
  check('MP4 and WebM saved byte for byte', files['House_02.mp4'] === sha(mp4) && files['House_03.webm'] === sha(webm));
  check('a short pause between files fetched while saving', fetchedAt['/v/clip.webm'] - fetchedAt['/v/clip.mp4'] >= 200,
    `${fetchedAt['/v/clip.webm'] - fetchedAt['/v/clip.mp4']} ms`);
  check('long video saved byte for byte', files['House_04.mp4'] === sha(long));
  check('long video: progress in MB with the keep-open note',
    r.progress.some((x) => /House_04\.mp4 \(\d+\.\d of 20\.\d MB\)\. Keep this panel open/.test(x)), r.progress.filter((x) => /House_04/.test(x)).slice(0, 3).join(' | '));
  check('video that needs cookies saved with them', files['House_05.mp4'] === sha(mp4));

  // ---------------------------------------------------------------- only videos; a link that stops working
  await highlight([1, 2]);
  await sleep(500);
  t = await settled(2);
  check('only videos: button says videos', (await panel.$eval('#download', (b) => b.textContent)) === 'Download 2 videos');

  await highlight([6]);
  await sleep(500);
  t = await settled(1);
  check('flaky video loads as a video first', t[0].video && t[0].fname === 'House_01.mp4', `${t[0].fname} ${t[0].info}`);
  r = await download();
  files = await readFolder();
  check('a video link that no longer gives a video fails without a file',
    /Saved 0 · Failed 1/.test(r.summary) && /no longer gives a video/.test(r.summary) && !('House_01.mp4' in files), r.summary.replace(/\n+/g, ' | '));

  await highlight([1, 7]);
  await sleep(500);
  t = await settled(2);
  await panel.$eval('#prefix', (e) => { e.value = 'Cut'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await nextFrame();
  r = await download();
  files = await readFolder();
  check('a download that breaks off fails and leaves no file; the other one is saved',
    t.every((x) => x.video && x.status === 'ready') && cutFetches === 2 && /Saved 1 · Failed 1/.test(r.summary) && /Cut_02\.mp4/.test(r.summary)
      && files['Cut_01.mp4'] === sha(mp4) && !('Cut_02.mp4' in files), `${cutFetches} requests; ${r.summary.replace(/\n+/g, ' | ')}`);
  check('a save with failures gets no success mark', !(await panel.$eval('#summary-title', (e) => e.classList.contains('saved-all'))));
  await panel.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await highlight([0, 1, 2, 3]);
  await sleep(500);
  await settled(4);
  await panel.screenshot({ path: path.join(SHOTS, 'video-tabs-2-dark.png'), fullPage: true });

  // ---------------------------------------------------------------- behind a local proxy
  const proxyRun = await launchExtension({
    chrome: CHROME,
    tempPrefix: 'bulkfetch-video-tabs-proxy-',
    extraArgs: [`--proxy-server=${PROXY}`, '--proxy-bypass-list=<-loopback>', '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    const proxyUrls = [`${PROXY_SITE}/v/clip.mp4`, `${PROXY_SITE}/v/proxy-redirect.mp4`];
    const proxyWin = await proxyRun.sw.evaluate(async (list) => {
      const w = await chrome.windows.create({ url: list[0], width: 1000, height: 800 });
      for (const u of list.slice(1)) await chrome.tabs.create({ windowId: w.id, url: u, active: false });
      return w.id;
    }, proxyUrls);
    for (let i = 0; i < 100; i++) {
      const pending = await proxyRun.sw.evaluate(async (w) => (await chrome.tabs.query({ windowId: w })).filter((tab) => tab.status !== 'complete').length, proxyWin);
      if (!pending) break;
      await sleep(100);
    }
    await proxyRun.sw.evaluate((w) => chrome.tabs.highlight({ windowId: w, tabs: [0, 1] }), proxyWin);
    const proxyPanel = await openPanel(proxyRun.browser, proxyRun.sw, proxyRun.extId, proxyWin, { logConsole: true });
    await seedOpfsFolder(proxyPanel, 'ProxyVideos', { prefix: 'House', separator: '_', start: 1, digits: 2 });

    const proxyTiles = () => proxyPanel.$$eval('#grid .tile', (els) => els.map((e) => {
      const v = e.querySelector('video');
      return {
        status: ['loading', 'ready', 'not-image', 'error'].find((c) => e.classList.contains(c)),
        video: e.classList.contains('video'),
        fname: e.querySelector('.fname').textContent,
        info: e.querySelector('.info').textContent,
        hasVideoSrc: Boolean(v.getAttribute('src')),
      };
    }));
    let pt = [];
    for (let i = 0; i < 150; i++) {
      pt = await proxyTiles();
      if (pt.length === 2 && pt.every((x) => x.status !== 'loading')) break;
      await sleep(100);
    }
    await waitNextFrame(proxyPanel);
    pt = await proxyTiles();
    check('behind a local proxy, a video tab becomes ready without a preview',
      pt[0]?.status === 'ready' && pt[0].video && !pt[0].hasVideoSrc && /no preview/.test(pt[0].info),
      JSON.stringify(pt[0]));
    check('behind a local proxy, a redirecting video tab fails with a redirect error',
      pt[1]?.status === 'error' && /redirected/i.test(pt[1].info),
      JSON.stringify(pt[1]));
    await proxyPanel.screenshot({ path: path.join(SHOTS, 'video-tabs-3-proxy.png'), fullPage: true });

    await proxyPanel.click('#download');
    await proxyPanel.waitForSelector('#summary-dialog[open]', { timeout: 60000 });
    const proxySummary = await proxyPanel.$eval('#summary-dialog', (d) => d.innerText);
    await proxyPanel.click('#summary-dialog button[value=close]');
    const proxyFiles = await readOpfsHashes(proxyPanel, 'ProxyVideos');
    check('behind a local proxy, the video tab is saved byte for byte',
      /Saved 1 · Failed 1/.test(proxySummary) && proxyFiles['House_01.mp4'] === sha(mp4),
      `${proxySummary.replace(/\n+/g, ' | ')}; files: ${Object.keys(proxyFiles).join(', ')}`);
  } finally {
    await proxyRun.close();
  }
} finally {
  await close();
  proxy.closeAllConnections();
  proxy.close();
  server.closeAllConnections();
  server.close();
}
runner.finish();
