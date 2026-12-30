// Offline end-to-end test of the side panel itself: its layout at several
// widths, the numbering and help menus, and what the controls do. A local
// server makes its own images, and one large file it sends slowly.
// [guard] checks behaviour the panel had before its redesign in 1.7.0, [new]
// what came with the redesign.
// Setup: npm install   Run: node panel-offline.mjs
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { E2E_DIR, createRunner, launchExtension, nextFrame as waitNextFrame, openPanel, requireChrome, sleep } from './harness.mjs';

// Outside the repo: a synced folder (Dropbox) can lock a profile and fail the next run's cleanup.
const SHOTS = path.join(E2E_DIR, 'shots');
const CHROME = await requireChrome();
const runner = createRunner();
const { check, checkSteps } = runner;

// ------------------------------------------------------------ server
function png(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(width).fill(Buffer.from([r, g, b])))]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const images = Array.from({ length: 12 }, (_, i) => png(300 + i * 20, 400 - i * 15, [20 * i, 120, 255 - 20 * i]));
// An MP4 only by its first bytes: large enough for the "keep this panel open" note, and sent slowly.
const LARGE = 12 * 1024 * 1024;
const large = Buffer.alloc(LARGE);
large.writeUInt32BE(24, 0);
large.write('ftypisom', 4, 'latin1');
large.write('isommp42', 16, 'latin1');
large.writeUInt32BE(LARGE - 24, 24);
large.write('free', 28, 'latin1');

let flakyMode = 'ok';
const flakyPending = [];
const sendFlakyError = (res) => {
  res.writeHead(500, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>flaky.png</title>');
};
const releaseFlaky = (mode) => {
  flakyMode = mode;
  while (flakyPending.length) {
    const res = flakyPending.shift();
    if (res.destroyed) continue;
    if (mode === 'error') {
      sendFlakyError(res);
    } else {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(images[0]);
    }
  }
};

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const image = /^\/img(\d+)\.png$/.exec(pathname);
  if (image) {
    res.writeHead(200, { 'content-type': 'image/png' });
    return res.end(images[image[1] - 1]);
  }
  if (pathname === '/flaky.png' || pathname === '/slow.png') {
    if (flakyMode === 'hold') {
      flakyPending.push(res);
      return;
    }
    if (flakyMode === 'error') return sendFlakyError(res);
    res.writeHead(200, { 'content-type': 'image/png' });
    return res.end(images[0]);
  }
  if (pathname === '/picker-page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end('<!doctype html><title>Picker page</title><img id="p1" alt="First sample" src="/img1.png" width="300" height="400">');
  }
  if (pathname === '/large.mp4') {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': LARGE });
    let at = 0;
    const next = () => {
      if (res.destroyed) return;
      if (at >= LARGE) return res.end();
      res.write(large.subarray(at, at += 256 * 1024));
      setTimeout(next, 60);
    };
    return next();
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

// ------------------------------------------------------------ browser
await fs.mkdir(SHOTS, { recursive: true });
const { browser, sw, extId, close } = await launchExtension({ chrome: CHROME });

try {
  const urls = [...images.map((_, i) => `${BASE}/img${i + 1}.png`), `${BASE}/large.mp4`];
  const windowId = await sw.evaluate(async (list) => {
    const w = await chrome.windows.create({ url: list[0], width: 1000, height: 800 });
    for (const u of list.slice(1)) await chrome.tabs.create({ windowId: w.id, url: u, active: false });
    return w.id;
  }, urls);
  const highlight = (tabs) => sw.evaluate((w, t) => chrome.tabs.highlight({ windowId: w, tabs: t }), windowId, tabs);
  const TWELVE = images.map((_, i) => i);
  await highlight(TWELVE);

  const panel = await openPanel(browser, sw, extId, windowId, { height: 800, viewport: null });
  await panel.evaluate(() => chrome.storage.local.set({ settings: { prefix: 'House', separator: '_', start: 1, digits: 2 } }));
  await panel.reload();

  const text = (sel) => panel.$eval(sel, (e) => e.textContent);
  const visible = (sel) => panel.$eval(sel, (e) => e.checkVisibility());
  const names = () => panel.$$eval('#grid .fname', (els) => els.map((e) => e.textContent));
  const size = async (width, height = 700) => {
    await panel.setViewport({ width, height });
    await sleep(150);
  };
  const nextFrame = () => waitNextFrame(panel);
  const settled = (count) => panel.waitForFunction((n) => {
    const tiles = [...document.querySelectorAll('#grid .tile')];
    return tiles.length === n && tiles.every((t) => !t.classList.contains('loading'));
  }, { timeout: 15000 }, count).then(nextFrame);
  const setPrefix = async (prefix) => {
    await panel.click('#prefix', { count: 3 });
    await panel.keyboard.press('Backspace');
    if (prefix) await panel.type('#prefix', prefix);
    await nextFrame();
  };
  /** Height of the bottom bar, and whether it holds the name and the folder as well as Download. */
  const bar = () => panel.$eval('.actions', (e) => ({
    height: e.getBoundingClientRect().height,
    whole: ['#prefix', '#choose-folder', '#download'].every((sel) => e.querySelector(sel)),
  }));
  const folderFiles = (name) => panel.evaluate(async (n) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(n, { create: true });
    const out = {};
    for await (const [file, h] of dir.entries()) out[file] = (await h.getFile()).size;
    return out;
  }, name);
  /** Closes whatever a failed check left open, so the next one starts clean. */
  const closeMenus = () => panel.evaluate(() => {
    for (const p of document.querySelectorAll('[popover]')) p.hidePopover();
    for (const d of document.querySelectorAll('dialog[open]')) d.close('cancel');
  });
  await settled(12);

  // ---------------------------------------------------------------- layout
  await size(360);
  await checkSteps('[new] 360×700, 12 tiles: Download stays in the window and only the grid scrolls', async () => {
    const at = () => panel.evaluate(() => {
      const inside = (sel) => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight;
      };
      return { download: inside('#download'), lastTile: inside('#grid .tile:last-child'), page: document.documentElement.scrollHeight - innerHeight };
    });
    const before = await at();
    await panel.$eval('#grid .tile:last-child', (e) => e.scrollIntoView({ block: 'end' }));
    const after = await at();
    await panel.$eval('#grid .tile', (e) => e.scrollIntoView({ block: 'end' }));
    return { ok: before.download && !before.lastTile && after.download && after.lastTile && after.page <= 0, detail: JSON.stringify({ before, after }) };
  });

  const columns = {};
  for (const width of [380, 460, 700]) {
    await size(width);
    columns[width] = await panel.$eval('#grid', (e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  }
  check('[new] 2 columns at 380 px, 3 at 460 px, 4 at 700 px', columns[380] === 2 && columns[460] === 3 && columns[700] === 4, JSON.stringify(columns));

  await size(700);
  const rowOf = (sel) => panel.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; });
  check('[new] 700 px wide: Download is beside the prefix', Math.abs(await rowOf('#download') - await rowOf('#prefix')) < 12);

  await size(360);
  await checkSteps('[new] separator, start and digits are behind the numbering button', async () => {
    const closed = [await visible('#separator'), await visible('#start'), await visible('#digits')];
    await panel.click('#numbering-button');
    const open = [await visible('#separator'), await visible('#start'), await visible('#digits')];
    return { ok: !closed.includes(true) && !open.includes(false), detail: `closed ${closed}, open ${open}` };
  });
  await checkSteps('[new] numbering menu: a change updates the names, and the warning it causes stays in view', async () => {
    await panel.click('#digits label:nth-child(1)');
    await panel.select('#separator', '-');
    const first = (await names())[0];
    // The menu moves up when the browser next lays out the page, so wait for it.
    const clear = await panel.waitForFunction(() => document.querySelector('#numbering').getBoundingClientRect().bottom
      <= document.querySelector('#name-warning').getBoundingClientRect().top, { timeout: 5000, polling: 50 }).then(() => true, () => false);
    return { ok: first === 'House-1.png' && await visible('#name-warning') && clear, detail: `${first}, menu clear of the warning: ${clear}` };
  });
  await checkSteps('[new] numbering menu: Escape and a click outside close it', async () => {
    await panel.keyboard.press('Escape');
    const afterEscape = await visible('#digits');
    await panel.click('#numbering-button');
    const reopened = await visible('#digits');
    await panel.click('#counts');
    return { ok: !afterEscape && reopened && !(await visible('#digits')), detail: `after Escape ${afterEscape}, reopened ${reopened}` };
  });
  await closeMenus();

  check('[guard] more files than the digits allow gives a warning', await visible('#name-warning') && /more than 1 digit/.test(await text('#name-warning')), await text('#name-warning'));
  await panel.evaluate(() => chrome.storage.local.set({ settings: { prefix: 'House', separator: '_', start: 1, digits: 2 } }));
  await panel.reload();
  await settled(12);

  const idle = await bar();
  check('[new] bottom bar is at most 96 px high when idle', idle.whole && idle.height <= 96, JSON.stringify(idle));

  await setPrefix('A prefix too long for the preview line');
  const preview = await panel.$eval('#name-preview', (e) => ({ cut: e.scrollWidth > e.clientWidth, text: e.textContent, tooltip: e.title }));
  check('[new] a cut-off name preview is whole in its tooltip', preview.cut && /_12\.png/.test(preview.tooltip) && preview.tooltip === preview.text, preview.tooltip);
  await setPrefix('');
  check('[guard] an empty prefix gives 01.png', (await names())[0] === '01.png', (await names())[0]);
  await setPrefix('House');

  await checkSteps('[new] help button shows the shortcuts', async () => {
    const before = await visible('#help');
    await panel.click('#help-button');
    const shown = await panel.$eval('#help', (e) => (e.checkVisibility() ? e.innerText : ''));
    await panel.keyboard.press('Escape');
    return { ok: !before && /number button/i.test(shown) && /arrow/i.test(shown) && /Alt\+click/.test(shown) && !(await visible('#help')), detail: shown.replace(/\n+/g, ' | ').slice(0, 140) };
  });
  await closeMenus();

  // ---------------------------------------------------------------- scrolling with the keyboard, system settings
  // Measured by where the tiles are, so it doesn't matter what scrolls.
  const gridTop = () => panel.$eval('#grid', (e) => e.getBoundingClientRect().top);
  const toTop = () => panel.$eval('#grid .tile', (e) => e.scrollIntoView({ block: 'end' }));
  async function scrollsWith(keys) {
    const stuck = [];
    for (const key of keys) {
      const from = await gridTop();
      await panel.keyboard.press(key);
      let moved = false;
      for (let i = 0; i < 30 && !moved; i++) { await sleep(50); moved = await gridTop() !== from; }
      if (!moved) stuck.push(key);
      await sleep(250); // smooth scrolling ends
    }
    return stuck;
  }
  await toTop();
  await panel.evaluate(() => document.activeElement.blur());
  let stuck = await scrollsWith(['PageDown', 'PageUp', 'End', 'Home', 'ArrowDown', 'ArrowUp', 'Space']);
  check('[guard] scroll keys move the grid when nothing has the focus', stuck.length === 0, `stuck: ${stuck.join(', ') || 'none'}`);
  await toTop();
  await panel.focus('#toggle-all');
  stuck = await scrollsWith(['PageDown', 'PageUp', 'End', 'Home', 'ArrowDown', 'ArrowUp']);
  check('[guard] scroll keys move the grid from a button, which keeps the focus',
    stuck.length === 0 && await panel.evaluate(() => document.activeElement.id === 'toggle-all'), `stuck: ${stuck.join(', ') || 'none'}`);
  await panel.focus('#prefix');
  stuck = await scrollsWith(['PageDown', 'PageUp']);
  const stays = await scrollsWith(['Home', 'ArrowDown', 'End']);
  check('[new] in the prefix field, Page Up and Page Down move the grid and the other keys do not', stuck.length === 0 && stays.length === 3, `stuck: ${stuck.join(', ') || 'none'}; stay: ${stays.join(', ')}`);
  await panel.click('#numbering-button');
  const inMenu = await scrollsWith(['PageDown', 'End']);
  check('[new] scroll keys leave the grid alone while a menu is open', inMenu.length === 2, `stay: ${inMenu.join(', ')}`);
  await closeMenus();
  await toTop();

  const cdp = await panel.createCDPSession();
  const emulate = (name, value) => cdp.send('Emulation.setEmulatedMedia', { features: [{ name, value }] });
  await emulate('forced-colors', 'active');
  const blank = await panel.evaluate(() => {
    const colour = (e, pseudo) => getComputedStyle(e, pseudo).backgroundColor;
    const icons = [...document.querySelectorAll('.top .icon, .actions .icon')].map((e) => [e.classList[1], colour(e), colour(e.closest('button, header'))]);
    const download = document.querySelector('#download');
    icons.push(['download', colour(download, '::before'), colour(download)]);
    const numBtn = document.querySelector('#grid .tile .num-button');
    icons.push(['num-button', colour(numBtn), colour(numBtn.closest('.tile'))]);
    return icons.filter(([, icon, behind]) => icon === behind).map(([name]) => name);
  });
  check('[new] icons are drawn in a high-contrast theme', blank.length === 0, `blank: ${blank.join(', ') || 'none'}`);

  const chosen = await panel.evaluate(() => {
    const look = (e) => getComputedStyle(e).backgroundColor;
    const [off, on] = [':not(:checked)', ':checked'].map((state) => look(document.querySelector(`#digits input${state} + span`)));
    const track = document.querySelector('.switch-track');
    const box = document.querySelector('#use-all');
    const before = look(track);
    const outlined = parseFloat(getComputedStyle(track).borderTopWidth) > 0;
    box.checked = true;
    const after = look(track);
    box.checked = false;
    return { digits: on !== off, switchOutlined: outlined, switchChanges: before !== after };
  });
  check('[new] chosen values show in a high-contrast theme', Object.values(chosen).every(Boolean), JSON.stringify(chosen));

  await panel.focus('#numbering-button');
  await panel.keyboard.press('Enter');
  await panel.focus('#digits input:checked');
  const ring = await panel.$eval('#digits input:checked + span', (e) => {
    const { outlineStyle, outlineColor, color } = getComputedStyle(e);
    return { outlineStyle, outlineColor, color };
  });
  check('[new] the focus ring on a chosen value is as clear as its text in a high-contrast theme', ring.outlineStyle === 'solid' && ring.outlineColor === ring.color, JSON.stringify(ring));
  await closeMenus();

  await emulate('prefers-reduced-motion', 'reduce');
  const moving = await panel.evaluate(() => [['.tile'], ['.switch-track'], ['.switch-track', '::after'], ['.progress-fill']]
    .filter(([sel, pseudo]) => getComputedStyle(document.querySelector(sel), pseudo).transitionProperty !== 'none').map((x) => x.join('')));
  check('[new] no transitions under reduced motion', moving.length === 0, moving.join(', '));
  const loadingAnim = await panel.evaluate(() => {
    const tile = document.querySelector('#grid .tile');
    const wasLoading = tile.classList.contains('loading');
    tile.classList.add('loading');
    const style = getComputedStyle(tile.querySelector('.thumb'), '::after');
    const result = { animationName: style.animationName, borderTopStyle: style.borderTopStyle };
    tile.classList.toggle('loading', wasLoading);
    return result;
  });
  check('[new] no animations under reduced motion', loadingAnim.animationName === 'none', JSON.stringify(loadingAnim));
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });

  // ---------------------------------------------------------------- ticking and moving with the keyboard
  const tileA11y = await panel.evaluate(() => {
    const tiles = [...document.querySelectorAll('#grid .tile')];
    const outerTabIndex = tiles.some((t) => t.hasAttribute('tabindex'));
    const box = document.querySelector('#grid .tile:nth-child(2) input[type=checkbox]');
    return {
      outerTabIndex,
      labelBefore: box.getAttribute('aria-label') || '',
      infoText: document.querySelector('#grid .tile:nth-child(2) .info').textContent,
    };
  });
  check('[new] tiles have no outer tabindex and checkbox aria-label names title, planned file name, and metadata',
    !tileA11y.outerTabIndex && /img2\.png/.test(tileA11y.labelBefore) && /House_02\.png/.test(tileA11y.labelBefore) && tileA11y.labelBefore.includes(tileA11y.infoText),
    JSON.stringify(tileA11y));

  await panel.focus('#grid .tile:nth-child(2) input[type=checkbox]');
  await panel.keyboard.press('Space');
  const unticked = (await names())[1];
  const labelSkipped = await panel.$eval('#grid .tile:nth-child(2) input[type=checkbox]', (e) => e.getAttribute('aria-label') || '');
  await panel.keyboard.press('Space');
  const labelReticked = await panel.$eval('#grid .tile:nth-child(2) input[type=checkbox]', (e) => e.getAttribute('aria-label') || '');
  check('[guard] Space on a focused tile unticks and ticks it', unticked === 'Skipped' && (await names())[1] === 'House_02.png', `${unticked}, ${(await names())[1]}`);
  check('[new] checkbox aria-label updates immediately between Skipped and planned file name',
    /Skipped/.test(labelSkipped) && !/House_02\.png/.test(labelSkipped) && /House_02\.png/.test(labelReticked),
    `${labelSkipped} -> ${labelReticked}`);

  const politeAnnouncement = async () => {
    await nextFrame();
    await nextFrame();
    return panel.$eval('[data-announcer] [role="status"][aria-live="polite"]', (e) => e.textContent);
  };
  const second = await panel.$eval('#grid .tile:nth-child(2)', (e) => e.dataset.key);
  await panel.keyboard.down('Alt');
  await panel.keyboard.press('ArrowRight');
  await panel.keyboard.up('Alt');
  const moved = await panel.evaluate(() => ({
    third: document.querySelector('#grid .tile:nth-child(3)').dataset.key,
    focused: document.activeElement.closest('.tile')?.dataset.key,
    tag: document.activeElement.tagName,
  }));
  check('[guard] Alt+arrow moves the tile and keeps its focus', moved.third === second && moved.focused === second && moved.tag === 'INPUT', JSON.stringify(moved));
  const moveAnnouncement = await politeAnnouncement();
  check('[new] Alt+arrow announces position and file name',
    moveAnnouncement === 'Moved to position 3 of 12, House_03.png.',
    JSON.stringify(moveAnnouncement));

  for (const width of [360, 460]) {
    await size(width);
    const fit = await panel.evaluate(() => {
      const c = document.querySelector('#counts');
      const r = c.getBoundingClientRect();
      const next = document.querySelector('#reset-order').getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(c);
      const drawn = range.getBoundingClientRect();
      return {
        reset: document.querySelector('#reset-order').checkVisibility(), sameBar: next.top < r.bottom,
        whole: c.scrollWidth <= c.clientWidth && c.scrollHeight <= c.clientHeight && drawn.right <= next.left && drawn.right <= innerWidth,
      };
    });
    check(`[new] counts line is whole at ${width} px, in one bar with "Reset order"`, fit.reset && fit.sameBar && fit.whole, `${JSON.stringify(fit)} ${await text('#counts')}`);
  }
  await size(360);
  await panel.focus('#reset-order');
  await panel.keyboard.press('Enter');
  const resetAnnouncement = await politeAnnouncement();
  const afterReset = await panel.evaluate(() => ({
    resetHidden: document.querySelector('#reset-order').hidden,
    activeId: document.activeElement?.id || null,
  }));
  check('[new] Reset order is announced', resetAnnouncement === 'Order reset.', JSON.stringify(resetAnnouncement));
  check('[new] Reset order via keyboard hides itself and moves focus to #toggle-all',
    afterReset.resetHidden && afterReset.activeId === 'toggle-all',
    JSON.stringify(afterReset));

  await checkSteps('[new] holding Enter on Reset order does not press #toggle-all as well', async () => {
    const ticked = () => panel.$$eval('#grid input[type=checkbox]:checked', (els) => els.length);
    await panel.focus('#grid .tile:nth-child(1) input[type=checkbox]');
    await panel.keyboard.down('Alt');
    await panel.keyboard.press('ArrowRight');
    await panel.keyboard.up('Alt');
    await nextFrame();
    const before = await ticked();
    await panel.focus('#reset-order');
    // A second down without an up is what a held key sends.
    await panel.keyboard.down('Enter');
    await panel.keyboard.down('Enter');
    await panel.keyboard.up('Enter');
    await nextFrame();
    const after = await ticked();
    const resetHidden = await panel.$eval('#reset-order', (e) => e.hidden);
    const activeId = await panel.evaluate(() => document.activeElement?.id);
    // Leave every item ticked for the checks that follow, even when this one fails.
    if (after === 0) await panel.click('#toggle-all');
    return {
      ok: before === 12 && after === before && resetHidden && activeId === 'toggle-all',
      detail: JSON.stringify({ before, after, resetHidden, activeId }),
    };
  });

  await panel.focus('#grid .tile:nth-child(1) input[type=checkbox]');
  await panel.keyboard.down('Alt');
  await panel.keyboard.press('ArrowLeft');
  await panel.keyboard.up('Alt');
  const firstBoundary = await politeAnnouncement();
  await panel.focus('#grid .tile:last-child input[type=checkbox]');
  await panel.keyboard.down('Alt');
  await panel.keyboard.press('ArrowRight');
  await panel.keyboard.up('Alt');
  const lastBoundary = await politeAnnouncement();
  check('[new] Alt+arrow at the first and last place announces it',
    firstBoundary === 'Already first, House_01.png.' && lastBoundary === 'Already last, House_12.png.',
    JSON.stringify({ firstBoundary, lastBoundary }));
  await toTop();

  // Clicking a tile's picture focuses its control without toggling it, and dragging still works.
  await panel.evaluate(() => document.activeElement?.blur());
  const clickedKey = await panel.$eval('#grid .tile:nth-child(2)', (e) => e.dataset.key);
  await panel.click('#grid .tile:nth-child(2) .thumb');
  const afterThumbClick = await panel.evaluate(() => ({
    name: document.querySelector('#grid .tile:nth-child(2) .fname').textContent,
    checked: document.querySelector('#grid .tile:nth-child(2) input[type=checkbox]').checked,
    focused: document.activeElement.closest('.tile')?.dataset.key,
    tag: document.activeElement.tagName,
  }));
  check('[new] clicking a tile picture focuses its checkbox without changing the tick',
    afterThumbClick.name === 'House_02.png' && afterThumbClick.checked && afterThumbClick.focused === clickedKey && afterThumbClick.tag === 'INPUT',
    JSON.stringify(afterThumbClick));

  await panel.keyboard.down('Alt');
  await panel.keyboard.press('ArrowRight');
  await panel.keyboard.up('Alt');
  const movedAfterClick = await panel.evaluate(() => ({
    third: document.querySelector('#grid .tile:nth-child(3)').dataset.key,
    focused: document.activeElement.closest('.tile')?.dataset.key,
    tag: document.activeElement.tagName,
  }));
  check('[new] clicking a tile picture then pressing Alt+arrow moves the tile and keeps focus in it',
    movedAfterClick.third === clickedKey && movedAfterClick.focused === clickedKey && movedAfterClick.tag === 'INPUT',
    JSON.stringify(movedAfterClick));

  await panel.keyboard.press('Space');
  const untickedAfterClick = (await names())[2];
  await panel.keyboard.press('Space');
  check('[new] clicking a tile picture then pressing Space unticks it',
    untickedAfterClick === 'Skipped' && (await names())[2] === 'House_03.png',
    `${untickedAfterClick}, ${(await names())[2]}`);
  await panel.click('#reset-order');

  const firstDragKey = await panel.$eval('#grid .tile:nth-child(1)', (e) => e.dataset.key);
  const dragPoints = await panel.evaluate(() => {
    const a = document.querySelector('#grid .tile:nth-child(1) .thumb').getBoundingClientRect();
    const b = document.querySelector('#grid .tile:nth-child(2)').getBoundingClientRect();
    return {
      from: { x: a.left + a.width / 2, y: a.top + a.height / 2 },
      to: { x: b.left + b.width * 0.75, y: b.top + b.height / 2 },
    };
  });
  await panel.mouse.move(dragPoints.from.x, dragPoints.from.y);
  await panel.mouse.down();
  await panel.mouse.move(dragPoints.to.x, dragPoints.to.y, { steps: 12 });
  await panel.mouse.up();
  await nextFrame();
  const afterDrag = await panel.$$eval('#grid .tile', (els) => els.slice(0, 2).map((e) => e.dataset.key));
  check('[guard] dragging a tile still reorders the grid',
    afterDrag[1] === firstDragKey,
    JSON.stringify({ expectedSecond: firstDragKey, firstTwo: afterDrag }));
  await panel.click('#reset-order');

  // ---------------------------------------------------------------- single-pointer reorder popover (WCAG 2.5.7 / 2.5.8)
  await checkSteps('[new] clicking .num-button opens #tile-reorder-menu in viewport, moves focus in, and disables first-slot boundaries', async () => {
    await panel.click('#grid .tile:nth-child(1) .num-button');
    await nextFrame();
    const state = await panel.evaluate(() => {
      const menu = document.querySelector('#tile-reorder-menu');
      const r = menu.getBoundingClientRect();
      return {
        open: menu.matches(':popover-open'),
        inView: r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1,
        focusInMenu: menu.contains(document.activeElement),
        earlierDisabled: document.querySelector('#reorder-earlier').disabled,
        firstDisabled: document.querySelector('#reorder-first').disabled,
        laterDisabled: document.querySelector('#reorder-later').disabled,
        lastDisabled: document.querySelector('#reorder-last').disabled,
        posValue: document.querySelector('#reorder-position').value,
        posCount: document.querySelector('#reorder-position').options.length,
      };
    });
    const ok = state.open && state.inView && state.focusInMenu
      && state.earlierDisabled && state.firstDisabled && !state.laterDisabled && !state.lastDisabled
      && state.posValue === '1' && state.posCount === 12;
    return { ok, detail: JSON.stringify(state) };
  });

  const inReorderMenu = await scrollsWith(['PageDown', 'End']);
  check('[new] scroll keys leave the grid alone while #tile-reorder-menu is open', inReorderMenu.length === 2, `stay: ${inReorderMenu.join(', ')}`);

  await checkSteps('[new] reorder popover moves item via Move later, Move to last, Position, Move earlier, and announces once', async () => {
    const firstKey = await panel.$eval('#grid .tile:nth-child(1)', (e) => e.dataset.key);
    await panel.click('#reorder-later');
    const afterLaterAnn = await politeAnnouncement();
    const afterLater = await panel.evaluate(() => ({
      secondKey: document.querySelector('#grid .tile:nth-child(2)').dataset.key,
      num: document.querySelector('#grid .tile:nth-child(2) .num').textContent,
      fname: document.querySelector('#grid .tile:nth-child(2) .fname').textContent,
      resetVisible: document.querySelector('#reset-order').checkVisibility(),
      preview: document.querySelector('#name-preview').textContent,
      pos: document.querySelector('#reorder-position').value,
    }));

    await panel.click('#reorder-last');
    const afterLastAnn = await politeAnnouncement();
    const afterLast = await panel.evaluate(() => ({
      lastKey: document.querySelector('#grid .tile:last-child').dataset.key,
      laterDisabled: document.querySelector('#reorder-later').disabled,
      lastDisabled: document.querySelector('#reorder-last').disabled,
      earlierDisabled: document.querySelector('#reorder-earlier').disabled,
      firstDisabled: document.querySelector('#reorder-first').disabled,
      focusStillInMenu: document.querySelector('#tile-reorder-menu').contains(document.activeElement),
    }));

    await panel.select('#reorder-position', '3');
    const afterSelectAnn = await politeAnnouncement();
    const thirdKey = await panel.$eval('#grid .tile:nth-child(3)', (e) => e.dataset.key);

    await panel.click('#reorder-first');
    const afterFirstAnn = await politeAnnouncement();
    const backFirstKey = await panel.$eval('#grid .tile:nth-child(1)', (e) => e.dataset.key);

    const ok = afterLater.secondKey === firstKey && afterLater.num === '2' && afterLater.fname === 'House_02.png'
      && afterLater.resetVisible && /House_01\.png/.test(afterLater.preview) && afterLater.pos === '2'
      && afterLaterAnn === 'Moved to position 2 of 12, House_02.png.'
      && afterLast.lastKey === firstKey && afterLast.laterDisabled && afterLast.lastDisabled
      && !afterLast.earlierDisabled && !afterLast.firstDisabled && afterLast.focusStillInMenu
      && afterLastAnn === 'Moved to position 12 of 12, House_12.png.'
      && thirdKey === firstKey && afterSelectAnn === 'Moved to position 3 of 12, House_03.png.'
      && backFirstKey === firstKey && afterFirstAnn === 'Moved to position 1 of 12, House_01.png.';
    return { ok, detail: JSON.stringify({ afterLater, afterLaterAnn, afterLast, afterLastAnn, afterSelectAnn, afterFirstAnn }) };
  });

  await checkSteps('[new] closing #tile-reorder-menu with Escape restores focus to triggering .num-button', async () => {
    const expectedKey = await panel.$eval('#grid .tile:nth-child(1)', (e) => e.dataset.key);
    await panel.keyboard.press('Escape');
    await nextFrame();
    const res = await panel.evaluate(() => ({
      open: document.querySelector('#tile-reorder-menu').matches(':popover-open'),
      isNumBtn: document.activeElement?.classList?.contains('num-button') || false,
      key: document.activeElement?.closest?.('.tile')?.dataset.key || '',
    }));
    return { ok: !res.open && res.isNumBtn && res.key === expectedKey, detail: JSON.stringify(res) };
  });

  await checkSteps('[new] unticked item shows reorder icon and can be reordered via .num-button', async () => {
    await panel.click('#grid .tile:nth-child(2) input[type=checkbox]');
    await nextFrame();
    const before = await panel.evaluate(() => {
      const tile = document.querySelector('#grid .tile:nth-child(2)');
      const btn = tile.querySelector('.num-button');
      const icon = tile.querySelector('.reorder-icon');
      return {
        key: tile.dataset.key,
        numText: tile.querySelector('.num').textContent,
        numbered: btn.classList.contains('numbered'),
        iconVisible: icon.checkVisibility(),
      };
    });
    await panel.click('#grid .tile:nth-child(2) .num-button');
    await panel.click('#reorder-earlier');
    await panel.keyboard.press('Escape');
    const firstKey = await panel.$eval('#grid .tile:nth-child(1)', (e) => e.dataset.key);
    await panel.click('#grid .tile:nth-child(1) input[type=checkbox]');
    await panel.click('#reset-order');
    const ok = before.numText === '' && !before.numbered && before.iconVisible && firstKey === before.key;
    return { ok, detail: JSON.stringify({ before, firstKey }) };
  });

  await checkSteps('[new] numbered .num-button aria-label starts with visible .num text under Start at 0 and after unticking tile 1', async () => {
    const inspectLabels = () => panel.evaluate(() => {
      const numbered = [...document.querySelectorAll('#grid .num-button.numbered')];
      const mismatches = numbered
        .map((btn) => ({ num: btn.querySelector('.num').textContent.trim(), label: btn.getAttribute('aria-label') || '' }))
        .filter(({ num, label }) => !num || !label.startsWith(`${num}, `));
      const unnumbered = [...document.querySelectorAll('#grid .num-button:not(.numbered)')]
        .map((btn) => ({ num: btn.querySelector('.num').textContent.trim(), label: btn.getAttribute('aria-label') || '' }));
      return { numberedCount: numbered.length, mismatches, unnumbered };
    });

    await panel.click('#numbering-button');
    await panel.click('input[name=start][value="0"]');
    await closeMenus();
    await nextFrame();
    const startAt0 = await inspectLabels();

    await panel.click('#grid .tile:nth-child(1) input[type=checkbox]');
    await nextFrame();
    const startAt0Unticked = await inspectLabels();

    await panel.click('#numbering-button');
    await panel.click('input[name=start][value="1"]');
    await closeMenus();
    await nextFrame();
    const startAt1Unticked = await inspectLabels();

    await panel.click('#grid .tile:nth-child(1) input[type=checkbox]');
    await nextFrame();

    const ok = startAt0.numberedCount === 12 && startAt0.mismatches.length === 0 && startAt0.unnumbered.length === 0
      && startAt0Unticked.numberedCount === 11 && startAt0Unticked.mismatches.length === 0
      && startAt0Unticked.unnumbered.length === 1 && startAt0Unticked.unnumbered[0].num === ''
      && startAt0Unticked.unnumbered[0].label.startsWith('Change save order, ')
      && startAt1Unticked.numberedCount === 11 && startAt1Unticked.mismatches.length === 0
      && startAt1Unticked.unnumbered.length === 1 && startAt1Unticked.unnumbered[0].num === ''
      && startAt1Unticked.unnumbered[0].label.startsWith('Change save order, ');
    return { ok, detail: JSON.stringify({ startAt0, startAt0Unticked, startAt1Unticked }) };
  });

  await checkSteps('[new] .num-button and #tile-reorder-menu controls meet 24x24px target size across 2, 3, and 4 columns', async () => {
    const results = {};
    for (const width of [380, 460, 700]) {
      await size(width);
      await panel.click('#grid .tile:nth-child(1) .num-button');
      await nextFrame();
      results[width] = await panel.evaluate(() => {
        const minSize = (els) => els.reduce((acc, el) => {
          const r = el.getBoundingClientRect();
          return { w: Math.min(acc.w, r.width), h: Math.min(acc.h, r.height) };
        }, { w: Infinity, h: Infinity });
        const buttons = minSize([...document.querySelectorAll('#grid .num-button')]);
        const controls = minSize([...document.querySelectorAll('#tile-reorder-menu button, #tile-reorder-menu select')]);
        return { buttons, controls };
      });
      await panel.keyboard.press('Escape');
    }
    await size(360);
    const ok = Object.values(results).every((r) => r.buttons.w >= 24 && r.buttons.h >= 24 && r.controls.w >= 24 && r.controls.h >= 24);
    return { ok, detail: JSON.stringify(results) };
  });
  await closeMenus();

  // ---------------------------------------------------------------- folder
  check('[new] no folder message before anything went wrong', !(await visible('#folder-hint')) || !(await text('#folder-hint')), await text('#folder-hint'));
  await panel.evaluate(() => {
    window.pickerCalls = 0;
    window.showDirectoryPicker = async () => {
      window.pickerCalls++;
      return (await navigator.storage.getDirectory()).getDirectoryHandle('Picked', { create: true });
    };
  });
  await highlight([0, 1, 2]);
  await sleep(400);
  await settled(3);
  await panel.click('#download');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 15000 });
  let files = await folderFiles('Picked');
  check('[guard] Download with no folder opens the picker and then saves, in one click',
    (await panel.evaluate(() => window.pickerCalls)) === 1 && Object.keys(files).sort().join(',') === 'House_01.png,House_02.png,House_03.png', Object.keys(files).join(','));
  const marked = () => panel.$eval('#summary-title', (e) => getComputedStyle(e, '::before').content !== 'none');
  check('[new] a save without failures gets the success mark', await marked());
  check('[new] progress is gone when the save has ended', !(await visible('#progress')) && await visible('#download'));
  await panel.click('#summary-dialog button[value=close]');
  await checkSteps('[new] folder button shows the folder and says what it does', async () => {
    const label = await panel.$eval('#choose-folder', (e) => e.getAttribute('aria-label') || '');
    const inside = await panel.$eval('#choose-folder', (e) => e.querySelector('#folder-name')?.textContent);
    return { ok: inside === 'Picked' && /Picked.*Change/.test(label), detail: `${inside} / ${label}` };
  });

  // ---------------------------------------------------------------- existing files
  await checkSteps('[new] cancelling #conflict-dialog with Escape or Cancel restores keyboard focus to #download', async () => {
    const beforeFiles = Object.keys(await folderFiles('Picked')).sort().join(',');
    await panel.focus('#download');
    await panel.keyboard.press('Enter');
    await panel.waitForSelector('#conflict-dialog[open]', { timeout: 10000 });
    await panel.keyboard.press('Escape');
    await panel.waitForFunction(() => !document.querySelector('#conflict-dialog').open, { timeout: 5000 });
    await nextFrame();
    const afterEscape = await panel.evaluate(() => ({
      downloadDisabled: document.querySelector('#download').disabled,
      activeTag: document.activeElement?.tagName,
      activeId: document.activeElement?.id || null,
    }));

    await panel.keyboard.press('Enter');
    await panel.waitForSelector('#conflict-dialog[open]', { timeout: 10000 });
    await panel.focus('#conflict-dialog button[value=cancel]');
    await panel.keyboard.press('Enter');
    await panel.waitForFunction(() => !document.querySelector('#conflict-dialog').open, { timeout: 5000 });
    await nextFrame();
    const afterCancel = await panel.evaluate(() => ({
      downloadDisabled: document.querySelector('#download').disabled,
      activeTag: document.activeElement?.tagName,
      activeId: document.activeElement?.id || null,
    }));
    const afterFiles = Object.keys(await folderFiles('Picked')).sort().join(',');
    return {
      ok: !afterEscape.downloadDisabled && afterEscape.activeTag !== 'BODY' && afterEscape.activeId === 'download'
        && !afterCancel.downloadDisabled && afterCancel.activeTag !== 'BODY' && afterCancel.activeId === 'download'
        && beforeFiles === afterFiles,
      detail: JSON.stringify({ afterEscape, afterCancel, sameFiles: beforeFiles === afterFiles }),
    };
  });

  await panel.click('#download');
  await panel.waitForSelector('#conflict-dialog[open]', { timeout: 10000 });
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 15000 });
  files = await folderFiles('Picked');
  check('[new] Enter in the existing-files dialog continues the numbering and overwrites nothing', Object.keys(files).length === 6 && 'House_06.png' in files, Object.keys(files).sort().join(','));
  await panel.click('#summary-dialog button[value=close]');

  // The first element that can take the focus would be the list, once it has to scroll.
  await highlight(TWELVE);
  await sleep(400);
  await settled(12);
  await setPrefix('Summer holiday in Italy 2026 with the family and friends');
  await panel.click('#download');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 15000 });
  await panel.click('#summary-dialog button[value=close]');
  await panel.click('#download');
  await panel.waitForSelector('#conflict-dialog[open]', { timeout: 10000 });
  const listScrolls = (sel) => panel.$eval(sel, (e) => e.scrollHeight > e.clientHeight);
  const longList = await listScrolls('#conflict-list');
  await panel.keyboard.press('Enter');
  const went = await panel.waitForSelector('#summary-dialog[open]', { timeout: 5000 }).then(() => true, () => false);
  files = await folderFiles('Picked');
  check('[new] Enter continues the numbering also when the list of files is long', longList && went && Object.keys(files).filter((n) => n.startsWith('Summer')).length === 24, `list scrolls ${longList}, ${Object.keys(files).length} files`);
  await closeMenus();

  // ---------------------------------------------------------------- when something goes wrong
  await setPrefix('Broken');
  await panel.evaluate(() => {
    window.realWritable = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = async () => { throw new Error('test failure'); };
  });
  await panel.click('#download');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 15000 });
  const longFailures = await listScrolls('#summary-list');
  await panel.keyboard.press('Enter');
  await sleep(300);
  check('[new] Enter closes the summary also when the list of failures is long', longFailures && !(await panel.$('dialog[open]')), `list scrolls ${longFailures}`);
  await closeMenus();
  await panel.evaluate(() => { FileSystemFileHandle.prototype.createWritable = window.realWritable; });
  await setPrefix('House');
  await highlight([0, 1, 2]);
  await sleep(400);
  await settled(3);

  const savedBefore = Object.keys(await folderFiles('Picked')).length;
  await panel.evaluate(() => {
    const p = FileSystemHandle.prototype;
    window.realPermission = [p.queryPermission, p.requestPermission];
    p.queryPermission = async () => 'prompt';
    p.requestPermission = async () => 'denied';
  });
  await panel.click('#download');
  await sleep(500);
  check('[guard] refused folder access shows a message and saves nothing',
    await visible('#folder-hint') && /not allowed to write/.test(await text('#folder-hint'))
      && !(await panel.$('dialog[open]')) && Object.keys(await folderFiles('Picked')).length === savedBefore, await text('#folder-hint'));
  await panel.evaluate(() => { [FileSystemHandle.prototype.queryPermission, FileSystemHandle.prototype.requestPermission] = window.realPermission; });

  await panel.evaluate(() => {
    window.realShowModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = () => { throw new Error('test failure'); };
  });
  await panel.click('#download');
  await sleep(500);
  const stopped = await panel.$$eval('#folder-hint, #progress-text', (els) => els.filter((e) => e.checkVisibility()).map((e) => e.textContent).join(' | '));
  check('[guard] a save that stops says why, and Download is back', /Stopped: test failure/.test(stopped) && await visible('#download'), stopped);
  await panel.evaluate(() => { HTMLDialogElement.prototype.showModal = window.realShowModal; });

  // ---------------------------------------------------------------- while saving
  await highlight([12]);
  await sleep(400);
  await settled(1);
  await setPrefix('Film');
  await checkSteps('[new] single-item grid disables all controls in #tile-reorder-menu', async () => {
    await panel.click('#grid .tile:nth-child(1) .num-button');
    await nextFrame();
    const disabled = await panel.$$eval('#tile-reorder-menu button, #tile-reorder-menu select', (els) => els.every((e) => e.disabled));
    await panel.keyboard.press('Escape');
    return { ok: disabled, detail: `allDisabled=${disabled}` };
  });
  await panel.click('#numbering-button');
  const menuBefore = await visible('#numbering');
  await panel.focus('#download'); // the keyboard, since a click would close the menu by itself
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(() => /Keep this panel open/.test(document.querySelector('#progress-text').textContent), { timeout: 20000 });
  const barAria = await panel.evaluate(() => {
    const b = document.querySelector('#progress-bar');
    const txt = document.querySelector('#progress-text').textContent;
    return {
      role: b.getAttribute('role'),
      label: b.getAttribute('aria-label'),
      min: b.getAttribute('aria-valuemin'),
      max: b.getAttribute('aria-valuemax'),
      now: b.getAttribute('aria-valuenow'),
      text: b.getAttribute('aria-valuetext'),
      visibleText: txt,
    };
  });
  const nowNum = Number(barAria.now);
  check('[new] progress bar exposes semantic ARIA role and determinate values while saving',
    barAria.role === 'progressbar' && barAria.label === 'Download progress'
      && barAria.min === '0' && barAria.max === '100'
      && barAria.now !== null && Number.isInteger(nowNum) && nowNum >= 0 && nowNum <= 100
      && barAria.text === barAria.visibleText && /Keep this panel open/.test(barAria.text),
    JSON.stringify(barAria));
  const saving = await bar();
  check('[new] bottom bar is at most 120 px high while a large file is saved', saving.whole && saving.height <= 120, JSON.stringify(saving));
  const unlocked = await panel.$$eval('#prefix, #separator, #start input, #digits input, #choose-folder, #numbering-button, #toggle-all, #download, #grid .check input, #grid .num-button',
    (els) => els.filter((e) => !e.disabled).map((e) => e.id || e.name || e.type));
  check('[guard] controls are locked while saving', unlocked.length === 0, unlocked.join(','));
  check('[new] starting to save closes the numbering menu', menuBefore && !(await visible('#numbering')));
  await panel.screenshot({ path: path.join(SHOTS, 'panel-saving.png') });
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 30000 });
  check('[guard] the large file is saved whole', (await folderFiles('Picked'))['Film_01.mp4'] === LARGE, await text('#summary-text'));
  await panel.click('#summary-dialog button[value=close]');
  check('[guard] controls are back after saving', await panel.$$eval('#prefix, #choose-folder, #download, #toggle-all, #grid .num-button', (els) => els.every((e) => !e.disabled)));

  // ---------------------------------------------------------------- text resize (200%) and 320 px reflow
  await highlight(TWELVE);
  await sleep(400);
  await settled(12);
  await setPrefix('House');
  await size(360, 700);

  const fontSizes = () => panel.evaluate(() => {
    const pick = [
      ['body', 'body'],
      ['h2', '#help-title'],
      ['counts', '.counts'],
      ['fname', '#grid .fname'],
      ['info', '#grid .info'],
      ['prefix', '#prefix'],
      ['folder-name', '.folder-name'],
      ['name-preview', '#name-preview'],
      ['numbering', '#numbering .field > span'],
      ['conflict-h2', '#conflict-title'],
      ['conflict-list', '#conflict-list'],
      ['summary-h2', '#summary-title'],
      ['summary-list', '#summary-list'],
    ];
    return Object.fromEntries(pick.map(([k, sel]) => [k, parseFloat(getComputedStyle(document.querySelector(sel)).fontSize)]));
  });
  const fonts100 = await fontSizes();
  await panel.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await sleep(150);
  const fonts200 = await fontSizes();
  const badScale = Object.keys(fonts100).filter((k) => Math.abs(fonts200[k] - fonts100[k] * 2) > 0.5);
  check('[new] 200% root font-size scales all panel typography to 200%', badScale.length === 0,
    badScale.length ? badScale.map((k) => `${k}: ${fonts100[k]}->${fonts200[k]}`).join(', ') : JSON.stringify(fonts200));

  await size(320, 600);
  await checkSteps('[new] 320×600 at 200% text: no horizontal overflow, controls fit, single column, unpinned document scroll', async () => {
    const m = await panel.evaluate(() => {
      const box = (sel) => document.querySelector(sel).getBoundingClientRect();
      const counts = box('#counts');
      const preview = box('#name-preview');
      const toggle = box('#toggle-all');
      const download = box('#download');
      const grid = document.querySelector('#grid-section');
      const cols = getComputedStyle(document.querySelector('#grid')).gridTemplateColumns.split(' ').length;
      const tile = box('#grid .tile');
      return {
        scrollWidth: document.documentElement.scrollWidth,
        docScrollHeight: document.documentElement.scrollHeight,
        innerHeight,
        countsWidth: counts.width,
        previewWidth: preview.width,
        toggleInside: toggle.left >= 0 && toggle.right <= 320,
        downloadInside: download.left >= 0 && download.right <= 320,
        cols,
        gridOverflow: getComputedStyle(grid).overflowY,
        gridHeight: grid.getBoundingClientRect().height,
        tileHeight: tile.height,
      };
    });
    const ok = m.scrollWidth <= 320 && m.countsWidth > 0 && m.previewWidth > 0
      && m.toggleInside && m.downloadInside && m.cols === 1
      && m.gridOverflow === 'visible' && m.gridHeight >= m.tileHeight && m.docScrollHeight > m.innerHeight;
    return { ok, detail: JSON.stringify(m) };
  });

  await checkSteps('[new] 320×600 at 200% text: popovers stay inside the viewport', async () => {
    const inside = async (btn, menu) => {
      await panel.click(btn);
      await sleep(100);
      const r = await panel.$eval(menu, (e) => {
        const b = e.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, innerWidth, innerHeight };
      });
      await panel.keyboard.press('Escape');
      return r.top >= 0 && r.bottom <= r.innerHeight + 1 && r.left >= 0 && r.right <= r.innerWidth + 1;
    };
    const helpOk = await inside('#help-button', '#help');
    const numOk = await inside('#numbering-button', '#numbering');
    const reorderOk = await inside('#grid .tile:nth-child(1) .num-button', '#tile-reorder-menu');
    const targetSizes = await panel.evaluate(() => {
      const btn = document.querySelector('#grid .tile:nth-child(1) .num-button').getBoundingClientRect();
      return { w: btn.width, h: btn.height };
    });
    return {
      ok: helpOk && numOk && reorderOk && targetSizes.w >= 24 && targetSizes.h >= 24,
      detail: `help: ${helpOk}, numbering: ${numOk}, reorder: ${reorderOk}, btn: ${Math.round(targetSizes.w)}x${Math.round(targetSizes.h)}`,
    };
  });
  await closeMenus();

  await panel.evaluate(() => { window.scrollTo(0, 0); document.activeElement?.blur(); });
  await sleep(100);
  stuck = await scrollsWith(['PageDown', 'PageUp', 'End', 'Home', 'ArrowDown', 'ArrowUp']);
  check('[new] 320×600 at 200% text: scroll keys move the unpinned document', stuck.length === 0, `stuck: ${stuck.join(', ') || 'none'}`);

  await panel.evaluate(() => { document.documentElement.style.fontSize = ''; window.scrollTo(0, 0); });
  await size(320, 256);
  await checkSteps('[new] 320×256 at 100% text: no horizontal overflow, bars unpin, full tile visible without scroll trap', async () => {
    const before = await panel.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      docScrollHeight: document.documentElement.scrollHeight,
      innerHeight,
      topTop: document.querySelector('.top').getBoundingClientRect().top,
      gridOverflow: getComputedStyle(document.querySelector('#grid-section')).overflowY,
      tileHeight: document.querySelector('#grid .tile').getBoundingClientRect().height,
    }));
    await panel.$eval('#grid .tile:nth-child(3)', (e) => e.scrollIntoView({ block: 'center' }));
    await sleep(100);
    const after = await panel.evaluate(() => {
      const tile = document.querySelector('#grid .tile:nth-child(3)').getBoundingClientRect();
      return {
        scrollY: window.scrollY,
        topTop: document.querySelector('.top').getBoundingClientRect().top,
        tileInView: tile.top >= 0 && tile.bottom <= innerHeight,
      };
    });
    const ok = before.scrollWidth <= 320 && before.docScrollHeight > before.innerHeight
      && before.gridOverflow === 'visible' && before.tileHeight <= 256
      && after.scrollY > 0 && after.topTop < before.topTop && after.tileInView;
    return { ok, detail: JSON.stringify({ before, after }) };
  });

  await panel.evaluate(() => { window.scrollTo(0, 0); document.activeElement?.blur(); });
  await sleep(100);
  stuck = await scrollsWith(['PageDown', 'PageUp', 'End', 'Home', 'ArrowDown', 'ArrowUp']);
  check('[new] 320×256 at 100% text: scroll keys move the unpinned document', stuck.length === 0, `stuck: ${stuck.join(', ') || 'none'}`);

  // ---------------------------------------------------------------- focus preservation on state change & indeterminate progressbar
  await size(360, 700);
  // The tab gets its error page before the panel asks for the image. A tab that finishes loading
  // after its tile has failed makes the panel try again by itself, which hides Retry.
  flakyMode = 'error';
  const flakyTabIndex = await sw.evaluate(async (w, url) => {
    const { id, index } = await chrome.tabs.create({ windowId: w, url, active: false });
    const until = Date.now() + 10000;
    while ((await chrome.tabs.get(id)).status !== 'complete') {
      if (Date.now() > until) throw new Error('The flaky.png tab did not finish loading.');
      await new Promise((r) => setTimeout(r, 50));
    }
    return index;
  }, windowId, `${BASE}/flaky.png`);
  flakyMode = 'hold';
  await highlight([0, flakyTabIndex]);
  await panel.waitForFunction(() => document.querySelectorAll('#grid .tile').length === 2
    && document.querySelector('#grid .tile:nth-child(2)').classList.contains('loading'), { timeout: 10000 });
  const flakyKey = await panel.$eval('#grid .tile:nth-child(2)', (e) => e.dataset.key);
  await panel.focus('#grid .tile:nth-child(2) input[type=checkbox]');
  releaseFlaky('error');
  await panel.waitForFunction((k) => {
    const t = [...document.querySelectorAll('#grid .tile')].find((e) => e.dataset.key === k);
    return t && t.classList.contains('error');
  }, { timeout: 10000 }, flakyKey);
  await nextFrame();
  const afterError = await panel.evaluate((k) => {
    const active = document.activeElement;
    return {
      key: active.closest('.tile')?.dataset.key,
      tag: active.tagName,
      isRetry: active.classList.contains('retry'),
      ariaLabel: active.getAttribute('aria-label') || '',
      expectedKey: k,
    };
  }, flakyKey);
  check('[new] loading -> error moves focus to the tile Retry button with contextual aria-label',
    afterError.key === flakyKey && afterError.isRetry && /^Retry /.test(afterError.ariaLabel) && /flaky\.png/.test(afterError.ariaLabel),
    JSON.stringify(afterError));

  await panel.evaluate(() => document.activeElement?.blur());
  await panel.click('#grid .tile:nth-child(2) .thumb');
  const afterErrorThumbClick = await panel.evaluate(() => ({
    key: document.activeElement.closest('.tile')?.dataset.key,
    isRetry: document.activeElement.classList.contains('retry'),
    stillError: document.querySelector('#grid .tile:nth-child(2)').classList.contains('error'),
  }));
  check('[new] clicking a failed tile picture focuses Retry without retrying',
    afterErrorThumbClick.key === flakyKey && afterErrorThumbClick.isRetry && afterErrorThumbClick.stillError,
    JSON.stringify(afterErrorThumbClick));

  await panel.keyboard.down('Alt');
  await panel.keyboard.press('ArrowLeft');
  await panel.keyboard.up('Alt');
  const retryMoved = await panel.evaluate(() => ({
    first: document.querySelector('#grid .tile:nth-child(1)').dataset.key,
    focused: document.activeElement.closest('.tile')?.dataset.key,
    isRetry: document.activeElement.classList.contains('retry'),
  }));
  check('[new] Alt+arrow on focused Retry button moves the error tile and keeps focus on Retry',
    retryMoved.first === flakyKey && retryMoved.focused === flakyKey && retryMoved.isRetry,
    JSON.stringify(retryMoved));

  flakyMode = 'ok';
  await panel.keyboard.press('Enter');
  await panel.waitForFunction((k) => {
    const t = [...document.querySelectorAll('#grid .tile')].find((e) => e.dataset.key === k);
    return t && t.classList.contains('ready');
  }, { timeout: 10000 }, flakyKey);
  await nextFrame();
  const afterRetry = await panel.evaluate(() => ({
    key: document.activeElement.closest('.tile')?.dataset.key,
    tag: document.activeElement.tagName,
    type: document.activeElement.type || '',
  }));
  check('[new] Retry -> loading -> ready moves focus back to the tile checkbox',
    afterRetry.key === flakyKey && afterRetry.tag === 'INPUT' && afterRetry.type === 'checkbox',
    JSON.stringify(afterRetry));

  flakyMode = 'hold';
  const slowTabIndex = await sw.evaluate(async (w, url) => {
    const tab = await chrome.tabs.create({ windowId: w, url, active: false });
    return tab.index;
  }, windowId, `${BASE}/slow.png`);
  await highlight([slowTabIndex]);
  await panel.waitForFunction(() => document.querySelectorAll('#grid .tile').length === 1
    && document.querySelector('#grid .tile').classList.contains('loading'), { timeout: 10000 });
  await setPrefix('Indeterminate');
  await panel.click('#grid .tile:nth-child(1) .num-button');
  const reorderBeforeBusy = await visible('#tile-reorder-menu');
  await panel.focus('#download');
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(() => !document.querySelector('#progress').hidden
    && /Waiting for 1 image/.test(document.querySelector('#progress-text').textContent), { timeout: 10000 });
  check('[new] starting to save closes #tile-reorder-menu and disables .num-button',
    reorderBeforeBusy && !(await visible('#tile-reorder-menu')) && await panel.$eval('#grid .num-button', (e) => e.disabled));
  const indeterminate = await panel.evaluate(() => {
    const b = document.querySelector('#progress-bar');
    return {
      role: b.getAttribute('role'),
      hasNow: b.hasAttribute('aria-valuenow'),
      text: b.getAttribute('aria-valuetext') || '',
    };
  });
  releaseFlaky('ok');
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 15000 });
  await panel.click('#summary-dialog button[value=close]');
  check('[new] indeterminate waiting progress omits aria-valuenow and exposes aria-valuetext',
    indeterminate.role === 'progressbar' && !indeterminate.hasNow && /Waiting for 1 image/.test(indeterminate.text),
    JSON.stringify(indeterminate));

  // ---------------------------------------------------------------- keyboard focus restoration on hidden/disabled controls
  const pickerTabIndex = await sw.evaluate(async (w, url) => {
    const { id, index } = await chrome.tabs.create({ windowId: w, url, active: false });
    const until = Date.now() + 10000;
    while ((await chrome.tabs.get(id)).status !== 'complete') {
      if (Date.now() > until) throw new Error('The picker-page tab did not finish loading.');
      await new Promise((r) => setTimeout(r, 50));
    }
    return index;
  }, windowId, `${BASE}/picker-page`);
  await highlight([pickerTabIndex]);
  await panel.waitForFunction(() => !document.querySelector('#page-picker-toggle').disabled, { timeout: 10000 });

  await checkSteps('[new] #picks-clear via held Enter hides #picks, moves focus to #page-picker-toggle without reopening picker, and announces', async () => {
    await panel.click('#page-picker-toggle');
    await panel.waitForSelector('#page-picker-list .picker-item-btn', { timeout: 10000 });
    await panel.click('#page-picker-list .picker-item-btn');
    await panel.waitForFunction(() => !document.querySelector('#picks').hidden, { timeout: 10000 });
    await panel.click('#page-picker-toggle');
    await panel.waitForFunction(() => document.querySelector('#page-picker-panel').hidden, { timeout: 5000 });

    await panel.focus('#picks-clear');
    await panel.keyboard.down('Enter');
    await panel.waitForFunction(() => document.querySelector('#picks').hidden && document.activeElement?.id === 'page-picker-toggle', { timeout: 5000 });
    await panel.keyboard.down('Enter'); // the repeat reaches the button that got the focus
    await panel.keyboard.up('Enter');
    const announcement = await politeAnnouncement();
    const res = await panel.evaluate(() => ({
      picksHidden: document.querySelector('#picks').hidden,
      pickerOpen: !document.querySelector('#page-picker-panel').hidden,
      activeTag: document.activeElement?.tagName,
      activeId: document.activeElement?.id || null,
    }));
    return {
      ok: res.picksHidden && !res.pickerOpen && res.activeTag !== 'BODY' && res.activeId === 'page-picker-toggle'
        && announcement === 'Collection cleared. Back to tabs.',
      detail: JSON.stringify({ ...res, announcement }),
    };
  });

  await checkSteps('[new] closing #summary-dialog after Collection auto-untick disables #download moves focus to #choose-folder', async () => {
    await panel.click('#page-picker-toggle');
    await panel.waitForSelector('#page-picker-list .picker-item-btn', { timeout: 10000 });
    await panel.click('#page-picker-list .picker-item-btn');
    await panel.waitForFunction(() => document.querySelectorAll('#grid .tile.ready').length === 1
      && !document.querySelector('#download').disabled, { timeout: 10000 });
    await setPrefix('CollectionFocus');
    await panel.focus('#download');
    await panel.keyboard.press('Enter');
    await panel.waitForSelector('#summary-dialog[open]', { timeout: 15000 });
    const beforeClose = await panel.evaluate(() => ({
      downloadDisabled: document.querySelector('#download').disabled,
      inDialog: document.querySelector('#summary-dialog').contains(document.activeElement),
    }));
    await panel.keyboard.press('Enter');
    await panel.waitForFunction(() => !document.querySelector('#summary-dialog').open, { timeout: 5000 });
    await nextFrame();
    const afterClose = await panel.evaluate(() => ({
      downloadDisabled: document.querySelector('#download').disabled,
      activeTag: document.activeElement?.tagName,
      activeId: document.activeElement?.id || null,
    }));
    await panel.click('#picks-clear');
    await panel.waitForFunction(() => document.querySelector('#picks').hidden, { timeout: 5000 });
    return {
      ok: beforeClose.downloadDisabled && beforeClose.inDialog
        && afterClose.downloadDisabled && afterClose.activeTag !== 'BODY' && afterClose.activeId === 'choose-folder',
      detail: JSON.stringify({ beforeClose, afterClose }),
    };
  });

  await checkSteps('[new] VSCO collect/cancel swaps and #vsco-exit preserve keyboard focus without dropping to BODY', async () => {
    // Stub chrome.tabs.query and chrome.scripting.executeScript inside the panel to exercise VSCO UI offline.
    await panel.evaluate(() => {
      window.__origTabsQuery = chrome.tabs.query.bind(chrome.tabs);
      window.__origTabsGet = chrome.tabs.get.bind(chrome.tabs);
      window.__origExecScript = chrome.scripting.executeScript.bind(chrome.scripting);
      window.__vscoMode = 'gallery';
      window.__releaseVsco = null;
      const fakeVscoTab = (windowId = 1) => ({
        id: 999999,
        windowId,
        index: 0,
        highlighted: true,
        active: true,
        status: 'complete',
        url: 'https://vsco.co/testartist/gallery',
        title: 'VSCO',
      });
      chrome.tabs.query = async (queryInfo) => {
        if (window.__vscoMode === 'gallery') return [fakeVscoTab(queryInfo?.windowId || 1)];
        return window.__origTabsQuery(queryInfo);
      };
      chrome.tabs.get = async (id) => {
        if (id === 999999) return fakeVscoTab();
        return window.__origTabsGet(id);
      };
      chrome.scripting.executeScript = async (opts) => {
        // Only the gallery read waits: a tab preview loading at the same time must not replace its resolve.
        if (opts?.func?.name === 'tabReadStateScript') {
          return await new Promise((resolve) => { window.__releaseVsco = resolve; });
        }
        return [];
      };
    });
    try {
      await highlight([0]);
      await panel.waitForFunction(() => !document.querySelector('#vsco').hidden
        && !document.querySelector('#vsco-collect').hidden
        && !document.querySelector('#vsco-collect').disabled, { timeout: 10000 });

      // #vsco-collect -> #vsco-cancel via held Enter (must not immediately cancel).
      await panel.evaluate(() => {
        window.__cancelClicks = 0;
        document.querySelector('#vsco-cancel').addEventListener('click', () => { window.__cancelClicks++; });
      });
      await panel.focus('#vsco-collect');
      await panel.keyboard.down('Enter');
      await panel.waitForFunction(() => document.querySelector('#vsco-collect').hidden
        && document.activeElement?.id === 'vsco-cancel', { timeout: 5000 });
      await panel.keyboard.down('Enter'); // the repeat reaches the button that got the focus
      await panel.keyboard.up('Enter');
      const onCancel = await panel.evaluate(() => ({
        cancelClicks: window.__cancelClicks,
        activeTag: document.activeElement?.tagName,
        activeId: document.activeElement?.id || null,
      }));

      // #vsco-cancel -> #vsco-collect via Enter.
      await panel.keyboard.press('Enter');
      await panel.evaluate(() => window.__releaseVsco?.([{ result: { text: '', source: 'document', httpStatus: 200 } }]));
      await panel.waitForFunction(() => document.querySelector('#vsco-cancel').hidden
        && !document.querySelector('#vsco-collect').hidden, { timeout: 5000 });
      const backToCollect = await panel.evaluate(() => ({
        activeTag: document.activeElement?.tagName,
        activeId: document.activeElement?.id || null,
        exitHidden: document.querySelector('#vsco-exit').hidden,
      }));

      // #vsco-exit while #vsco stays visible -> #vsco-collect.
      await panel.focus('#vsco-exit');
      await panel.keyboard.press('Enter');
      await panel.waitForFunction(() => document.querySelector('#vsco-exit').hidden
        && document.activeElement?.id === 'vsco-collect', { timeout: 5000 });
      const afterExitVisible = await panel.evaluate(() => ({
        vscoHidden: document.querySelector('#vsco').hidden,
        activeTag: document.activeElement?.tagName,
        activeId: document.activeElement?.id || null,
      }));

      // Re-enter VSCO, then leave the VSCO tab before activating #vsco-exit so #vsco hides -> nearby control.
      await panel.focus('#vsco-collect');
      await panel.keyboard.press('Enter');
      await panel.waitForFunction(() => !document.querySelector('#vsco-cancel').hidden, { timeout: 5000 });
      await panel.keyboard.press('Enter');
      await panel.evaluate(() => window.__releaseVsco?.([{ result: { text: '', source: 'document', httpStatus: 200 } }]));
      await panel.waitForFunction(() => !document.querySelector('#vsco-exit').hidden, { timeout: 5000 });
      await panel.evaluate(() => { window.__vscoMode = 'tabs'; });
      await panel.focus('#vsco-exit');
      await panel.keyboard.press('Enter');
      await panel.waitForFunction(() => document.querySelector('#vsco').hidden, { timeout: 5000 });
      await nextFrame();
      const afterExitHidden = await panel.evaluate(() => ({
        vscoHidden: document.querySelector('#vsco').hidden,
        activeTag: document.activeElement?.tagName,
        activeId: document.activeElement?.id || null,
      }));

      const ok = onCancel.activeTag !== 'BODY' && onCancel.activeId === 'vsco-cancel' && onCancel.cancelClicks === 0
        && backToCollect.activeTag !== 'BODY' && backToCollect.activeId === 'vsco-collect' && !backToCollect.exitHidden
        && !afterExitVisible.vscoHidden && afterExitVisible.activeTag !== 'BODY' && afterExitVisible.activeId === 'vsco-collect'
        && afterExitHidden.vscoHidden && afterExitHidden.activeTag !== 'BODY' && Boolean(afterExitHidden.activeId);
      return { ok, detail: JSON.stringify({ onCancel, backToCollect, afterExitVisible, afterExitHidden }) };
    } finally {
      await panel.evaluate(() => {
        if (window.__origTabsQuery) chrome.tabs.query = window.__origTabsQuery;
        if (window.__origTabsGet) chrome.tabs.get = window.__origTabsGet;
        if (window.__origExecScript) chrome.scripting.executeScript = window.__origExecScript;
      });
    }
  });
} finally {
  await close();
  server.closeAllConnections();
  server.close();
}
runner.finish();
