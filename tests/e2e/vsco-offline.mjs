// Offline end-to-end test of VSCO gallery mode. A local fake of vsco.co and
// im.vsco.co is served over HTTPS (throwaway certificate) and Chrome is
// pointed at it with --host-resolver-rules, so nothing reaches VSCO.
// Setup: npm install && python3 make_fixtures.py (also needs openssl)   Run: node vsco-offline.mjs
import puppeteer from 'puppeteer-core';
import https from 'node:https';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '../../extension');
const PROFILE = path.join(HERE, 'profile-vsco-offline');
const SHOTS = path.join(HERE, 'shots');
const FIX = path.join(HERE, 'fixtures');
const CHROME = process.env.CHROME_PATH || await firstExisting([
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
  '/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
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

// ------------------------------------------------------------ fake VSCO
const house = {};
for (let i = 1; i <= 10; i++) house[i] = await fs.readFile(path.join(FIX, `house${i}.jpg`));
const thumb = await fs.readFile(path.join(FIX, 'garden.webp'));
const hashes = Object.fromEntries(Object.entries(house).map(([k, v]) => [k, sha(v)]));

// Media ids m01..m10 map to house1..10.jpg. Several share a file name, as on VSCO.
const img = (n, name = 'vsco_110625.jpg') => {
  const id = `m${String(n).padStart(2, '0')}`;
  return { id, responsiveUrl: `im.vsco.co/aws-us-west-2/1/777/${id}/${name}`, isVideo: false, width: 1080, height: n % 2 ? 1350 : 1080 };
};
const P1 = [img(1), img(2, 'IMG_2.JPG'), img(3), img(4, 'p4.jpeg')];
const P2 = [img(5), img(6), img(7), img(8)];
const P3 = [img(9), img(4, 'p4.jpeg') /* repeat */, img(10)];
// Streamed saves: a 40 MB original sent slowly, one cut off mid-way, one that is not an image.
const BIG_SIZE = 40 * 1024 * 1024;
const bigOriginal = Buffer.concat([house[2], crypto.randomBytes(BIG_SIZE - house[2].length)]);
const special = (id) => ({ id, responsiveUrl: `im.vsco.co/aws-us-west-2/1/555/${id}/clip.jpg`, isVideo: false, width: 1080, height: 1080 });
// Its link says .jpg, its bytes are WebP.
const WEBP_GALLERY = [special('b04')];
const BIG_GALLERY = [img(1), special('b01'), special('b02'), special('b03')];
function serveSpecial(id, res) {
  if (id === 'b04') {
    res.writeHead(200, { 'content-type': 'image/jpeg' });
    return res.end(thumb);
  }
  if (id === 'b01') {
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': BIG_SIZE });
    let at = 0;
    const next = () => {
      if (at >= BIG_SIZE) return res.end();
      res.write(bigOriginal.subarray(at, at += 1024 * 1024));
      setTimeout(next, 25);
    };
    return next();
  }
  if (id === 'b02') {
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': 3 * 1024 * 1024 });
    res.write(bigOriginal.subarray(0, 1024 * 1024));
    return setTimeout(() => res.destroy(), 200);
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>Sign in</title>');
}
const apiItem = (x) => ({ type: 'image', image: { _id: x.id, responsive_url: x.responsiveUrl, is_video: false, width: x.width, height: x.height } });

function stateScript(username, siteId, items, nextCursor, extra = {}) {
  const images = Object.fromEntries(items.map((x) => [x.id, x]));
  const medias = items.map((x) => ({ type: 'image', image: x.id }));
  medias.splice(1, 0, { type: 'video', video: 'v01' });
  const state = {
    companionApp: { appName: '' },
    entities: { images, videos: { v01: { id: 'v01', isVideo: true } } },
    medias: { byId: {}, bySiteId: { [siteId]: { medias, nextCursor, reqStatus: 2, errorMsg: '' } } },
    sites: { siteByUsername: { [username]: { error: '', site: { id: Number(siteId), name: username } } } },
    ...extra,
  };
  // Like the real page: a JS literal with bare `undefined`, not strict JSON.
  return `window.__PRELOADED_STATE__ = ${JSON.stringify(state).replace('"companionApp":{', '"companionApp":{"x":undefined,')};`;
}

// A page grid like VSCO's: absolutely placed tiles, 3 columns, links in
// column order in the DOM, more tiles appended when scrolled to the bottom.
function galleryHtml({ username, script, batches }) {
  return `<!doctype html><html><head><title>@${username} | fake VSCO</title>
<style>body{margin:0}#g{position:relative;width:900px}a{position:absolute;width:280px;height:280px}img{width:100%;height:100%}</style>
${script ? `<script>${script}</script>` : ''}
</head><body><div id="g"></div><script>
const batches = ${JSON.stringify(batches)};
let shown = 0;
function addBatch() {
  if (shown >= batches.length) return;
  const items = batches[shown++];
  const g = document.getElementById('g');
  const start = g.children.length;
  // Append column by column, as a masonry layout does.
  const cells = items.map((x, i) => ({ x, i: start + i }));
  cells.sort((a, b) => (a.i % 3) - (b.i % 3) || a.i - b.i);
  for (const { x, i } of cells) {
    const a = document.createElement('a');
    a.href = '/${username}/media/' + x.id;
    a.style.left = (i % 3) * 300 + 'px';
    a.style.top = Math.floor(i / 3) * 300 + (i % 3) * 7 + 'px';
    const im = document.createElement('img');
    im.src = 'https://' + x.responsiveUrl + '?w=480';
    a.append(im);
    g.append(a);
  }
  g.style.height = Math.ceil(g.children.length / 3) * 300 + 1200 + 'px';
}
addBatch();
addEventListener('scroll', () => {
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 50) setTimeout(addBatch, 300);
});
</script></body></html>`;
}

const log = { api: [], originals: [], api401: 0 };
function handle(req, res) {
  const host = (req.headers.host || '').split(':')[0];
  const u = new URL(req.url, `https://${host}`);
  const send = (status, type, body, headers = {}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(body); };
  if (host === 'im.vsco.co') {
    const m = u.pathname.match(/\/([mb]\d\d)\/[^/]+$/);
    if (!m) return send(404, 'text/plain', 'no');
    if (u.searchParams.has('w')) return send(200, 'image/webp', thumb, { 'access-control-allow-origin': '*' });
    log.originals.push({ id: m[1], t: Date.now() });
    if (m[1].startsWith('b')) return serveSpecial(m[1], res);
    return send(200, 'image/jpeg', house[Number(m[1].slice(1))]);
  }
  if (host !== 'vsco.co') return send(404, 'text/plain', 'unknown host');
  const cookie = 'vs=anon; Path=/; Secure';
  const hasCookie = /vs=anon/.test(req.headers.cookie || '');
  if (u.pathname === '/api/3.0/medias/profile') {
    if (!hasCookie) { log.api401++; return send(401, 'application/json', '{"error":"unauthorized"}'); }
    log.api.push({ cursor: u.searchParams.get('cursor'), site: u.searchParams.get('site_id'), t: Date.now() });
    const c = u.searchParams.get('cursor');
    if (u.searchParams.get('site_id') === '888') return send(500, 'application/json', '{"error":"boom"}');
    if (c === 'c2') return send(200, 'application/json', JSON.stringify({ media: P2.map(apiItem), next_cursor: 'c3', previous_cursor: '' }));
    if (c === 'c3') return send(200, 'application/json', JSON.stringify({ media: [...P3.map(apiItem), { type: 'video', video: { _id: 'v02', is_video: true } }], next_cursor: '', previous_cursor: 'c2' }));
    return send(400, 'application/json', '{}');
  }
  let m;
  if ((m = u.pathname.match(/^\/([^/]+)\/gallery\/?$/))) {
    const user = m[1];
    if (user === 'fakeuser') {
      return send(200, 'text/html', galleryHtml({ username: user, script: stateScript(user, '777', P1, 'c2'), batches: [P1, P2, P3] }), { 'set-cookie': cookie });
    }
    if (user === 'changed') {
      return send(200, 'text/html', galleryHtml({ username: user, script: 'window.__SOMETHING_ELSE__ = {};', batches: [P1, P2] }), { 'set-cookie': cookie });
    }
    if (user === 'broken') {
      return send(200, 'text/html', galleryHtml({ username: user, script: stateScript(user, '888', P1, 'c2'), batches: [P1, P2] }), { 'set-cookie': cookie });
    }
    if (user === 'bigone') {
      return send(200, 'text/html', galleryHtml({ username: user, script: stateScript(user, '555', BIG_GALLERY, ''), batches: [BIG_GALLERY] }), { 'set-cookie': cookie });
    }
    if (user === 'webpone') {
      return send(200, 'text/html', galleryHtml({ username: user, script: stateScript(user, '554', WEBP_GALLERY, ''), batches: [WEBP_GALLERY] }), { 'set-cookie': cookie });
    }
    if (user === 'emptyone') {
      return send(200, 'text/html', galleryHtml({ username: user, script: stateScript(user, '999', [], ''), batches: [] }), { 'set-cookie': cookie });
    }
    // Unknown account: VSCO answers 404 with an error in the state.
    const script = `window.__PRELOADED_STATE__ = ${JSON.stringify({ medias: { bySiteId: {} }, entities: { images: {} }, sites: { siteByUsername: { [user]: { error: 'Site not found', site: null } } } })};`;
    return send(404, 'text/html', galleryHtml({ username: user, script, batches: [] }));
  }
  if (u.pathname.startsWith('/other')) return send(200, 'text/html', '<title>other</title>not a gallery');
  send(404, 'text/plain', 'not found');
}

// Throwaway self-signed certificate for vsco.co and im.vsco.co.
const certDir = await fs.mkdtemp(path.join(HERE, 'profile-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=vsco.co',
  '-addext', 'subjectAltName=DNS:vsco.co,DNS:im.vsco.co',
  '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')], { stdio: 'ignore' });
const server = https.createServer({
  key: await fs.readFile(path.join(certDir, 'key.pem')),
  cert: await fs.readFile(path.join(certDir, 'cert.pem')),
}, handle);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;

// ------------------------------------------------------------ browser
await fs.rm(PROFILE, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, pipe: true, enableExtensions: [EXT], userDataDir: PROFILE, defaultViewport: null,
  args: ['--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
    `--host-resolver-rules=MAP vsco.co 127.0.0.1:${PORT}, MAP im.vsco.co 127.0.0.1:${PORT}, EXCLUDE localhost`],
});
console.log(`Testing ${await browser.version()} (${CHROME})`);

try {
  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
  const sw = await swTarget.worker();
  const extId = new URL(swTarget.url()).host;
  const windowId = await sw.evaluate(async () => {
    const w = await chrome.windows.create({ url: 'https://vsco.co/fakeuser/gallery', width: 1200, height: 900 });
    await chrome.tabs.create({ windowId: w.id, url: 'https://vsco.co/other', active: false });
    return w.id;
  });
  const vscoPage = await (await browser.waitForTarget((t) => t.url().includes('vsco.co/fakeuser'))).page();
  await vscoPage.waitForSelector('#g a');

  const panelUrl = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 1000 }), panelUrl);
  const panel = await (await browser.waitForTarget((t) => t.url() === panelUrl)).page();
  await panel.setViewport({ width: 400, height: 1100 });
  panel.on('console', (m) => m.type() === 'error' && console.log('  [panel console]', m.text()));
  await panel.evaluate(async () => {
    await chrome.storage.local.set({ settings: { prefix: 'House', separator: '_', start: 1, digits: 2 } });
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('VSCO', { create: true });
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
  await panel.waitForSelector('#vsco:not([hidden])', { timeout: 10000 });

  const tiles = () => panel.$$eval('#grid .tile', (els) => els.map((e) => ({
    key: e.dataset.key, fname: e.querySelector('.fname').textContent, info: e.querySelector('.info').textContent,
    src: e.querySelector('img').getAttribute('src') || '', ready: e.classList.contains('ready'),
  })));
  const text = (sel) => panel.$eval(sel, (e) => (e.hidden ? '' : e.textContent));
  const visible = (sel) => panel.$eval(sel, (e) => !e.hidden && getComputedStyle(e).display !== 'none');
  async function collect() {
    await panel.click('#vsco-collect');
    await panel.waitForFunction(() => !document.querySelector('#vsco-cancel').hidden, { timeout: 5000 }).catch(() => {});
    await panel.waitForFunction(() => document.querySelector('#vsco-cancel').hidden, { timeout: 120000, polling: 200 });
    return { status: await text('#vsco-status'), note: await text('#vsco-note'), tiles: await tiles() };
  }
  async function download() {
    await panel.click('#download');
    await panel.waitForSelector('#summary-dialog[open]', { timeout: 60000 });
    const summary = await panel.$eval('#summary-dialog', (d) => d.innerText);
    await panel.click('#summary-dialog button[value=close]');
    return summary;
  }
  const readFolder = () => panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('VSCO');
    const out = {};
    for await (const [n, h] of dir.entries()) {
      const buf = await (await h.getFile()).arrayBuffer();
      out[n] = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return out;
  });
  const ids = (t) => t.map((x) => x.key.replace('vsco:', '')).join(',');

  // ---------------------------------------------------------------- gallery with 3 pages
  const sourceIcon = () => panel.$eval('.source-icon', (e) => getComputedStyle(e).webkitMaskImage);
  const tabsIcon = await sourceIcon();
  check('VSCO section offered for the gallery tab', (await text('#vsco-title')).includes('@fakeuser'));
  check('tabs mode still shows the tab itself before collecting', (await tiles()).length === 1);
  let r = await collect();
  check('the source icon changes from tabs to the gallery', (await sourceIcon()).startsWith('url(') && (await sourceIcon()) !== tabsIcon);
  check('all pages collected, repeat removed: 10 photos in gallery order', ids(r.tiles) === 'm01,m02,m03,m04,m05,m06,m07,m08,m09,m10', ids(r.tiles));
  check('status shows count and skipped videos', /Collected 10 photos\. 2 videos skipped\./.test(r.status), r.status);
  check('counts line shows the account and skipped videos', /@fakeuser · 10 photos · 2 videos skipped/.test(await text('#counts')), await text('#counts'));
  check('API pages fetched with the tab\'s cookies (no 401)', log.api.length === 2 && log.api401 === 0, JSON.stringify(log.api.map((a) => a.cursor)));
  check('pause between API pages', log.api.length === 2 && log.api[1].t - log.api[0].t >= 350, `${log.api[1]?.t - log.api[0]?.t} ms`);
  check('names default to <username>_NN', r.tiles[0].fname === 'fakeuser_01.jpg' && r.tiles[9].fname === 'fakeuser_10.jpg');
  check('extension kept from the URL (.JPG, .jpeg -> jpg)', r.tiles[1].fname === 'fakeuser_02.jpg' && r.tiles[3].fname === 'fakeuser_04.jpg');
  check('prefix field shows the username', (await panel.$eval('#prefix', (e) => e.value)) === 'fakeuser');
  check('tiles use thumbnails and show the original size', r.tiles.every((t) => t.src.endsWith('?w=480')) && r.tiles[0].info === '1080 × 1350 · JPG', r.tiles[0].info);
  check('"use all tabs" toggle hidden in VSCO mode', !(await visible('#source')));
  check('nothing fetched at full size before saving', log.originals.length === 0);
  await panel.screenshot({ path: path.join(SHOTS, 'vsco-offline-1.png'), fullPage: true });

  // Untick #2, drag-free reorder via keyboard: move tile 1 right.
  await panel.click('#grid .tile:nth-child(2) .check input');
  await panel.focus('#grid .tile:nth-child(1)');
  await panel.keyboard.down('Alt');
  await panel.keyboard.press('ArrowRight');
  await panel.keyboard.up('Alt');
  r.tiles = await tiles();
  check('untick and reorder work on VSCO tiles', ids(r.tiles).startsWith('m02,m01') && r.tiles[0].fname === 'Skipped' && r.tiles[1].fname === 'fakeuser_01.jpg', r.tiles.slice(0, 3).map((t) => t.fname).join(','));

  let summary = await download();
  let files = await readFolder();
  check('9 files saved', Object.keys(files).length === 9 && /Saved 9 images/.test(summary), Object.keys(files).sort().join(','));
  check('saved bytes are the originals, not thumbnails',
    files['fakeuser_01.jpg'] === hashes[1] && files['fakeuser_02.jpg'] === hashes[3] && files['fakeuser_09.jpg'] === hashes[10]);
  check('summary mentions skipped videos', /2 videos were skipped/.test(summary), summary.replace(/\n+/g, ' | '));
  const gaps = log.originals.slice(1).map((o, i) => o.t - log.originals[i].t);
  check('pause between original downloads', gaps.length === 8 && gaps.every((g) => g >= 200), gaps.join(','));

  // Prefix typed in VSCO mode is used, but not saved as the user's prefix.
  await panel.click('#prefix', { count: 3 });
  await panel.type('#prefix', 'Trip');
  // The panel updates names once per frame.
  await panel.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
  check('prefix can be changed the normal way', (await tiles())[1].fname === 'Trip_01.jpg');
  await sleep(200);
  check('VSCO prefix not stored as the saved prefix', (await panel.evaluate(async () => (await chrome.storage.local.get('settings')).settings.prefix)) === 'House');

  // Selecting several tabs leaves VSCO mode.
  await sw.evaluate((w) => chrome.tabs.highlight({ windowId: w, tabs: [0, 1] }), windowId);
  await sleep(600);
  let t = await tiles();
  check('selecting several tabs returns to tabs mode', t.length === 2 && t.every((x) => x.key.startsWith('tab:')) && !(await visible('#vsco')));
  check('saved prefix restored after leaving VSCO mode', (await panel.$eval('#prefix', (e) => e.value)) === 'House');
  await sw.evaluate((w) => chrome.tabs.highlight({ windowId: w, tabs: [1] }), windowId);
  await sleep(600);
  check('a non-gallery tab does not offer VSCO mode', !(await visible('#vsco')));
  await sw.evaluate((w) => chrome.tabs.highlight({ windowId: w, tabs: [0] }), windowId);
  await sleep(600);

  // ---------------------------------------------------------------- page structure changed
  await vscoPage.goto('https://vsco.co/changed/gallery');
  await vscoPage.waitForSelector('#g a');
  await sleep(600);
  r = await collect();
  check('structure change is reported', /page structure has changed/.test(r.note), r.note);
  check('fallback scrolls and collects all 8 photos row by row', ids(r.tiles) === 'm01,m02,m03,m04,m05,m06,m07,m08', ids(r.tiles));
  check('fallback derives originals from thumbnails', r.tiles.every((t) => t.src.endsWith('?w=480')));
  summary = await download();
  files = await readFolder();
  check('fallback downloads are originals', files['changed_08.jpg'] === hashes[8], summary.split('\n')[0]);

  // ---------------------------------------------------------------- API stops mid-way
  log.api.length = 0;
  await vscoPage.goto('https://vsco.co/broken/gallery');
  await vscoPage.waitForSelector('#g a');
  await sleep(600);
  r = await collect();
  check('API error falls back to the page and says so', /stopped sending the photo list \(HTTP 500\)/.test(r.note), r.note);
  check('API error: first page plus the page fallback, no duplicates', ids(r.tiles) === 'm01,m02,m03,m04,m05,m06,m07,m08', ids(r.tiles));

  // ---------------------------------------------------------------- streamed saves
  await vscoPage.goto('https://vsco.co/bigone/gallery');
  await vscoPage.waitForSelector('#g a');
  await sleep(600);
  r = await collect();
  check('streamed-save gallery collected', ids(r.tiles) === 'm01,b01,b02,b03', ids(r.tiles));
  const progressSeen = new Set();
  let watching = true;
  const watcher = (async () => {
    while (watching) {
      progressSeen.add(await panel.$eval('#progress-text', (e) => e.textContent).catch(() => ''));
      await sleep(40);
    }
  })();
  summary = await download();
  watching = false;
  await watcher;
  files = await readFolder();
  const bigLines = [...progressSeen].filter((t) => /bigone_02\.jpg \(\d+\.\d of 40\.0 MB\)/.test(t));
  check('large file: progress shows MB of the total, several steps', new Set(bigLines).size >= 3, [...progressSeen].slice(0, 6).join(' | '));
  check('large file: progress says to keep the panel open', bigLines.some((t) => /Keep this panel open/.test(t)));
  check('large file saved byte for byte', files['bigone_02.jpg'] === sha(bigOriginal));
  check('small original still saved', files['bigone_01.jpg'] === hashes[1]);
  check('summary: 2 saved, 2 failed', /Saved 2 · Failed 2/.test(summary), summary.replace(/\n+/g, ' | '));
  check('a save with failures gets no success mark', await panel.$eval('#summary-title', (e) => getComputedStyle(e, '::before').content === 'none'));
  check('a download cut off mid-way fails and leaves no file', !('bigone_03.jpg' in files) && /bigone_03\.jpg/.test(summary));
  check('a non-image original fails before a file is made', !('bigone_04.jpg' in files) && /not an image/.test(summary));

  // ---------------------------------------------------------------- a link that names the wrong type
  await vscoPage.goto('https://vsco.co/webpone/gallery');
  await vscoPage.waitForSelector('#g a');
  await sleep(600);
  await collect();
  await download();
  files = await readFolder();
  check('a WebP behind a .jpg link is saved as .webp', files['webpone_01.webp'] === sha(thumb) && !('webpone_01.jpg' in files),
    Object.keys(files).filter((n) => n.startsWith('webpone')).join(','));
  await panel.click('#download');
  const asked = await panel.waitForSelector('#conflict-dialog[open]', { timeout: 5000 }).then(() => true, () => false);
  check('saving it again asks before replacing the .webp', asked && (await text('#conflict-list')).includes('webpone_01.webp'));
  await panel.click(asked ? '#conflict-dialog button[value=cancel]' : '#summary-dialog button[value=close]');

  // ---------------------------------------------------------------- unknown and empty accounts
  await vscoPage.goto('https://vsco.co/nobody123/gallery');
  await sleep(600);
  r = await collect();
  check('unknown account: clear error, no tiles', r.tiles.length === 0 && /not found/.test(r.status), r.status);
  check('download disabled with no photos', await panel.$eval('#download', (b) => b.disabled));
  await vscoPage.goto('https://vsco.co/emptyone/gallery');
  await sleep(600);
  r = await collect();
  check('empty gallery says so', r.tiles.length === 0 && /has no photos/.test(r.status), r.status);
  check('another gallery in the same tab starts fresh (title and prefix)',
    (await text('#vsco-title')).includes('@emptyone') && (await panel.$eval('#prefix', (e) => e.value)) === 'emptyone');
  await panel.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await panel.screenshot({ path: path.join(SHOTS, 'vsco-offline-2-dark.png'), fullPage: true });
} finally {
  await browser.close();
  server.close();
  await fs.rm(certDir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
