// Live check of VSCO gallery mode against the real vsco.co (needs internet).
// Run: node vsco-live.mjs [largeGalleryUser]   (opens a visible Chrome window)
// - testaccount88 (5 photos): collect, save all, check the saved files are
//   full size (not 480 px wide).
// - a large public gallery: collect every page, save only 2 files.
// - "page structure changed": the state script is stripped from the gallery
//   HTML (CDP response rewrite), so the panel must fall back to scrolling.
// - an account that doesn't exist.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '../../extension');
const PROFILE = path.join(HERE, 'profile-vsco');
const SHOTS = path.join(HERE, 'shots');
const LARGE = process.argv[2] || 'rafaelsotomayorfoto';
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
let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

await fs.rm(PROFILE, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
const browser = await puppeteer.launch({
  // A visible window: this runs against the real site, as a person's browser would.
  executablePath: CHROME, headless: false, pipe: true, enableExtensions: [EXT], userDataDir: PROFILE,
  args: ['--no-first-run', '--no-default-browser-check'], defaultViewport: null,
});
console.log(`Testing ${await browser.version()} (${CHROME})`);

try {
  const swTarget = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
  const sw = await swTarget.worker();
  const extId = new URL(swTarget.url()).host;

  const gallery = (u) => `https://vsco.co/${u}/gallery`;
  const windowId = await sw.evaluate(async (u) => (await chrome.windows.create({ url: u, width: 1400, height: 900 })).id, gallery('testaccount88'));
  const vscoPage = await (await browser.waitForTarget((t) => t.url().includes('vsco.co/testaccount88'))).page();
  await vscoPage.waitForNetworkIdle({ idleTime: 800, timeout: 30000 }).catch(() => {});

  const panelUrl = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u) => chrome.windows.create({ url: u, width: 420, height: 1000 }), panelUrl);
  const panel = await (await browser.waitForTarget((t) => t.url() === panelUrl)).page();
  await panel.setViewport({ width: 400, height: 1100 });
  panel.on('console', (m) => m.type() === 'error' && console.log('  [panel console]', m.text()));
  await panel.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('VSCO', { create: true });
    for await (const [n] of dir.entries()) await dir.removeEntry(n);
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
    src: e.querySelector('img').getAttribute('src') || '',
  })));
  const text = (sel) => panel.$eval(sel, (e) => (e.hidden ? '' : e.textContent));
  async function collect(timeoutMs = 600000) {
    await panel.click('#vsco-collect');
    await panel.waitForFunction(() => !document.querySelector('#vsco-cancel').hidden, { timeout: 5000 }).catch(() => {});
    await panel.waitForFunction(() => document.querySelector('#vsco-cancel').hidden, { timeout: timeoutMs, polling: 500 });
    return { status: await text('#vsco-status'), note: await text('#vsco-note'), tiles: await tiles() };
  }
  async function download() {
    await panel.click('#download');
    await panel.waitForSelector('#summary-dialog[open]', { timeout: 300000 });
    const summary = await panel.$eval('#summary-dialog', (d) => d.innerText);
    await panel.click('#summary-dialog button[value=close]');
    return summary;
  }
  const readFolder = () => panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('VSCO');
    const out = {};
    for await (const [n, h] of dir.entries()) {
      const bmp = await createImageBitmap(await h.getFile());
      out[n] = `${bmp.width}x${bmp.height}`;
    }
    return out;
  });

  // ---------------------------------------------------------------- testaccount88
  check('VSCO section shows only for the gallery tab', (await text('#vsco-title')).includes('@testaccount88'));
  let r = await collect();
  check('testaccount88: 5 photos in the grid', r.tiles.length === 5, r.status);
  check('no videos reported for testaccount88', !/video/.test(r.status), r.status);
  check('names default to <username>_NN in gallery order',
    r.tiles.map((t) => t.fname).join(',') === 'testaccount88_01.jpg,testaccount88_02.jpg,testaccount88_03.jpg,testaccount88_04.jpg,testaccount88_05.jpg',
    r.tiles.map((t) => t.fname).join(','));
  check('gallery order (newest first) as in the page state', r.tiles[0].key === 'vsco:690d409d9131a7adc1e970bf' && r.tiles[4].key === 'vsco:673bd9b510ac28001503f203');
  check('tiles show 480 px thumbnails', r.tiles.every((t) => t.src.endsWith('?w=480')));
  check('tiles show the original size', r.tiles[0].info.startsWith('1366 × 2048 · JPG'), r.tiles[0].info);
  check('counts line shows the account', (await text('#counts')).includes('@testaccount88'), await text('#counts'));
  await panel.screenshot({ path: path.join(SHOTS, 'vsco-1-testaccount.png'), fullPage: true });
  let summary = await download();
  let files = await readFolder();
  check('5 files saved', Object.keys(files).length === 5 && /Saved 5/.test(summary), JSON.stringify(files));
  check('saved files are full resolution, not 480 wide',
    Object.values(files).every((d) => !d.startsWith('480x')) && files['testaccount88_01.jpg'] === '1366x2048' && files['testaccount88_05.jpg'] === '4072x6108',
    JSON.stringify(files));

  await panel.click('#vsco-exit');
  await sleep(500);
  check('"Back to tabs" restores the saved prefix', (await panel.$eval('#prefix', (e) => e.value)) === 'House');
  const back = await tiles();
  check('tabs mode shows the gallery tab as a normal tile again', back.length === 1 && back[0].key.startsWith('tab:'));
  const stored = await panel.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.prefix);
  check('the VSCO prefix was never saved as the user\'s prefix', stored === undefined || stored === 'House', String(stored));

  // ---------------------------------------------------------------- structure changed -> page fallback
  const cdp = await vscoPage.createCDPSession();
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*vsco.co/testaccount88/gallery*', requestStage: 'Response' }] });
  cdp.on('Fetch.requestPaused', async (e) => {
    try {
      const { body, base64Encoded } = await cdp.send('Fetch.getResponseBody', { requestId: e.requestId });
      const html = (base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body).replace(/__PRELOADED_STATE__/g, '__RENAMED_STATE__');
      await cdp.send('Fetch.fulfillRequest', {
        requestId: e.requestId, responseCode: e.responseStatusCode || 200,
        responseHeaders: (e.responseHeaders || []).filter((h) => !/^(content-length|content-encoding)$/i.test(h.name)),
        body: Buffer.from(html).toString('base64'),
      });
    } catch {
      await cdp.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => {});
    }
  });
  await vscoPage.reload();
  await vscoPage.waitForNetworkIdle({ idleTime: 1000, timeout: 30000 }).catch(() => {});
  await sleep(800);
  // Without its state the real VSCO app may leave /gallery; then VSCO mode is (rightly) not offered.
  const offeredAfterStrip = await panel.waitForSelector('#vsco:not([hidden]) #vsco-collect:not([hidden])', { timeout: 10000 }).then(() => true, () => false);
  if (!offeredAfterStrip) {
    check('fallback (live): stripped page still on /gallery', false,
      `tab is now ${vscoPage.url()}, title "${await vscoPage.title().catch(() => '?')}" — the offline test covers this fallback instead`);
  } else {
    r = await collect();
    check('fallback: page structure change is reported', /structure has changed/.test(r.note), r.note);
    check('fallback: 5 photos found by scrolling the page', r.tiles.length === 5, `${r.tiles.length} — ${r.status}`);
    check('fallback: same row-by-row order as the state', r.tiles[0]?.key === 'vsco:690d409d9131a7adc1e970bf' && r.tiles[4]?.key === 'vsco:673bd9b510ac28001503f203', r.tiles.map((t) => t.key.slice(5, 13)).join(','));
    check('fallback: tiles have thumbnails', r.tiles.every((t) => /vsco\.co\/.+\?w=480$/.test(t.src)));
  }
  await cdp.send('Fetch.disable');
  await panel.click('#vsco-exit').catch(() => {});
  await sleep(300);

  // ---------------------------------------------------------------- unknown account
  await vscoPage.goto(gallery('zz-no-such-user-8812'), { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
  await sleep(800);
  const offered = await panel.$eval('#vsco', (e) => !e.hidden);
  if (offered) {
    r = await collect();
    check('unknown account gives a clear error and no tiles', r.tiles.length === 0 && /not found|not public|private|structure/.test(r.status + r.note), `${r.status} | ${r.note}`);
    await panel.click('#vsco-exit').catch(() => {});
  } else {
    check('unknown account: gallery URL changed (VSCO redirected away), so VSCO mode is not offered', true, vscoPage.url());
  }

  // ---------------------------------------------------------------- large gallery
  await vscoPage.goto(gallery(LARGE), { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
  await sleep(800);
  await panel.waitForSelector('#vsco:not([hidden])', { timeout: 10000 });
  const t0 = Date.now();
  r = await collect(20 * 60000);
  const ids = r.tiles.map((t) => t.key);
  check(`${LARGE}: more than one page collected`, r.tiles.length > 14, `${r.tiles.length} photos in ${Math.round((Date.now() - t0) / 1000)} s — ${r.status}`);
  check(`${LARGE}: no duplicates`, new Set(ids).size === ids.length);
  check(`${LARGE}: page API used (no fallback note)`, !r.note, r.note);
  await panel.screenshot({ path: path.join(SHOTS, 'vsco-2-large.png') });
  await panel.click('#toggle-all'); // untick all
  await panel.click('#grid .tile:nth-child(1) .check input');
  await panel.click('#grid .tile:nth-child(2) .check input');
  const firstTwo = r.tiles.slice(0, 2).map((t) => t.info);
  summary = await download();
  files = await readFolder();
  const fresh = Object.entries(files).filter(([n]) => n.startsWith(`${LARGE}_`));
  check(`${LARGE}: just 2 files saved`, fresh.length === 2 && /Saved 2/.test(summary), JSON.stringify(fresh));
  check(`${LARGE}: saved at full size`, fresh.every(([, d]) => !d.startsWith('480x')), `${JSON.stringify(fresh)} vs tiles ${firstTwo.join(' / ')}`);
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
