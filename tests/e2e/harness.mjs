// Shared helpers for the end-to-end test scripts in tests/e2e/.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findChrome } from './chrome.mjs';

export const E2E_DIR = import.meta.dirname;
/** Set EXTENSION_DIR to test another copy, such as one with part of a fix removed. */
export const DEFAULT_EXTENSION_DIR = path.resolve(process.env.EXTENSION_DIR || path.join(E2E_DIR, '../../extension'));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The panel updates names and counts once per frame, so wait for one before reading them. */
export const nextFrame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));

export function serveByteRange(req, res, body, type, extraHeaders = {}) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (!range) return false;
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
  res.writeHead(206, {
    'content-type': type,
    'content-length': end - start + 1,
    'content-range': `bytes ${start}-${end}/${body.length}`,
    'accept-ranges': 'bytes',
    ...extraHeaders,
  });
  res.end(body.subarray(start, end + 1));
  return true;
}

export function readVideoTiles(panel) {
  return panel.$$eval('#grid .tile', (els) => els.map((e) => ({
    key: e.dataset.key,
    status: ['loading', 'ready', 'not-image', 'error'].find((c) => e.classList.contains(c)),
    video: e.classList.contains('video'),
    fname: e.querySelector('.fname').textContent,
    info: e.querySelector('.info').textContent,
  })));
}

export async function waitVideoTilesSettled(panel, count) {
  for (let i = 0; i < 150; i++) {
    const t = await readVideoTiles(panel);
    if (t.length === count && t.every((x) => x.status !== 'loading' && (!x.video || /×/.test(x.info)))) break;
    await sleep(100);
  }
  await nextFrame(panel);
  return readVideoTiles(panel);
}

export async function altClick(page, selector, { double = false } = {}) {
  const { x, y } = await page.$eval(selector, (e) => {
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.keyboard.down('Alt');
  await page.mouse.click(x, y);
  if (double) {
    // As slow as a person's double-click, so the panel has answered the first click.
    await sleep(150);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
  }
  await page.keyboard.up('Alt');
}

export async function requireChrome(hint = '') {
  const chrome = await findChrome();
  if (!chrome) {
    console.error('No Chrome found. Set CHROME_PATH to the Chrome executable.' + (hint ? `\n  ${hint}` : ''));
    process.exit(2);
  }
  return chrome;
}

export function createRunner() {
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
  function finish({ exit = true } = {}) {
    console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
    if (exit) process.exit(failures ? 1 : 0);
    process.exitCode = failures ? 1 : 0;
    return failures;
  }
  return {
    check,
    checkSteps,
    get failures() { return failures; },
    finish,
  };
}

/** Chrome can hold on to its files for a moment after it closes. */
export const removeProfile = (dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});

/** Each launch gets a profile of its own, removed by close(). Pass profileDir to keep one between launches. */
export async function launchExtension({
  chrome,
  extensionDir = DEFAULT_EXTENSION_DIR,
  otherExtensions = [],
  profileDir,
  tempPrefix = 'bulkfetch-e2e-',
  headless = true,
  extraArgs = [],
  logVersion = true,
} = {}) {
  const executablePath = chrome || await requireChrome();
  const isTemp = !profileDir;
  const userDataDir = isTemp
    ? await fs.mkdtemp(path.join(os.tmpdir(), tempPrefix))
    : profileDir;
  const browser = await puppeteer.launch({
    executablePath,
    headless,
    pipe: true,
    enableExtensions: [extensionDir, ...otherExtensions],
    userDataDir,
    args: ['--no-first-run', '--no-default-browser-check', ...extraArgs],
    defaultViewport: null,
  });
  const close = async () => {
    await browser.close();
    if (isTemp) await removeProfile(userDataDir);
  };
  try {
    if (logVersion) {
      console.log(`Testing ${await browser.version()} (${executablePath})`);
      if (process.env.EXTENSION_DIR) console.log(`Extension from ${extensionDir}`);
    }
    const swTarget = await browser.waitForTarget(
      (t) => t.type() === 'service_worker' && t.url().endsWith('/background.js'),
      { timeout: 60000 },
    );
    const sw = await swTarget.worker();
    // Until the background script is active, a panel that opens gets no previews.
    await sw.evaluate(async () => {
      while (self.registration.active?.state !== 'activated') await new Promise((r) => setTimeout(r, 20));
    });
    const extId = new URL(swTarget.url()).host;
    return { browser, sw, extId, profileDir: userDataDir, close };
  } catch (err) {
    await close().catch(() => {});
    throw err;
  }
}

/**
 * Opens the panel page in a normal window. Closing that differs from closing the real
 * side panel: use openSidePanel() to test what happens when the panel closes.
 */
export async function openPanel(browser, sw, extId, windowId, {
  width = 420,
  height = 1000,
  viewport = { width: 400, height: 1100 },
  logConsole = false,
  logPageError = false,
} = {}) {
  const url = `chrome-extension://${extId}/sidepanel/sidepanel.html?windowId=${windowId}`;
  await sw.evaluate((u, w, h) => chrome.windows.create({ url: u, width: w, height: h }), url, width, height);
  const target = await browser.waitForTarget((t) => t.url() === url);
  const page = await target.page();
  if (viewport) await page.setViewport(viewport);
  if (logConsole) {
    const levels = logConsole === 'warn' ? ['error', 'warn'] : ['error'];
    page.on('console', (m) => levels.includes(m.type()) && console.log('  [panel console]', m.text()));
  }
  if (logPageError) {
    page.on('pageerror', (e) => console.log('  [panel error]', e.message));
  }
  // Chrome reports the new window's address before the panel has replaced the blank page.
  await page.waitForFunction((u) => location.href === u && document.readyState === 'complete', { polling: 50 }, url);
  return page;
}

/** Waits for a target to go away, and tells whether it did. */
export async function targetGone(browser, target, timeout = 10000) {
  const end = Date.now() + timeout;
  while (browser.targets().includes(target) && Date.now() < end) await sleep(50);
  return !browser.targets().includes(target);
}

/**
 * Clicks the toolbar icon on `page`, which opens the real side panel in its window.
 * close() clicks it again and tells whether the panel went away.
 */
export async function openSidePanel(browser, extId, page) {
  const ext = (await browser.extensions()).get(extId);
  const url = `chrome-extension://${extId}/sidepanel/sidepanel.html`;
  // Panels in other windows have the same address.
  const before = new Set(browser.targets());
  await page.triggerExtensionAction(ext);
  const target = await browser.waitForTarget((t) => t.url() === url && !before.has(t), { timeout: 10000 });
  // asPage(): Puppeteer may classify the side panel target as non-page, so page() can be null.
  const panel = await target.asPage();
  const close = async () => {
    await page.triggerExtensionAction(ext);
    return targetGone(browser, target);
  };
  return { target, panel, close };
}

export async function seedOpfsFolder(panel, folderName, settings, { clear = false, reload = true } = {}) {
  await panel.evaluate(async (name, cfg, shouldClear) => {
    if (cfg) await chrome.storage.local.set({ settings: cfg });
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(name, { create: true });
    if (shouldClear) {
      for await (const [entry] of dir.entries()) await dir.removeEntry(entry);
    }
    await new Promise((resolve, reject) => {
      // Kept under the old extension name for backward compatibility with extension/lib/folder.js so existing users keep their saved folder.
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
  }, folderName, settings ?? null, clear);
  if (reload) await panel.reload();
}

export async function readOpfsHashes(panel, folderName) {
  return panel.evaluate(async (name) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
    const out = {};
    for await (const [file, h] of dir.entries()) {
      const buf = await (await h.getFile()).arrayBuffer();
      const d = await crypto.subtle.digest('SHA-256', buf);
      out[file] = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return out;
  }, folderName);
}

/** Badge and note texts in the collector's closed shadow root, read through the DevTools protocol. */
export async function readCollectorOverlay(page) {
  const cdp = await page.createCDPSession();
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const out = { badges: [], notes: [] };
    (function walk(n) {
      const attrs = n.attributes;
      if (n.nodeName === 'DIV' && attrs?.includes('class')) {
        const cls = attrs[attrs.indexOf('class') + 1] || '';
        const text = n.children?.find((c) => c.nodeType === 3)?.nodeValue ?? '';
        if (/^b( |$)/.test(cls) && !attrs.includes('hidden')) out.badges.push(text);
        if (cls === 'note') out.notes.push(text);
      }
      for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) walk(c);
    })(root);
    out.badges.sort();
    return out;
  } finally {
    await cdp.detach();
  }
}

/** Track handlers ('vide', 'soun') and the video track's width × height, read from an MP4's boxes. */
export function mp4Tracks(buf) {
  const out = { handlers: [], size: '' };
  const walk = (start, end) => {
    for (let at = start; at + 8 <= end;) {
      let size = buf.readUInt32BE(at);
      const type = buf.toString('latin1', at + 4, at + 8);
      let head = 8;
      if (size === 1) { size = Number(buf.readBigUInt64BE(at + 8)); head = 16; }
      if (size === 0) size = end - at;
      if (size < head) break;
      if (['moov', 'trak', 'mdia'].includes(type)) walk(at + head, at + size);
      if (type === 'hdlr') out.handlers.push(buf.toString('latin1', at + head + 8, at + head + 12));
      if (type === 'tkhd') {
        const v = buf[at + head];
        const w = buf.readUInt32BE(at + head + (v === 1 ? 88 : 76)) >>> 16;
        const h = buf.readUInt32BE(at + head + (v === 1 ? 92 : 80)) >>> 16;
        if (w && h) out.size = `${w}x${h}`;
      }
      at += size;
    }
  };
  walk(0, buf.length);
  return out;
}

/** On a busy computer Chrome can give empty recordings. Record once more, then say what went wrong. */
async function retryEmpty(record) {
  for (let attempt = 1; ; attempt++) {
    const { empty, value } = await record();
    if (!empty.length) return value;
    const what = `Chrome gave an empty recording for ${empty.join(', ')}`;
    if (attempt === 2) throw new Error(`${what}, twice. The computer is probably too busy: run fewer suites at once.`);
    console.log(`  ${what}; recording again`);
  }
}

/** Record canvas clips in Chrome via MediaRecorder and return { [name]: { mimeType, buffer } }. */
export const recordClips = (...args) => retryEmpty(() => recordClipsOnce(...args));

async function recordClipsOnce(browser, url, specs, { durationMs = 2500, width = 320, height = 240 } = {}) {
  const rec = await browser.newPage();
  try {
    await rec.goto(url);
    const clips = await rec.evaluate(async (entries, duration, w, h) => {
      async function record(types) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d');
        let t = 0;
        const timer = setInterval(() => { g.fillStyle = `hsl(${t++ * 10},70%,50%)`; g.fillRect(0, 0, w, h); }, 40);
        const mimeType = types.find((x) => MediaRecorder.isTypeSupported(x));
        const r = new MediaRecorder(c.captureStream(25), { mimeType });
        const parts = [];
        r.ondataavailable = (e) => parts.push(e.data);
        r.start();
        await new Promise((res) => setTimeout(res, duration));
        r.stop();
        await new Promise((res) => { r.onstop = res; });
        clearInterval(timer);
        const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { mimeType, b64: btoa(bin) };
      }
      const out = {};
      for (const [name, types] of entries) out[name] = await record(types);
      return out;
    }, Object.entries(specs), durationMs, width, height);
    return {
      empty: Object.keys(clips).filter((k) => !clips[k].b64),
      value: Object.fromEntries(
        Object.entries(clips).map(([k, { mimeType, b64 }]) => [k, { mimeType, buffer: Buffer.from(b64, 'base64') }]),
      ),
    };
  } finally {
    await rec.close();
  }
}

/**
 * Record multiple video, audio, or combined A/V streams in parallel via MediaRecorder,
 * POST each blob to `${uploadBase}/upload/${name}`, and optionally measure MediaSource duration.
 */
export const recordMediaTracks = (...args) => retryEmpty(() => recordMediaTracksOnce(...args));

async function recordMediaTracksOnce(browser, url, specs, {
  uploadBase = '',
  durationMs = 2500,
  hueStep = 9,
  measure = null,
} = {}) {
  const rec = await browser.newPage();
  try {
    await rec.goto(url);
    return await rec.evaluate(async (tracks, base, duration, step, measureSpec) => {
      const timers = [];
      const record = async (stream, type) => {
        const r = new MediaRecorder(stream, { mimeType: type });
        const parts = [];
        r.ondataavailable = (e) => parts.push(e.data);
        r.start();
        await new Promise((x) => setTimeout(x, duration));
        r.stop();
        await new Promise((x) => { r.onstop = x; });
        return new Blob(parts);
      };
      const canvas = (w, h, hue) => {
        const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
        const g = c.getContext('2d');
        let t = 0;
        timers.push(setInterval(() => { g.fillStyle = `hsl(${hue + t++ * step},70%,50%)`; g.fillRect(0, 0, w, h); }, 40));
        return c.captureStream(25);
      };
      const needsAudio = tracks.some((tr) => tr.kind === 'audio' || tr.kind === 'av');
      let ac = null;
      let dst = null;
      if (needsAudio) {
        ac = new AudioContext();
        const osc = ac.createOscillator();
        dst = ac.createMediaStreamDestination();
        osc.connect(dst);
        osc.start();
      }
      const makeStream = (tr) => {
        if (tr.kind === 'audio') return dst.stream;
        const v = canvas(tr.width, tr.height, tr.hue);
        return tr.kind === 'av' ? new MediaStream([...v.getTracks(), ...dst.stream.getTracks()]) : v;
      };
      const blobs = await Promise.all(tracks.map((tr) => record(makeStream(tr), tr.mimeType)));
      for (const id of timers) clearInterval(id);
      if (ac) await ac.close().catch(() => {});
      const byName = Object.fromEntries(tracks.map((tr, i) => [tr.name, blobs[i]]));
      const empty = tracks.filter((tr, i) => !blobs[i].size).map((tr) => tr.name);
      if (empty.length) return { empty };
      for (const [name, blob] of Object.entries(byName)) {
        await fetch(`${base}/upload/${name}`, { method: 'POST', body: blob });
      }
      if (!measureSpec) return { empty };
      const ms = new MediaSource();
      const v = document.createElement('video');
      v.src = URL.createObjectURL(ms);
      await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
      const sbs = measureSpec.types.map((t) => ms.addSourceBuffer(t));
      for (const [i, name] of measureSpec.names.entries()) {
        sbs[i].appendBuffer(await byName[name].arrayBuffer());
        await new Promise((r) => sbs[i].addEventListener('updateend', r, { once: true }));
      }
      ms.endOfStream();
      return { empty, value: ms.duration };
    }, specs, uploadBase, durationMs, hueStep, measure);
  } finally {
    await rec.close();
  }
}
