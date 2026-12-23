// Offline end-to-end test of collect mode on streamed videos: players that
// build the video themselves (Media Source in the page, giving a blob: URL, or
// in a worker, giving a MediaSourceHandle in srcObject) and load the video's
// qualities as page data. Alt+click finds the clicked video in that data and
// saves the best video file joined with the audio file into one MP4.
//
// Chrome records the test media itself (video-only and audio-only fragmented
// MP4). A local server serves the pages on localhost and the media on
// 127.0.0.1 as a CDN that, like the real ones, gives only a byte range when
// the URL carries bytestart/byteend.
// Setup: npm install   Run: node collect-streamed-offline.mjs   (Windows: set CHROME_PATH)
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '../../extension');
// Outside the repo: a synced folder (Dropbox) can lock a profile and fail the next run's cleanup.
const PROFILE = path.join(os.tmpdir(), 'tab-image-downloader-profile-collect-streamed');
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

/** Track handlers ('vide', 'soun') and the video track's width × height, read from an MP4's boxes. */
function mp4Tracks(buf) {
  const out = { handlers: [], size: '' };
  const walk = (start, end) => {
    for (let at = start; at + 8 <= end;) {
      let size = buf.readUInt32BE(at);
      const type = buf.toString('latin1', at + 4, at + 8);
      let head = 8;
      if (size === 1) { size = Number(buf.readBigUInt64BE(at + 8)); head = 16; }
      if (size === 0) size = end - at;
      if (size < head) break;
      if (['moov', 'trak', 'mdia'].includes(type)) walk(at + head, at + size);
      if (type === 'hdlr') out.handlers.push(buf.toString('latin1', at + head + 8, at + head + 12));
      if (type === 'tkhd') {
        const v = buf[at + head];
        const w = buf.readUInt32BE(at + head + (v === 1 ? 88 : 76)) >>> 16;
        const h = buf.readUInt32BE(at + head + (v === 1 ? 92 : 80)) >>> 16;
        if (w && h) out.size = `${w}x${h}`;
      }
      at += size;
    }
  };
  walk(0, buf.length);
  return out;
}

// ------------------------------------------------------------ server
const media = {}; // CDN file name -> bytes
/** CDN requests: who asked (the page or the extension), for which file, with which query. */
const cdnLog = [];
let MED; // CDN origin (127.0.0.1)
let DURATION = 0; // the players' duration, measured once the clips are recorded

/**
 * Twin reels of one length and no post links. On /twins/<code> both play, so
 * the files fetched can't tell them apart and the page URL (naming X) decides;
 * on /solo only Y plays, and the files the page fetched decide.
 */
const twinsPage = (solo) => `<!doctype html><html><head><title>Twins</title>${STYLE}</head><body>
<article class="post"><div class="frame"><video id="vT" muted playsinline></video><div class="layer"></div></div></article>
${solo ? '' : '<article class="post"><div class="frame"><video id="vU" muted playsinline></video></div></article>'}
<script>${PLAYER}
  for (const [id, tag] of ${solo ? "[['vT', 'Y']]" : "[['vT', 'X'], ['vU', 'Y']]"}) {
    const ms = new MediaSource();
    document.getElementById(id).src = URL.createObjectURL(ms);
    feed(ms, ['${MED}/cdn/' + tag + '_v180.mp4', '${MED}/cdn/' + tag + '_a.mp4']);
  }
  const x = new XMLHttpRequest();
  x.open('GET', '/api/twins');
  x.send();
</script></body></html>`;
const mpd = (tag, hi) => `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration="PT${DURATION}S"><Period>`
  + '<AdaptationSet contentType="video" mimeType="video/mp4">'
  + `<Representation id="1" bandwidth="300000" width="320" height="180"><BaseURL>${MED}/cdn/${tag}_v180.mp4?bytestart=0&amp;byteend=999&amp;oh=sig1</BaseURL></Representation>`
  + `<Representation id="2" bandwidth="900000" width="${hi.w}" height="${hi.h}"><BaseURL>${MED}/cdn/${tag}_v${hi.h}.mp4?bytestart=0&amp;byteend=999&amp;oh=sig2</BaseURL></Representation>`
  + '</AdaptationSet><AdaptationSet contentType="audio" mimeType="audio/mp4">'
  + `<Representation id="3" bandwidth="64000"><BaseURL>${MED}/cdn/${tag}_a.mp4?bytestart=0&amp;byteend=999&amp;oh=sig3</BaseURL></Representation>`
  + '</AdaptationSet></Period></MPD>';
const igMedia = (code, tag, hi) => ({
  code, pk: `3100000000${tag.charCodeAt(0)}`, video_duration: DURATION,
  video_versions: [{ width: 320, height: 180, url: `${MED}/cdn/${tag}_single.mp4?oh=sig4` }],
  video_dash_manifest: mpd(tag, hi),
});
const igData = (...m) => JSON.stringify({ data: { connection: { edges: m.map((x) => ({ node: { media: x } })) } } });
const FB_ID = '9876543210123';
// Two reels whose data is wrong: the "video" is the audio file, or the "audio" is a video file.
const NO_PICTURE_ID = '9876543210124';
const NO_SOUND_ID = '9876543210125';
// A reel whose audio file is gone.
const NO_AUDIO_ID = '9876543210126';
const fbData = (id = FB_ID, tag = 'F') => 'for (;;);' + JSON.stringify({ data: { video: {
  id, playable_duration_in_ms: Math.round(DURATION * 1000),
  videoDeliveryResponseFragment: { videoDeliveryResponseResult: {
    dash_manifests: [{ manifest_xml: mpd(tag, { w: 640, h: 360 }) }],
    progressive_urls: [{ progressive_url: `${MED}/cdn/F_single.mp4?oe=1`, metadata: { quality: 'HD' } }],
  } },
} } });

// The page's own players: Media Source fed with the 320 × 180 video and the audio.
const PLAYER = `
  const types = ['video/mp4;codecs=avc1.42E01E', 'audio/mp4;codecs=mp4a.40.2'];
  async function feed(ms, urls) {
    if (ms.readyState !== 'open') await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    const sbs = types.map((t) => ms.addSourceBuffer(t));
    for (let i = 0; i < 2; i++) {
      sbs[i].appendBuffer(await (await fetch(urls[i])).arrayBuffer());
      await new Promise((r) => sbs[i].addEventListener('updateend', r, { once: true }));
    }
    ms.endOfStream();
  }`;
const post = (id, code) => `<article class="post" id="post${id}"><a class="who" href="/reels/${code}/">@account · ${code}</a>
  <div class="frame"><video id="v${id}" muted playsinline></video><div class="layer"></div></div></article>`;
const STYLE = `<style>body { margin: 0; font: 14px sans-serif; } .post { width: 340px; margin: 12px; }
  .frame { position: relative; width: 320px; height: 180px; } .frame video { width: 100%; height: 100%; display: block; background: #222; }
  .layer { position: absolute; inset: 0; }</style>`;
const feedPage = () => `<!doctype html><html><head><title>Feed</title>${STYLE}</head><body>
${post('A', 'ReelAAA1')}${post('B', 'ReelBBB2')}${post('C', 'ReelCCC3')}
<script type="application/json" id="initial">${igData(igMedia('ReelCCC3', 'C', { w: 640, h: 360 }))}</script>
<p id="counts">clicks 0</p>
<script>${PLAYER}
  let clicks = 0;
  addEventListener('click', () => { document.getElementById('counts').textContent = 'clicks ' + ++clicks; });
  for (const id of ['A', 'B', 'C']) {
    const ms = new MediaSource();
    document.getElementById('v' + id).src = URL.createObjectURL(ms);
    feed(ms, ['${MED}/cdn/' + id + '_v180.mp4?bytestart=0&byteend=99999999', '${MED}/cdn/' + id + '_a.mp4?bytestart=0&byteend=99999999']);
  }
  // A's and B's data come later, by XHR, as on a social site.
  const x = new XMLHttpRequest();
  x.open('GET', '/api/graphql?feed=1');
  x.send();
</script></body></html>`;
const reelPage = () => `<!doctype html><html><head><title>Reel</title>${STYLE}</head><body>
<article class="post"><div class="frame"><video id="vF" muted playsinline></video><div class="layer"></div></div></article>
<script>
  // The player runs in a worker; the page only sees a MediaSourceHandle.
  const w = new Worker('/player-worker.js');
  w.onmessage = (e) => { if (e.data.handle) document.getElementById('vF').srcObject = e.data.handle; };
  w.postMessage(['${MED}/cdn/F_v180.mp4', '${MED}/cdn/F_a.mp4']);
  // The page reads its data, as a real player page does (the hook only sees what the page reads).
  fetch('/api/graphql/', { method: 'POST', body: 'doc_id=1' }).then((r) => r.text());
</script></body></html>`;
const WORKER = `${PLAYER}
  onmessage = async (e) => {
    const ms = new MediaSource();
    postMessage({ handle: ms.handle }, [ms.handle]);
    await feed(ms, e.data);
  };`;

/** Bytes sent per endless stream (by ?id=), and whether its connection has closed. */
const streams = {};
function endless(req, res, type) {
  const id = new URL(req.url, 'http://x').searchParams.get('id');
  const st = streams[id] = { sent: 0, closed: false };
  res.writeHead(200, { 'content-type': type });
  res.on('close', () => { st.closed = true; });
  const chunk = Buffer.alloc(64 * 1024, 'x');
  const next = () => {
    if (res.destroyed || st.sent > 3 * 1024 ** 3) return res.end();
    st.sent += chunk.length;
    if (res.write(chunk)) setImmediate(next);
    else res.once('drain', next);
  };
  next();
}
const STALL_ID = '9876543210127';
// The post that has no link of its own sits next to one that has.
const linklessPage = () => `<!doctype html><html><head><title>Linkless</title>${STYLE}</head><body>
${post('M', 'ReelMMM1')}
<article class="post" id="postO"><span class="who">@someone</span>
  <div class="frame"><video id="vO" muted playsinline></video><div class="layer"></div></div></article>
<a class="card" href="/reels/ReelQQQ3/"><article class="post" id="postQ"><div class="frame"><video id="vQ" muted playsinline></video><div class="layer"></div></div></article></a>
<script type="application/json">${igData(igMedia('ReelMMM1', 'M', { w: 640, h: 360 }), igMedia('ReelOOO2', 'O', { w: 640, h: 360 }), igMedia('ReelQQQ3', 'Q', { w: 640, h: 360 }))}</script>
<script>${PLAYER}
  for (const id of ['M', 'O', 'Q']) {
    const ms = new MediaSource();
    document.getElementById('v' + id).src = URL.createObjectURL(ms);
    feed(ms, ['${MED}/cdn/' + id + '_v180.mp4', '${MED}/cdn/' + id + '_a.mp4']);
  }
</script></body></html>`;
// Loads its video's data only when told to (long after loading, as a feed does on scrolling).
// The only video on the page, at an address that names nothing; its post links to it.
const latePage = () => `<!doctype html><html><head><title>Late</title>${STYLE}</head><body>
${post('L', 'ReelLLL9')}
<script>${PLAYER}
  const ms = new MediaSource();
  document.getElementById('vL').src = URL.createObjectURL(ms);
  feed(ms, ['${MED}/cdn/L_v180.mp4', '${MED}/cdn/L_a.mp4']);
  window.loadData = () => fetch('/api/late').then((r) => r.json());
</script></body></html>`;
// One video on the page (its URL names it), and a sidebar that links to another reel of the same length.
const onePage = () => `<!doctype html><html><head><title>One reel</title>${STYLE}</head><body>
<main><div class="frame"><video id="vG" muted playsinline></video><div class="layer"></div></div></main>
<aside><a href="/reels/ReelHHH2/"><img src="${MED}/cdn/H_single.mp4" alt="next reel" width="60" height="100"></a></aside>
<script type="application/json">${igData(igMedia('ReelGGG1', 'G', { w: 640, h: 360 }), igMedia('ReelHHH2', 'H', { w: 640, h: 360 }))}</script>
<script>${PLAYER}
  const ms = new MediaSource();
  document.getElementById('vG').src = URL.createObjectURL(ms);
  feed(ms, ['${MED}/cdn/G_v180.mp4', '${MED}/cdn/G_a.mp4']);
</script></body></html>`;
// Wraps fetch itself after the hook, as error-reporting scripts do.
const streamsPage = () => '<!doctype html><title>Streams</title><script>const f = window.fetch; window.fetch = (...a) => f(...a);</script>';
function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const send = (status, type, body) => { res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*' }); res.end(body); };
  if (u.pathname === '/recorder') return send(200, 'text/html', '<!doctype html><title>recorder</title>');
  if (req.method === 'POST' && u.pathname.startsWith('/upload/')) {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => { media[u.pathname.slice(8)] = Buffer.concat(parts); send(200, 'text/plain', 'ok'); });
    return;
  }
  if (u.pathname === '/feed') return send(200, 'text/html; charset=utf-8', feedPage());
  if ([FB_ID, NO_PICTURE_ID, NO_SOUND_ID, NO_AUDIO_ID, STALL_ID].includes(u.pathname.split('/')[2])) return send(200, 'text/html; charset=utf-8', reelPage());
  if (u.pathname === '/api/go') { res.writeHead(302, { location: '/api/graphql?x=2' }); return res.end(); }
  if (u.pathname === '/api/slow') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"slow":');
    return; // the rest never comes
  }
  if (u.pathname === '/reels/ReelGGG1/' || u.pathname === '/p/one') return send(200, 'text/html; charset=utf-8', onePage());
  if (u.pathname === '/api/stream') return endless(req, res, 'text/plain');
  if (u.pathname === '/api/events') return endless(req, res, 'text/event-stream');
  if (u.pathname === '/streams') return send(200, 'text/html; charset=utf-8', streamsPage());
  if (u.pathname === '/late') return send(200, 'text/html; charset=utf-8', latePage());
  // With another reel of the same length that isn't on the page.
  if (u.pathname === '/api/late') return send(200, 'application/json', igData(igMedia('ReelLLL9', 'L', { w: 640, h: 360 }), igMedia('ReelVVV7', 'V', { w: 640, h: 360 })));
  if (u.pathname === '/linkless') return send(200, 'text/html; charset=utf-8', linklessPage());
  if (u.pathname === '/login') {
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'auth=1; Path=/' });
    return res.end('<title>logged in</title>');
  }
  if (u.pathname === '/twins/TwinXXX1' || u.pathname === '/solo') return send(200, 'text/html; charset=utf-8', twinsPage(u.pathname === '/solo'));
  if (u.pathname === '/api/twins') return send(200, 'application/json', igData(igMedia('TwinXXX1', 'X', { w: 640, h: 360 }), igMedia('TwinYYY2', 'Y', { w: 640, h: 360 })));
  if (u.pathname === '/player-worker.js') return send(200, 'text/javascript', WORKER);
  if (u.pathname === '/api/graphql') return send(200, 'application/json', igData(igMedia('ReelAAA1', 'A', { w: 640, h: 360 }), igMedia('ReelBBB2', 'B', { w: 480, h: 270 })));
  if (u.pathname === '/api/graphql/') {
    const id = (req.headers.referer || '').split('/reel/')[1] || FB_ID;
    return send(200, 'text/html; charset=utf-8', fbData(id, { [NO_PICTURE_ID]: 'P', [NO_SOUND_ID]: 'S', [NO_AUDIO_ID]: 'N', [STALL_ID]: 'Z' }[id] || 'F'));
  }
  const m = u.pathname.match(/^\/cdn\/([A-Z])_(v\d+|a|single)\.mp4$/);
  if (m) {
    // The page and its worker send the page's address as Referer; the extension sends none.
    cdnLog.push({ by: (req.headers.referer || '').startsWith(SITE) ? 'page' : 'extension', file: `${m[1]}_${m[2]}`, query: u.search });
    // Every post plays the same recordings; only the sizes differ. The wrong
    // reels swap them: P's 640 × 360 "video" is the audio, S's "audio" is a video.
    const wrong = (m[1] === 'P' && m[2] === 'v360') ? 'a' : (m[1] === 'S' && m[2] === 'a') ? 'v360' : null;
    const body = media[wrong || (m[2] === 'single' ? 'v180' : m[2])];
    if (!body || (m[1] === 'N' && m[2] === 'a')) return send(404, 'text/plain', 'not found');
    // Z's best file sends its first 3000 bytes, then nothing more.
    if (m[1] === 'Z' && m[2] === 'v360') {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': body.length, 'access-control-allow-origin': '*' });
      return res.write(body.subarray(0, 3000));
    }
    // F's best file is for logged-in visitors only (the extension retries with the browser's cookies).
    if (m[1] === 'F' && m[2] === 'v360' && !/auth=1/.test(req.headers.cookie || '')) return send(403, 'text/plain', 'forbidden');
    let bytes = body;
    // Like the CDNs: bytestart/byteend give only that piece of the file.
    if (u.searchParams.has('bytestart')) bytes = body.subarray(Number(u.searchParams.get('bytestart')), Number(u.searchParams.get('byteend')) + 1);
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
      res.writeHead(206, { 'content-type': 'video/mp4', 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${bytes.length}`, 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' });
      return res.end(bytes.subarray(start, end + 1));
    }
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': bytes.length, 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' });
    return res.end(bytes);
  }
  send(404, 'text/plain', 'not found');
}
const server = http.createServer(handle);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
MED = `http://127.0.0.1:${PORT}`;
const SITE = `http://localhost:${PORT}`;

// ------------------------------------------------------------ browser
await fs.rm(PROFILE, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, pipe: true, enableExtensions: [EXT], userDataDir: PROFILE, defaultViewport: null,
  args: ['--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required'],
});
console.log(`Testing ${await browser.version()} (${CHROME})`);

try {
  // Record the media in Chrome: three video-only sizes and one audio-only file, at the same time so they are equally long.
  const rec = await browser.newPage();
  await rec.goto(`${MED}/recorder`);
  DURATION = await rec.evaluate(async (MED) => {
    const record = async (stream, type) => {
      const r = new MediaRecorder(stream, { mimeType: type });
      const parts = [];
      r.ondataavailable = (e) => parts.push(e.data);
      r.start();
      await new Promise((x) => setTimeout(x, 2500));
      r.stop();
      await new Promise((x) => { r.onstop = x; });
      return new Blob(parts);
    };
    const canvas = (w, h, hue) => {
      const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const g = c.getContext('2d');
      let t = 0;
      setInterval(() => { g.fillStyle = `hsl(${hue + t++ * 9},70%,50%)`; g.fillRect(0, 0, w, h); }, 40);
      return c.captureStream(25);
    };
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    const dst = ac.createMediaStreamDestination();
    osc.connect(dst);
    osc.start();
    const [v180, v270, v360, a] = await Promise.all([
      record(canvas(320, 180, 0), 'video/mp4;codecs=avc1.42E01E'),
      record(canvas(480, 270, 120), 'video/webm;codecs=vp9'),
      record(canvas(640, 360, 240), 'video/mp4;codecs=avc1.42E01E'),
      record(dst.stream, 'audio/mp4;codecs=mp4a.40.2'),
    ]);
    for (const [n, b] of Object.entries({ v180, v270, v360, a })) await fetch(`${MED}/upload/${n}`, { method: 'POST', body: b });
    // The duration a player of the small video and the audio reports.
    const ms = new MediaSource();
    const v = document.createElement('video');
    v.src = URL.createObjectURL(ms);
    await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    const sbs = ['video/mp4;codecs=avc1.42E01E', 'audio/mp4;codecs=mp4a.40.2'].map((t) => ms.addSourceBuffer(t));
    for (const [i, b] of [v180, a].entries()) {
      sbs[i].appendBuffer(await b.arrayBuffer());
      await new Promise((r) => sbs[i].addEventListener('updateend', r, { once: true }));
    }
    ms.endOfStream();
    return ms.duration;
  }, MED);
  await rec.close();
  console.log(`  recorded 320×180 and 640×360 H.264, 480×270 VP9 (WebM) and AAC audio; players report ${DURATION} s`);
  const login = await browser.newPage();
  await login.goto(`${MED}/login`);
  await login.close();

  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
  const sw = await swTarget.worker();
  const extId = new URL(swTarget.url()).host;
  // The feed is open before the panel: its XHR data arrives before collect mode starts.
  const windowId = await sw.evaluate(async (site) => (await chrome.windows.create({ url: `${site}/feed`, width: 1000, height: 900 })).id, SITE);
  let site = await (await browser.waitForTarget((t) => t.url() === `${SITE}/feed`)).page();
  await site.setViewport({ width: 1000, height: 1000 });
  const playersReady = () => site.waitForFunction(() => ['vA', 'vB', 'vC'].every((id) => document.getElementById(id).readyState >= 1), { timeout: 20000 });
  await playersReady();
  await sleep(500);

  const panelUrl = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 1000 }), panelUrl);
  const panel = await (await browser.waitForTarget((t) => t.url() === panelUrl)).page();
  await panel.setViewport({ width: 400, height: 1100 });
  panel.on('console', (m) => ['error', 'warn'].includes(m.type()) && console.log('  [panel console]', m.text()));
  panel.on('pageerror', (e) => console.log('  [panel error]', e.message));
  await panel.evaluate(async () => {
    await chrome.storage.local.set({ settings: { prefix: 'Reel', separator: '_', start: 1, digits: 2 } });
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Streamed', { create: true });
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
  await panel.waitForSelector('#download');
  const collectorOn = (p) => p.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 }).then(() => true, () => false);
  await collectorOn(site);

  const tiles = () => panel.$$eval('#grid .tile', (els) => els.map((e) => ({
    key: e.dataset.key,
    status: ['loading', 'ready', 'not-image', 'error'].find((c) => e.classList.contains(c)),
    video: e.classList.contains('video'),
    fname: e.querySelector('.fname').textContent,
    info: e.querySelector('.info').textContent,
  })));
  const short = (t) => t.map((x) => `${x.key.replace(`pick:${MED}/cdn/`, '')} ${x.status}${x.video ? '/video' : ''} ${x.fname} [${x.info}]`).join(' | ');
  /** The panel updates names and counts once per frame, so wait for one before reading them. */
  const nextFrame = () => panel.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
  async function settled(n) {
    let t = [];
    for (let i = 0; i < 150; i++) {
      t = await tiles();
      if (t.length === n && t.every((x) => x.status !== 'loading' && (!x.video || /×/.test(x.info)))) break;
      await sleep(100);
    }
    await nextFrame();
    return tiles();
  }
  const centre = (p, sel) => p.$eval(sel, (e) => {
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  async function altClick(p, sel, double = false) {
    const { x, y } = await centre(p, sel);
    await p.keyboard.down('Alt');
    await p.mouse.click(x, y);
    if (double) await p.mouse.click(x, y, { clickCount: 2 });
    await p.keyboard.up('Alt');
  }
  async function notes(p) {
    const cdp = await p.createCDPSession();
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const out = [];
    (function walk(n) {
      const cls = n.attributes?.[n.attributes.indexOf('class') + 1];
      if (n.nodeName === 'DIV' && cls === 'note') out.push(n.children?.find((c) => c.nodeType === 3)?.nodeValue ?? '');
      for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) walk(c);
    })(root);
    await cdp.detach();
    return out;
  }
  const extFetches = () => cdnLog.filter((r) => r.by === 'extension');

  // ---------------------------------------------------------------- data that came before collect mode
  check('collect mode starts the video data hook in the page', await site.evaluate(() => !String(Response.prototype.text).includes('[native code]')));
  await altClick(site, '#postA .layer');
  await sleep(1500);
  let t = await tiles();
  let n = await notes(site);
  check('a streamed video whose data loaded before collect mode is not collected', t.every((x) => !x.key.startsWith('pick:')), short(t));
  check('… and the page says to reload it', n.some((x) => /reload/i.test(x)), JSON.stringify(n));

  await altClick(site, '#postC .layer');
  t = await settled(1);
  check('a streamed video whose data is in the page itself is collected', t[0]?.key === `pick:${MED}/cdn/C_v360.mp4?oh=sig2` && t[0].status === 'ready' && t[0].video, short(t));
  check('its tile shows the best quality, joined into an MP4', /^640 × 360 · \d+:\d\d · [\d.]+ KB · MP4$/.test(t[0]?.info || ''), t[0]?.info);
  const kb = Math.round((media.v360.length + media.a.length) / 1024);
  check('its size is the video file and the audio file together', (t[0]?.info || '').includes(` · ${kb} KB · `), `${t[0]?.info} (expected ${kb} KB)`);

  // ---------------------------------------------------------------- after a reload with the panel open
  await site.reload();
  await playersReady();
  await collectorOn(site);
  await sleep(500);
  await altClick(site, '#postA .layer');
  t = await settled(2);
  check('after a reload, the video whose data came by XHR is collected at its best size', t[1]?.key === `pick:${MED}/cdn/A_v360.mp4?oh=sig2` && /^640 × 360/.test(t[1].info), short(t));
  await altClick(site, '#postB .layer', true);
  await sleep(1500);
  t = await settled(3);
  check('a video of the same length is told apart by its post link', t[2]?.key === `pick:${MED}/cdn/B_v270.mp4?oh=sig2` && /^480 × 270/.test(t[2].info), short(t));
  check('a WebM video file is still saved as MP4', t[2]?.fname === 'Reel_03.mp4' && /· MP4$/.test(t[2].info), `${t[2]?.fname} ${t[2]?.info}`);
  check('a double Alt+click on a streamed video adds it once', t.length === 3, short(t));
  check('the page never saw the Alt+clicks', (await site.$eval('#counts', (e) => e.textContent)) === 'clicks 0');

  // ---------------------------------------------------------------- a player in a worker (srcObject)
  await site.goto(`${SITE}/reel/${FB_ID}`);
  await site.waitForFunction(() => document.getElementById('vF').readyState >= 1, { timeout: 20000 });
  await collectorOn(site);
  await sleep(500);
  await altClick(site, '.layer');
  t = await settled(4);
  check('a worker player (srcObject) is found through fetch() data and collected, its best file needing cookies', t[3]?.key === `pick:${MED}/cdn/F_v360.mp4?oh=sig2` && /^640 × 360/.test(t[3].info), short(t));

  // ---------------------------------------------------------------- no post links: the page URL, then the files the page fetched
  await site.goto(`${SITE}/twins/TwinXXX1`);
  await site.waitForFunction(() => document.getElementById('vT').readyState >= 1, { timeout: 20000 });
  await collectorOn(site);
  await sleep(500);
  await altClick(site, '.layer');
  t = await settled(5);
  check('with no post links, the id in the page URL decides between videos of one length', t[4]?.key === `pick:${MED}/cdn/X_v360.mp4?oh=sig2`, short(t));
  await site.goto(`${SITE}/solo`);
  await site.waitForFunction(() => document.getElementById('vT').readyState >= 1, { timeout: 20000 });
  await collectorOn(site);
  await sleep(500);
  await altClick(site, '.layer');
  t = await settled(6);
  check('with no links and no id in the URL, the files the page fetched decide', t[5]?.key === `pick:${MED}/cdn/Y_v360.mp4?oh=sig2`, short(t));
  // Back to the four for the save below.
  for (const i of [5, 4]) await panel.click(`#grid .tile:nth-child(${i + 1}) .check input`);
  await sleep(300);
  await panel.screenshot({ path: path.join(SHOTS, 'collect-streamed-1.png'), fullPage: true });

  // ---------------------------------------------------------------- saving
  const before = extFetches().length;
  await panel.click('#download');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 120000 });
  const summary = await panel.$eval('#summary-dialog', (d) => d.innerText);
  await panel.click('#summary-dialog button[value=close]');
  check('summary: 4 videos saved', /Saved 4 videos/.test(summary), summary.replace(/\n+/g, ' | '));
  const files = await panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Streamed');
    const out = {};
    for await (const [name, h] of dir.entries()) out[name] = [...new Uint8Array(await (await h.getFile()).arrayBuffer())];
    return out;
  });
  const tracks = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, mp4Tracks(Buffer.from(v))]));
  check('the WebM video was copied into the MP4 as VP9, not re-encoded', Buffer.from(files['Reel_03.mp4'] || []).includes('vp09'));
  const want = { 'Reel_01.mp4': '640x360', 'Reel_02.mp4': '640x360', 'Reel_03.mp4': '480x270', 'Reel_04.mp4': '640x360' };
  check('each saved file is one MP4 with the video and the audio, at the best size',
    Object.entries(want).every(([k, size]) => tracks[k] && tracks[k].size === size && tracks[k].handlers.includes('vide') && tracks[k].handlers.includes('soun')),
    JSON.stringify(tracks));
  const saving = extFetches().slice(before);
  check('saving fetched only the best video and the audio, as whole files',
    saving.length > 0 && saving.every((r) => /^[ABCF]_(v360|v270|a)$/.test(r.file) && !/bytestart|byteend/.test(r.query)), saving.map((r) => r.file + r.query).join(' '));
  // The saved file plays in Chrome, with its length.
  const player = await browser.newPage();
  await player.goto(`${MED}/recorder`);
  const played = await player.evaluate(async (bytes) => {
    const v = document.createElement('video');
    v.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'video/mp4' }));
    await new Promise((r, j) => { v.onloadeddata = r; v.onerror = () => j(new Error(v.error?.message)); });
    return { w: v.videoWidth, h: v.videoHeight, duration: v.duration };
  }, files['Reel_02.mp4']).catch((err) => ({ error: err.message }));
  await player.close();
  check('a saved file plays in Chrome at full size and full length',
    played.w === 640 && played.h === 360 && Math.abs(played.duration - DURATION) < 0.2, JSON.stringify(played));

  // ---------------------------------------------------------------- a join that can't work
  await panel.click('#picks-clear');
  await sleep(500);
  for (const id of [NO_PICTURE_ID, NO_SOUND_ID, NO_AUDIO_ID]) {
    await site.goto(`${SITE}/reel/${id}`);
    await site.waitForFunction(() => document.getElementById('vF').readyState >= 1, { timeout: 20000 });
    await collectorOn(site);
    await sleep(500);
    await altClick(site, '.layer');
    await sleep(300);
  }
  t = await settled(3);
  check('reels whose data points at the wrong files are collected (both files are MP4s)', t.length === 3 && t.slice(0, 2).every((x) => x.status === 'ready'), short(t));
  check('a reel whose audio file is gone shows an error that says so', t[2]?.status === 'error' && /audio file/i.test(t[2].info) && /404/.test(t[2].info), short(t));
  await panel.click('#download');
  // Reel_01 and Reel_02 exist from the first save: continue the numbering.
  await panel.waitForSelector('#conflict-dialog[open]', { timeout: 20000 });
  await panel.click('#conflict-continue');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 120000 });
  const failed = await panel.$eval('#summary-dialog', (d) => d.innerText);
  await panel.click('#summary-dialog button[value=close]');
  check('saving them fails, saying the video has no picture and the audio no sound',
    /Saved 0 · Failed 3/.test(failed) && /no picture/i.test(failed) && /no sound/i.test(failed), failed.replace(/\n+/g, ' | '));
  const left = await panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Streamed');
    const names = [];
    for await (const [name] of dir.entries()) names.push(name);
    return names.sort();
  });
  check('a failed join leaves no file behind', left.join(',') === 'Reel_01.mp4,Reel_02.mp4,Reel_03.mp4,Reel_04.mp4', left.join(','));

  // ---------------------------------------------------------------- pages that stream
  // The hook may read a copy of a response, but must not make a page download more than it would.
  const streamsTab = await (async () => {
    await sw.evaluate((w, u) => chrome.tabs.create({ windowId: w, url: u, active: false }), windowId, `${SITE}/streams`);
    return (await browser.waitForTarget((t) => t.url() === `${SITE}/streams`)).page();
  })();
  await streamsTab.waitForFunction(() => document.readyState === 'complete');
  await site.goto(`${SITE}/streams`);
  const mb = (id) => `${Math.round((streams[id]?.sent || 0) / 1024 ** 2)} MB${streams[id]?.closed ? ', closed' : ', open'}`;
  await site.evaluate(async () => {
    const r = await fetch('/api/stream?id=cancelled');
    const reader = r.body.getReader();
    await reader.read();
    await reader.cancel();
    window.kept = await fetch('/api/stream?id=unread');
    window.events = await fetch('/api/events?id=events');
  });
  // Responses the hook reads still behave as fetch() responses do.
  const behaves = await site.evaluate(async () => {
    const r = await fetch('/api/graphql?x=1');
    const copy = r.clone();
    const reader = r.body.getReader({ mode: 'byob' });
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read(new Uint8Array(4096));
      if (done) break;
      bytes += value.byteLength;
    }
    const data = await copy.json();
    const moved = await fetch('/api/go');
    const movedCopy = moved.clone();
    await moved.text();
    const aborter = new AbortController();
    const slow = await fetch('/api/slow', { signal: aborter.signal });
    setTimeout(() => aborter.abort(), 200);
    const aborted = await slow.text().then(() => 'resolved', (err) => err.name);
    return {
      url: r.url.endsWith('/api/graphql?x=1'), type: r.type, redirected: r.redirected, ok: r.ok, bytes: bytes > 1000, json: !!data.data,
      cloneUrl: movedCopy.url.endsWith('/api/graphql?x=2'), cloneRedirected: movedCopy.redirected, aborted,
      ownProps: Object.getOwnPropertyNames(r).length,
    };
  }).catch((err) => ({ error: err.message }));
  check('a response the hook reads still works for the page (byte reader, clone, url, type, redirects, aborts)',
    behaves.url && behaves.type === 'basic' && behaves.redirected === false && behaves.ok && behaves.bytes && behaves.json
      && behaves.cloneUrl && behaves.cloneRedirected === true && behaves.aborted === 'AbortError' && behaves.ownProps === 0, JSON.stringify(behaves));
  await sleep(4000);
  check('a stream the page cancels stops downloading', streams.cancelled?.closed && streams.cancelled.sent < 40 * 1024 ** 2, mb('cancelled'));
  // Chrome itself buffers about 58 MB of a response nobody reads, then waits.
  check('a stream the page never reads stops downloading, as without the extension', (streams.unread?.sent || 0) < 100 * 1024 ** 2, mb('unread'));
  check('an event stream is left alone', (streams.events?.sent || 0) < 100 * 1024 ** 2, mb('events'));

  // ---------------------------------------------------------------- a post without a link of its own
  await panel.click('#picks-clear');
  await sleep(500);
  await site.goto(`${SITE}/linkless`);
  await site.waitForFunction(() => document.getElementById('vO').readyState >= 1, { timeout: 20000 });
  await collectorOn(site);
  await sleep(500);
  await altClick(site, '#postO .layer');
  t = await settled(1);
  check('a post without a link of its own is not taken for the post beside it', t[0]?.key === `pick:${MED}/cdn/O_v360.mp4?oh=sig2`, short(t));
  await altClick(site, '#postQ .layer');
  t = await settled(2);
  check('a post inside a link is named by that link', t[1]?.key === `pick:${MED}/cdn/Q_v360.mp4?oh=sig2`, short(t));
  await site.goto(`${SITE}/reels/ReelGGG1/`);
  await site.waitForFunction(() => document.getElementById('vG').readyState >= 1, { timeout: 20000 });
  await collectorOn(site);
  await sleep(500);
  await altClick(site, '.layer');
  t = await settled(3);
  check('on a page with one video, the page URL names it, not a link in the sidebar', t[2]?.key === `pick:${MED}/cdn/G_v360.mp4?oh=sig2`, short(t));
  // The same page at an address that names no video: the sidebar's link still isn't the video's own.
  await altClick(site, '.layer'); // remove G
  await sleep(800);
  await site.goto(`${SITE}/p/one`);
  await site.waitForFunction(() => document.getElementById('vG').readyState >= 1, { timeout: 20000 });
  await collectorOn(site);
  await sleep(500);
  await altClick(site, '.layer');
  t = await settled(3);
  check('… and at an address that names no video, a sidebar link still doesn\'t name it', t[2]?.key === `pick:${MED}/cdn/G_v360.mp4?oh=sig2`, short(t));

  // ---------------------------------------------------------------- data long after the page loaded
  await site.goto(`${SITE}/late`);
  await site.waitForFunction(() => document.getElementById('vL').readyState >= 1, { timeout: 20000 });
  await collectorOn(site);
  await sleep(35000);
  await site.evaluate(() => window.loadData());
  await altClick(site, '#postL .layer');
  t = await settled(4);
  check('while collecting, data that arrives long after the page loaded is still read (the only video, its post linking to it, a same-length reel elsewhere)', t[3]?.key === `pick:${MED}/cdn/L_v360.mp4?oh=sig2`, short(t));

  // ---------------------------------------------------------------- a join whose download stalls
  await panel.click('#picks-clear');
  await sleep(500);
  await site.goto(`${SITE}/reel/${STALL_ID}`);
  await site.waitForFunction(() => document.getElementById('vF').readyState >= 1, { timeout: 20000 });
  await collectorOn(site);
  await sleep(500);
  await altClick(site, '.layer');
  t = await settled(1);
  await panel.click('#download');
  await panel.waitForSelector('#conflict-dialog[open]', { timeout: 20000 });
  await panel.click('#conflict-continue');
  const stalled = await panel.waitForSelector('#summary-dialog[open]', { timeout: 150000 })
    .then(() => panel.$eval('#summary-dialog', (d) => d.innerText), () => '(no summary after 150 s)');
  if (!/no summary/.test(stalled)) await panel.click('#summary-dialog button[value=close]');
  check('a join whose download stalls fails after the stall timeout', /Failed 1/.test(stalled) && /stalled/i.test(stalled), stalled.replace(/\n+/g, ' | '));
  const leftAfterStall = await panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Streamed');
    const names = [];
    for await (const [name] of dir.entries()) names.push(name);
    return names.sort();
  });
  check('… and leaves no file behind', leftAfterStall.join(',') === 'Reel_01.mp4,Reel_02.mp4,Reel_03.mp4,Reel_04.mp4', leftAfterStall.join(','));

  // ---------------------------------------------------------------- a second window with its own panel
  const window2 = await sw.evaluate(async (site) => (await chrome.windows.create({ url: `${site}/twins/TwinXXX1`, width: 900, height: 800 })).id, SITE);
  // The only tab at this address now (the closing section below opens another later).
  const site2 = await (await browser.waitForTarget((x) => x.url() === `${SITE}/twins/TwinXXX1` && x.type() === 'page')).page();
  await site2.waitForFunction(() => document.readyState === 'complete');
  const panel2Url = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${window2}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 900 }), panel2Url);
  const panel2 = await (await browser.waitForTarget((x) => x.url() === panel2Url)).page();
  await panel2.waitForSelector('#download');
  check('a second window\'s panel puts its own collector in that window', await collectorOn(site2));
  await panel2.close();
  await sleep(1500);
  const left2 = await site2.evaluate(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'));
  check('closing that panel removes its collector, though the other panel is still open', !left2);

  // ---------------------------------------------------------------- closing the panel
  const plainTab = await (async () => {
    await sw.evaluate((w, u) => chrome.tabs.create({ windowId: w, url: u, active: false }), windowId, `${SITE}/twins/TwinXXX1`);
    return (await browser.waitForTarget((t) => t.url() === `${SITE}/twins/TwinXXX1`)).page();
  })();
  await plainTab.bringToFront();
  await sw.evaluate(async (w) => {
    const [tab] = await chrome.tabs.query({ windowId: w, url: '*://*/twins/*' });
    await chrome.tabs.update(tab.id, { active: true });
  }, windowId);
  await collectorOn(plainTab);
  await site.goto(`${SITE}/streams`); // now a background tab that wraps fetch itself
  await sw.evaluate(async (w) => {
    const [tab] = await chrome.tabs.query({ windowId: w, url: '*://*/streams' });
    await chrome.tabs.update(tab.id, { active: true });
  }, windowId);
  await collectorOn(site);
  await sleep(500);
  await panel.close();
  await sleep(1000);
  check('closing the panel restores the page\'s own response reading', await plainTab.evaluate(() => String(Response.prototype.text).includes('[native code]') && String(XMLHttpRequest.prototype.send).includes('[native code]')));
  await site.evaluate(async () => {
    const r = await fetch('/api/stream?id=wrapped');
    const reader = r.body.getReader();
    await reader.read();
    await reader.cancel();
  });
  await sleep(2000);
  check('… and a page that wrapped fetch itself downloads no more than it reads', streams.wrapped?.closed && streams.wrapped.sent < 10 * 1024 ** 2, mb('wrapped'));
  check('closing the panel unregisters the hook for new pages',
    (await sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length)) === 0);
  // A background tab loaded while the panel was open (and that wraps fetch itself) never got a stop:
  // its hook still answers, but data that arrives 30 s on is no longer kept.
  await sleep(31000);
  const kept = await streamsTab.evaluate(async (duration) => {
    await (await fetch('/api/late')).json();
    await (await fetch('/api/late?as=text')).text();
    await new Promise((r) => { const x = new XMLHttpRequest(); x.open('GET', '/api/late?as=xhr'); x.onload = () => setTimeout(r, 50); x.send(); });
    return new Promise((resolve) => {
      const id = 'test-query';
      addEventListener('tid-video-answer', (e) => { const a = JSON.parse(e.detail); if (a.id === id) resolve(a); });
      dispatchEvent(new CustomEvent('tid-video-query', { detail: JSON.stringify({ id, duration, own: ['ReelLLL9'], others: [], page: [] }) }));
      setTimeout(() => resolve('no answer'), 1500);
    });
  }, DURATION);
  check('after the panel closes, a tab it never stopped no longer keeps the data it loads', kept !== 'no answer' && kept.parts === null, JSON.stringify(kept));
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
