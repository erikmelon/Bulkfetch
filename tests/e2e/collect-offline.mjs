// End-to-end test of collect mode (Alt+click images on a page). A local
// server serves test pages on localhost and their images on 127.0.0.1, so
// the images are cross-site as on Instagram, Facebook and VSCO. The test
// images are drawn by Chrome itself, so no fixtures are needed.
// Setup: npm install   Run: node collect-offline.mjs
// Which Chrome: CHROME_PATH, else Google Chrome in its usual place.
import http from 'node:http';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { E2E_DIR, altClick as pageAltClick, createRunner, launchExtension, nextFrame as waitNextFrame, openPanel, readCollectorOverlay, readOpfsHashes, requireChrome, seedOpfsFolder, sleep } from './harness.mjs';

const SHOTS = path.join(E2E_DIR, 'shots');
const CHROME = await requireChrome();
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const runner = createRunner();
const { check } = runner;

// ------------------------------------------------------------ server
/** name -> {type, bytes}; filled once Chrome has drawn the images. */
const images = {};
const log = { images: [], requests: [] };
const openStuck = new Set();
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

const round2Page = () => `<!doctype html><html><head><title>Round 2</title><style>
  body { margin: 0; display: flex; gap: 20px; padding: 20px; }
  img { width: 240px; height: 240px; object-fit: cover; display: block; }
</style></head><body>
<img id="r2a" src="${IMG}/img/mid.jpg">
<img id="r2b" src="${IMG}/img/tiny.jpg">
</body></html>`;

const responsivePage = () => `<!doctype html><html><head><title>Responsive test</title><style>
  body { margin: 0; font: 14px sans-serif; display: grid; grid-template-columns: 400px 400px; gap: 20px; padding: 20px; }
  img { width: 400px; height: 300px; object-fit: cover; display: block; }
</style></head><body>
<img id="hidpi" src="${IMG}/img/tiny.jpg?case=hidpi"
     srcset="${IMG}/img/tiny.jpg?case=hidpi 320w, ${IMG}/img/mid.jpg?case=hidpi 640w, ${IMG}/img/big.jpg?case=hidpi 1080w"
     sizes="400px">
<img id="src-orig" src="${IMG}/img/huge.jpg?case=src"
     srcset="${IMG}/img/tiny.jpg?case=src 320w, ${IMG}/img/big.jpg?case=src 1080w"
     sizes="400px">
<img id="slow" src="${IMG}/img/mid.jpg?case=slow"
     srcset="${IMG}/img/mid.jpg?case=slow 640w, ${IMG}/img/big.jpg?case=slow 1080w, ${IMG}/slow/huge.jpg?case=slow 2000w"
     sizes="400px">
<img id="stuck" src="${IMG}/img/mid.jpg?case=stuck"
     srcset="${IMG}/img/mid.jpg?case=stuck 640w, ${IMG}/img/big.jpg?case=stuck 1080w, ${IMG}/stuck/huge.jpg?case=stuck 2000w"
     sizes="400px">
</body></html>`;

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const send = (status, type, body) => { res.writeHead(status, { 'content-type': type === 'text/html' ? 'text/html; charset=utf-8' : type }); res.end(body); };
  const m = u.pathname.match(/^\/img\/(\w+)\.\w+$/);
  if (m && images[m[1]]) {
    log.images.push(m[1]);
    log.requests.push(`${u.pathname}${u.search}`);
    await heldImages;
    return send(200, images[m[1]].type, images[m[1]].bytes);
  }
  const slowMatch = u.pathname.match(/^\/slow\/(\w+)\.\w+$/);
  if (slowMatch && images[slowMatch[1]]) {
    const img = images[slowMatch[1]];
    log.requests.push(`${u.pathname}${u.search}`);
    res.writeHead(200, { 'content-type': img.type, 'content-length': img.bytes.length });
    const headSize = Math.min(4096, img.bytes.length);
    res.write(img.bytes.subarray(0, headSize));
    const timer = setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) res.end(img.bytes.subarray(headSize));
    }, 3600);
    req.on('close', () => clearTimeout(timer));
    return;
  }
  const stuckMatch = u.pathname.match(/^\/stuck\/(\w+)\.\w+$/);
  if (stuckMatch && images[stuckMatch[1]]) {
    log.requests.push(`${u.pathname}${u.search}`);
    openStuck.add(res);
    req.on('close', () => openStuck.delete(res));
    return;
  }
  if (u.pathname === '/page' || u.pathname === '/page2') return send(200, 'text/html', page());
  if (u.pathname === '/round2') return send(200, 'text/html', round2Page());
  if (u.pathname === '/responsive') return send(200, 'text/html', responsivePage());
  if (u.pathname === '/elsewhere') return send(200, 'text/html', '<title>elsewhere</title>followed the link');
  send(404, 'text/plain', 'not found');
}
const server = http.createServer(handle);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
IMG = `http://127.0.0.1:${PORT}`;
const SITE = `http://localhost:${PORT}`;

// ------------------------------------------------------------ browser
await fs.mkdir(SHOTS, { recursive: true });
const { browser, sw, extId, close } = await launchExtension({ chrome: CHROME });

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
    ['huge', 2000, 1500, '#8e44ad', 'image/jpeg'],
    ['big', 1080, 1350, '#c0392b', 'image/jpeg'],
    ['mid', 640, 800, '#c0392b', 'image/jpeg'],
    ['small', 540, 675, '#c0392b', 'image/jpeg'],
    ['tiny', 320, 400, '#c0392b', 'image/jpeg'],
    ['bg', 800, 600, '#27ae60', 'image/png'],
    ['other', 600, 600, '#2980b9', 'image/jpeg'],
  ]) images[name] = { type, bytes: Buffer.from(await draw(w, h, color, type)) };
  await painter.close();
  const hashes = Object.fromEntries(Object.entries(images).map(([k, v]) => [k, sha(v.bytes)]));

  const windowId = await sw.evaluate(async (site) => {
    const w = await chrome.windows.create({ url: `${site}/page`, width: 1000, height: 900 });
    await chrome.tabs.create({ windowId: w.id, url: `${site}/page2`, active: false });
    return w.id;
  }, SITE);
  const site = await (await browser.waitForTarget((t) => t.url() === `${SITE}/page`)).page();
  await site.waitForSelector('#photo');
  await site.setViewport({ width: 1000, height: 1300 }); // all three photos in view, so all badges show
  await site.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));

  const panel = await openPanel(browser, sw, extId, windowId, { logConsole: true, logPageError: true });
  site.on('console', (m) => ['error', 'warn'].includes(m.type()) && console.log('  [page console]', m.text()));
  site.on('pageerror', (e) => console.log('  [page error]', e.message));
  await seedOpfsFolder(panel, 'Collected', { prefix: 'Post', separator: '_', start: 1, digits: 2 });
  await panel.waitForSelector('#download');

  // The collector adds one fixed layer to the page (its badges live in a closed shadow root).
  const collectorOn = (p = site) => p.evaluate(() => [...document.documentElement.children]
    .some((e) => e.tagName === 'DIV' && e.style.zIndex === '2147483647'));
  await site.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 }).catch(() => {});
  check('panel puts the collector in the active tab', await collectorOn());

  const tiles = () => panel.$$eval('#grid .tile', (els) => els.map((e) => ({
    key: e.dataset.key, fname: e.querySelector('.fname').textContent, info: e.querySelector('.info').textContent,
    ready: e.classList.contains('ready'), saved: e.classList.contains('saved'),
    checked: e.querySelector('input[type=checkbox]').checked,
  })));
  const pageCounts = () => site.$eval('#counts', (e) => e.textContent);
  const centre = (sel, p = site) => p.$eval(sel, (e) => {
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const altClick = (sel, clickCount = 1, p = site) => pageAltClick(p, sel, { double: clickCount === 2 });
  const nextFrame = () => waitNextFrame(panel);
  const waitTiles = (n, ready = true) => panel.waitForFunction((n, ready) => {
    const t = document.querySelectorAll('#grid .tile');
    return t.length === n && (!ready || [...t].every((e) => e.classList.contains('ready')));
  }, { timeout: 20000, polling: 100 }, n, ready).catch(() => {}).then(nextFrame);
  const overlay = () => readCollectorOverlay(site);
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

  // Alt+click on text announces "No image here." in the accessibility tree without exposing it to page scripts.
  await site.evaluate(() => {
    window.__observedMutations = [];
    window.__observer = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) window.__observedMutations.push(n.textContent || '');
        if (r.type === 'characterData') window.__observedMutations.push(r.target.nodeValue || '');
      }
    });
    window.__observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  });
  await altClick('#counts');
  await waitNextFrame(site);
  await waitNextFrame(site);
  const axAlerts = await (async () => {
    const cdp = await site.createCDPSession();
    try {
      const { nodes } = await cdp.send('Accessibility.getFullAXTree');
      const byId = new Map(nodes.map((n) => [n.nodeId, n]));
      const textOf = (node) => {
        if (!node) return '';
        if (node.name?.value) return node.name.value;
        return (node.childIds || []).map((id) => textOf(byId.get(id))).filter(Boolean).join(' ');
      };
      return nodes
        .filter((n) => n.role?.value === 'alert')
        .map((n) => ({
          live: n.properties?.find((p) => p.name === 'live')?.value?.value || '',
          text: textOf(n).trim(),
        }));
    } finally {
      await cdp.detach();
    }
  })();
  const pageMutations = await site.evaluate(() => {
    window.__observer.disconnect();
    return window.__observedMutations;
  });
  check('Alt+click on text exposes "No image here." as an alert in the accessibility tree',
    axAlerts.some((a) => a.live === 'assertive' && a.text === 'No image here.'),
    JSON.stringify(axAlerts));
  check('a MutationObserver in the page does not see collect mode\'s message',
    pageMutations.length === 0,
    JSON.stringify(pageMutations));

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
  const files = await readOpfsHashes(panel, 'Collected');
  check('3 images saved', /Saved 3 images/.test(summary) && Object.keys(files).length === 3, Object.keys(files).sort().join(','));
  check('summary reports that saved items were unticked', /Saved items were unticked\./.test(summary), summary);
  check('saved bytes are the full-size photo, not the shown one',
    files['Post_03.jpg'] === hashes.big && files['Post_01.png'] === hashes.bg && files['Post_02.jpg'] === hashes.other);
  check('images were not downloaded again to save them', log.images.length === 0, log.images.join(','));
  t = await tiles();
  check('saved collection items are unticked and labeled Saved',
    t.length === 3 && t.every((x) => !x.checked && x.saved && x.fname === 'Saved'), JSON.stringify(t));
  await sleep(700);
  check('saved collection badges show muted dashes', (await badges()).join(',') === '–,–,–', (await badges()).join(','));

  // ---------------------------------------------------------------- round 2 continuous numbering
  await site2.goto(`${SITE}/round2`, { waitUntil: 'networkidle0' });
  await site2.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 }).catch(() => {});
  await site2.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));
  await altClick('#r2a', 1, site2);
  await waitTiles(4);
  await altClick('#r2b', 1, site2);
  await waitTiles(5);
  t = await tiles();
  check('round 2 items preview continuous numbers 04 and 05',
    t.slice(3).map((x) => x.fname).join(',') === 'Post_04.jpg,Post_05.jpg', t.map((x) => x.fname).join(','));
  await sleep(700);
  const r2Badges = (await readCollectorOverlay(site2)).badges;
  check('round 2 page badges show 4 and 5', r2Badges.join(',') === '4,5', r2Badges.join(','));
  await panel.click('#download');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 60000 });
  const r2Summary = await panel.$eval('#summary-dialog', (d) => d.innerText);
  await panel.click('#summary-dialog button[value=close]');
  const filesR2 = await readOpfsHashes(panel, 'Collected');
  check('round 2 saves Post_04 and Post_05 directly without conflict dialog',
    /Saved 2 images/.test(r2Summary) && filesR2['Post_04.jpg'] === hashes.mid && filesR2['Post_05.jpg'] === hashes.tiny,
    Object.keys(filesR2).sort().join(','));
  // Remove the 2 round-2 picks and return site2 to /page2 for the remaining checks.
  await altClick('#r2a', 1, site2);
  await waitTiles(4);
  await altClick('#r2b', 1, site2);
  await waitTiles(3);
  await site2.goto(`${SITE}/page2`, { waitUntil: 'networkidle0' });
  await site2.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 }).catch(() => {});

  // ---------------------------------------------------------------- removing while the panel is busy
  // An external file matching the next planned name (Post_06.png) still opens the conflict dialog,
  // and the panel stays busy until it is answered.
  await panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Collected', { create: true });
    const fh = await dir.getFileHandle('Post_06.png', { create: true });
    const w = await fh.createWritable();
    await w.write(new Uint8Array([1, 2, 3]));
    await w.close();
  });
  await panel.click('#grid .tile:nth-child(1) .check input');
  await nextFrame();
  await panel.click('#download');
  await panel.waitForSelector('#conflict-dialog[open]', { timeout: 10000 });
  await altClick('#bg');
  await sleep(700);
  t = await tiles();
  const busy = await overlay();
  check('while the panel is busy, Alt+click on a collected photo keeps it', t.length === 3, t.map((x) => x.key).join(' '));
  check('… and its badge stays', busy.badges.join(',') === '6,–,–', busy.badges.join(','));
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

  // ---------------------------------------------------------------- responsive srcset, undescribed src, slow and stuck sizes
  await site2.setViewport({ width: 1000, height: 1300, deviceScaleFactor: 2 });
  log.requests.length = 0;
  await site2.goto(`${SITE}/responsive`, { waitUntil: 'networkidle0' });
  await site2.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 }).catch(() => {});
  await site2.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));

  // 1. srcset + sizes at deviceScaleFactor: 2 where page already shows the largest (1080w) file.
  const hidpiState = await site2.$eval('#hidpi', (e) => ({ currentSrc: e.currentSrc, naturalWidth: e.naturalWidth }));
  check('hidpi page already shows 1080w with density-scaled naturalWidth',
    hidpiState.currentSrc.includes('/img/big.jpg?case=hidpi') && hidpiState.naturalWidth < 1080, JSON.stringify(hidpiState));
  const hidpiBefore = log.requests.filter((r) => r.includes('case=hidpi')).length;
  await altClick('#hidpi', 1, site2);
  await waitTiles(1);
  t = await tiles();
  const hidpiReqs = log.requests.filter((r) => r.includes('case=hidpi'));
  check('hidpi srcset saves the 1080 px file without fetching smaller sizes',
    t[0]?.key === `pick:${IMG}/img/big.jpg?case=hidpi` && t[0]?.info === '1080 × 1350 · JPG'
    && hidpiBefore === 1 && !hidpiReqs.some((r) => r.includes('tiny.jpg') || r.includes('mid.jpg')),
    `${t[0]?.key} ${t[0]?.info} reqs=${JSON.stringify(hidpiReqs)}`);

  // 2. Larger src (2000 px) that isn't in srcset.
  await altClick('#src-orig', 1, site2);
  await waitTiles(2);
  t = await tiles();
  const srcReqs = log.requests.filter((r) => r.includes('case=src'));
  check('larger src not in srcset is measured and chosen',
    t[1]?.key === `pick:${IMG}/img/huge.jpg?case=src` && t[1]?.info === '2000 × 1500 · JPG'
    && !srcReqs.some((r) => r.includes('tiny.jpg')),
    `${t[1]?.key} ${t[1]?.info} reqs=${JSON.stringify(srcReqs)}`);

  // 3. Largest size (2000 px) sent slowly over more than 3 seconds.
  const tSlow = Date.now();
  await altClick('#slow', 1, site2);
  await waitTiles(3, false);
  const slowPickMs = Date.now() - tSlow;
  await waitTiles(3, true);
  t = await tiles();
  check('slow largest size (>3s) finishes probing early and is chosen',
    t[2]?.key === `pick:${IMG}/slow/huge.jpg?case=slow` && t[2]?.info === '2000 × 1500 · JPG' && slowPickMs < 2000,
    `${t[2]?.key} ${t[2]?.info} pickMs=${slowPickMs}`);

  // 4. Largest size that never sends any data falls back to 1080 px around 3 seconds.
  const tStuck = Date.now();
  await altClick('#stuck', 1, site2);
  await waitTiles(4, true);
  const stuckMs = Date.now() - tStuck;
  t = await tiles();
  check('stuck largest size falls back to 1080 px after ~3 seconds',
    t[3]?.key === `pick:${IMG}/img/big.jpg?case=stuck` && t[3]?.info === '1080 × 1350 · JPG'
    && stuckMs >= 2500 && stuckMs < 10000,
    `${t[3]?.key} ${t[3]?.info} ms=${stuckMs}`);

  await panel.close();
  await sleep(800);
  check('closing the panel removes the collector from the page', !(await collectorOn()) && !(await collectorOn(site2)));
  await altClick('#layer');
  check('without the panel, Alt+click reaches the page again', (await pageCounts()) === 'clicks 2 · likes 0', await pageCounts());
} finally {
  for (const res of openStuck) res.destroy();
  await close();
  server.close();
}
runner.finish();
