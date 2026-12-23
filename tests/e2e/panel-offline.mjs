// Offline end-to-end test of the side panel itself: its layout at several
// widths, the numbering and help menus, and what the controls do. A local
// server makes its own images, and one large file it sends slowly.
// [guard] checks behaviour the panel had before its redesign in 1.7.0, [new]
// what came with the redesign.
// Setup: npm install   Run: node panel-offline.mjs   (Windows: set CHROME_PATH)
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '../../extension');
// Outside the repo: a synced folder (Dropbox) can lock a profile and fail the next run's cleanup.
const PROFILE = path.join(os.tmpdir(), 'tab-image-downloader-profile-panel');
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
/** One check whose steps may themselves fail, e.g. a click on a control that isn't there. */
async function checkSteps(name, steps) {
  try {
    const { ok, detail } = await steps();
    check(name, ok, detail);
  } catch (err) {
    check(name, false, String(err?.message || err).split('\n')[0]);
  }
}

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

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const image = /^\/img(\d+)\.png$/.exec(pathname);
  if (image) {
    res.writeHead(200, { 'content-type': 'image/png' });
    return res.end(images[image[1] - 1]);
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
await fs.rm(PROFILE, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, pipe: true, enableExtensions: [EXT], userDataDir: PROFILE, defaultViewport: null,
  args: ['--no-first-run', '--no-default-browser-check'],
});
console.log(`Testing ${await browser.version()} (${CHROME})`);

try {
  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
  const sw = await swTarget.worker();
  const extId = new URL(swTarget.url()).host;
  const urls = [...images.map((_, i) => `${BASE}/img${i + 1}.png`), `${BASE}/large.mp4`];
  const windowId = await sw.evaluate(async (list) => {
    const w = await chrome.windows.create({ url: list[0], width: 1000, height: 800 });
    for (const u of list.slice(1)) await chrome.tabs.create({ windowId: w.id, url: u, active: false });
    return w.id;
  }, urls);
  const highlight = (tabs) => sw.evaluate((w, t) => chrome.tabs.highlight({ windowId: w, tabs: t }), windowId, tabs);
  const TWELVE = images.map((_, i) => i);
  await highlight(TWELVE);

  const panelUrl = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 800 }), panelUrl);
  const panel = await (await browser.waitForTarget((t) => t.url() === panelUrl)).page();
  await panel.waitForFunction(() => globalThis.chrome?.storage, { polling: 50 }); // the page may still be loading
  await panel.evaluate(() => chrome.storage.local.set({ settings: { prefix: 'House', separator: '_', start: 1, digits: 2 } }));
  await panel.reload();

  const text = (sel) => panel.$eval(sel, (e) => e.textContent);
  const visible = (sel) => panel.$eval(sel, (e) => e.checkVisibility());
  const names = () => panel.$$eval('#grid .fname', (els) => els.map((e) => e.textContent));
  const size = async (width, height = 700) => {
    await panel.setViewport({ width, height });
    await sleep(150);
  };
  /** The panel updates names and counts once per frame, so wait for one before reading them. */
  const nextFrame = () => panel.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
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
    return { ok: !before && /arrow/i.test(shown) && /Alt\+click/.test(shown) && !(await visible('#help')), detail: shown.replace(/\n+/g, ' | ').slice(0, 120) };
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
  await panel.focus('#grid .tile:nth-child(2)');
  await panel.keyboard.press('Space');
  const unticked = (await names())[1];
  await panel.keyboard.press('Space');
  check('[guard] Space on a focused tile unticks and ticks it', unticked === 'Skipped' && (await names())[1] === 'House_02.png', `${unticked}, ${(await names())[1]}`);

  const second = await panel.$eval('#grid .tile:nth-child(2)', (e) => e.dataset.key);
  await panel.keyboard.down('Alt');
  await panel.keyboard.press('ArrowRight');
  await panel.keyboard.up('Alt');
  const moved = await panel.evaluate(() => ({ third: document.querySelector('#grid .tile:nth-child(3)').dataset.key, focused: document.activeElement.dataset.key }));
  check('[guard] Alt+arrow moves the tile and keeps its focus', moved.third === second && moved.focused === second);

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
  await panel.click('#reset-order');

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
  await panel.click('#numbering-button');
  const menuBefore = await visible('#numbering');
  await panel.focus('#download'); // the keyboard, since a click would close the menu by itself
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(() => /Keep this panel open/.test(document.querySelector('#progress-text').textContent), { timeout: 20000 });
  const saving = await bar();
  check('[new] bottom bar is at most 120 px high while a large file is saved', saving.whole && saving.height <= 120, JSON.stringify(saving));
  const unlocked = await panel.$$eval('#prefix, #separator, #start input, #digits input, #choose-folder, #numbering-button, #toggle-all, #download, #grid .check input',
    (els) => els.filter((e) => !e.disabled).map((e) => e.id || e.name || e.type));
  check('[guard] controls are locked while saving', unlocked.length === 0, unlocked.join(','));
  check('[new] starting to save closes the numbering menu', menuBefore && !(await visible('#numbering')));
  await panel.screenshot({ path: path.join(SHOTS, 'panel-saving.png') });
  await panel.waitForSelector('#summary-dialog[open]', { timeout: 30000 });
  check('[guard] the large file is saved whole', (await folderFiles('Picked'))['Film_01.mp4'] === LARGE, await text('#summary-text'));
  await panel.click('#summary-dialog button[value=close]');
  check('[guard] controls are back after saving', await panel.$$eval('#prefix, #choose-folder, #download, #toggle-all', (els) => els.every((e) => !e.disabled)));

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
    return { ok: helpOk && numOk, detail: `help: ${helpOk}, numbering: ${numOk}` };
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
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
