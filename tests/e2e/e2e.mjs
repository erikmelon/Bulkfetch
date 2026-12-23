// End-to-end run of the extension in real Chrome with a throwaway profile.
// Setup: npm install && python3 make_fixtures.py   Run: node e2e.mjs
// The target folder is an origin-private folder seeded into the panel's
// IndexedDB, because the macOS folder dialog cannot be automated.
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = process.argv[2] || path.resolve(HERE, '../../extension');
const PROFILE = path.join(HERE, 'profile');
const SHOTS = path.join(HERE, 'shots');
// Which Chrome to test: CHROME_PATH if set, else the first installed channel.
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
  '/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
];
const CHROME = process.env.CHROME_PATH || await firstExisting(CHROME_CANDIDATES);
if (!CHROME) {
  console.error('No Chrome found. Set CHROME_PATH to the Chrome executable, e.g.\n' +
    '  CHROME_PATH="/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta" node e2e.mjs');
  process.exit(2);
}
async function firstExisting(paths) {
  for (const p of paths) {
    try { await fs.access(p); return p; } catch { /* not installed */ }
  }
  return null;
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

// ------------------------------------------------------------ test server
const FIX = path.join(HERE, 'fixtures');
const files = {};
for (const f of await fs.readdir(FIX)) files[f] = await fs.readFile(path.join(FIX, f));
const hashes = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha(v)]));

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (status, type, body, headers = {}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(body); };
  let m;
  if ((m = u.pathname.match(/^\/v\/t51\.2885-15\/(\d+)_n\.jpg$/))) {
    // Signed like Instagram: any change to oh/oe breaks the link.
    if (u.searchParams.get('oh') !== `00_AYB${m[1]}x` || u.searchParams.get('oe') !== '6AD90C99') return send(403, 'text/plain', 'Bad URL hash');
    return send(200, 'image/jpeg', files[`house${m[1]}.jpg`]);
  }
  if (u.pathname === '/cdn/garden') return send(200, 'image/webp', files['garden.webp']);
  if (u.pathname === '/cdn/mislabeled.jpg') return send(200, 'image/jpeg', files['mislabeled.webp']);
  if (u.pathname === '/page.html') return send(200, 'text/html', '<!doctype html><title>A normal page</title><h1>Hello</h1>');
  if (u.pathname === '/expired.jpg') return send(403, 'text/plain', 'URL signature expired');
  if (u.pathname === '/login') return send(200, 'text/html', '<title>logged in</title>ok', { 'set-cookie': 'auth=1; Path=/' });
  if (u.pathname === '/private') {
    return /auth=1/.test(req.headers.cookie || '') ? send(200, 'image/png', files['private.png']) : send(403, 'text/plain', 'forbidden');
  }
  send(404, 'text/plain', 'not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const ig = (i) => `${BASE}/v/t51.2885-15/${i}_n.jpg?stp=dst-jpg_e35_p1080x1080&_nc_ht=scontent&_nc_cat=1&oh=00_AYB${i}x&oe=6AD90C99`;

// ------------------------------------------------------------ browser
async function launch() {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    pipe: true,
    enableExtensions: [EXT],
    userDataDir: PROFILE,
    args: ['--no-first-run', '--no-default-browser-check'],
    defaultViewport: null,
  });
  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'), { timeout: 15000 });
  const sw = await swTarget.worker();
  const extId = new URL(swTarget.url()).host;
  return { browser, sw, extId };
}

/** The panel updates names and counts once per frame, so wait for one before reading them. */
const nextFrame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));

async function waitTabsLoaded(sw, windowId) {
  for (let i = 0; i < 100; i++) {
    const pending = await sw.evaluate(async (w) => (await chrome.tabs.query({ windowId: w })).filter((t) => t.status !== 'complete').length, windowId);
    if (!pending) return;
    await sleep(100);
  }
  throw new Error('tabs did not finish loading');
}

async function openPanel(browser, sw, extId, windowId) {
  const url = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 1000 }), url);
  const target = await browser.waitForTarget((t) => t.url() === url);
  const page = await target.page();
  await page.setViewport({ width: 400, height: 1100 });
  return page;
}

async function tiles(panel) {
  return panel.$$eval('#grid .tile', (els) => els.map((e) => ({
    status: ['loading', 'ready', 'not-image', 'error'].find((c) => e.classList.contains(c)),
    fname: e.querySelector('.fname').textContent,
    info: e.querySelector('.info').textContent,
    num: e.querySelector('.num').textContent,
    url: e.title.split('\n').pop(),
  })));
}

async function waitSettled(panel, count) {
  for (let i = 0; i < 150; i++) {
    const t = await tiles(panel);
    if ((count === undefined || t.length === count) && t.every((x) => x.status !== 'loading')) break;
    await sleep(100);
  }
  await nextFrame(panel);
  return tiles(panel);
}

async function readFolder(panel, name = 'Houses') {
  return panel.evaluate(async (folderName) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(folderName);
    const out = {};
    for await (const [n, h] of dir.entries()) {
      const buf = await (await h.getFile()).arrayBuffer();
      const d = await crypto.subtle.digest('SHA-256', buf);
      out[n] = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return out;
  }, name);
}

async function download(panel, conflictChoice) {
  await panel.click('#download');
  if (conflictChoice) {
    await panel.waitForSelector('#conflict-dialog[open]', { timeout: 10000 });
    const text = await panel.$eval('#conflict-dialog', (d) => d.innerText);
    await panel.click(`#conflict-dialog button[value=${conflictChoice}]`);
    var conflictText = text;
  }
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 20000 });
  const summary = await panel.$eval('#summary-dialog', (d) => d.innerText);
  await panel.click('#summary-dialog button[value=close]');
  await panel.waitForFunction(() => !document.querySelector('#summary-dialog').open);
  return { summary, conflictText };
}

async function highlight(sw, windowId, indices) {
  await sw.evaluate((w, idx) => chrome.tabs.highlight({ windowId: w, tabs: idx }), windowId, indices);
}

// ------------------------------------------------------------ run
await fs.rm(PROFILE, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
let { browser, sw, extId } = await launch();
console.log(`Testing ${await browser.version()} (${CHROME})`);
try {
  // Cookie for the "private" image, which only loads with the page's cookies.
  const login = await browser.newPage();
  await login.goto(`${BASE}/login`);
  await login.close();

  const urls = [ig(1), ig(2), ig(3), ig(4), ig(5), `${BASE}/page.html`, ig(6), ig(7), ig(8), ig(9), ig(10),
    `${BASE}/expired.jpg?oh=00_x&oe=5F000000`, `${BASE}/cdn/garden?x=1`, `${BASE}/cdn/mislabeled.jpg?y=2`, `${BASE}/private`];
  const windowId = await sw.evaluate(async (list) => {
    const w = await chrome.windows.create({ url: list[0] });
    for (const u of list.slice(1)) await chrome.tabs.create({ windowId: w.id, url: u, active: false });
    return w.id;
  }, urls);
  await waitTabsLoaded(sw, windowId);
  await highlight(sw, windowId, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

  let panel = await openPanel(browser, sw, extId, windowId);
  panel.on('console', (m) => m.type() === 'error' && console.log('  [panel console]', m.text()));
  // Seed the remembered folder with an origin-private folder.
  await panel.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('Houses', { create: true });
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
  await panel.waitForSelector('#grid .tile');

  // --- Test 1, 3, 4: ten images, one page, one expired link
  let t = await waitSettled(panel, 12);
  check('grid shows 12 tiles in tab-strip order', t.length === 12 && t[0].url === ig(1) && t[5].url.endsWith('/page.html') && t[10].url === ig(10));
  check('normal web page is greyed out (not-image)', t[5].status === 'not-image', t[5].info);
  check('expired link shows an error tile', t[11].status === 'error', t[11].info);
  check('image tiles show pixel dimensions', t[0].info.startsWith('1080 × 1350 · JPG') && t[1].info.startsWith('1080 × 1080'), t[0].info);
  await nextFrame(panel);
  const preview = await panel.$eval('#name-preview', (e) => e.textContent);
  check('live preview shows first and last name', preview.includes('House_01.jpg') && preview.includes('House_10.jpg'), preview);
  check('folder remembered from IndexedDB', (await panel.$eval('#folder-name', (e) => e.textContent)) === 'Houses');
  const vis = (sel) => panel.$eval(sel, (e) => getComputedStyle(e).display !== 'none');
  check('"use all tabs" toggle hidden when several tabs are selected', !(await vis('#source')));
  check('empty-state message hidden when tiles exist', !(await vis('#empty')));
  check('no tile left faded', (await panel.$$('#grid .tile.dragging')).length === 0);

  // --- The real side panel, opened by clicking the toolbar icon (the checks
  // above and below use the ?windowId= test page in a normal window instead).
  const ext = (await browser.extensions()).get(extId);
  const firstTab = (await browser.pages()).find((p) => p.url() === ig(1));
  const realPanelUrl = `chrome-extension://${extId}/sidepanel/sidepanel.html`;
  await firstTab.triggerExtensionAction(ext);
  const realTarget = await browser.waitForTarget((tg) => tg.url() === realPanelUrl, { timeout: 10000 }).catch(() => null);
  // asPage(): Puppeteer may classify the side panel target as non-page, so page() can be null.
  const real = realTarget && await realTarget.asPage();
  check('toolbar icon opens the real side panel', !!real, realTarget ? realTarget.type() : 'no target');
  if (real) {
    await real.waitForSelector('#grid .tile', { timeout: 10000 }).catch(() => {});
    const rt = await waitSettled(real, 12);
    check('real side panel shows the selected tabs of its window', rt.length === 12 && rt[0].url === ig(1) && rt[11].status === 'error', `${rt.length} tiles`);
    check('real side panel finds the remembered folder', (await real.$eval('#folder-name', (e) => e.textContent)) === 'Houses');
    const closed = new Promise((resolve) => {
      const timer = setTimeout(() => { browser.off('targetdestroyed', onGone); resolve(false); }, 10000);
      function onGone(tg) {
        if (tg !== realTarget) return;
        clearTimeout(timer);
        browser.off('targetdestroyed', onGone);
        resolve(true);
      }
      browser.on('targetdestroyed', onGone);
    });
    await firstTab.triggerExtensionAction(ext);
    check('clicking the icon again closes the side panel', await closed);
  }
  await panel.screenshot({ path: path.join(SHOTS, '1-grid.png'), fullPage: true });
  await panel.setViewport({ width: 380, height: 760 });
  await panel.screenshot({ path: path.join(SHOTS, '1b-viewport.png') });
  await panel.setViewport({ width: 400, height: 1100 });

  let r = await download(panel);
  let out = await readFolder(panel);
  const expected1 = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`House_${String(i + 1).padStart(2, '0')}.jpg`, hashes[`house${i + 1}.jpg`]]));
  check('10 files House_01..House_10.jpg with the exact original bytes', JSON.stringify(out) === JSON.stringify(Object.fromEntries(Object.entries(expected1).sort())) || Object.keys(expected1).every((k) => out[k] === expected1[k]) && Object.keys(out).length === 10, Object.keys(out).sort().join(', '));
  check('summary: 10 saved, 1 failed, names the expired link', /Saved 10 · Failed 1/.test(r.summary) && /expired/i.test(r.summary), r.summary.replace(/\n+/g, ' | '));

  // --- Test 2: drag tile 1 after tile 3, then overwrite (test 5a)
  await panel.evaluate(() => {
    const all = [...document.querySelectorAll('#grid .tile')];
    const src = all[0];
    const target = all[2];
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    const rect = target.getBoundingClientRect();
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.right - 4, clientY: rect.top + 10 }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  });
  t = await tiles(panel);
  check('dragged tile is not left faded', (await panel.$$('#grid .tile.dragging')).length === 0);
  check('drag changes the grid order and the numbers', t[0].url === ig(2) && t[2].url === ig(1) && t[2].fname === 'House_03.jpg', t.slice(0, 3).map((x) => x.fname + '<-' + x.url.split('/').pop().split('?')[0]).join(', '));
  r = await download(panel, 'overwrite');
  check('re-run into same folder shows the existing-file prompt', /10 of these names already exist/.test(r.conflictText || ''), (r.conflictText || '').split('\n')[0]);
  out = await readFolder(panel);
  check('overwrite: House_01 is now image 2 and House_03 is image 1', out['House_01.jpg'] === hashes['house2.jpg'] && out['House_03.jpg'] === hashes['house1.jpg'] && Object.keys(out).length === 10);

  // Keyboard reorder: move the first tile back to the right twice? Use reset instead.
  await panel.click('#reset-order');
  t = await tiles(panel);
  check('reset order restores tab-strip order', t[0].url === ig(1) && t[2].fname === 'House_03.jpg');

  // --- Test 5b: skip
  r = await download(panel, 'skip');
  out = await readFolder(panel);
  check('skip: nothing overwritten, summary counts skipped', Object.keys(out).length === 10 && out['House_01.jpg'] === hashes['house2.jpg'] && /10 skipped because the name already existed/.test(r.summary), r.summary.replace(/\n+/g, ' | '));

  // --- Test 5c: continue numbering
  r = await download(panel, 'continue');
  out = await readFolder(panel);
  check('continue: House_11..House_20 added in grid order', Object.keys(out).length === 20 && out['House_11.jpg'] === hashes['house1.jpg'] && out['House_20.jpg'] === hashes['house10.jpg'], Object.keys(out).sort().slice(-3).join(', '));
  check('continue button named the next number', /Continue numbering from House_11/.test(r.conflictText || ''));

  // --- Selection change refreshes the grid; WebP; cookie fallback
  await highlight(sw, windowId, [12, 13, 14]);
  t = await waitSettled(panel, 3);
  check('grid refreshes when the tab selection changes', t.length === 3 && t[0].url.includes('/cdn/garden'), t.map((x) => x.status).join(','));
  await panel.click('#prefix', { count: 3 });
  await panel.type('#prefix', 'Garden');
  await nextFrame(panel);
  t = await tiles(panel);
  check('WebP saved as .webp (also when the server says image/jpeg)', t[0].fname === 'Garden_01.webp' && t[1].fname === 'Garden_02.webp', t.map((x) => x.fname).join(', '));
  check('cookie-protected image loads via in-tab fallback', t[2].status === 'ready' && t[2].fname === 'Garden_03.png', t[2].info);
  r = await download(panel);
  out = await readFolder(panel);
  check('Garden files written with original bytes', out['Garden_01.webp'] === hashes['garden.webp'] && out['Garden_02.webp'] === hashes['mislabeled.webp'] && out['Garden_03.png'] === hashes['private.png']);

  // --- Single tab: offer "use all tabs"
  await highlight(sw, windowId, [12]);
  await sleep(400);
  const sourceVisible = await panel.$eval('#source', (e) => getComputedStyle(e).display !== 'none');
  check('one highlighted tab offers the "use all tabs" toggle', sourceVisible);
  await panel.click('.switch');
  t = await waitSettled(panel, 15);
  check('toggle switches to all 15 tabs in the window', t.length === 15);
  await panel.screenshot({ path: path.join(SHOTS, '2-all-tabs.png'), fullPage: true });
  await panel.click('.switch');
  await waitSettled(panel, 1);

  // Unticking skips a tile and renumbers.
  await highlight(sw, windowId, [0, 1, 2]);
  await waitSettled(panel, 3);
  await panel.click('#prefix', { count: 3 });
  await panel.type('#prefix', 'House');
  await nextFrame(panel);
  await panel.click('#grid .tile:nth-child(2) .check input');
  t = await tiles(panel);
  check('unticked tile is skipped and the rest renumber', t[1].fname === 'Skipped' && t[2].fname === 'House_02.jpg', t.map((x) => x.fname).join(', '));
  await panel.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await panel.screenshot({ path: path.join(SHOTS, '3-dark.png'), fullPage: true });
} finally {
  await browser.close();
}

// --- Test 6: folder remembered after restart
({ browser, sw, extId } = await launch());
try {
  const windowId = await sw.evaluate(async () => (await chrome.windows.getAll())[0].id);
  const panel = await openPanel(browser, sw, extId, windowId);
  await panel.waitForSelector('#folder-name');
  await sleep(500);
  const name = await panel.$eval('#folder-name', (e) => e.textContent);
  const settings = await panel.$eval('#prefix', (e) => e.value);
  check('after restarting Chrome the last folder is remembered', name === 'Houses', name);
  check('naming settings persist across restarts', settings === 'House', settings);
} finally {
  await browser.close();
  server.close();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
