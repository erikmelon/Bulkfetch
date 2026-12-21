// Offline end-to-end test of collect mode on videos whose files are given only
// to the page itself: the CDN answers 403 unless the request carries both the
// site's cookie and its address as Referer. The extension's own requests can't
// send that Referer, so the panel downloads through the page.
//
// The page lists each video's qualities as bitrateInfo[] (the length only in
// whole seconds, file paths without an extension) and names the post only in
// the id of the element around the player. Players are Media Source (blob:).
// The page is www.tt.localhost and the CDN cdn.tt.localhost: one site, two origins.
// Setup: npm install   Run: node collect-tabfetch-offline.mjs   (Windows: set CHROME_PATH)
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '../../extension');
// Outside the repo: a synced folder (Dropbox) can lock a profile and fail the next run's cleanup.
const PROFILE = path.join(os.tmpdir(), 'tab-image-downloader-profile-collect-tabfetch');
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
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);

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
const media = {}; // name -> bytes
const cdnLog = []; // {file, status, referer, cookie}
let PORT = 0;
const site = () => `http://www.tt.localhost:${PORT}`;
const cdn = () => `http://cdn.tt.localhost:${PORT}`;

// Post ids. JOINED: best quality is a silent file with separate sound. WHOLE:
// best is one file with sound. UNSEEN: the page never loads its data. SLOW: its file never ends.
const JOINED = '7000000000000000011';
const WHOLE = '7000000000000000022';
const UNSEEN = '7000000000000000033';
const SLOW = '7000000000000000044';
const file = (name) => `${cdn()}/video/tos/${name}/?a=1&mime_type=video_mp4&tk=chain`;
const quality = (name, w, h, format = 'mp4') => ({
  Format: format, CodecType: 'h264', Bitrate: w * 1000,
  PlayAddr: { Width: w, Height: h, DataSize: '1000', UrlList: [file(name), `${site()}/aweme/v1/play/?video_id=${name}`] },
});
const POSTS = {
  [JOINED]: () => ({
    bitrateInfo: [quality('sound180', 320, 180), quality('v360', 640, 360, 'dash')],
    bitrateAudioInfo: [{ Bitrate: 64000, Format: 'dash', UrlList: { MainUrl: file('a') } }],
  }),
  [WHOLE]: () => ({ bitrateInfo: [quality('sound180', 320, 180), quality('big', 480, 270)] }),
  [SLOW]: () => ({ bitrateInfo: [quality('slow', 480, 270)] }),
};
const item = (id) => ({ id, author: { id: '6800000000000000001' }, video: { id, duration: 2, playAddr: file('play'), ...POSTS[id]() } });

const page = () => `<!doctype html><html><head><title>For you</title>
<style>body { margin: 0; } .post { width: 320px; height: 180px; margin: 12px; position: relative; }
  video { width: 100%; height: 100%; display: block; background: #222; } .layer { position: absolute; inset: 0; }</style></head><body>
${[JOINED, WHOLE, UNSEEN, SLOW].map((id) => `<div class="post" id="xgwrapper-0-${id}"><video muted playsinline></video><div class="layer"></div></div>`).join('')}
<div class="post" id="plain"><video preload="none" src="${file('sound180')}"></video><div class="layer"></div></div>
<div class="post" id="nocors"><video preload="none" src="${file('nocors')}"></video><div class="layer"></div></div>
<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.updated-items': [item(JOINED)] } })}</script>
<script>
  const types = ['video/mp4;codecs=avc1.42E01E', 'audio/mp4;codecs=mp4a.40.2'];
  const get = async (n) => (await fetch('${cdn()}/video/tos/' + n + '/?play=1', { credentials: 'include' })).arrayBuffer();
  (async () => {
    const parts = [await get('v180'), await get('a')];
    for (const v of document.querySelectorAll('[id^=xgwrapper] video')) {
      const ms = new MediaSource();
      v.src = URL.createObjectURL(ms);
      await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
      const sbs = types.map((t) => ms.addSourceBuffer(t));
      for (let i = 0; i < 2; i++) {
        sbs[i].appendBuffer(parts[i]);
        await new Promise((r) => sbs[i].addEventListener('updateend', r, { once: true }));
      }
      ms.endOfStream();
    }
  })();
  fetch('/api/recommend/item_list/').then((r) => { r.clone(); return r.json(); });
</script></body></html>`;

const slowOpen = new Set();
function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const send = (status, type, body, headers = {}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(body); };
  if (req.method === 'POST' && u.pathname.startsWith('/upload/')) {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => { media[u.pathname.slice(8)] = Buffer.concat(parts); send(200, 'text/plain', 'ok'); });
    return;
  }
  if (u.pathname === '/recorder' || u.pathname === '/other') return send(200, 'text/html', '<!doctype html><title>other</title>');
  if (u.pathname === '/foryou') {
    return send(200, 'text/html; charset=utf-8', page(), { 'set-cookie': 'chain=1; Path=/; Domain=tt.localhost; HttpOnly' });
  }
  if (u.pathname === '/api/recommend/item_list/') return send(200, 'application/json', JSON.stringify({ itemList: [item(WHOLE), item(SLOW)] }));
  const m = /^\/video\/tos\/(\w+)\/$/.exec(u.pathname);
  if (!m) return send(404, 'text/plain', 'not found');
  const [, name] = m;
  const cookie = /chain=1/.test(req.headers.cookie || '');
  const referer = req.headers.referer || '';
  const ok = cookie && referer.startsWith(site());
  if (!u.searchParams.has('play')) cdnLog.push({ file: name, status: ok ? 200 : 403, referer, cookie, range: req.headers.range || '' });
  const cors = { 'access-control-allow-origin': site(), 'access-control-allow-credentials': 'true', 'access-control-expose-headers': 'Content-Range' };
  if (name === 'nocors') return ok ? send(200, 'video/mp4', media.sound180) : send(403, 'text/html', 'denied');
  if (!ok) return send(403, 'text/html', '<title>denied</title>', cors);
  if (name === 'slow') {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': media.big.length, ...cors });
    res.write(media.big.subarray(0, 300000)); // … and nothing more
    slowOpen.add(res);
    res.on('close', () => slowOpen.delete(res));
    return;
  }
  const body = media[name];
  if (!body) return send(404, 'text/plain', 'not found', cors);
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (!range) return send(200, 'video/mp4', body, { 'content-length': body.length, ...cors });
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
  send(206, 'video/mp4', body.subarray(start, end + 1), { 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${body.length}`, ...cors });
}
const server = http.createServer(handle);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
PORT = server.address().port;

// ------------------------------------------------------------ browser
await fs.rm(PROFILE, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, pipe: true, enableExtensions: [EXT], userDataDir: PROFILE, defaultViewport: null,
  args: ['--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required'],
});
console.log(`Testing ${await browser.version()} (${CHROME})`);

try {
  const rec = await browser.newPage();
  await rec.goto(`${site()}/recorder`);
  await rec.evaluate(async () => {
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
      const g = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d');
      let t = 0;
      setInterval(() => { g.fillStyle = `hsl(${hue + t++ * 2},70%,50%)`; g.fillRect(0, 0, w, h); }, 40);
      return g.canvas.captureStream(25);
    };
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    const dst = ac.createMediaStreamDestination();
    osc.connect(dst);
    osc.start();
    const both = (v) => new MediaStream([...v.getTracks(), ...dst.stream.getTracks()]);
    const [v180, v360, a, sound180, sound270] = await Promise.all([
      record(canvas(320, 180, 0), 'video/mp4;codecs=avc1.42E01E'),
      record(canvas(640, 360, 240), 'video/mp4;codecs=avc1.42E01E'),
      record(dst.stream, 'audio/mp4;codecs=mp4a.40.2'),
      record(both(canvas(320, 180, 60)), 'video/mp4;codecs=avc1.42E01E,mp4a.40.2'),
      record(both(canvas(480, 270, 120)), 'video/mp4;codecs=avc1.42E01E,mp4a.40.2'),
    ]);
    for (const [n, b] of Object.entries({ v180, v360, a, sound180, sound270 })) await fetch(`/upload/${n}`, { method: 'POST', body: b });
  });
  await rec.close();
  // A larger file, so it arrives in many pieces: a "free" box of random bytes at the end.
  const pad = crypto.randomBytes(6 * 1024 * 1024);
  pad.writeUInt32BE(pad.length, 0);
  pad.write('free', 4, 'latin1');
  media.big = Buffer.concat([media.sound270, pad]);

  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
  const sw = await swTarget.worker();
  const extId = new URL(swTarget.url()).host;
  const windowId = await sw.evaluate(async (u) => (await chrome.windows.create({ url: u, width: 900, height: 950 })).id, `${site()}/other`);
  const tab = await (await browser.waitForTarget((t) => t.url() === `${site()}/other`)).page();
  await tab.setViewport({ width: 800, height: 900 });

  const panelUrl = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 1000 }), panelUrl);
  const panel = await (await browser.waitForTarget((t) => t.url() === panelUrl)).page();
  await panel.setViewport({ width: 400, height: 900 });
  panel.on('pageerror', (e) => console.log('  [panel error]', e.message));
  await panel.evaluate(async () => {
    await chrome.storage.local.set({ settings: { prefix: 'Clip', separator: '_', start: 1, digits: 2 } });
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Clips', { create: true });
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

  const collectorOn = (p) => p.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 });
  async function openFeed(p) {
    await p.goto(`${site()}/foryou`);
    await p.waitForFunction(() => [...document.querySelectorAll('[id^=xgwrapper] video')].every((v) => v.readyState >= 2), { timeout: 20000 });
    await collectorOn(p);
    await sleep(500);
  }
  const tiles = () => panel.$$eval('#grid .tile', (els) => els.map((e) => ({
    key: e.dataset.key,
    status: ['loading', 'ready', 'not-image', 'error'].find((c) => e.classList.contains(c)),
    info: e.querySelector('.info').textContent,
    still: (e.querySelector('img').getAttribute('src') || '').slice(0, 22),
    stillWidth: e.querySelector('img').naturalWidth,
  })));
  async function settled(n) {
    let t = [];
    for (let i = 0; i < 150; i++) {
      t = await tiles();
      if (t.length === n && t.every((x) => x.status !== 'loading')) break;
      await sleep(100);
    }
    await sleep(200);
    return tiles();
  }
  async function altClick(p, id) {
    const { x, y } = await p.$eval(`[id$="${id}"]:not([hidden]) .layer`, (e) => {
      e.scrollIntoView({ block: 'center' });
      const r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await p.keyboard.down('Alt');
    await p.mouse.click(x, y);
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
  const readFiles = () => panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Clips');
    const out = {};
    for await (const [name, h] of dir.entries()) {
      const b = new Uint8Array(await (await h.getFile()).arrayBuffer());
      let s = '';
      for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
      out[name] = btoa(s);
    }
    return out;
  }).then((o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Buffer.from(v, 'base64')])));
  async function download({ numbering = false } = {}) {
    await panel.click('#download');
    if (numbering) {
      await panel.waitForSelector('#conflict-dialog[open]', { timeout: 20000 });
      await panel.click('#conflict-continue');
    }
  }
  async function summary(timeout = 60000) {
    await panel.waitForSelector('#summary-dialog[open]', { timeout });
    const text = (await panel.$eval('#summary-dialog', (d) => d.innerText)).replace(/\n+/g, ' | ');
    await panel.click('#summary-dialog button[value=close]');
    return text;
  }

  // ---------------------------------------------------------------- collecting
  await openFeed(tab);
  await altClick(tab, JOINED);
  let t = await settled(1);
  check('a video named only by its player\'s id is found in the inline page data and collected', t[0]?.key === `pick:${file('v360')}` && t[0].status === 'ready', JSON.stringify(t));
  await altClick(tab, WHOLE);
  t = await settled(2);
  check('one whose data the page fetched as JSON is collected at its largest size', t[1]?.key === `pick:${file('big')}` && t[1].status === 'ready', JSON.stringify(t[1]));
  check('the tiles show the size and length, and a still of the clicked video', t.length === 2
    && /^640 × 360 · 0:0\d · .*MP4$/.test(t[0].info) && /^480 × 270 · 0:0\d · 6\.\d MB · MP4$/.test(t[1].info)
    && t.every((x) => x.still === 'data:image/jpeg;base64' && x.stillWidth === 320), JSON.stringify(t));
  const refused = cdnLog.filter((r) => r.status === 403);
  check('the extension\'s own requests are refused, also with the cookie: the test CDN needs the page', refused.some((r) => r.cookie && !r.referer), JSON.stringify(refused.slice(0, 3)));
  await altClick(tab, UNSEEN);
  await sleep(1000);
  t = await tiles();
  const n = await notes(tab);
  check('a video whose data the page never loaded is not taken for another one of the same length', t.length === 2 && n.some((x) => /reload/i.test(x)), `${t.length} tiles, ${JSON.stringify(n)}`);
  await panel.screenshot({ path: path.join(SHOTS, 'collect-tabfetch-1.png'), fullPage: true });

  // ---------------------------------------------------------------- saving, after the tab moved on to another page of the site
  await tab.goto(`${site()}/other`);
  await download();
  let text = await summary();
  check('summary: 2 videos saved', /Saved 2 videos/.test(text), text);
  let files = await readFiles();
  const joined = mp4Tracks(files['Clip_01.mp4'] || Buffer.alloc(0));
  check('the separate video and sound were joined into one MP4', joined.size === '640x360' && joined.handlers.includes('vide') && joined.handlers.includes('soun'), JSON.stringify(joined));
  check('the single file arrived byte for byte', files['Clip_02.mp4'] && sha(files['Clip_02.mp4']) === sha(media.big), `${files['Clip_02.mp4']?.length} of ${media.big.length} bytes`);

  // ---------------------------------------------------------------- the page closes: another tab of the site will do
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 500, height: 500, focused: false }), `${site()}/other?second`);
  const second = await (await browser.waitForTarget((x) => x.url().endsWith('/other?second'))).page();
  await tab.goto(`http://127.0.0.1:${PORT}/other`); // another site
  await download({ numbering: true });
  text = await summary();
  check('with its tab on another site, another tab of the video\'s site is used', /Saved 2 videos/.test(text), text);
  await second.close();
  await sleep(500);
  await download({ numbering: true });
  text = await summary();
  check('with no tab of the site left, saving fails and says which site to open', /Saved 0 · Failed 2/.test(text) && (text.match(/www\.tt\.localhost/g) || []).length >= 2, text);
  files = await readFiles();
  check('… and leaves no file behind', Object.keys(files).sort().join() === 'Clip_01.mp4,Clip_02.mp4,Clip_03.mp4,Clip_04.mp4', Object.keys(files).join());

  // ---------------------------------------------------------------- a feed that shows the next post in the same <video>
  await panel.click('#picks-clear');
  await openFeed(tab);
  await altClick(tab, JOINED);
  await settled(1);
  const badges = async () => {
    const cdp = await tab.createCDPSession();
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const out = [];
    (function walk(x) {
      const a = x.attributes || [];
      if (x.nodeName === 'DIV' && /^b( |$)/.test(a[a.indexOf('class') + 1] || '') && a.includes('class') && !a.includes('hidden')) out.push(x.children?.[0]?.nodeValue);
      for (const c of [...(x.children || []), ...(x.shadowRoots || [])]) walk(c);
    })(root);
    await cdp.detach();
    return out;
  };
  await sleep(700);
  const before = await badges();
  await tab.evaluate((from, to) => {
    document.getElementById(`xgwrapper-0-${to}`).hidden = true;
    document.getElementById(`xgwrapper-0-${to}`).id = 'gone';
    document.getElementById(`xgwrapper-0-${from}`).id = `xgwrapper-0-${to}`;
  }, JOINED, WHOLE);
  await sleep(700);
  const after = await badges();
  check('the badge goes when the same player shows another post', before.join() === '1' && after.length === 0, `${before} → ${after}`);
  await altClick(tab, WHOLE);
  t = await settled(2);
  check('… and Alt+click then adds that post and keeps the first', t.map((x) => x.key).join() === `pick:${file('v360')},pick:${file('big')}`, JSON.stringify(t.map((x) => x.key)));
  await altClick(tab, WHOLE);
  t = await settled(1);
  check('… and a second Alt+click removes only that one', t.length === 1 && t[0].key === `pick:${file('v360')}`, JSON.stringify(t.map((x) => x.key)));

  // ---------------------------------------------------------------- an id around several videos names none of them
  await tab.evaluate((unseen, known) => {
    document.getElementById(`xgwrapper-0-${unseen}`).id = 'bare';
    document.body.id = `feed-${known}`;
  }, UNSEEN, WHOLE);
  await altClick(tab, 'bare');
  await sleep(1000);
  t = await tiles();
  check('a player without an id is not named by the feed around it', t.length === 1 && (await notes(tab)).some((x) => /reload/i.test(x)), JSON.stringify(t.map((x) => x.key)));

  // ---------------------------------------------------------------- plain files only their page may fetch
  await altClick(tab, 'plain');
  t = await settled(2);
  check('a video with nothing loaded yet is collected, its tile without a still', t[1]?.status === 'ready' && t[1].still === '' && /no preview/.test(t[1].info), JSON.stringify(t[1]));
  await altClick(tab, 'nocors');
  t = await settled(3);
  check('a file the page may not read either gives an error that says so', t[2]?.status === 'error' && /403/.test(t[2].info) && /through the page/.test(t[2].info) && !/expired/.test(t[2].info), t[2]?.info);

  // ---------------------------------------------------------------- the page goes away, or the download stalls, half way
  await panel.click('#picks-clear');
  await openFeed(tab);
  await altClick(tab, SLOW);
  t = await settled(1);
  check('a video whose file starts normally is collected', t[0]?.status === 'ready', JSON.stringify(t));
  await sleep(500);
  check('checking a file\'s first bytes stops its download in the page', slowOpen.size === 0, `${slowOpen.size} still open`);
  await download({ numbering: false });
  await panel.waitForFunction(() => document.querySelector('#conflict-dialog[open]') || /0\.\d MB/.test(document.body.innerText), { timeout: 20000 }).catch(() => {});
  if (await panel.$('#conflict-dialog[open]')) await panel.click('#conflict-continue');
  for (let i = 0; i < 100 && !slowOpen.size; i++) await sleep(100);
  await sleep(1000);
  await tab.goto(`${site()}/other`);
  text = await summary(20000).catch(() => '(no summary)');
  check('leaving the page in the middle of a download fails that file at once and says why', /Failed 1/.test(text) && /page/i.test(text) && /closed|left/i.test(text), text);
  await openFeed(tab);
  await download();
  await panel.waitForSelector('#conflict-dialog[open]', { timeout: 20000 });
  await panel.click('#conflict-continue');
  text = await summary(100000).catch(() => '(no summary)');
  check('a download through the page that stalls fails after the stall timeout', /Failed 1/.test(text) && /stalled/i.test(text), text);
  await sleep(500);
  check('… and the page stops downloading it', slowOpen.size === 0, `${slowOpen.size} still open`);
  files = await readFiles();
  check('… and neither leaves a file behind', Object.keys(files).length === 4, Object.keys(files).join());

  // ---------------------------------------------------------------- a tab Chrome froze can't answer; another one of the site can
  await panel.click('#picks-clear');
  await altClick(tab, WHOLE);
  await settled(1);
  await tab.goto(`${site()}/other`);
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 500, height: 500, focused: false }), `${site()}/other?third`);
  await (await browser.waitForTarget((x) => x.url().endsWith('/other?third'))).page();
  const lifecycle = await tab.createCDPSession();
  await lifecycle.send('Page.setWebLifecycleState', { state: 'frozen' });
  await sleep(500);
  await download({ numbering: true });
  text = await summary(20000).catch(() => '(no summary)');
  check('with its tab frozen, another tab of the site is used at once', /Saved 1 video/.test(text), text);
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
