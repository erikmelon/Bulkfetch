// Offline end-to-end test of collect mode on videos: Alt+click a <video> that
// plays a file and it is collected like an image. Chrome records its own test
// clips (MediaRecorder); a local server serves the page on localhost and the
// files on 127.0.0.1, so they are cross-site as on social sites.
// Setup: npm install   Run: node collect-video-offline.mjs   (Windows: set CHROME_PATH)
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
const PROFILE = path.join(os.tmpdir(), 'tab-image-downloader-profile-collect-video');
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
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

// ------------------------------------------------------------ server
const media = {}; // path -> { type, body }
const image = await fs.readFile(path.join(HERE, 'fixtures', 'house1.jpg'));
/** fetch() requests (dest "empty") per path, with the page that made them. */
const fetchLog = [];
/** Video files requested as images (to measure them), per path. */
const imageLoads = [];
/** Requests that followed the redirect of /v/turns.mp4. */
let trapped = 0;
/** Requests for /v/turns.mp4 that the page didn't make. */
let turnsAsked = 0;
let MED; // media origin (127.0.0.1)

function serveMedia(req, res, { type, body }) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    res.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${body.length}`, 'accept-ranges': 'bytes' });
    return res.end(body.subarray(start, end + 1));
  }
  res.writeHead(200, { 'content-type': type, 'content-length': body.length, 'accept-ranges': 'bytes' });
  res.end(body);
}

// A large video on a slow line: the clip at once, then padding a little at a time.
const SLOW_PADDING = 4 * 1024 * 1024;
const SLOW_CHUNK = 16 * 1024;
/** Padding bytes sent so far, over every request for the slow video. */
const slow = { sent: 0 };
function serveSlow(req, res, clip) {
  res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': clip.length + SLOW_PADDING, 'access-control-allow-origin': '*' });
  res.write(clip);
  let left = SLOW_PADDING;
  const timer = setInterval(() => {
    const n = Math.min(SLOW_CHUNK, left);
    left -= n;
    slow.sent += n;
    res.write(Buffer.alloc(n));
    if (!left) {
      clearInterval(timer);
      res.end();
    }
  }, 100);
  res.on('close', () => clearInterval(timer));
}

// Like a social site: the first video sits under an invisible layer that takes
// the clicks; the second picks a file from <source> children; the third plays
// a stream (blob:) over a poster image; the fourth only plays in a player;
// the fifth plays a live stream (srcObject); the sixth's file Chrome can't play;
// the seventh plays an HLS playlist, the ninth a DASH manifest; the eighth's server answers anything but
// the player with a web page.
const page = () => `<!doctype html><html><head><title>Video post</title><style>
  body { margin: 0; font: 14px sans-serif; }
  .post { position: relative; width: 320px; height: 240px; margin: 16px; }
  .post video, .post img { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .layer { position: absolute; inset: 0; }
  #photo { width: 200px; display: block; margin: 16px; }
</style></head><body>
<div class="post"><video id="v1" src="${MED}/v/clip.mp4?sig=1,2" muted loop playsinline preload="metadata"></video><div class="layer" id="layer1"></div></div>
<div class="post"><video id="v2" muted preload="metadata"><source src="${MED}/v/clip.webm" type="video/webm"><source src="${MED}/v/clip.mp4" type="video/mp4"></video></div>
<div class="post"><img id="poster" src="${MED}/img/house.jpg"><video id="v3" muted></video></div>
<div class="post"><video id="v4" src="${MED}/v/player-only.mp4" muted preload="metadata"></video></div>
<div class="post"><video id="v5" muted autoplay></video></div>
<div class="post"><video id="v10" muted></video></div>
<div class="post"><video id="v7" src="${MED}/hls/master.m3u8" muted preload="metadata"></video></div>
<div class="post"><video id="v8" src="${MED}/v/hotlink.mp4" muted preload="metadata"></video></div>
<div class="post"><video id="v9" src="${MED}/dash/manifest.mpd" muted preload="metadata"></video></div>
<div class="post"><video id="v6" muted><source src="${MED}/v/clip.mp4?alt=1" type="video/x-unplayable"></video></div>
<div class="post"><video id="v11" src="${MED}/v/slow.mp4" muted preload="metadata"></video></div>
<img id="photo" src="${MED}/img/house.jpg?full=1">
<div class="post"><video id="v12" src="${MED}/v/turns.mp4" crossorigin muted preload="auto"></video></div>
<p id="counts">clicks 0 · likes 0</p>
<script>
  let clicks = 0, likes = 0;
  const show = () => { document.getElementById('counts').textContent = 'clicks ' + clicks + ' · likes ' + likes; };
  addEventListener('click', () => { clicks++; show(); });
  addEventListener('dblclick', () => { likes++; show(); });
  const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 240 });
  canvas.getContext('2d').fillRect(0, 0, 320, 240);
  document.getElementById('v5').srcObject = canvas.captureStream(5);
  // A streamed player that hasn't loaded anything yet: its length isn't known.
  document.getElementById('v10').src = URL.createObjectURL(new MediaSource());
  fetch('${MED}/v/clip.mp4?stream=1').then((r) => r.blob()).then((b) => {
    document.getElementById('v3').src = URL.createObjectURL(b);
  });
</script></body></html>`;

function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const send = (status, type, body) => { res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*' }); res.end(body); };
  if (req.headers['sec-fetch-dest'] === 'image' && u.pathname.startsWith('/v/')) imageLoads.push(u.pathname);
  if (req.headers['sec-fetch-dest'] === 'empty') fetchLog.push({ path: u.pathname, referer: req.headers.referer || '' });
  if (u.pathname === '/page') return send(200, 'text/html; charset=utf-8', page());
  if (u.pathname === '/recorder') return send(200, 'text/html', '<!doctype html><title>recorder</title>');
  if (u.pathname === '/img/house.jpg') return send(200, 'image/jpeg', image);
  if (u.pathname === '/dash/manifest.mpd') return send(200, 'application/dash+xml', '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>');
  if (u.pathname === '/hls/master.m3u8') return send(200, 'application/vnd.apple.mpegurl', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow.m3u8\n');
  // The page always gets the file; anyone else gets it once, and is then sent elsewhere.
  if (u.pathname === '/trap') trapped++;
  if (u.pathname === '/v/turns.mp4' && !req.headers.referer && turnsAsked++) {
    res.writeHead(302, { location: `${MED}/trap` });
    return res.end();
  }
  if (u.pathname === '/v/slow.mp4') return serveSlow(req, res, media['/v/clip.mp4'].body);
  if (u.pathname === '/v/hotlink.mp4' && req.headers['sec-fetch-dest'] === 'empty') return send(200, 'text/html', '<!doctype html><title>Watch on our site</title>');
  // Only a player may have it: fetch() requests are refused.
  if (u.pathname === '/v/player-only.mp4' && req.headers['sec-fetch-dest'] === 'empty') return send(403, 'text/plain', 'forbidden');
  const file = media[['/v/player-only.mp4', '/v/hotlink.mp4', '/v/turns.mp4', '/trap'].includes(u.pathname) ? '/v/clip.mp4' : u.pathname];
  if (file) {
    res.setHeader('access-control-allow-origin', '*');
    return serveMedia(req, res, file);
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
  // Record two real clips in Chrome: 2.5 s of changing colours, 320 × 240.
  const rec = await browser.newPage();
  await rec.goto(`${MED}/recorder`);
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
  media['/v/clip.mp4'] = { type: 'video/mp4', body: mp4 };
  media['/v/clip.webm'] = { type: 'video/webm', body: webm };
  console.log(`  recorded ${clips.mp4.mimeType} (${mp4.length} B) and ${clips.webm.mimeType} (${webm.length} B)`);

  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
  const sw = await swTarget.worker();
  const extId = new URL(swTarget.url()).host;
  const windowId = await sw.evaluate(async (site) => (await chrome.windows.create({ url: `${site}/page`, width: 1000, height: 900 })).id, SITE);
  const site = await (await browser.waitForTarget((t) => t.url() === `${SITE}/page`)).page();
  await site.setViewport({ width: 1000, height: 3400 }); // everything in view, so every badge shows
  site.on('pageerror', (e) => console.log('  [page error]', e.message));
  // Every player has picked its file, and the stream is attached.
  await site.waitForFunction(() => ['v1', 'v2', 'v4'].every((id) => document.getElementById(id).readyState >= 1)
    && document.getElementById('v3').currentSrc.startsWith('blob:'), { timeout: 20000 });

  const panelUrl = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 1000 }), panelUrl);
  const panel = await (await browser.waitForTarget((t) => t.url() === panelUrl)).page();
  await panel.setViewport({ width: 400, height: 1100 });
  panel.on('console', (m) => m.type() === 'error' && console.log('  [panel console]', m.text()));
  panel.on('pageerror', (e) => console.log('  [panel error]', e.message));
  await panel.evaluate(async () => {
    await chrome.storage.local.set({ settings: { prefix: 'Post', separator: '_', start: 1, digits: 2 } });
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('CollectedVideos', { create: true });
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
  await site.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 });

  const tiles = () => panel.$$eval('#grid .tile', (els) => els.map((e) => ({
    key: e.dataset.key,
    status: ['loading', 'ready', 'not-image', 'error'].find((c) => e.classList.contains(c)),
    video: e.classList.contains('video'),
    fname: e.querySelector('.fname').textContent,
    info: e.querySelector('.info').textContent,
  })));
  const short = (t) => t.map((x) => `${x.key.replace(`pick:${MED}`, '')} ${x.status}${x.video ? '/video' : ''} ${x.fname} [${x.info}]`).join(' | ');
  /** The panel updates names and counts once per frame, so wait for one before reading them. */
  const nextFrame = () => panel.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
  async function settled(n) {
    let t = [];
    for (let i = 0; i < 150; i++) {
      t = await tiles();
      // Video tiles read their size from the tile's own player.
      if (t.length === n && t.every((x) => x.status !== 'loading' && (!x.video || /×/.test(x.info)))) break;
      await sleep(100);
    }
    await nextFrame();
    return tiles();
  }
  const pageCounts = () => site.$eval('#counts', (e) => e.textContent);
  const centre = (sel) => site.$eval(sel, (e) => {
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  async function altClick(sel, double = false) {
    const { x, y } = await centre(sel);
    await site.keyboard.down('Alt');
    await site.mouse.click(x, y);
    if (double) await site.mouse.click(x, y, { clickCount: 2 });
    await site.keyboard.up('Alt');
  }
  // Badge and note texts in the collector's closed shadow root, read through the DevTools protocol.
  async function overlay() {
    const cdp = await site.createCDPSession();
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const out = { badges: [], notes: [] };
    (function walk(n) {
      const cls = n.attributes?.[n.attributes.indexOf('class') + 1];
      const text = n.children?.find((c) => c.nodeType === 3)?.nodeValue ?? '';
      if (n.nodeName === 'DIV' && n.attributes?.includes('class')) {
        if (/^b( |$)/.test(cls) && !n.attributes.includes('hidden')) out.badges.push(text);
        if (cls === 'note') out.notes.push(text);
      }
      for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) walk(c);
    })(root);
    await cdp.detach();
    out.badges.sort();
    return out;
  }

  // ---------------------------------------------------------------- collecting
  await altClick('#layer1');
  let t = await settled(1);
  check('Alt+click on a video under an invisible layer collects the video file',
    t.length === 1 && t[0].key === `pick:${MED}/v/clip.mp4?sig=1,2` && t[0].status === 'ready' && t[0].video, short(t));
  check('the video tile shows size, file size and container', /^320 × 240 · (\d+:\d\d · )?\d+ KB · MP4$/.test(t[0]?.info || ''), t[0]?.info);
  check('names: a video keeps its container', t[0]?.fname === 'Post_01.mp4', t[0]?.fname);
  check('the page never saw the Alt+click', (await pageCounts()) === 'clicks 0 · likes 0', await pageCounts());
  await sleep(700);
  check('the video gets a numbered badge', (await overlay()).badges.join(',') === '1', (await overlay()).badges.join(','));

  await altClick('#v2');
  t = await settled(2);
  check('a video with <source> children collects the file it plays', t[1]?.key === `pick:${MED}/v/clip.webm` && t[1]?.video && /· WEBM$/.test(t[1].info), short(t));

  await altClick('#v3');
  await sleep(1200);
  t = await tiles();
  const notes = (await overlay()).notes;
  check('a streamed video is not collected, and its poster image is not taken instead', t.length === 2, short(t));
  check('a streamed video gets a note saying so', notes.some((n) => /stream/i.test(n)), JSON.stringify(notes));
  await sleep(3800); // the note fades
  await altClick('#v5');
  await sleep(800);
  t = await tiles();
  const notes5 = (await overlay()).notes;
  check('a live stream (srcObject) is not collected, and the note says it is live', t.length === 2 && notes5.some((n) => /live/i.test(n)), JSON.stringify(notes5));

  await sleep(3800);
  await altClick('#v10');
  await sleep(800);
  const notes10 = (await overlay()).notes;
  check('a streamed video that has not loaded yet gets a note saying to play it first', (await tiles()).length === 2 && notes10.some((n) => /play/i.test(n)), JSON.stringify(notes10));

  await altClick('#photo');
  t = await settled(3);
  check('images are still collected next to videos', t[2]?.key === `pick:${MED}/img/house.jpg?full=1` && !t[2].video && /· JPG$/.test(t[2].info), short(t));
  await altClick('#v6');
  t = await settled(4);
  check('a video whose file Chrome cannot play still collects that file', t[3]?.key === `pick:${MED}/v/clip.mp4?alt=1` && t[3]?.video, short(t));
  check('counts line for a mix', /^4 collected/.test(await panel.$eval('#counts', (e) => e.textContent)), await panel.$eval('#counts', (e) => e.textContent));

  // Second Alt+click removes; a quick double Alt+click adds it once.
  await altClick('#layer1');
  await sleep(1000);
  t = await tiles();
  check('Alt+click on a collected video again removes it', t.length === 3 && !t.some((x) => x.key.includes('sig=')), short(t));
  await altClick('#layer1', true);
  await sleep(1500);
  t = await settled(4);
  check('a double Alt+click on a video adds it once', t.length === 4 && t[3].key.includes('sig='), short(t));
  check('a double Alt+click never reaches the page', (await pageCounts()) === 'clicks 0 · likes 0', await pageCounts());
  await sleep(700);
  check('badges 1, 2, 3, 4', (await overlay()).badges.join(',') === '1,2,3,4', (await overlay()).badges.join(','));

  // A video only its player may fetch: the page is asked for it too, as the last try, and then the tile fails.
  fetchLog.length = 0;
  await altClick('#v4');
  t = await settled(5);
  check('a video the extension cannot fetch shows an error with the HTTP status', t[4]?.status === 'error' && /HTTP 403/.test(t[4].info), short(t));
  const inPage = fetchLog.filter((r) => r.path === '/v/player-only.mp4' && r.referer.startsWith(SITE));
  check('… after asking the page for it once', inPage.length === 1, `${inPage.length} in-page request(s)`);
  await altClick('#v4');
  t = await settled(4);
  check('Alt+click removes the failed video', t.length === 4, short(t));
  // A playlist and a web page are not video files: an error that says so, not "Not an image".
  await altClick('#v7');
  await altClick('#v8');
  await altClick('#v9');
  t = await settled(7);
  check('a video playing an HLS playlist shows an error saying it is streamed',
    t[4]?.key === `pick:${MED}/hls/master.m3u8` && t[4].status === 'error' && /stream/i.test(t[4].info), short(t));
  check('a video whose link gives a web page shows an error saying it is not a video file',
    t[5]?.key === `pick:${MED}/v/hotlink.mp4` && t[5].status === 'error' && /not a video file/i.test(t[5].info) && !/image/i.test(t[5].info), short(t));
  check('a video playing a DASH manifest shows the same streamed error',
    t[6]?.key === `pick:${MED}/dash/manifest.mpd` && t[6].status === 'error' && /stream/i.test(t[6].info), short(t));
  await altClick('#v7');
  await altClick('#v8');
  await altClick('#v9');
  t = await settled(4);
  const frame = await panel.$eval('#grid .tile video', (v) => ({ src: v.getAttribute('src'), readyState: v.readyState, width: v.videoWidth }));
  check('a tile plays its video through the extension, not from the link itself',
    frame.src.startsWith('/video-preview?') && frame.readyState >= 2 && frame.width === 320, JSON.stringify(frame));
  await altClick('#v12');
  t = await settled(5);
  const still = await panel.$eval('#grid .tile:last-child img', (i) => i.getAttribute('src') || '');
  check('a preview that is redirected is not followed, and the tile shows what the page showed',
    turnsAsked >= 2 && trapped === 0 && t[4]?.status === 'ready' && /320 × 240/.test(t[4].info) && still.startsWith('data:image/jpeg'),
    `asked ${turnsAsked}, followed ${trapped}, ${t[4]?.info}`);
  await altClick('#v12');
  t = await settled(4);
  await site.evaluate(() => {
    for (const id of ['photo', 'v4']) {
      const el = document.getElementById(id);
      const box = el.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, altKey: true, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
      el.dispatchEvent(new MouseEvent('click', at));
    }
  });
  await sleep(1000);
  t = await tiles();
  check('clicks the page makes itself neither collect nor remove anything', t.length === 4 && t.some((x) => x.key.includes('house.jpg')), short(t));
  check('video files are never loaded as images to measure them', imageLoads.length === 0, imageLoads.join(','));
  await panel.screenshot({ path: path.join(SHOTS, 'collect-video-1.png'), fullPage: true });

  // ---------------------------------------------------------------- saving
  await panel.click('#download');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 60000 });
  const summary = await panel.$eval('#summary-dialog', (d) => d.innerText);
  await panel.click('#summary-dialog button[value=close]');
  const files = await panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('CollectedVideos');
    const out = {};
    for await (const [n, h] of dir.entries()) {
      const buf = await (await h.getFile()).arrayBuffer();
      out[n] = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return out;
  });
  check('summary: 4 files saved', /Saved 4 files/.test(summary), summary.replace(/\n+/g, ' | '));
  check('videos and the image saved byte for byte, in collect order',
    files['Post_01.webm'] === sha(webm) && files['Post_02.jpg'] === sha(image) && files['Post_03.mp4'] === sha(mp4) && files['Post_04.mp4'] === sha(mp4), Object.keys(files).sort().join(','));

  // ---------------------------------------------------------------- closing the panel while it saves
  // A new prefix, so the large video gets a name of its own (the panel reads its settings when it starts).
  await panel.evaluate(() => chrome.storage.local.set({ settings: { prefix: 'Reel', separator: '_', start: 1, digits: 2 } }));
  await panel.reload();
  await panel.waitForSelector('#download');
  await sleep(1000); // the collector of the panel before the reload leaves the page, the new one arrives
  await site.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 });
  await altClick('#v11');
  t = await settled(1);
  check('a large video on a slow line is collected', t[0]?.key === `pick:${MED}/v/slow.mp4` && t[0].status === 'ready', short(t));
  await panel.click('#download');
  await panel.waitForFunction(() => /Saving 1 of 1/.test(document.getElementById('progress-text').textContent), { timeout: 20000 });
  const sentBefore = slow.sent;
  for (let i = 0; i < 100 && slow.sent < sentBefore + 4 * SLOW_CHUNK; i++) await sleep(100);
  await panel.close();
  await sleep(1500);
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 1000 }), panelUrl);
  const reopened = await (await browser.waitForTarget((x) => x.url() === panelUrl)).page();
  await reopened.waitForSelector('#download');
  await sleep(1500);
  const left = await reopened.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('CollectedVideos');
    const out = {};
    for await (const [n, h] of dir.entries()) out[n] = (await h.getFile()).size;
    return out;
  });
  check('closing the panel while it saves leaves no empty file behind',
    !('Reel_01.mp4' in left) && Object.values(left).every((size) => size > 0), JSON.stringify(left));
  check('… and every file saved before is still there',
    ['Post_01.webm', 'Post_02.jpg', 'Post_03.mp4', 'Post_04.mp4'].every((n) => left[n] > 0), JSON.stringify(left));
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
