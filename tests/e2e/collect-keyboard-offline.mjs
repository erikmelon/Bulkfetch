// End-to-end offline test of the keyboard-accessible sidepanel media picker
// ("Pick from page"). Verifies WCAG 2.2 SC 2.1.1, 2.1.2, 2.4.7, and 4.1.3
// flows in Chrome without using a pointer for page collection.
// Setup: npm install   Run: node collect-keyboard-offline.mjs
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  E2E_DIR,
  createRunner,
  launchExtension,
  nextFrame as waitNextFrame,
  openPanel,
  readCollectorOverlay,
  requireChrome,
  seedOpfsFolder,
  sleep,
} from './harness.mjs';

const PROFILE = path.join(E2E_DIR, 'profile-collect-keyboard');
const CHROME = await requireChrome();
const runner = createRunner();
const { check } = runner;

const images = {};
let IMG;

const pageHtml = () => `<!doctype html><html lang="en"><head><title>Keyboard Picker Test</title><style>
  body { margin: 0; padding: 24px; font: 14px system-ui, sans-serif; background: #f8f9fb; color: #1c2028; }
  .gallery { display: grid; gap: 20px; max-width: 520px; }
  .hero { width: 400px; height: 300px; object-fit: cover; display: block; border-radius: 8px; }
  .bg-card { width: 320px; height: 220px; background: url(${IMG}/img/bg.png) center/cover no-repeat; border-radius: 8px; }
  video { width: 320px; height: 180px; background: #111; display: block; border-radius: 8px; }
</style></head><body>
<div class="gallery" id="gallery">
  <img id="photo" class="hero" alt="Red studio sample"
       src="${IMG}/img/small.jpg"
       srcset="${IMG}/img/small.jpg 540w, ${IMG}/img/big.jpg 1080w" sizes="400px">
  <div id="bg" class="bg-card" aria-label="Green backdrop"></div>
  <video id="live" muted playsinline></video>
</div>
<script>
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  c.getContext('2d').fillRect(0, 0, 64, 64);
  const v = document.getElementById('live');
  v.srcObject = c.captureStream(5);
  v.play().catch(() => {});
</script>
</body></html>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const m = u.pathname.match(/^\/img\/(\w+)\.\w+$/);
  if (m && images[m[1]]) {
    res.writeHead(200, { 'content-type': images[m[1]].type });
    return res.end(images[m[1]].bytes);
  }
  if (u.pathname === '/page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(pageHtml());
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
IMG = `http://127.0.0.1:${PORT}`;
const SITE = `http://localhost:${PORT}`;

async function readFocusRing(page) {
  const cdp = await page.createCDPSession();
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    let ring = null;
    (function walk(n) {
      const attrs = n.attributes;
      if (n.nodeName === 'DIV' && attrs?.includes('class')) {
        const cls = attrs[attrs.indexOf('class') + 1] || '';
        if (cls.split(/\s+/).includes('focus-ring')) {
          const styleIdx = attrs.indexOf('style');
          ring = {
            hidden: attrs.includes('hidden'),
            style: styleIdx >= 0 ? attrs[styleIdx + 1] : '',
          };
        }
      }
      for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) walk(c);
    })(root);
    return ring;
  } finally {
    await cdp.detach();
  }
}

const { browser, sw, extId, close } = await launchExtension({ chrome: CHROME, profileDir: PROFILE });

try {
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
    ['extra', 600, 600, '#2980b9', 'image/jpeg'],
  ]) images[name] = { type, bytes: Buffer.from(await draw(w, h, color, type)) };
  await painter.close();

  const windowId = await sw.evaluate(async (site) => {
    const w = await chrome.windows.create({ url: `${site}/page`, width: 1000, height: 900 });
    return w.id;
  }, SITE);
  const site = await (await browser.waitForTarget((t) => t.url() === `${SITE}/page`)).page();
  await site.waitForSelector('#photo');
  await site.setViewport({ width: 960, height: 900 });
  await site.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));

  const panel = await openPanel(browser, sw, extId, windowId, { logConsole: true, logPageError: true });
  await seedOpfsFolder(panel, 'KeyboardCollected', { prefix: 'Key', separator: '_', start: 1, digits: 2 });
  await panel.waitForSelector('#page-picker-toggle');
  await site.waitForFunction(() => [...document.documentElement.children].some((e) => e.style?.zIndex === '2147483647'), { timeout: 10000 }).catch(() => {});

  const nextFrame = () => waitNextFrame(panel);
  const tiles = () => panel.$$eval('#grid .tile', (els) => els.map((e) => ({
    key: e.dataset.key,
    fname: e.querySelector('.fname').textContent,
    info: e.querySelector('.info').textContent,
    ready: e.classList.contains('ready'),
  })));
  const waitTiles = (n) => panel.waitForFunction((n) => {
    const t = document.querySelectorAll('#grid .tile');
    return t.length === n && [...t].every((e) => e.classList.contains('ready'));
  }, { timeout: 15000, polling: 100 }, n).catch(() => {}).then(nextFrame);
  const pickerStatus = () => panel.$eval('#page-picker-status', (e) => e.textContent);

  // Help and empty text document Pick from page alongside Alt+click.
  const helpText = await panel.$eval('#help', (e) => e.textContent);
  const emptyText = await panel.$eval('#empty', (e) => e.textContent);
  check('help and empty state document Pick from page alongside Alt+click',
    /Pick from page/.test(helpText) && /Alt\+click/.test(helpText) && /Pick from page/.test(emptyText),
    `${helpText.trim().slice(0, 80)}`);

  // Keyboard-only: Tab to "Pick from page" and open with Enter.
  let reachedToggle = false;
  for (let i = 0; i < 20; i++) {
    await panel.keyboard.press('Tab');
    const activeId = await panel.evaluate(() => document.activeElement?.id || '');
    if (activeId === 'page-picker-toggle') {
      reachedToggle = true;
      break;
    }
  }
  check('Tab reaches the Pick from page button', reachedToggle);
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(() => document.querySelectorAll('#page-picker-list .picker-item-btn').length === 3, { timeout: 10000 });
  await nextFrame();

  const items = await panel.$$eval('#page-picker-list .picker-item-btn', (els) => els.map((e) => ({
    id: e.dataset.itemId,
    label: e.getAttribute('aria-label'),
    pressed: e.getAttribute('aria-pressed'),
    name: e.querySelector('.picker-name').textContent,
  })));
  check('Enter opens Pick from page and lists 3 page items in document order',
    items.length === 3 && items[0].name === 'Red studio sample' && items[1].name === 'Green backdrop',
    JSON.stringify(items));
  check('polite live region announces scan count',
    /Found 3 items on this page\./.test(await pickerStatus()),
    await pickerStatus());

  // Tab past Refresh page media onto the first item button; verify focus-visible and page highlight ring.
  await panel.keyboard.press('Tab'); // Refresh page media
  await panel.keyboard.press('Tab'); // First item
  await sleep(150);
  const firstFocused = await panel.evaluate(() => ({
    cls: document.activeElement?.className || '',
    id: document.activeElement?.dataset?.itemId || '',
    focusVisible: document.activeElement?.matches?.(':focus-visible') || false,
  }));
  check('Tab focuses the first scanned item with :focus-visible',
    firstFocused.cls.includes('picker-item-btn') && firstFocused.id === items[0].id && firstFocused.focusVisible,
    JSON.stringify(firstFocused));

  const ring1 = await readFocusRing(site);
  check('focusing a scanned item draws the high-contrast highlight ring on the active page',
    Boolean(ring1 && !ring1.hidden && /width:\s*400px/.test(ring1.style)),
    JSON.stringify(ring1));

  // Press Space to collect the first item (srcset -> chooses 1080px big.jpg).
  await panel.keyboard.press('Space');
  await waitTiles(1);
  await sleep(400);
  let t = await tiles();
  const afterSpace = await panel.evaluate(() => ({
    activeId: document.activeElement?.dataset?.itemId || '',
    pressed: document.activeElement?.getAttribute?.('aria-pressed') || '',
    status: document.getElementById('page-picker-status')?.textContent || '',
  }));
  check('Space collects the largest srcset candidate and keeps focus on the item',
    t.length === 1 && t[0].key === `pick:${IMG}/img/big.jpg` && afterSpace.activeId === items[0].id && afterSpace.pressed === 'true',
    `${JSON.stringify(t)} ${JSON.stringify(afterSpace)}`);
  check('live region announces added item', /Added Red studio sample/.test(afterSpace.status), afterSpace.status);

  if (process.env.CAPTURE_SHOTS) {
    await panel.screenshot({ path: path.join(process.env.CAPTURE_SHOTS, 'sidepanel-picker.png') });
    await site.screenshot({ path: path.join(process.env.CAPTURE_SHOTS, 'page-highlight.png') });
  }

  // Tab to second item (CSS background) and collect with Enter.
  await panel.keyboard.press('Tab');
  await sleep(150);
  await panel.keyboard.press('Enter');
  await waitTiles(2);
  await sleep(400);
  t = await tiles();
  const overlayBadges = (await readCollectorOverlay(site)).badges;
  check('Enter collects the CSS background item and updates page badges',
    t.length === 2 && t[1].key === `pick:${IMG}/img/bg.png` && overlayBadges.join(',') === '1,2',
    `${JSON.stringify(t.map((x) => x.key))} badges=${overlayBadges.join(',')}`);

  // Press Space again on the second item to remove it.
  await panel.keyboard.press('Space');
  await waitTiles(1);
  await sleep(400);
  const removedState = await panel.evaluate(() => ({
    pressed: document.activeElement?.getAttribute?.('aria-pressed') || '',
    status: document.getElementById('page-picker-status')?.textContent || '',
  }));
  const badgesAfterRemove = (await readCollectorOverlay(site)).badges;
  check('Space again removes the collected item, clears its badge, and announces removal',
    removedState.pressed === 'false' && badgesAfterRemove.join(',') === '1' && /Removed Green backdrop/.test(removedState.status),
    `${JSON.stringify(removedState)} badges=${badgesAfterRemove.join(',')}`);

  // Tab to third item (live stream video) and press Enter -> polite status explains refusal without losing focus.
  await panel.keyboard.press('Tab');
  await sleep(150);
  await panel.keyboard.press('Enter');
  await sleep(300);
  const liveState = await panel.evaluate(() => ({
    activeId: document.activeElement?.dataset?.itemId || '',
    status: document.getElementById('page-picker-status')?.textContent || '',
  }));
  check('live stream video announces refusal in polite live region without losing focus',
    liveState.activeId === items[2].id && /live stream/i.test(liveState.status),
    JSON.stringify(liveState));

  // Tab out of the picker list -> no keyboard trap, and highlight ring clears!
  await panel.keyboard.press('Tab');
  await sleep(200);
  const escaped = await panel.evaluate(() => !document.getElementById('page-picker-list').contains(document.activeElement));
  const ringCleared = await readFocusRing(site);
  check('Tab exits the picker list with no keyboard trap and clears the page highlight ring',
    escaped && Boolean(ringCleared?.hidden),
    `escaped=${escaped} ring=${JSON.stringify(ringCleared)}`);

  // Dynamic page mutation + "Refresh page media" discovers the new image while keeping existing picks.
  await site.evaluate((imgOrigin) => {
    const img = document.createElement('img');
    img.src = `${imgOrigin}/img/extra.jpg`;
    img.alt = 'Added after scroll';
    img.style.cssText = 'width:200px;height:200px;display:block;';
    document.getElementById('gallery').append(img);
    return img.decode().catch(() => {});
  }, IMG);
  await panel.focus('#page-picker-refresh');
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(() => document.querySelectorAll('#page-picker-list .picker-item-btn').length === 4, { timeout: 10000 });
  const refreshed = await panel.$$eval('#page-picker-list .picker-item-btn', (els) => els.map((e) => ({
    name: e.querySelector('.picker-name').textContent,
    pressed: e.getAttribute('aria-pressed'),
  })));
  check('Refresh page media discovers new items while keeping existing picks',
    refreshed.length === 4 && refreshed[0].pressed === 'true' && refreshed[3].name === 'Added after scroll',
    JSON.stringify(refreshed));

  // Unscriptable page (chrome://version) disables Pick from page and explains why in plain text.
  await sw.evaluate(async (winId) => {
    await chrome.tabs.create({ windowId: winId, url: 'chrome://version', active: true });
  }, windowId);
  await panel.waitForFunction(() => document.getElementById('page-picker-toggle')?.disabled === true, { timeout: 10000 });
  const unscriptable = await panel.evaluate(() => ({
    disabled: document.getElementById('page-picker-toggle').disabled,
    expanded: document.getElementById('page-picker-toggle').getAttribute('aria-expanded'),
    hintHidden: document.getElementById('page-picker-unavailable').hidden,
    hint: document.getElementById('page-picker-unavailable').textContent,
  }));
  check('chrome:// page disables Pick from page and explains why in plain text',
    unscriptable.disabled && unscriptable.expanded === 'false' && !unscriptable.hintHidden && /Chrome blocks/i.test(unscriptable.hint),
    JSON.stringify(unscriptable));
} finally {
  await close();
  server.close();
  await fs.rm(PROFILE, { recursive: true, force: true }).catch(() => {});
}

runner.finish();
