// End-to-end offline test of the keyboard-accessible sidepanel media picker
// ("Pick from page"). Verifies WCAG 2.2 SC 2.1.1, 2.1.2, 2.4.7, and 4.1.3
// flows in Chrome without using a pointer for page collection.
// Setup: npm install   Run: node collect-keyboard-offline.mjs
import http from 'node:http';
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
  <img id="tracker" alt="Tracker pixel" src="${IMG}/img/small.jpg" style="width:1px;height:1px;display:block">
  <img id="tiny-icon" alt="Tiny icon" src="${IMG}/img/small.jpg" style="width:12px;height:12px;display:block">
  <div style="opacity:0"><img id="transparent-parent-img" alt="Transparent parent image" src="${IMG}/img/small.jpg" style="width:200px;height:150px;display:block"></div>
  <a id="next-page-link" href="/page2">Go to page 2</a>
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

const page2Html = () => `<!doctype html><html lang="en"><head><title>Second Page</title></head><body>
  <img id="page2-photo" alt="Second page photo" src="${IMG}/img/extra.jpg" style="width:240px;height:180px;display:block">
</body></html>`;

const longPageHtml = () => `<!doctype html><html lang="en"><head><title>Long Page</title></head><body>
  ${'<div>text</div>'.repeat(3100)}
  <img id="late-photo" alt="Image after 3000 elements" src="${IMG}/img/extra.jpg" style="width:240px;height:180px;display:block">
</body></html>`;

const slowPageHtml = () => `<!doctype html><html lang="en"><head><title>Slow Measure Page</title></head><body style="margin:0">
  <img id="slow-photo" alt="Slow srcset photo"
       src="${IMG}/img/small.jpg"
       srcset="${IMG}/img/small.jpg 540w, ${IMG}/img/slow.jpg 1080w"
       style="width:300px;height:200px;display:block">
</body></html>`;

const scrollReplaceHtml = () => `<!doctype html><html lang="en"><head><title>Scroll ReplaceState Page</title><style>
  body { margin: 0; padding: 24px; }
  .post { margin-bottom: 900px; }
  .post img { width: 320px; height: 240px; display: block; }
</style></head><body>
  ${[1, 2, 3, 4, 5].map((n) => `<div class="post" id="post-${n}"><img alt="Post ${n}" src="${IMG}/img/extra.jpg"></div>`).join('\n  ')}
<script>
  let lastSlug = '';
  window.addEventListener('scroll', () => {
    const posts = [...document.querySelectorAll('.post')];
    let current = posts[0];
    for (const p of posts) {
      if (p.getBoundingClientRect().top <= window.innerHeight * 0.6) current = p;
    }
    if (current && current.id !== lastSlug) {
      lastSlug = current.id;
      history.replaceState(null, '', '/scroll-replace#' + current.id);
    }
  }, { passive: true });
</script>
</body></html>`;

const videoPreviewsHtml = () => `<!doctype html><html lang="en"><head><title>Video Previews Page</title><style>
  body { margin: 0; padding: 24px; display: grid; gap: 16px; }
  video { width: 320px; height: 180px; background: #111; display: block; }
</style></head><body>
  <video id="poster-video" aria-label="Poster clip" poster="${IMG}/img/bg.png" muted playsinline></video>
  <video id="missing-poster-video" aria-label="Missing poster clip" poster="${IMG}/img/missing-404.png" muted playsinline></video>
  <video id="posterless-video" aria-label="Posterless clip" muted playsinline></video>
<script>
  function makeStream(color) {
    const c = document.createElement('canvas');
    c.width = 160; c.height = 90;
    const g = c.getContext('2d');
    g.fillStyle = color;
    g.fillRect(0, 0, 160, 90);
    g.fillStyle = '#fff';
    g.fillRect(40, 20, 80, 50);
    return c.captureStream(5);
  }
  const v1 = document.getElementById('poster-video');
  v1.srcObject = makeStream('#8e44ad');
  v1.play().catch(() => {});
  const v2 = document.getElementById('missing-poster-video');
  v2.srcObject = makeStream('#16a085');
  v2.play().catch(() => {});
  const v3 = document.getElementById('posterless-video');
  v3.srcObject = makeStream('#e67e22');
  v3.play().catch(() => {});
</script>
</body></html>`;

const manyVideosHtml = () => `<!doctype html><html lang="en"><head><title>Many Videos Page</title><style>
  body { margin: 0; padding: 16px; display: grid; grid-template-columns: repeat(5, 120px); gap: 8px; }
  video { width: 120px; height: 68px; background: #111; display: block; }
</style></head><body>
  ${Array.from({ length: 25 }, (_, i) => `<video id="clip-${i + 1}" aria-label="Many clip ${i + 1}" muted playsinline></video>`).join('\n  ')}
<script>
  const c = document.createElement('canvas');
  c.width = 120; c.height = 68;
  const g = c.getContext('2d');
  g.fillStyle = '#2980b9';
  g.fillRect(0, 0, 120, 68);
  g.fillStyle = '#fff';
  g.fillRect(30, 14, 60, 40);
  const stream = c.captureStream(5);
  for (const v of document.querySelectorAll('video')) {
    v.srcObject = stream;
    v.play().catch(() => {});
  }
</script>
</body></html>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/img/slow.jpg' && images.big) {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': images.big.type, 'cache-control': 'no-store' });
      res.end(images.big.bytes);
    }, 900);
    return;
  }
  const m = u.pathname.match(/^\/img\/(\w+)\.\w+$/);
  if (m && images[m[1]]) {
    res.writeHead(200, { 'content-type': images[m[1]].type });
    return res.end(images[m[1]].bytes);
  }
  if (u.pathname === '/page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(pageHtml());
  }
  if (u.pathname === '/page2') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(page2Html());
  }
  if (u.pathname === '/long-page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(longPageHtml());
  }
  if (u.pathname === '/slow-page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(slowPageHtml());
  }
  if (u.pathname === '/scroll-replace') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(scrollReplaceHtml());
  }
  if (u.pathname === '/videos-page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(videoPreviewsHtml());
  }
  if (u.pathname === '/many-videos-page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(manyVideosHtml());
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

const { browser, sw, extId, close } = await launchExtension({ chrome: CHROME });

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
    hasAriaLabel: e.hasAttribute('aria-label'),
    pressed: e.getAttribute('aria-pressed'),
    name: e.querySelector('.picker-name').textContent,
    details: e.querySelector('.picker-details').textContent,
  })));
  check('Enter opens Pick from page and lists 3 page items in document order',
    items.length === 3 && items[0].name === 'Red studio sample' && items[1].name === 'Green backdrop',
    JSON.stringify(items));
  check('picker item buttons use native visible name and details without an aria-label override',
    items.length === 3
      && items.every((it) => !it.hasAriaLabel && it.name.length > 0 && it.details.length > 0)
      && /^Image · \d+ × \d+$/.test(items[0].details)
      && /^Image · \d+ × \d+$/.test(items[1].details)
      && /^Video(?: · \d+ × \d+)?$/.test(items[2].details),
    JSON.stringify(items));
  check('1x1 pixel, 12x12 icon, and image in a transparent parent are left out of the list',
    !items.some((it) => /Tracker pixel|Tiny icon|Transparent parent/.test(it.name)),
    JSON.stringify(items.map((it) => it.name)));
  check('polite live region announces scan count',
    /Found 3 items on this page\./.test(await pickerStatus()),
    await pickerStatus());

  // Hovering the expanded Pick from page toggle keeps primary background and >= 4.5:1 contrast in light and dark modes,
  // and keeps full-opacity system Highlight colors in forced-colors mode.
  const measureExpandedToggleHover = async (features) => {
    await panel.emulateMediaFeatures(features);
    await nextFrame();
    await panel.hover('#page-picker-toggle');
    await nextFrame();
    return panel.evaluate(() => {
      const btn = document.getElementById('page-picker-toggle');
      const strip = document.getElementById('page-picker');
      const resolveColor = (value) => {
        const probe = document.createElement('span');
        probe.style.color = value;
        document.body.append(probe);
        const computed = getComputedStyle(probe).color;
        probe.remove();
        return computed;
      };
      const parseRgb = (str) => (str.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
      const blend = (fg, bg, alpha) => fg.map((c, i) => c * alpha + bg[i] * (1 - alpha));
      const luminance = (rgb) => {
        const [r, g, b] = rgb.map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const contrastRatio = (c1, c2) => {
        const l1 = luminance(c1);
        const l2 = luminance(c2);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const style = getComputedStyle(btn);
      const backdrop = parseRgb(getComputedStyle(strip).backgroundColor);
      const opacity = Number(style.opacity);
      const effBg = blend(parseRgb(style.backgroundColor), backdrop, opacity);
      const effFg = blend(parseRgb(style.color), backdrop, opacity);
      return {
        hovered: btn.matches(':hover'),
        expanded: btn.getAttribute('aria-expanded'),
        bg: style.backgroundColor,
        color: style.color,
        borderColor: style.borderTopColor,
        opacity,
        primaryBg: resolveColor('var(--color-primary)'),
        onPrimary: resolveColor('var(--color-on-primary)'),
        secondaryHoverBg: resolveColor('var(--color-surface-container-highest)'),
        highlightBg: resolveColor('Highlight'),
        highlightText: resolveColor('HighlightText'),
        contrast: Number(contrastRatio(effFg, effBg).toFixed(2)),
      };
    });
  };

  const lightHover = await measureExpandedToggleHover([{ name: 'prefers-color-scheme', value: 'light' }]);
  check('hovering expanded Pick from page toggle keeps primary background and >= 4.5:1 contrast in light mode',
    lightHover.hovered && lightHover.expanded === 'true'
      && lightHover.bg === lightHover.primaryBg
      && lightHover.bg !== lightHover.secondaryHoverBg
      && lightHover.color === lightHover.onPrimary
      && lightHover.contrast >= 4.5,
    JSON.stringify(lightHover));

  const darkHover = await measureExpandedToggleHover([{ name: 'prefers-color-scheme', value: 'dark' }]);
  check('hovering expanded Pick from page toggle keeps primary background and >= 4.5:1 contrast in dark mode',
    darkHover.hovered && darkHover.expanded === 'true'
      && darkHover.bg === darkHover.primaryBg
      && darkHover.bg !== darkHover.secondaryHoverBg
      && darkHover.color === darkHover.onPrimary
      && darkHover.contrast >= 4.5,
    JSON.stringify(darkHover));

  const forcedHover = await measureExpandedToggleHover([{ name: 'forced-colors', value: 'active' }]);
  check('hovering expanded Pick from page toggle keeps full-opacity Highlight colors in forced-colors mode',
    forcedHover.hovered && forcedHover.expanded === 'true'
      && forcedHover.bg === forcedHover.highlightBg
      && forcedHover.color === forcedHover.highlightText
      && forcedHover.borderColor === forcedHover.highlightBg
      && forcedHover.opacity === 1,
    JSON.stringify(forcedHover));

  await panel.mouse.move(0, 0);
  await panel.emulateMediaFeatures([]);
  await nextFrame();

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
  await nextFrame();
  const focusAfterRefresh = await panel.evaluate(() => document.activeElement?.id || '');
  const refreshed = await panel.$$eval('#page-picker-list .picker-item-btn', (els) => els.map((e) => ({
    name: e.querySelector('.picker-name').textContent,
    pressed: e.getAttribute('aria-pressed'),
  })));
  check('Refresh list discovers new items while keeping existing picks',
    refreshed.length === 4 && refreshed[0].pressed === 'true' && refreshed[3].name === 'Added after scroll',
    JSON.stringify(refreshed));
  check('pressing Enter on Refresh list keeps focus on Refresh list after the scan',
    focusAfterRefresh === 'page-picker-refresh',
    `activeElement=${focusAfterRefresh}`);

  // Same-tab navigation updates the open picker list automatically (item 3).
  await site.click('#next-page-link');
  await site.waitForSelector('#page2-photo');
  await panel.waitForFunction(() => {
    const btns = [...document.querySelectorAll('#page-picker-list .picker-item-btn')];
    return btns.length === 1 && btns[0].querySelector('.picker-name')?.textContent === 'Second page photo';
  }, { timeout: 10000 }).catch(() => {});
  const page2Items = await panel.$$eval('#page-picker-list .picker-item-btn .picker-name', (els) => els.map((e) => e.textContent));
  check('navigating in the same tab clears the old list and scans the new page',
    page2Items.length === 1 && page2Items[0] === 'Second page photo',
    JSON.stringify(page2Items));

  // Long page with >3,000 non-media elements still finds images past the limit (item 2).
  await site.goto(`${SITE}/long-page`, { waitUntil: 'load' });
  await panel.waitForFunction(() => {
    const btns = [...document.querySelectorAll('#page-picker-list .picker-item-btn')];
    return btns.some((b) => b.querySelector('.picker-name')?.textContent === 'Image after 3000 elements');
  }, { timeout: 10000 }).catch(() => {});
  const longItems = await panel.$$eval('#page-picker-list .picker-item-btn .picker-name', (els) => els.map((e) => e.textContent));
  check('image after 3,000 other elements is still found by Pick from page',
    longItems.includes('Image after 3000 elements'),
    JSON.stringify(longItems));

  // Pressing an item in the picker while an Alt+click on it is still measuring does not leave it stuck as busy (item 4).
  await site.goto(`${SITE}/slow-page`, { waitUntil: 'load' });
  await site.waitForSelector('#slow-photo');
  await site.evaluate(() => document.getElementById('slow-photo').decode().catch(() => {}));
  await panel.waitForFunction(() => {
    const btns = [...document.querySelectorAll('#page-picker-list .picker-item-btn')];
    return btns.length === 1 && btns[0].querySelector('.picker-name')?.textContent === 'Slow srcset photo';
  }, { timeout: 10000 }).catch(() => {});
  await site.bringToFront();
  await site.keyboard.down('Alt');
  await site.mouse.click(100, 100);
  await site.keyboard.up('Alt');
  await sleep(100);
  await panel.bringToFront();
  await panel.focus('#page-picker-list .picker-item-btn');
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(() => {
    const btn = document.querySelector('#page-picker-list .picker-item-btn');
    return btn && !btn.hasAttribute('aria-busy');
  }, { timeout: 5000 }).catch(() => {});
  const busyFeedback = await panel.evaluate(() => ({
    busy: document.querySelector('#page-picker-list .picker-item-btn')?.hasAttribute('aria-busy') ?? true,
    status: document.getElementById('page-picker-status')?.textContent || '',
  }));
  await panel.waitForFunction(() => document.querySelector('#page-picker-list .picker-item-btn')?.getAttribute('aria-pressed') === 'true', { timeout: 10000 }).catch(() => {});
  await panel.focus('#page-picker-list .picker-item-btn');
  await panel.keyboard.press('Space');
  await panel.waitForFunction(() => document.querySelector('#page-picker-list .picker-item-btn')?.getAttribute('aria-pressed') === 'false', { timeout: 10000 }).catch(() => {});
  const afterUnpickSlow = await panel.$eval('#page-picker-list .picker-item-btn', (b) => ({
    pressed: b.getAttribute('aria-pressed'),
    busy: b.hasAttribute('aria-busy'),
  }));
  check('item pressed while an Alt+click is still measuring clears busy state and can be removed afterwards',
    !busyFeedback.busy && /checking|being added/i.test(busyFeedback.status) && afterUnpickSlow.pressed === 'false' && !afterUnpickSlow.busy,
    `busyFeedback=${JSON.stringify(busyFeedback)} afterUnpick=${JSON.stringify(afterUnpickSlow)}`);

  // Tabbing through a page that calls history.replaceState() on scroll keeps focus order and skips redundant announcements.
  await site.goto(`${SITE}/scroll-replace`, { waitUntil: 'load' });
  await site.waitForSelector('#post-5 img');
  await site.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));
  await panel.waitForFunction(() => {
    const btns = [...document.querySelectorAll('#page-picker-list .picker-item-btn')];
    return btns.length === 5 && btns[0].querySelector('.picker-name')?.textContent === 'Post 1';
  }, { timeout: 10000 }).catch(() => {});
  await nextFrame();
  await panel.evaluate(() => {
    window.__pickerStatusChanges = [];
    const el = document.getElementById('page-picker-status');
    window.__pickerStatusObserver = new MutationObserver(() => {
      window.__pickerStatusChanges.push(el.textContent);
    });
    window.__pickerStatusObserver.observe(el, { childList: true, characterData: true, subtree: true });
  });
  await panel.focus('#page-picker-refresh');
  const focusedPosts = [];
  for (let i = 0; i < 5; i++) {
    await panel.keyboard.press('Tab');
    await sleep(250);
    focusedPosts.push(await panel.evaluate(() => document.activeElement?.querySelector?.('.picker-name')?.textContent || document.activeElement?.tagName || ''));
  }
  const replaceStateUrl = await site.evaluate(() => location.href);
  const statusChangesDuringScroll = await panel.evaluate(() => {
    window.__pickerStatusObserver?.disconnect();
    return window.__pickerStatusChanges || [];
  });
  check('Tab moves through every item in order on a page that calls history.replaceState() while scrolling',
    focusedPosts.join(',') === 'Post 1,Post 2,Post 3,Post 4,Post 5' && /#post-/.test(replaceStateUrl),
    `focused=${JSON.stringify(focusedPosts)} url=${replaceStateUrl}`);
  check('automatic rescans from history.replaceState() skip status announcements when item count is unchanged',
    statusChangesDuringScroll.length === 0,
    JSON.stringify(statusChangesDuringScroll));

  // Video poster preference, fallback still on missing (404) poster, and deferred still capture for posterless videos.
  await site.goto(`${SITE}/videos-page`, { waitUntil: 'load' });
  await site.waitForFunction(() => {
    const v1 = document.getElementById('poster-video');
    const v2 = document.getElementById('missing-poster-video');
    const v3 = document.getElementById('posterless-video');
    return v1?.videoWidth > 0 && v2?.videoWidth > 0 && v3?.videoWidth > 0;
  }, { timeout: 10000 });
  await panel.waitForFunction(() => {
    const btns = [...document.querySelectorAll('#page-picker-list .picker-item-btn')];
    if (btns.length !== 3) return false;
    const imgs = btns.map((b) => b.querySelector('img'));
    return imgs[0]?.complete && imgs[0]?.naturalWidth > 0
      && /^data:image\/jpeg;base64,/i.test(imgs[1]?.getAttribute('src') || '') && imgs[1]?.complete && imgs[1]?.naturalWidth > 0
      && /^data:image\/jpeg;base64,/i.test(imgs[2]?.getAttribute('src') || '') && imgs[2]?.complete && imgs[2]?.naturalWidth > 0;
  }, { timeout: 10000 }).catch(() => {});
  const videoPreviewItems = await panel.$$eval('#page-picker-list .picker-item-btn', (els) => els.map((e) => {
    const img = e.querySelector('img');
    return {
      name: e.querySelector('.picker-name')?.textContent || '',
      src: img?.getAttribute('src') || '',
      loaded: Boolean(img?.complete && img?.naturalWidth > 0),
    };
  }));
  check('video with poster loads poster thumbnail while posterless video receives deferred JPEG still preview',
    videoPreviewItems.length === 3
      && videoPreviewItems[0].name === 'Poster clip'
      && videoPreviewItems[0].loaded
      && !/^data:/i.test(videoPreviewItems[0].src)
      && videoPreviewItems[2].name === 'Posterless clip'
      && videoPreviewItems[2].loaded
      && /^data:image\/jpeg;base64,/i.test(videoPreviewItems[2].src),
    JSON.stringify(videoPreviewItems));
  check('video whose poster returns 404 falls back to a deferred JPEG still thumbnail',
    videoPreviewItems.length === 3
      && videoPreviewItems[1].name === 'Missing poster clip'
      && videoPreviewItems[1].loaded
      && /^data:image\/jpeg;base64,/i.test(videoPreviewItems[1].src),
    JSON.stringify(videoPreviewItems[1]));

  // More than 20 videos without a poster all receive deferred JPEG still thumbnails.
  await site.goto(`${SITE}/many-videos-page`, { waitUntil: 'load' });
  await site.waitForFunction(() => {
    const vids = [...document.querySelectorAll('video')];
    return vids.length === 25 && vids.every((v) => v.videoWidth > 0);
  }, { timeout: 10000 });
  await panel.waitForFunction(() => {
    const btns = [...document.querySelectorAll('#page-picker-list .picker-item-btn')];
    return btns.length === 25 && btns.every((b) => {
      const img = b.querySelector('img');
      return /^data:image\/jpeg;base64,/i.test(img?.getAttribute('src') || '') && img?.complete && img?.naturalWidth > 0;
    });
  }, { timeout: 15000 }).catch(() => {});
  const manyVideoThumbs = await panel.$$eval('#page-picker-list .picker-item-btn', (els) => els.map((e) => {
    const img = e.querySelector('img');
    return {
      isDataJpeg: /^data:image\/jpeg;base64,/i.test(img?.getAttribute('src') || ''),
      loaded: Boolean(img?.complete && img?.naturalWidth > 0),
    };
  }));
  const loadedManyCount = manyVideoThumbs.filter((x) => x.isDataJpeg && x.loaded).length;
  check('more than 20 posterless videos all receive deferred JPEG still thumbnails',
    manyVideoThumbs.length === 25 && loadedManyCount === 25,
    `total=${manyVideoThumbs.length} loaded=${loadedManyCount}`);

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
}

runner.finish();
