// Offline end-to-end test of tabs that show a video file. Chrome records its
// own test clips (MP4 and WebM, with MediaRecorder); a local server serves
// them with Range support next to an image and a normal page.
// Setup: npm install   Run: node video-tabs-offline.mjs   (Windows: set CHROME_PATH)
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '../../extension');
// Outside the repo: a synced folder (Dropbox) can lock a profile and fail the next run's cleanup.
const PROFILE = path.join(os.tmpdir(), 'tab-image-downloader-profile-video');
const SHOTS = path.join(HERE, 'shots');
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

// ------------------------------------------------------------ server
const media = {}; // path -> { type, body }
const image = await fs.readFile(path.join(HERE, 'fixtures', 'house1.jpg'));
/** Bytes sent to fetch() requests (the extension), per path. Players use Range requests with dest "video". */
const fetchedBytes = {};
/** fetch() requests the client closed before the whole body was sent, per path. */
const cutOff = {};
const fetches = {};
let flakyFetches = 0;

function serveMedia(req, res, file, { slow = false } = {}) {
  const { body, type } = file;
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    res.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${body.length}`, 'accept-ranges': 'bytes' });
    return res.end(body.subarray(start, end + 1));
  }
  res.writeHead(200, { 'content-type': type, 'content-length': body.length, 'accept-ranges': 'bytes' });
  const key = new URL(req.url, 'http://x').pathname;
  const countIt = req.headers['sec-fetch-dest'] === 'empty';
  let at = 0;
  if (countIt) fetches[key] = (fetches[key] || 0) + 1;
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
  const file = media[u.pathname];
  if (file) return serveMedia(req, res, file, { slow: u.pathname === '/v/long.mp4' });
  send(404, 'text/plain', 'not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

// ------------------------------------------------------------ browser
await fs.rm(PROFILE, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, pipe: true, enableExtensions: [EXT], userDataDir: PROFILE, defaultViewport: null,
  args: ['--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required'],
});
console.log(`Testing ${await browser.version()} (${CHROME})`);

try {
  // Record two real clips in Chrome: 2.5 s of changing colours, 320 × 240.
  const rec = await browser.newPage();
  await rec.goto(`${BASE}/recorder`);
  const clips = await rec.evaluate(async () => {
    async function record(types) {
      const c = document.createElement('canvas');
      c.width = 320; c.height = 240;
      const g = c.getContext('2d');
      let t = 0;
      const timer = setInterval(() => { g.fillStyle = `hsl(${t++ * 10},70%,50%)`; g.fillRect(0, 0, 320, 240); }, 40);
      const mimeType = types.find((x) => MediaRecorder.isTypeSupported(x));
      const r = new MediaRecorder(c.captureStream(25), { mimeType });
      const parts = [];
      r.ondataavailable = (e) => parts.push(e.data);
      r.start();
      await new Promise((res) => setTimeout(res, 2500));
      r.stop();
      await new Promise((res) => { r.onstop = res; });
      clearInterval(timer);
      const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { mimeType, b64: btoa(bin) };
    }
    return {
      mp4: await record(['video/mp4;codecs=avc1', 'video/mp4']),
      webm: await record(['video/webm;codecs=vp9', 'video/webm']),
    };
  });
  await rec.close();
  const mp4 = Buffer.from(clips.mp4.b64, 'base64');
  const webm = Buffer.from(clips.webm.b64, 'base64');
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
  });
  console.log(`  recorded ${clips.mp4.mimeType} (${mp4.length} B) and ${clips.webm.mimeType} (${webm.length} B)`);

  const login = await browser.newPage();
  await login.goto(`${BASE}/login`);
  await login.close();

  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
  const sw = await swTarget.worker();
  const extId = new URL(swTarget.url()).host;
  const urls = ['/img.jpg', '/v/clip.mp4?sig=1', '/v/clip.webm', '/v/long.mp4', '/v/private.mp4', '/page.html', '/v/flaky.mp4'].map((p) => BASE + p);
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

  const panelUrl = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 1000 }), panelUrl);
  const panel = await (await browser.waitForTarget((t) => t.url() === panelUrl)).page();
  await panel.setViewport({ width: 400, height: 1100 });
  panel.on('console', (m) => m.type() === 'error' && console.log('  [panel console]', m.text()));
  await panel.evaluate(async () => {
    await chrome.storage.local.set({ settings: { prefix: 'House', separator: '_', start: 1, digits: 2 } });
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Videos', { create: true });
    await new Promise((resolve, reject) => {
      const r = indexedDB.open('tab-image-downloader', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('handles');
      r.onsuccess = () => {
        const tx = r.result.transaction('handles', 'readwrite');
        tx.objectStore('handles').put(dir, 'lastFolder');
        tx.oncomplete = () => { r.result.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      r.onerror = () => reject(r.error);
    });
  });
  await panel.reload();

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
  /** The panel updates names and counts once per frame, so wait for one before reading them. */
  const nextFrame = () => panel.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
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
  const readFolder = () => panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Videos');
    const out = {};
    for await (const [n, h] of dir.entries()) {
      const buf = await (await h.getFile()).arrayBuffer();
      out[n] = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return out;
  });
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
  // Chrome reads ahead a few MB before the cancel lands; the point is that each request is cut off.
  // (The panel loaded twice: once before and once after the reload above.)
  const n = fetches['/v/long.mp4'] || 0;
  check('loading a video tab cancels the download after the first bytes',
    n >= 1 && cutOff['/v/long.mp4'] === n && (fetchedBytes['/v/long.mp4'] || 0) / n < long.length / 4,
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
  await panel.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await highlight([0, 1, 2, 3]);
  await sleep(500);
  await settled(4);
  await panel.screenshot({ path: path.join(SHOTS, 'video-tabs-2-dark.png'), fullPage: true });
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
