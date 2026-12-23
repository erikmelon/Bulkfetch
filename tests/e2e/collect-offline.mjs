// End-to-end test of collect mode (Alt+click images on a page). A local
// server serves test pages on localhost and their images on 127.0.0.1, so
// the images are cross-site as on Instagram, Facebook and VSCO. The test
// images are drawn by Chrome itself, so no fixtures are needed.
// Setup: npm install   Run: node collect-offline.mjs
// Which Chrome: CHROME_PATH, else Google Chrome in its usual place.
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '../../extension');
const PROFILE = path.join(HERE, 'profile-collect');
const SHOTS = path.join(HERE, 'shots');
const CHROME = process.env.CHROME_PATH || await firstExisting([
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
  '/usr/bin/google-chrome',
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
/** name -> {type, bytes}; filled once Chrome has drawn the images. */
const images = {};
const log = { images: [] };
let heldImages = null; // while set, image requests wait for this promise
let IMG; // image origin (127.0.0.1), set when listening

// Like Instagram: the photo sits under an invisible layer that takes the
// clicks, offers several sizes in srcset (no spaces after commas), and a
// double-click "likes" it. Also a CSS background photo, and a photo in a link.
const page = () => `<!doctype html><html><head><title>Test post</title><style>
  body { margin: 0; font: 14px sans-serif; }
  .post { position: relative; width: 400px; height: 500px; margin: 20px; }
  .post img { width: 100%; height: 100%; display: block; }
  .layer { position: absolute; inset: 0; }
  .bg { width: 300px; height: 225px; margin: 20px; background: url(${IMG}/img/bg.png) center/cover; }
  a.photo img { width: 200px; display: block; margin: 20px; }
</style></head><body>
<div class="post" id="post">
  <img id="photo" src="${IMG}/img/small.jpg"
       srcset="${IMG}/img/small.jpg?a=1,2 540w,${IMG}/img/big.jpg?oh=x&oe=y 1080w" sizes="400px">
  <div class="layer" id="layer"></div>
</div>
<div class="bg" id="bg"></div>
<a class="photo" id="link" href="/elsewhere"><img src="${IMG}/img/other.jpg"></a>
<p id="counts">clicks 0 · likes 0</p>
<script>
  let clicks = 0, likes = 0;
  const show = () => { document.getElementById('counts').textContent = 'clicks ' + clicks + ' · likes ' + likes; };
  addEventListener('click', () => { clicks++; show(); });
  document.getElementById('layer').addEventListener('dblclick', () => { likes++; show(); });
</script></body></html>`;

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const send = (status, type, body) => { res.writeHead(status, { 'content-type': type === 'text/html' ? 'text/html; charset=utf-8' : type }); res.end(body); };
  const m = u.pathname.match(/^\/img\/(\w+)\.\w+$/);
  if (m && images[m[1]]) {
    log.images.push(m[1]);
    await heldImages;
    return send(200, images[m[1]].type, images[m[1]].bytes);
  }
  if (u.pathname === '/page' || u.pathname === '/page2') return send(200, 'text/html', page());
  if (u.pathname === '/elsewhere') return send(200, 'text/html', '<title>elsewhere</title>followed the link');
  send(404, 'text/plain', 'not found');
}
const server = http.createServer(handle);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
IMG = `http://127.0.0.1:${PORT}`;
const SITE = `http://localhost:${PORT}`;

// ------------------------------------------------------------ browser
await fs.rm(PROFILE, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, pipe: true, enableExtensions: [EXT], userDataDir: PROFILE, defaultViewport: null,
  args: ['--no-first-run', '--no-default-browser-check'],
});
console.log(`Testing ${await browser.version()} (${CHROME})`);

try {
  // Chrome draws the test images: a big and a small version of the same photo, and two others.
  const painter = await browser.newPage();
  const draw = (w, h, color, type) => painter.evaluate(async (w, h, color, type) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d');
    g.fillStyle = color;
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff';
    g.fillRect(w / 4, h / 4, w / 2, h / 2);
    const blob = await c.convertToBlob({ type, quality: 0.9 });
    return [...new Uint8Array(await blob.arrayBuffer())];
  }, w, h, color, type);
  for (const [name, w, h, color, type] of [
    ['big', 1080, 1350, '#c0392b', 'image/jpeg'],
    ['small', 540, 675, '#c0392b', 'image/jpeg'],
    ['bg', 800, 600, '#27ae60', 'image/png'],
    ['other', 600, 600, '#2980b9', 'image/jpeg'],
  ]) images[name] = { type, bytes: Buffer.from(await draw(w, h, color, type)) };
  await painter.close();
  const hashes = Object.fromEntries(Object.entries(images).map(([k, v]) => [k, sha(v.bytes)]));

  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
  const sw = await swTarget.worker();
  const extId = new URL(swTarget.url()).host;
  const windowId = await sw.evaluate(async (site) => {
    const w = await chrome.windows.create({ url: `${site}/page`, width: 1000, height: 900 });
    await chrome.tabs.create({ windowId: w.id, url: `${site}/page2`, active: false });
    return w.id;
  }, SITE);
  const site = await (await browser.waitForTarget((t) => t.url() === `${SITE}/page`)).page();
  await site.waitForSelector('#photo');
  await site.setViewport({ width: 1000, height: 1300 }); // all three photos in view, so all badges show
  await site.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));

  const panelUrl = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 1000 }), panelUrl);
  const panel = await (await browser.waitForTarget((t) => t.url() === panelUrl)).page();
  await panel.setViewport({ width: 400, height: 1100 });
  panel.on('console', (m) => m.type() === 'error' && console.log('  [panel console]', m.text()));
  panel.on('pageerror', (e) => console.log('  [panel error]', e.message));
  site.on('console', (m) => ['error', 'warn'].includes(m.type()) && console.log('  [page console]', m.text()));
  site.on('pageerror', (e) => console.log('  [page error]', e.message));
  await panel.evaluate(async () => {
    await chrome.storage.local.set({ settings: { prefix: 'Post', separator: '_', start: 1, digits: 2 } });
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Collected', { create: true });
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

  // The collector adds one fixed layer to the page (its badges live in a closed shadow root).
  const collectorOn = (p = site) => p.evaluate(() => [...document.documentElement.children]
    .some((e) => e.tagName === 'DIV' && e.style.zIndex === '2147483647'));
  await site.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 }).catch(() => {});
  check('panel puts the collector in the active tab', await collectorOn());

  const tiles = () => panel.$$eval('#grid .tile', (els) => els.map((e) => ({
    key: e.dataset.key, fname: e.querySelector('.fname').textContent, info: e.querySelector('.info').textContent,
    ready: e.classList.contains('ready'),
  })));
  const pageCounts = () => site.$eval('#counts', (e) => e.textContent);
  const centre = (sel, p = site) => p.$eval(sel, (e) => {
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  async function altClick(sel, clickCount = 1, p = site) {
    const { x, y } = await centre(sel, p);
    await p.keyboard.down('Alt');
    if (clickCount === 2) {
      await p.mouse.click(x, y);
      await p.mouse.click(x, y, { clickCount: 2 });
    } else {
      await p.mouse.click(x, y);
    }
    await p.keyboard.up('Alt');
  }
  /** The panel updates names and counts once per frame, so wait for one before reading them. */
  const nextFrame = () => panel.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
  const waitTiles = (n, ready = true) => panel.waitForFunction((n, ready) => {
    const t = document.querySelectorAll('#grid .tile');
    return t.length === n && (!ready || [...t].every((e) => e.classList.contains('ready')));
  }, { timeout: 20000, polling: 100 }, n, ready).catch(() => {}).then(nextFrame);
  // Badge and note texts in the closed shadow root, read through the DevTools protocol.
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
  const badges = async () => (await overlay()).badges;
  // The background colour drawn just inside the ring of the badge on an element, as "r,g,b".
  async function badgeColour(sel) {
    const { x, y } = await site.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + 8, y: r.top + 8 }; });
    const png = await site.screenshot({ encoding: 'base64', clip: { x, y, width: 24, height: 24 } });
    return panel.evaluate(async (png) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      g.drawImage(bitmap, 0, 0);
      const scale = bitmap.width / 24;
      return [...g.getImageData(Math.round(4 * scale), Math.round(12 * scale), 1, 1).data].slice(0, 3).join(',');
    }, png);
  }

  // ---------------------------------------------------------------- collecting
  check('tabs mode shows the hint about Alt+click', /Alt\+click images on any page/.test(await panel.$eval('#empty', (e) => e.innerText)) || (await tiles()).length > 0);
  const sourceIcon = () => panel.$eval('.source-icon', (e) => getComputedStyle(e).webkitMaskImage);
  const tabsIcon = await sourceIcon();
  await altClick('#layer');
  await waitTiles(1);
  let t = await tiles();
  check('the source icon changes from tabs to the collection', tabsIcon.startsWith('url(') && (await sourceIcon()).startsWith('url(') && (await sourceIcon()) !== tabsIcon);
  check('Alt+click under an invisible layer collects the photo', t.length === 1 && t[0].key.startsWith('pick:'), JSON.stringify(t));
  check('the largest srcset size is chosen and its URL kept exactly', t[0]?.key === `pick:${IMG}/img/big.jpg?oh=x&oe=y` && t[0]?.info === '1080 × 1350 · JPG', `${t[0]?.key} ${t[0]?.info}`);
  check('the page never saw the Alt+click', (await pageCounts()) === 'clicks 0 · likes 0', await pageCounts());
  check('panel shows the collected section and count', await panel.$eval('#picks', (e) => !e.hidden) && /1 collected/.test(await panel.$eval('#counts', (e) => e.textContent)));
  await sleep(700);
  check('badge with the number appears on the page', (await badges()).join(',') === '1', (await badges()).join(','));

  let releaseImages;
  heldImages = new Promise((r) => { releaseImages = r; });
  await altClick('#bg');
  await sleep(1000); // the flash is gone after 800 ms
  const loading = { badges: (await badges()).join(','), colour: await badgeColour('#bg') };
  heldImages = null;
  releaseImages();
  await waitTiles(2);
  await altClick('#link img');
  await waitTiles(3);
  t = await tiles();
  check('CSS background and linked photos are collected in click order',
    t.map((x) => x.key.replace(`pick:${IMG}/img/`, '')).join(',') === 'big.jpg?oh=x&oe=y,bg.png,other.jpg', t.map((x) => x.key).join(' '));
  check('Alt+click on a link does not follow it', site.url() === `${SITE}/page`, site.url());
  check('names follow the order', t.map((x) => x.fname).join(',') === 'Post_01.jpg,Post_02.png,Post_03.jpg', t.map((x) => x.fname).join(','));
  await sleep(700);
  check('badges 1, 2, 3 on the page', (await badges()).join(',') === '1,2,3', (await badges()).join(','));

  // Second Alt+click removes; a quick double Alt+click adds it once and likes nothing.
  await altClick('#layer');
  await waitTiles(2);
  t = await tiles();
  check('Alt+click again removes the photo', t.length === 2 && !t.some((x) => x.key.includes('big.jpg')), t.map((x) => x.key).join(' '));
  await sleep(700);
  check('badges renumber after removing', (await badges()).join(',') === '1,2', (await badges()).join(','));
  await altClick('#layer', 2);
  await sleep(1500);
  t = await tiles();
  check('a double Alt+click adds the photo once', t.length === 3 && t[2].key.includes('big.jpg'), t.map((x) => x.key).join(' '));
  check('a double Alt+click never "likes" the post', (await pageCounts()) === 'clicks 0 · likes 0', await pageCounts());

  // Untick in the panel: badge shows a dash.
  await panel.click('#grid .tile:nth-child(1) .check input');
  await sleep(700);
  check('unticked photo shows a dash, the others renumber', (await badges()).join(',') === '1,2,–', (await badges()).join(','));
  const unticked = await badgeColour('#bg');
  check('a loading badge is drawn in another colour than an unticked one',
    loading.badges === '1,…' && loading.colour === '36,59,107' && unticked === '17,17,19', `${JSON.stringify(loading)} ${unticked}`);
  await panel.click('#grid .tile:nth-child(1) .check input');

  // Normal clicks still reach the page.
  await site.mouse.click((await centre('#layer')).x, (await centre('#layer')).y);
  check('normal clicks still work on the page', (await pageCounts()) === 'clicks 1 · likes 0', await pageCounts());

  // While its tab is shown: a hidden tab that draws nothing gives no screenshot.
  await site.screenshot({ path: path.join(SHOTS, 'collect-page.png') });

  // Changing the tab selection does not throw the collection away.
  await sw.evaluate((w) => chrome.tabs.highlight({ windowId: w, tabs: [1] }), windowId);
  await sleep(1200);
  t = await tiles();
  check('switching tabs keeps the collection', t.length === 3 && t.every((x) => x.key.startsWith('pick:')));
  const site2 = await (await browser.waitForTarget((x) => x.url() === `${SITE}/page2`)).page();
  await site2.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 }).catch(() => {});
  check('the collector follows to the newly active tab', await collectorOn(site2));

  await panel.screenshot({ path: path.join(SHOTS, 'collect-1.png'), fullPage: true });

  // ---------------------------------------------------------------- saving
  log.images.length = 0;
  await panel.click('#download');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 60000 });
  const summary = await panel.$eval('#summary-dialog', (d) => d.innerText);
  await panel.click('#summary-dialog button[value=close]');
  const files = await panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Collected');
    const out = {};
    for await (const [n, h] of dir.entries()) {
      const buf = await (await h.getFile()).arrayBuffer();
      out[n] = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return out;
  });
  check('3 images saved', /Saved 3 images/.test(summary) && Object.keys(files).length === 3, Object.keys(files).sort().join(','));
  check('saved bytes are the full-size photo, not the shown one',
    files['Post_03.jpg'] === hashes.big && files['Post_01.png'] === hashes.bg && files['Post_02.jpg'] === hashes.other);
  check('images were not downloaded again to save them', log.images.length === 0, log.images.join(','));

  // ---------------------------------------------------------------- removing while the panel is busy
  // Saving again stops at the existing-files question, and the panel stays busy until it is answered.
  await panel.click('#download');
  await panel.waitForSelector('#conflict-dialog[open]', { timeout: 10000 });
  await altClick('#bg');
  await sleep(700);
  t = await tiles();
  const busy = await overlay();
  check('while the panel is busy, Alt+click on a collected photo keeps it', t.length === 3, t.map((x) => x.key).join(' '));
  check('… and its badge stays', busy.badges.join(',') === '1,2,3', busy.badges.join(','));
  check('… and the page says to wait for the download', busy.notes.some((n) => /wait until the download has finished/i.test(n)), JSON.stringify(busy.notes));
  await panel.click('#conflict-dialog button[value=cancel]');
  await sleep(300);
  await altClick('#bg');
  await waitTiles(2);
  t = await tiles();
  check('once the panel is free, one Alt+click removes it', t.length === 2 && !t.some((x) => x.key.includes('bg.png')), t.map((x) => x.key).join(' '));
  await altClick('#bg');
  await waitTiles(3);

  // ---------------------------------------------------------------- after a reload with the panel open
  // The reloaded page's collector never picked anything itself, yet the photo is collected.
  await site2.reload();
  await site2.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 }).catch(() => {});
  await site2.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));
  await altClick('#layer', 1, site2);
  await waitTiles(2);
  t = await tiles();
  check('after a reload, Alt+click on a collected photo removes it', t.length === 2 && !t.some((x) => x.key.includes('big.jpg')), t.map((x) => x.key).join(' '));
  await altClick('#layer', 1, site2);
  await waitTiles(3);
  t = await tiles();
  check('… and the next Alt+click collects it again', t.length === 3 && t[2].key.includes('big.jpg'), t.map((x) => x.key).join(' '));

  // ---------------------------------------------------------------- clearing and closing
  await panel.click('#picks-clear');
  await sleep(800);
  t = await tiles();
  check('Clear goes back to tabs mode', t.every((x) => x.key.startsWith('tab:')) && await panel.$eval('#picks', (e) => e.hidden));
  check('badges disappear after clearing', (await badges()).length === 0, (await badges()).join(','));

  await panel.close();
  await sleep(800);
  check('closing the panel removes the collector from the page', !(await collectorOn()) && !(await collectorOn(site2)));
  await altClick('#layer');
  check('without the panel, Alt+click reaches the page again', (await pageCounts()) === 'clicks 2 · likes 0', await pageCounts());
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
