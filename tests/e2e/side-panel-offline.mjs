// End-to-end offline test of what closing the real side panel leaves behind, and what it keeps.
// While a panel is open, new pages get the video data hook; once the last one
// is closed they must not, and its preview tokens must be gone. The other
// suites open the panel page in a normal window, where Chrome lets the page
// finish more work as it closes than in the side panel.
// Setup: npm install   Run: node side-panel-offline.mjs
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRunner, launchExtension, openSidePanel, removeProfile, requireChrome, sleep, targetGone } from './harness.mjs';

const CHROME = await requireChrome();
const runner = createRunner();
const { check } = runner;

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const PAGE = `<!doctype html><title>Gallery</title>
  <img alt="First" src="/one.gif" width="240" height="180"><img alt="Second" src="/two.gif" width="240" height="180">`;
const server = http.createServer((req, res) => {
  const image = req.url.endsWith('.gif');
  res.writeHead(200, { 'content-type': image ? 'image/gif' : 'text/html' });
  res.end(image ? PIXEL : PAGE);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

// Another extension with a side panel of its own, which takes the place of ours.
const OTHER = await fs.mkdtemp(path.join(os.tmpdir(), 'bulkfetch-e2e-other-'));
await fs.writeFile(path.join(OTHER, 'manifest.json'), JSON.stringify({
  manifest_version: 3, name: 'Other panel', version: '1', permissions: ['sidePanel'], action: {},
  background: { service_worker: 'worker.js' }, side_panel: { default_path: 'other.html' },
}));
await fs.writeFile(path.join(OTHER, 'worker.js'), 'chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });');
await fs.writeFile(path.join(OTHER, 'other.html'), '<!doctype html><title>Other</title>Other panel');

const { browser, extId, close } = await launchExtension({ chrome: CHROME, otherExtensions: [OTHER] });
try {
  // An extension page without scripts of its own, to read Chrome's state without waking the service worker.
  const observer = await browser.newPage();
  await observer.goto(`chrome-extension://${extId}/manifest.json`);
  const probe = await browser.newPage();
  const tellsClosed = await observer.evaluate(() => Boolean(chrome.sidePanel.onClosed));

  /** Whether a page loaded now has the hook, and what the extension has registered and stored. */
  async function readState() {
    await probe.goto(`${BASE}/new-page`);
    const hook = await probe.evaluate(() => Boolean(window[Symbol.for('tid-video-data')]));
    return { hook, ...await readStored() };
  }
  const readStored = () => observer.evaluate(async () => ({
    scripts: (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id),
    tokens: Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('preview-token:')),
  }));
  /** The first state that is `ok`, or the last one read when the time is up. */
  async function waitState(ok, timeout = 5000) {
    const end = Date.now() + timeout;
    let state = await readState();
    while (!ok(state) && Date.now() < end) {
      await sleep(100);
      state = await readState();
    }
    return state;
  }
  const describe = (s) => `hook: ${s.hook}, scripts: ${s.scripts.length}, tokens: ${s.tokens.length}`;
  const noHook = (s) => !s.hook && !s.scripts.length;

  /** Cleaning up takes a moment, so a hook that is wrongly removed may still be there at first. */
  async function checkHookStays(name) {
    const lost = await waitState((s) => !s.hook, 1500);
    check(name, lost.hook, describe(lost));
  }
  /**
   * Checks that nothing is left, then clears what is, so that each closing is judged on its own.
   * atOnce: Chrome tells about this closing (142+), so it must not take a page load to clean up.
   */
  async function checkHookGone(name, { atOnce = true } = {}) {
    if (atOnce && tellsClosed) {
      const end = Date.now() + 5000;
      let stored = await readStored();
      while ((stored.scripts.length || stored.tokens.length) && Date.now() < end) {
        await sleep(50);
        stored = await readStored();
      }
      check(`${name}, before any page loads`, !stored.scripts.length && !stored.tokens.length,
        `scripts: ${stored.scripts.length}, tokens: ${stored.tokens.length}`);
    }
    const state = await waitState((s) => noHook(s) && !s.tokens.length);
    check(name, noHook(state), describe(state));
    await observer.evaluate(async (tokens) => {
      await chrome.scripting.unregisterContentScripts();
      await chrome.storage.session.remove(tokens);
    }, state.tokens);
    return state;
  }

  async function open(page) {
    await page.bringToFront();
    const side = await openSidePanel(browser, extId, page);
    await side.panel.waitForSelector('#grid .tile', { timeout: 10000 });
    return side;
  }
  /** Lists the page's images in the panel, which makes a preview token for each. */
  async function pickFromPage({ panel }) {
    await panel.waitForSelector('#page-picker-toggle:not([disabled])');
    await panel.$eval('#page-picker-toggle', (b) => b.click());
    await panel.waitForFunction(() => document.querySelectorAll('#page-picker-list .picker-item-btn').length === 2, { timeout: 10000 });
    return (await readState()).tokens;
  }
  async function newWindow() {
    const page = await browser.newPage({ type: 'window' });
    await page.goto(`${BASE}/second-window`);
    return page;
  }

  const first = await browser.newPage();
  await first.goto(`${BASE}/first-window`);

  // --- One panel, closed with the toolbar icon
  const before = await readState();
  check('before a panel opens, a new page has no hook', noHook(before), describe(before));
  let side = await open(first);
  let state = await waitState((s) => s.hook);
  check('while the panel is open, a new page has the hook', state.hook, describe(state));
  let tokens = await pickFromPage(side);
  check('Pick from page makes a preview token for each image', tokens.length === 2, `${tokens.length} tokens`);
  check('the toolbar icon closes the panel', await side.close());
  state = await checkHookGone('after closing with the toolbar icon, the hook is gone');
  check('after closing with the toolbar icon, the preview tokens are gone', !state.tokens.length, describe(state));

  // --- Panels in two windows
  let second = await newWindow();
  side = await open(first);
  const otherSide = await open(second);
  tokens = await pickFromPage(otherSide);
  await side.close();
  await checkHookStays('with panels in two windows, closing one keeps the hook');
  state = await readState();
  check('with panels in two windows, closing one keeps the other\'s preview tokens',
    tokens.length === 2 && tokens.every((t) => state.tokens.includes(t)), describe(state));
  await otherSide.close();
  state = await checkHookGone('closing the second panel too removes the hook');
  check('closing the second panel too removes its preview tokens', !state.tokens.length, describe(state));

  // --- The panel's window closes, the other window stays
  await open(second);
  state = await waitState((s) => s.hook);
  check('the panel in the second window gives new pages the hook', state.hook, describe(state));
  await second.close();
  await checkHookGone('after closing the panel\'s window, the hook is gone');

  // --- A prefix typed just before the panel's window closes. Chrome drops what the panel saves as it closes.
  second = await newWindow();
  side = await open(second);
  await side.panel.$eval('#prefix', (input) => input.select());
  await side.panel.type('#prefix', 'Garden');
  await second.close();
  await targetGone(browser, side.target);
  side = await open(first);
  const prefix = await side.panel.$eval('#prefix', (input) => input.value);
  check('a prefix typed right before the window closes is kept', prefix === 'Garden', prefix);
  await side.close();

  // --- Closed and opened again at once, so cleaning up after one panel meets the start of the next
  side = await open(first);
  await side.close();
  side = await open(first);
  await waitState((s) => s.hook);
  await checkHookStays('closing and reopening right away leaves a working hook');
  await side.close();
  await checkHookGone('after closing the reopened panel, the hook is gone');

  // --- Another extension's panel takes the place of ours. Chrome says that ours closed, but keeps
  // its page until the other panel closes, and doesn't tell about that.
  side = await open(first);
  tokens = await pickFromPage(side);
  const other = [...(await browser.extensions()).values()].find((e) => e.name === 'Other panel');
  await first.triggerExtensionAction(other);
  const otherPanel = await browser.waitForTarget((t) => t.url().endsWith('/other.html'), { timeout: 10000 });
  await first.triggerExtensionAction(other);
  check('another extension\'s panel takes the place of ours and closes', tokens.length === 2 && await targetGone(browser, otherPanel) && await targetGone(browser, side.target));
  state = await checkHookGone('after another panel took the place of ours and closed, the hook is gone', { atOnce: false });
  check('after another panel took the place of ours and closed, the preview tokens are gone', !state.tokens.length, describe(state));

  // --- Chrome stops an idle service worker, so it may not be running when the panel closes
  side = await open(first);
  await waitState((s) => s.hook);
  const isWorker = (t) => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${extId}/`);
  const running = browser.targets().find(isWorker);
  await (await running?.worker())?.close();
  check('the service worker is stopped', await targetGone(browser, running) && !browser.targets().some(isWorker));
  await side.close();
  await checkHookGone('after closing with the service worker stopped, the hook is gone');
} finally {
  await close();
  await removeProfile(OTHER);
  server.close();
}
runner.finish();
