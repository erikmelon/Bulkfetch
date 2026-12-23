import {
  DEFAULT_SETTINGS, SEPARATORS, normalizeSettings, sanitizePrefix,
  planNames, findConflicts, resolvePlan, highestNumber, fileNameFor, formatDuration, formatSize, itemNoun,
} from '../lib/naming.js';
import { loadTabImage, loadImageUrl, loadVideoParts } from '../lib/loader.js';
import { isAllowedCollectUrl } from '../lib/collect-url.js';
import { joinTracks } from '../lib/mux.js';
import { resolveType } from '../lib/imagetype.js';
import * as folder from '../lib/folder.js';
import * as vsco from '../lib/vsco.js';
import * as vscoTab from '../lib/vsco-tab.js';
import { peekBytes, idleAbort, bodySize, sizeProgress } from '../lib/stream.js';

const MAX_PARALLEL_LOADS = 4;
// VSCO mode: pauses so the site isn't hammered, and limits for the page-scroll fallback.
const VSCO_PAGE_DELAY_MS = 400;
const VSCO_DOWNLOAD_DELAY_MS = 250;
const VSCO_DOM_QUIET_ROUNDS = 3;
const VSCO_DOM_MAX_ROUNDS = 400;
// A file fetched at save time fails if no bytes arrive for this long.
const STALL_TIMEOUT_MS = 60_000;
// From this size the progress line says to keep the panel open.
const LARGE_FILE_BYTES = 8 * 1024 * 1024;
const PROGRESS_PAINT_MS = 150;
// Types Chrome cannot display. They are still saved, just without a preview.
const NO_PREVIEW_TYPES = new Set(['image/heic', 'image/heif', 'image/tiff', 'image/jxl']);
const COLLECT_SCRIPT = 'content/collect.js';
const VIDEO_DATA_SCRIPT = 'content/videodata.js';
const COLLECT_PORT = 'tid-collect';

const $ = (id) => document.getElementById(id);
const els = {
  counts: $('counts'),
  source: $('source'),
  useAll: $('use-all'),
  useAllLabel: $('use-all-label'),
  gridSection: $('grid-section'),
  grid: $('grid'),
  empty: $('empty'),
  toggleAll: $('toggle-all'),
  resetOrder: $('reset-order'),
  prefix: $('prefix'),
  separator: $('separator'),
  namePreview: $('name-preview'),
  nameWarning: $('name-warning'),
  folderName: $('folder-name'),
  folderHint: $('folder-hint'),
  chooseFolder: $('choose-folder'),
  numberingButton: $('numbering-button'),
  numbering: $('numbering'),
  actions: $('actions'),
  download: $('download'),
  progress: $('progress'),
  progressFill: $('progress-fill'),
  progressText: $('progress-text'),
  conflictDialog: $('conflict-dialog'),
  conflictText: $('conflict-text'),
  conflictList: $('conflict-list'),
  conflictContinue: $('conflict-continue'),
  summaryDialog: $('summary-dialog'),
  summaryTitle: $('summary-title'),
  summaryText: $('summary-text'),
  summaryList: $('summary-list'),
  tileTemplate: $('tile-template'),
  vsco: $('vsco'),
  vscoTitle: $('vsco-title'),
  vscoHint: $('vsco-hint'),
  vscoCollect: $('vsco-collect'),
  vscoCancel: $('vsco-cancel'),
  vscoExit: $('vsco-exit'),
  vscoStatus: $('vsco-status'),
  vscoNote: $('vsco-note'),
  picks: $('picks'),
  picksClear: $('picks-clear'),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @typedef {object} Entry
 * @property {string} key 'tab:<id>' for a tab, 'vsco:<mediaId>' for a VSCO photo, 'pick:<url>' for a collected image
 * @property {number} [tabId] the tab (tabs mode only)
 * @property {string} [previewUrl] thumbnail shown when there is no blob yet (VSCO)
 * @property {string} [remoteUrl] file fetched only when saving (VSCO originals, videos)
 * @property {string} [audioUrl] a streamed video's separate audio file, joined with remoteUrl when saving
 * @property {import('../lib/loader.js').Fetch} [fetchAudio] how to fetch audioUrl
 * @property {'image'|'video'} [kind]
 * @property {import('../lib/loader.js').Fetch} [fetchFile] how to fetch a video when saving
 * @property {{still: string, width: number, height: number, duration: number}} [shown] the video as the page
 *   showed it (collected videos), for a tile that can't play the file itself
 * @property {number} [size] bytes, when known (videos)
 * @property {number} [duration] seconds (videos)
 * @property {boolean} [noPreview] the video can be saved but Chrome can't show it
 * @property {() => Promise<any>} [load] loads the image again (collected images)
 * @property {string} url
 * @property {string} title
 * @property {'loading'|'ready'|'not-image'|'error'} status
 * @property {boolean} included
 * @property {Blob} [blob]
 * @property {string} [mime]
 * @property {string} [ext]
 * @property {number} [width]
 * @property {number} [height]
 * @property {string} [objectUrl]
 * @property {string} [reason]
 * @property {Promise<void>} [loading]
 * @property {symbol} [loadToken]
 * @property {HTMLLIElement} el
 */

const state = {
  windowId: null,
  settings: { ...DEFAULT_SETTINGS },
  useAll: false,
  /** @type {Map<string, Entry>} cache of every tab seen (and VSCO photos), so re-selecting does not refetch */
  entries: new Map(),
  /** @type {string[]} entry keys in grid (= save) order */
  order: [],
  /** Natural order: tab-strip order, or gallery order in VSCO mode. "Reset order" returns to it. */
  tabStripOrder: [],
  /**
   * 'tabs': one image per selected tab. 'vsco': every photo of one VSCO gallery.
   * 'picks': images Alt+clicked on pages (collect mode).
   */
  mode: 'tabs',
  /** @type {string[]} keys of the collected images, in the order they were collected */
  picks: [],
  /** @type {{tabId: number, username: string}|null} the single selected tab, when it is a VSCO gallery */
  vscoOffer: null,
  /** VSCO mode state, null in tabs mode. */
  vsco: null,
  /** The user's own prefix while VSCO mode suggests <username>. */
  savedPrefix: null,
  customOrder: false,
  /** @type {FileSystemDirectoryHandle|null} */
  folder: null,
  busy: false,
  refreshPending: false,
};

// ---------------------------------------------------------------- loading

const loadQueue = [];
let activeLoads = 0;

function runLimited(task) {
  return new Promise((resolve, reject) => {
    loadQueue.push({ task, resolve, reject });
    pumpQueue();
  });
}

function pumpQueue() {
  while (activeLoads < MAX_PARALLEL_LOADS && loadQueue.length) {
    const { task, resolve, reject } = loadQueue.shift();
    activeLoads++;
    (async () => {
      try {
        resolve(await task());
      } catch (err) {
        reject(err);
      } finally {
        activeLoads--;
        pumpQueue();
      }
    })();
  }
}

function clearImage(entry) {
  if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
  if (entry.kind === 'video') entry.remoteUrl = '';
  Object.assign(entry, {
    audioUrl: '', fetchAudio: null,
    blob: null, mime: '', ext: '', width: 0, height: 0, objectUrl: '', reason: '',
    kind: 'image', fetchFile: null, size: 0, duration: 0, noPreview: false,
  });
}

function startLoad(entry, load) {
  const token = Symbol('load');
  entry.loadToken = token;
  clearImage(entry);
  entry.status = 'loading';
  updateTile(entry);
  entry.loading = (async () => {
    let result;
    try {
      result = await runLimited(async () => (entry.loadToken === token ? load() : null));
    } catch (err) {
      result = { status: 'error', reason: err?.message || String(err) };
    }
    if (!result || entry.loadToken !== token) return;
    await applyResult(entry, result);
    if (entry.loadToken === token) {
      updateTile(entry);
      updateDerived();
    }
  })();
}

async function applyResult(entry, result) {
  if (result.status !== 'ready') {
    entry.status = result.status;
    entry.mime = result.mime || '';
    entry.reason = result.reason;
    return;
  }
  if (result.kind === 'video') {
    // Nothing is downloaded yet. The tile's <video> shows the first frame and
    // reads the size and duration (see createEntry); saving streams the file.
    Object.assign(entry, {
      status: 'ready', kind: 'video', mime: result.mime, ext: result.ext, size: result.size,
      remoteUrl: result.remoteUrl, fetchFile: result.fetchFile,
      audioUrl: result.audioUrl || '', fetchAudio: result.fetchAudio || null,
    });
    // A file only its page may fetch: the tile can't play it, so it shows what the page showed.
    if (result.source === 'tab') {
      const { still, width, height, duration } = entry.shown;
      Object.assign(entry, { noPreview: true, previewUrl: still, width, height, duration });
    }
    return;
  }
  const objectUrl = URL.createObjectURL(result.blob);
  try {
    const img = new Image();
    img.src = objectUrl;
    await img.decode();
    Object.assign(entry, { width: img.naturalWidth, height: img.naturalHeight, objectUrl });
  } catch {
    if (!NO_PREVIEW_TYPES.has(result.mime)) {
      URL.revokeObjectURL(objectUrl);
      entry.status = 'error';
      entry.reason = `The ${result.ext.toUpperCase()} data is damaged or incomplete (it could not be decoded)`;
      return;
    }
    URL.revokeObjectURL(objectUrl);
  }
  Object.assign(entry, { status: 'ready', blob: result.blob, mime: result.mime, ext: result.ext });
}

// ---------------------------------------------------------------- tab selection

let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 120);
}

async function refresh() {
  if (state.busy) {
    state.refreshPending = true;
    return;
  }
  let tabs;
  try {
    tabs = await chrome.tabs.query({ windowId: state.windowId });
  } catch (err) {
    console.error('Could not read tabs', err);
    return;
  }
  tabs.sort((a, b) => a.index - b.index);
  const highlighted = tabs.filter((t) => t.highlighted);
  const single = highlighted.length <= 1;

  const offerTab = single ? (highlighted[0] || tabs.find((t) => t.active)) : null;
  const offerUrl = offerTab ? (offerTab.pendingUrl || offerTab.url || '') : '';
  const username = offerUrl ? vsco.parseGalleryUrl(offerUrl) : null;
  state.vscoOffer = username ? { tabId: offerTab.id, username } : null;
  // VSCO mode lasts while its tab is the only selected tab, even if that tab
  // moves to another page of the site (e.g. opens a photo), but not to
  // another account's gallery.
  if (state.mode === 'vsco' && !isSameGallery(state.vsco, single ? offerTab : null, username)) exitVsco();
  renderVsco();
  renderPicks();
  if (state.mode !== 'tabs') {
    els.source.hidden = true;
    renderGrid();
    return;
  }

  els.source.hidden = !(single && tabs.length > 1);
  els.useAllLabel.textContent = `Use all ${tabs.length} tabs in this window`;
  const chosen = single && state.useAll ? tabs : highlighted;

  for (const tab of chosen) {
    const url = tab.url || tab.pendingUrl || '';
    const key = tabKey(tab.id);
    let entry = state.entries.get(key);
    if (!entry) {
      entry = createEntry(key, tab.id);
      state.entries.set(key, entry);
    }
    entry.title = tab.title || '';
    if (entry.url !== url || !entry.loadToken) {
      entry.url = url;
      startLoad(entry, () => loadTabImage(tab));
    }
  }

  setNaturalOrder(chosen.map((t) => tabKey(t.id)));
  renderGrid();
}

const tabKey = (tabId) => `tab:${tabId}`;

function isSameGallery(v, tab, username) {
  if (!tab || tab.id !== v.tabId) return false;
  if (tab.pendingUrl && !vsco.isVscoUrl(tab.pendingUrl)) return false;
  if (username) return username.toLowerCase() === v.username.toLowerCase();
  return vsco.isVscoUrl(tab.pendingUrl || tab.url || '');
}

/** Sets the natural order; a custom order keeps its arrangement and gets new keys at the end. */
function setNaturalOrder(keys) {
  state.tabStripOrder = keys;
  if (state.customOrder) {
    const keySet = new Set(keys);
    const kept = state.order.filter((k) => keySet.has(k));
    const keptSet = new Set(kept);
    state.order = [...kept, ...keys.filter((k) => !keptSet.has(k))];
  } else {
    state.order = [...keys];
  }
}

function forgetEntry(key) {
  const entry = state.entries.get(key);
  if (!entry) return;
  entry.loadToken = null;
  clearImage(entry);
  entry.el.remove();
  state.entries.delete(key);
}

const forgetTab = (tabId) => forgetEntry(tabKey(tabId));

// ---------------------------------------------------------------- rendering

function createEntry(key, tabId) {
  const el = els.tileTemplate.content.firstElementChild.cloneNode(true);
  el.dataset.key = key;
  /** @type {Entry} */
  const entry = { key, tabId, url: '', title: '', status: 'loading', included: true, el };
  const video = el.querySelector('video');
  video.addEventListener('loadedmetadata', () => {
    if (entry.kind !== 'video') return;
    Object.assign(entry, { width: video.videoWidth, height: video.videoHeight, duration: video.duration, noPreview: false });
    updateTile(entry);
  });
  video.addEventListener('error', () => {
    if (entry.kind !== 'video' || !video.getAttribute('src')) return;
    entry.noPreview = true;
    updateTile(entry);
  });
  el.querySelector('input[type=checkbox]').addEventListener('change', (e) => {
    entry.included = e.target.checked;
    updateTile(entry);
    updateDerived();
  });
  el.querySelector('.retry').addEventListener('click', async (e) => {
    e.stopPropagation();
    if (entry.load) {
      startLoad(entry, entry.load);
      return;
    }
    if (tabId === undefined) return;
    try {
      const tab = await chrome.tabs.get(tabId);
      startLoad(entry, () => loadTabImage(tab));
    } catch {
      forgetTab(tabId);
      scheduleRefresh();
    }
  });
  return entry;
}

function renderGrid() {
  const wanted = state.order.map((id) => state.entries.get(id).el);
  const wantedSet = new Set(wanted);
  for (const child of [...els.grid.children]) if (!wantedSet.has(child)) child.remove();
  wanted.forEach((el, i) => {
    if (els.grid.children[i] !== el) els.grid.insertBefore(el, els.grid.children[i] ?? null);
  });
  for (const id of state.order) updateTile(state.entries.get(id));
  updateDerived();
}

function updateTile(entry) {
  const { el } = entry;
  el.classList.remove('loading', 'ready', 'not-image', 'error');
  el.classList.add(entry.status);
  el.classList.toggle('excluded', !entry.included && entry.status === 'ready');
  el.draggable = !state.busy;

  el.classList.toggle('video', entry.kind === 'video' && entry.status === 'ready');
  const video = el.querySelector('video');
  const videoSrc = entry.kind === 'video' && entry.status === 'ready' && !entry.noPreview ? `${entry.remoteUrl}#t=0.1` : '';
  if (video.getAttribute('src') !== (videoSrc || null)) {
    if (videoSrc) video.src = videoSrc;
    else { video.removeAttribute('src'); video.load(); }
  }

  const img = el.querySelector('img');
  const src = entry.objectUrl || entry.previewUrl;
  if (src) {
    if (entry.previewUrl && !entry.objectUrl) img.loading = 'lazy';
    if (img.getAttribute('src') !== src) img.src = src;
  } else {
    img.removeAttribute('src');
  }

  const checkbox = el.querySelector('input[type=checkbox]');
  checkbox.checked = entry.included;
  checkbox.disabled = state.busy;

  const info = el.querySelector('.info');
  if (entry.status === 'ready' && entry.kind === 'video') {
    const type = entry.ext.toUpperCase();
    const parts = entry.width ? [`${entry.width} × ${entry.height}`] : [];
    if (formatDuration(entry.duration)) parts.push(formatDuration(entry.duration));
    if (entry.size) parts.push(formatSize(entry.size));
    parts.push(entry.noPreview && !entry.previewUrl ? `${type} video · no preview` : type);
    info.textContent = parts.join(' · ');
  } else if (entry.status === 'ready') {
    const type = entry.ext.toUpperCase();
    info.textContent = entry.width ? `${entry.width} × ${entry.height} · ${type}` : `${type} · no preview`;
  } else if (entry.status === 'loading') {
    info.textContent = 'Loading…';
  } else {
    info.textContent = entry.reason || '';
  }
  el.querySelector('.retry').hidden = entry.status !== 'error' || state.busy;

  const label = entry.title && entry.title !== entry.url ? `${entry.title}\n${entry.url}` : entry.url;
  el.title = label;
  el.setAttribute('aria-label', `${entry.title || entry.url}. ${info.textContent}`);
}

/** Items that will be saved, in grid order. */
function saveItems() {
  return state.order
    .map((id) => state.entries.get(id))
    .filter((e) => e.included && e.status === 'ready');
}

/** Numbers, names, counts, preview and button state: everything derived from order + settings. */
function updateDerived() {
  const items = saveItems();
  const names = planNames(items, state.settings);
  const nameOf = new Map(items.map((e, i) => [e, { name: names[i], number: state.settings.start + i }]));

  for (const id of state.order) {
    const entry = state.entries.get(id);
    const planned = nameOf.get(entry);
    const fname = entry.el.querySelector('.fname');
    const num = entry.el.querySelector('.num');
    num.textContent = planned ? String(planned.number) : '';
    if (planned) fname.textContent = planned.name;
    else if (entry.status === 'loading') fname.textContent = entry.included ? 'Waiting…' : 'Skipped';
    else if (entry.status === 'ready') fname.textContent = 'Skipped';
    else if (entry.status === 'not-image') fname.textContent = 'Not an image';
    else fname.textContent = 'Can’t load';
  }

  // Top bar: the counts line names the source, the icon follows it
  document.body.dataset.source = state.mode;
  const shown = state.order.map((id) => state.entries.get(id));
  const count = (s) => shown.filter((e) => e.status === s).length;
  const parts = [];
  if (state.mode === 'vsco') {
    parts.push(`VSCO @${state.vsco.username}`);
    if (shown.length) parts.push(`${shown.length} photo${shown.length === 1 ? '' : 's'}`);
    if (state.vsco.videos) parts.push(`${state.vsco.videos} video${state.vsco.videos === 1 ? '' : 's'} skipped`);
  } else if (state.mode === 'picks') {
    parts.push(`${shown.length} collected`);
  } else if (shown.length) {
    parts.push(`${shown.length} tab${shown.length === 1 ? '' : 's'}`);
  }
  if (state.mode === 'tabs') {
    const videos = shown.filter((e) => e.status === 'ready' && e.kind === 'video').length;
    const images = count('ready') - videos;
    if (images) parts.push(`${images} image${images === 1 ? '' : 's'}`);
    if (videos) parts.push(`${videos} video${videos === 1 ? '' : 's'}`);
  }
  if (count('loading')) parts.push(`${count('loading')} loading`);
  if (count('not-image')) parts.push(`${count('not-image')} not an image`);
  if (count('error')) parts.push(`${count('error')} can’t load`);
  els.counts.textContent = parts.join(' · ');

  els.empty.hidden = shown.length > 0 || state.mode !== 'tabs';
  const anyIncluded = shown.some((e) => e.included && e.status !== 'not-image' && e.status !== 'error');
  els.toggleAll.textContent = anyIncluded ? 'Untick all' : 'Tick all';
  els.toggleAll.hidden = !shown.some((e) => e.status === 'ready' || e.status === 'loading');
  els.resetOrder.hidden = !state.customOrder;

  // Name preview
  const s = state.settings;
  if (items.length === 0) {
    els.namePreview.textContent = `e.g. ${fileNameFor(s, s.start, 'jpg')}`;
  } else if (items.length === 1) {
    els.namePreview.textContent = `${names[0]}  (1 file)`;
  } else {
    els.namePreview.textContent = `${names[0]} … ${names[names.length - 1]}  (${items.length} files)`;
  }
  els.namePreview.title = els.namePreview.textContent;
  const warnings = [];
  if (els.prefix.value && sanitizePrefix(els.prefix.value) !== els.prefix.value.trim()) {
    warnings.push('Characters that can’t be used in file names (/ : \\ * ? " < > |) are left out.');
  }
  const lastNumber = s.start + items.length - 1;
  const maxForDigits = 10 ** s.digits - 1;
  if (items.length && lastNumber > maxForDigits) {
    warnings.push(`Numbers above ${maxForDigits} use more than ${s.digits} digit${s.digits === 1 ? '' : 's'}, so Finder may sort them out of order.`);
  }
  els.nameWarning.textContent = warnings.join(' ');
  els.nameWarning.hidden = warnings.length === 0;

  // Download button
  const pendingIncluded = shown.filter((e) => e.included && e.status === 'loading').length;
  const total = items.length + pendingIncluded;
  els.download.disabled = state.busy || total === 0 || !!state.vsco?.collecting;
  const noun = itemNoun(items);
  els.download.textContent = total ? `Download ${total} ${noun}${total === 1 ? '' : 's'}` : 'Download';

  sendLabels(nameOf);
}

// ---------------------------------------------------------------- reordering

let dragEl = null;

function commitDomOrder() {
  state.order = [...els.grid.children].map((el) => el.dataset.key);
  state.customOrder = state.order.some((id, i) => id !== state.tabStripOrder[i]);
  updateDerived();
}

function setupReordering() {
  els.grid.addEventListener('dragstart', (e) => {
    const tile = e.target.closest?.('.tile');
    if (!tile || state.busy) {
      e.preventDefault();
      return;
    }
    dragEl = tile;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', tile.dataset.key);
    // Fade the tile after the browser has taken its drag image.
    requestAnimationFrame(() => dragEl === tile && tile.classList.add('dragging'));
  });

  els.grid.addEventListener('dragover', (e) => {
    if (!dragEl) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const over = e.target.closest?.('.tile');
    if (!over || over === dragEl) return;
    const rect = over.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width / 2;
    const ref = after ? over.nextElementSibling : over;
    if (ref !== dragEl && dragEl.nextElementSibling !== ref) els.grid.insertBefore(dragEl, ref);
  });

  els.grid.addEventListener('drop', (e) => {
    if (dragEl) e.preventDefault();
  });

  els.grid.addEventListener('dragend', () => {
    if (!dragEl) return;
    dragEl.classList.remove('dragging');
    dragEl = null;
    commitDomOrder();
  });

  // Keyboard: Alt (⌥) + arrow keys move the focused tile, Space toggles it.
  els.grid.addEventListener('keydown', (e) => {
    const tile = e.target.closest?.('.tile');
    if (!tile || e.target !== tile || state.busy) return;
    if (e.altKey && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
      if (back && tile.previousElementSibling) els.grid.insertBefore(tile, tile.previousElementSibling);
      else if (!back && tile.nextElementSibling) els.grid.insertBefore(tile.nextElementSibling, tile);
      tile.focus();
      commitDomOrder();
    } else if (e.key === ' ' || e.key === 'Enter') {
      const box = tile.querySelector('input[type=checkbox]');
      if (getComputedStyle(box).display !== 'none' && !box.disabled) {
        e.preventDefault();
        box.click();
      }
    }
  });

  els.resetOrder.addEventListener('click', () => {
    state.customOrder = false;
    state.order = [...state.tabStripOrder];
    renderGrid();
  });

  els.toggleAll.addEventListener('click', () => {
    const shown = state.order.map((id) => state.entries.get(id));
    const anyIncluded = shown.some((e) => e.included && e.status !== 'not-image' && e.status !== 'error');
    for (const e of shown) {
      e.included = !anyIncluded;
      updateTile(e);
    }
    updateDerived();
  });
}

// Only the grid scrolls, and the browser sends the scroll keys there only when
// the focus is inside it. From anywhere else they are passed on here, except
// keys the focused control uses itself.
const PAGE_SCROLL = 0.875;
const LINE_SCROLL_PX = 40;
function setupScrollKeys() {
  document.addEventListener('keydown', (e) => {
    const { target, key } = e;
    const grid = els.gridSection;
    if (e.altKey || e.ctrlKey || e.metaKey || grid.contains(target)) return;
    if (document.querySelector('dialog[open], :popover-open')) return;
    const page = grid.clientHeight * PAGE_SCROLL;
    const inText = target === els.prefix;
    let top;
    if (key === 'PageDown') top = page;
    else if (key === 'PageUp') top = -page;
    else if (key === ' ' && target === document.body) top = e.shiftKey ? -page : page;
    else if (key === 'ArrowDown' && !inText) top = LINE_SCROLL_PX;
    else if (key === 'ArrowUp' && !inText) top = -LINE_SCROLL_PX;
    else if (key === 'Home' && !inText) top = -grid.scrollHeight;
    else if (key === 'End' && !inText) top = grid.scrollHeight;
    else return;
    e.preventDefault();
    grid.scrollBy({ top });
  });
}

// ---------------------------------------------------------------- naming settings

function fillNamingForm() {
  const s = state.settings;
  els.separator.replaceChildren(...SEPARATORS.map((o) => new Option(o.label, o.value)));
  els.prefix.value = s.prefix;
  els.separator.value = s.separator;
  document.querySelector(`input[name=start][value="${s.start}"]`).checked = true;
  document.querySelector(`input[name=digits][value="${s.digits}"]`).checked = true;
}

async function saveSettings() {
  state.settings = normalizeSettings({
    prefix: els.prefix.value,
    separator: els.separator.value,
    start: document.querySelector('input[name=start]:checked')?.value,
    digits: document.querySelector('input[name=digits]:checked')?.value,
  });
  updateDerived();
  // In VSCO mode the prefix is a per-gallery suggestion; the user's own prefix stays saved.
  const toStore = state.mode === 'vsco' && state.savedPrefix !== null
    ? { ...state.settings, prefix: state.savedPrefix } : state.settings;
  try {
    await chrome.storage.local.set({ settings: toStore });
  } catch (err) {
    console.warn('Could not save settings', err);
  }
}

function setupNaming() {
  for (const el of [els.prefix, els.separator, ...document.querySelectorAll('input[name=start], input[name=digits]')]) {
    el.addEventListener('input', saveSettings);
  }
  els.prefix.addEventListener('change', () => {
    els.prefix.value = state.settings.prefix;
    updateDerived();
  });
}

// ---------------------------------------------------------------- folder

/** Shows the chosen folder, and `problem` when something went wrong. */
function renderFolder(problem = '') {
  const name = state.folder?.name;
  els.folderName.textContent = name ?? 'Choose folder';
  els.chooseFolder.title = name ?? '';
  els.chooseFolder.setAttribute('aria-label', name ? `Folder: ${name}. Change` : 'Choose folder');
  els.folderHint.textContent = problem;
  els.folderHint.hidden = !problem;
}

/** Opens the folder dialog. Must be called from a click handler. */
async function chooseFolder() {
  try {
    const handle = await folder.pickFolder(state.folder);
    if (!handle) return null;
    state.folder = handle;
    await folder.saveFolder(handle);
    renderFolder();
    return handle;
  } catch (err) {
    console.error(err);
    renderFolder(`Could not use that folder: ${err?.message || err}`);
    return null;
  }
}

// ---------------------------------------------------------------- downloading

function setBusy(busy) {
  state.busy = busy;
  document.body.classList.toggle('panel-busy', busy);
  for (const el of [els.prefix, els.separator, els.chooseFolder, els.numberingButton, els.useAll, els.toggleAll, els.resetOrder,
    ...document.querySelectorAll('input[name=start], input[name=digits]')]) {
    el.disabled = busy;
  }
  if (busy && els.numbering.matches(':popover-open')) els.numbering.hidePopover();
  renderVsco();
  renderPicks();
  for (const id of state.order) updateTile(state.entries.get(id));
  updateDerived();
}

function showProgress(done, total, text) {
  els.progress.hidden = false;
  els.progressFill.style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
  els.progressText.textContent = text;
}

function askConflict(conflicts, highest, folderName) {
  const s = state.settings;
  const first = highest === null ? s.start : Math.max(s.start, highest + 1);
  els.conflictText.textContent = conflicts.length === 1
    ? `This name already exists in “${folderName}”:`
    : `${conflicts.length} of these names already exist in “${folderName}”:`;
  const shown = conflicts.slice(0, 8).map((n) => {
    const li = document.createElement('li');
    li.textContent = n;
    return li;
  });
  if (conflicts.length > 8) {
    const li = document.createElement('li');
    li.textContent = `and ${conflicts.length - 8} more`;
    shown.push(li);
  }
  els.conflictList.replaceChildren(...shown);
  els.conflictContinue.textContent = `Continue numbering from ${fileNameFor(s, first, '…').replace(/\.…$/, '')}`;
  els.conflictDialog.returnValue = 'cancel';
  els.conflictDialog.showModal();
  return new Promise((resolve) => {
    els.conflictDialog.addEventListener('close', () => resolve(els.conflictDialog.returnValue || 'cancel'), { once: true });
  });
}

/**
 * Starts downloading a file that is fetched only when saving (VSCO originals,
 * videos) and checks from its first bytes that it is still the expected kind.
 * Nothing is held in memory beyond that: the caller streams the body into the
 * folder. Throws with a readable message.
 * @param {{ kind: 'image'|'video', fetchFile?: import('../lib/loader.js').Fetch, signal: AbortSignal }} options
 *   fetchFile: how loading it worked (videos)
 * @returns {Promise<{ stream: ReadableStream<Uint8Array>, total: number }>}
 */
async function openRemote(url, { kind, fetchFile, signal }) {
  const what = kind === 'video' ? 'the video' : 'the original';
  let res;
  try {
    res = await (fetchFile ? fetchFile(url, { signal }) : fetch(url, { credentials: 'omit', signal }));
  } catch (err) {
    throw new Error(err?.name === 'TimeoutError' ? `Downloading ${what} timed out` : `Could not download ${what} (${err?.message || err})`);
  }
  if (!res.ok) throw new Error(`Could not download ${what} (HTTP ${res.status})`);
  if (!res.body) throw new Error(`The file for ${what} is empty`);
  const { head, stream } = await peekBytes(res.body, 1024);
  if (resolveType(head, res.headers.get('content-type')).kind !== kind) {
    stream.cancel().catch(() => {});
    throw new Error(kind === 'video' ? 'The link no longer gives a video' : 'The original file is not an image');
  }
  return { stream, total: bodySize(res) };
}

function describeWriteError(err) {
  switch (err?.name) {
    case 'NotAllowedError': return 'No permission to write to the folder';
    case 'NotFoundError': return 'The folder was moved or deleted';
    case 'QuotaExceededError': return 'Not enough disk space';
    case 'InvalidModificationError': return 'The file is in use or locked';
    case 'TimeoutError': return `The download stalled (no data for ${STALL_TIMEOUT_MS / 1000} s)`;
    default: return err?.message || String(err);
  }
}

function tabLabel(entry) {
  const t = entry.title && entry.title !== entry.url ? entry.title : entry.url;
  return t.length > 90 ? `${t.slice(0, 87)}…` : t;
}

function showSummary({ saved, attempted, failures, skippedExisting, notImages, videos = 0, noun = 'image', folderName, cancelledMessage }) {
  if (cancelledMessage) {
    els.summaryTitle.textContent = 'Nothing saved';
    els.summaryText.textContent = cancelledMessage;
  } else {
    els.summaryTitle.textContent = failures.length === 0 && saved > 0
      ? `Saved ${saved} ${noun}${saved === 1 ? '' : 's'}`
      : `Saved ${saved} · Failed ${failures.length}`;
    const lines = [`${saved} of ${attempted} saved into “${folderName}”.`];
    if (failures.length) lines.push(`${failures.length} failed.`);
    if (skippedExisting) lines.push(`${skippedExisting} skipped because the name already existed.`);
    if (notImages) {
      const noun = state.mode === 'picks' ? 'file' : 'tab';
      lines.push(`${notImages} ${noun}${notImages === 1 ? ' was' : 's were'} not an image and ${notImages === 1 ? 'was' : 'were'} skipped.`);
    }
    if (videos) lines.push(`${videos} video${videos === 1 ? ' was' : 's were'} skipped (videos are not supported yet).`);
    els.summaryText.textContent = lines.join(' ');
  }
  els.summaryList.replaceChildren(...failures.map((f) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'fail-name';
    name.textContent = f.label;
    const reason = document.createElement('span');
    reason.className = 'fail-reason';
    reason.textContent = f.reason;
    li.append(name, reason);
    return li;
  }));
  els.summaryTitle.classList.toggle('saved-all', !cancelledMessage && failures.length === 0 && saved > 0);
  els.summaryDialog.showModal();
}

async function onDownload() {
  if (state.busy) return;

  // Folder and permission first, while the click still counts as a user gesture.
  let dir = state.folder;
  if (!dir) {
    dir = await chooseFolder();
    if (!dir) return;
  }
  try {
    if (!(await folder.ensureWritePermission(dir))) {
      renderFolder('Chrome was not allowed to write to this folder. Press Download again and choose “Allow”, or pick another folder.');
      return;
    }
  } catch (err) {
    renderFolder(`Could not get access to the folder: ${err?.message || err}`);
    return;
  }
  renderFolder();
  await folder.removeUnfinished();

  setBusy(true);
  try {
    const waiting = state.order.map((id) => state.entries.get(id)).filter((e) => e.included && e.status === 'loading');
    if (waiting.length) {
      showProgress(0, 0, `Waiting for ${waiting.length} image${waiting.length === 1 ? '' : 's'} to finish loading…`);
      await Promise.all(waiting.map((e) => e.loading));
    }

    const shown = state.order.map((id) => state.entries.get(id));
    // Snapshot, so closing a tab mid-download cannot pull the bytes away.
    const items = shown
      .filter((e) => e.included && e.status === 'ready')
      .map((e) => ({
        blob: e.blob, remoteUrl: e.remoteUrl, kind: e.kind === 'video' ? 'video' : 'image', fetchFile: e.fetchFile,
        audioUrl: e.audioUrl, fetchAudio: e.fetchAudio, size: e.size,
        ext: e.ext, title: e.title, url: e.url,
      }));
    const failures = shown
      .filter((e) => e.included && e.status === 'error')
      .map((e) => ({ label: tabLabel(e), reason: e.reason || 'Could not load the image' }));
    const notImages = shown.filter((e) => e.status === 'not-image').length;
    const videos = state.mode === 'vsco' ? state.vsco.videos : 0;
    const summaryBase = { saved: 0, attempted: items.length + failures.length, failures, skippedExisting: 0, notImages, videos, noun: itemNoun(items), folderName: dir.name };

    if (!items.length) {
      showSummary({ ...summaryBase, cancelledMessage: failures.length ? 'None of the selected images could be loaded.' : 'No images are ticked.' });
      return;
    }

    let existing;
    try {
      existing = await folder.listFileNames(dir);
    } catch (err) {
      renderFolder(err?.name === 'NotFoundError'
        ? `The folder “${dir.name}” no longer exists. Choose another folder.`
        : `Could not read the folder: ${err?.message || err}`);
      return;
    }

    const names = planNames(items, state.settings);
    const conflicts = findConflicts(names, existing);
    let choice = 'overwrite';
    let highest;
    if (conflicts.length) {
      highest = highestNumber(existing, state.settings);
      choice = await askConflict(conflicts, highest, dir.name);
      if (choice === 'cancel') return;
    }
    const plan = resolvePlan(items, state.settings, existing, choice, { highest });

    let saved = 0;
    let skippedExisting = 0;
    let fetched = 0;
    for (let i = 0; i < plan.length; i++) {
      const { item, name, action } = plan[i];
      if (action === 'skip') {
        skippedExisting++;
        continue;
      }
      const label = `Saving ${i + 1} of ${plan.length} — ${name}`;
      showProgress(i, plan.length, label);
      let idle = null;
      try {
        let data = item.blob;
        let total = 0;
        if (!data) {
          // Fetched only now, one at a time with a short pause, and streamed
          // into the file so a large one never sits in memory whole.
          if (fetched++) await sleep(VSCO_DOWNLOAD_DELAY_MS);
          idle = idleAbort(STALL_TIMEOUT_MS);
          if (item.audioUrl) {
            // A streamed video: its video and audio files, joined into one MP4 as they download.
            data = joinTracks({
              video: item.remoteUrl, fetchVideo: item.fetchFile,
              audio: item.audioUrl, fetchAudio: item.fetchAudio, signal: idle.signal,
            });
            total = item.size || 0;
          } else {
            ({ stream: data, total } = await openRemote(item.remoteUrl, { kind: item.kind, fetchFile: item.fetchFile, signal: idle.signal }));
          }
        }
        let painted = 0;
        // If this panel closes before the file is written, the next one removes the empty file Chrome leaves.
        await folder.noteUnfinished(dir, name);
        await folder.writeFile(dir, name, data, {
          total,
          onProgress: (written, size) => {
            idle?.touch();
            const now = performance.now();
            if (now - painted < PROGRESS_PAINT_MS) return;
            painted = now;
            const large = Math.max(written, size) >= LARGE_FILE_BYTES;
            showProgress(i + (size ? Math.min(written / size, 1) : 0), plan.length,
              `${label} (${sizeProgress(written, size)})${large ? '. Keep this panel open until it finishes.' : ''}`);
          },
        });
        saved++;
      } catch (err) {
        console.error('Write failed', name, err);
        failures.push({ label: `${name} (${tabLabel(item)})`, reason: describeWriteError(err) });
      } finally {
        idle?.done();
      }
    }
    showSummary({ ...summaryBase, saved, failures, skippedExisting });
  } catch (err) {
    console.error(err);
    // No dialog follows this one, so it goes in the message line.
    renderFolder(`Stopped: ${err?.message || err}`);
  } finally {
    els.progress.hidden = true;
    setBusy(false);
    if (state.refreshPending) {
      state.refreshPending = false;
      scheduleRefresh();
    }
  }
}

// ---------------------------------------------------------------- VSCO gallery mode
//
// When the single selected tab is vsco.co/<user>/gallery, the panel offers to
// collect the whole gallery. The photos become ordinary grid entries (keyed
// 'vsco:<mediaId>'), so ticking, reordering, naming, the folder and the
// existing-file prompt work as for tabs. Tiles show VSCO's 480 px thumbnails;
// the originals are fetched one by one only when saving.

function setPrefixField(prefix) {
  els.prefix.value = prefix;
  state.settings = { ...state.settings, prefix: sanitizePrefix(prefix) };
}

function newVscoState(offer) {
  return {
    tabId: offer.tabId,
    username: offer.username,
    /** @type {Map<string, import('../lib/vsco.js').VscoItem>} every item seen, by media id */
    seen: new Map(),
    keys: [],
    videos: 0,
    collecting: false,
    cancelled: false,
    done: false,
    note: '',
    error: '',
    fallback: false,
  };
}

function clearVscoEntries(v) {
  for (const key of v.keys) forgetEntry(key);
  v.keys = [];
  v.seen.clear();
  v.videos = 0;
}

function enterVsco(offer) {
  state.mode = 'vsco';
  state.vsco = newVscoState(offer);
  state.customOrder = false;
  state.savedPrefix = state.settings.prefix;
  setPrefixField(offer.username);
  els.source.hidden = true;
  setNaturalOrder([]);
  renderGrid();
}

function exitVsco() {
  const v = state.vsco;
  if (!v) return;
  v.cancelled = true;
  clearVscoEntries(v);
  state.vsco = null;
  state.mode = 'tabs';
  state.customOrder = false;
  state.order = [];
  if (state.savedPrefix !== null) setPrefixField(state.savedPrefix);
  state.savedPrefix = null;
  renderVsco();
}

function addVscoItems(v, items) {
  const fresh = vsco.addNew(v.seen, items);
  for (const item of fresh) {
    if (item.kind !== 'image') {
      // Videos are counted for now; supporting them means creating entries here too.
      v.videos++;
      continue;
    }
    const entry = createEntry(item.key);
    Object.assign(entry, {
      url: item.originalUrl,
      title: `@${v.username} · ${item.fileName}`,
      status: 'ready',
      ext: item.ext,
      mime: '',
      width: item.width,
      height: item.height,
      previewUrl: item.thumbUrl,
      remoteUrl: item.originalUrl,
    });
    state.entries.set(item.key, entry);
    v.keys.push(item.key);
  }
  if (fresh.length) {
    setNaturalOrder([...v.keys]);
    renderGrid();
  }
  renderVsco();
  return fresh.length;
}

function renderVsco() {
  const offer = state.vscoOffer;
  const v = state.vsco;
  els.vsco.hidden = state.mode === 'picks' || (!offer && !v);
  if (els.vsco.hidden) return;
  const user = v?.username || offer.username;
  els.vscoTitle.textContent = `VSCO gallery · @${user}`;
  els.vscoHint.hidden = !!v;
  els.vscoCollect.hidden = !!v?.collecting;
  els.vscoCollect.textContent = v?.done || v?.error ? 'Collect again' : `Collect all photos from @${user}`;
  els.vscoCollect.disabled = state.busy || !offer;
  els.vscoCancel.hidden = !v?.collecting;
  els.vscoExit.hidden = !v || v.collecting || state.busy;

  let status = '';
  if (v?.error) status = v.error;
  else if (v?.collecting) status = `Collected ${v.keys.length} / ?${v.fallback ? ' (scrolling the page…)' : ''}`;
  else if (v?.done) {
    status = v.keys.length
      ? `Collected ${v.keys.length} photo${v.keys.length === 1 ? '' : 's'}${v.cancelled ? ' (stopped early)' : ''}.`
      : (v.cancelled ? 'Stopped before any photos were found.'
        : v.note ? 'No photos were found on the page.' : `@${v.username} has no photos in this gallery.`);
  }
  if (v && !v.error && v.videos) status += ` ${v.videos} video${v.videos === 1 ? '' : 's'} skipped.`;
  els.vscoStatus.textContent = status;
  els.vscoStatus.hidden = !status;
  els.vscoStatus.classList.toggle('error', !!v?.error);
  els.vscoNote.textContent = v?.note || '';
  els.vscoNote.hidden = !v?.note;
}

async function collectVsco() {
  const offer = state.vscoOffer;
  if (!offer || state.busy || state.vsco?.collecting) return;
  if (state.mode !== 'vsco' || !isSameGallery(state.vsco, { id: offer.tabId }, offer.username)) {
    if (state.mode === 'vsco') exitVsco();
    enterVsco(offer);
  } else {
    // Collect again: start from an empty list (the order is rebuilt as well).
    clearVscoEntries(state.vsco);
    Object.assign(state.vsco, newVscoState(offer));
    state.customOrder = false;
    setNaturalOrder([]);
    renderGrid();
  }
  const v = state.vsco;
  const stale = () => state.vsco !== v;
  v.collecting = true;
  renderVsco();
  updateDerived();
  try {
    const script = await vscoTab.readStateScript(v.tabId, v.username);
    if (stale()) return;
    const g = vsco.readGalleryState(vsco.parseStateText(script?.text), v.username);
    if (g.status === 'missing' && script?.httpStatus >= 400 && script.source !== 'document') {
      // No usable page at all (blocked, rate-limited, or VSCO is down); scrolling would find nothing either.
      v.error = script.httpStatus === 404
        ? `The account @${v.username} was not found.`
        : `VSCO refused the request (HTTP ${script.httpStatus}). Reload the VSCO tab, check that the gallery shows, and try again.`;
      return;
    }
    if (g.status === 'not-found' || g.status === 'unavailable') {
      v.error = g.reason;
      return;
    }
    let useDom = false;
    let cursor = '';
    if (g.status === 'missing') {
      useDom = true;
      v.note = 'VSCO’s page structure has changed, so the photos are read from the page itself instead. The VSCO tab scrolls by itself while this runs.';
    } else {
      addVscoItems(v, g.items);
      cursor = g.nextCursor;
    }
    while (!useDom && cursor && !v.cancelled) {
      await sleep(VSCO_PAGE_DELAY_MS);
      if (stale() || v.cancelled) break;
      const page = await vscoTab.fetchApiPage(v.tabId, g.siteId, cursor);
      if (stale()) return;
      if (!page?.json) {
        const why = page?.httpStatus ? `HTTP ${page.httpStatus}` : (page?.error || 'no answer');
        useDom = true;
        v.note = `VSCO stopped sending the photo list (${why}), so the rest is read from the page itself. The VSCO tab scrolls by itself while this runs.`;
        break;
      }
      const p = vsco.readApiPage(page.json);
      const added = addVscoItems(v, p.items);
      if (!added || p.nextCursor === cursor) break; // guard against a cursor that never ends
      cursor = p.nextCursor;
    }
    if (useDom && !v.cancelled && !stale()) await collectFromPage(v, stale);
  } catch (err) {
    console.error(err);
    if (!stale()) v.error = `Could not read the gallery: ${err?.message || err}. Reload the VSCO tab and try again.`;
  } finally {
    if (!stale()) {
      v.collecting = false;
      v.done = true;
      renderVsco();
      updateDerived();
    }
  }
}

/** Fallback: scroll the VSCO tab until no new photo links appear, reading them as it goes. */
async function collectFromPage(v, stale) {
  v.fallback = true;
  renderVsco();
  let quiet = 0;
  for (let round = 0; round < VSCO_DOM_MAX_ROUNDS && quiet < VSCO_DOM_QUIET_ROUNDS && !v.cancelled; round++) {
    const res = await vscoTab.scrollAndRead(v.tabId);
    if (stale()) return;
    const items = vsco.itemsFromDomLinks(res?.links || []);
    const added = addVscoItems(v, items);
    quiet = added ? 0 : quiet + 1;
  }
  v.fallback = false;
}

// ---------------------------------------------------------------- start

// ---------------------------------------------------------------- collect mode
//
// While the panel is open, content/collect.js runs in the active tab of this
// window. Alt+clicking an image there sends the largest version the page
// offers; it becomes an ordinary grid entry keyed 'pick:<url>', so ticking,
// reordering, naming, the folder and the existing-file prompt work as for
// tabs. The panel sends back each image's number for the badge on the page.

const IS_MAC = /Mac/i.test(navigator.platform);
const ALT_CLICK = IS_MAC ? '⌥-click' : 'Alt+click';
const FOREIGN_PORT_RELEASE_MS = 1000;
/** @type {Set<chrome.runtime.Port>} */
const collectPorts = new Set();
let lastLabels = '';

/** Runs the collector in a tab. Pages extensions can't script (chrome://, the Web Store) are skipped. */
function injectCollector(tabId) {
  // The video data hook first (in the page's world), so the collector can ask it at once.
  chrome.scripting.executeScript({ target: { tabId }, files: [VIDEO_DATA_SCRIPT], world: 'MAIN', injectImmediately: true }).catch(() => {});
  chrome.scripting.executeScript({ target: { tabId }, files: [COLLECT_SCRIPT] }).catch(() => {});
}

// The video data hook (content/videodata.js) must see a page's data as it
// arrives, so while this panel is open it is also registered to run first in
// every page that loads. A page that was already open only gets it from
// collect mode on; the collector then says to reload it if a video isn't found.
const videoDataScriptId = () => `tid-video-data-${state.windowId}`;
async function startVideoData() {
  const id = videoDataScriptId();
  await chrome.scripting.unregisterContentScripts({ ids: [id] }).catch(() => {});
  await chrome.scripting.registerContentScripts([{
    id, js: [VIDEO_DATA_SCRIPT], matches: ['<all_urls>'], runAt: 'document_start', world: 'MAIN', persistAcrossSessions: false,
  }]).catch((err) => console.warn('Could not register the video data hook', err));
}
function stopVideoData() {
  chrome.scripting.unregisterContentScripts({ ids: [videoDataScriptId()] }).catch(() => {});
}

function onCollectConnect(port) {
  if (port.name !== COLLECT_PORT) return;
  // A collector's port reaches every open panel. Panels in other windows let
  // go of it, so the collector leaves its page when its own panel closes.
  // Not at once: until its own panel has taken the port, that would leave the
  // port with no panel at all and the collector would leave right away.
  if (port.sender?.tab?.windowId !== state.windowId) {
    setTimeout(() => port.disconnect(), FOREIGN_PORT_RELEASE_MS);
    return;
  }
  collectPorts.add(port);
  port.onDisconnect.addListener(() => {
    // Reading lastError marks it as handled, e.g. when the page went into the back/forward cache.
    void chrome.runtime.lastError;
    collectPorts.delete(port);
  });
  port.onMessage.addListener((msg) => onCollectMessage(port, msg));
  port.postMessage({ type: 'labels', labels: currentLabels() });
}

/** Badge text per collected URL: its number, or a mark when it won't be saved. */
function currentLabels(nameOf = null) {
  const labels = {};
  if (state.mode !== 'picks') return labels;
  if (!nameOf) {
    const items = saveItems();
    nameOf = new Map(items.map((e, i) => [e, { number: state.settings.start + i }]));
  }
  for (const key of state.picks) {
    const entry = state.entries.get(key);
    const planned = nameOf.get(entry);
    labels[entry.url] = planned ? String(planned.number)
      : entry.status === 'loading' ? '…'
        : entry.status === 'ready' ? '–' : '!';
  }
  return labels;
}

function sendLabels(nameOf) {
  if (!collectPorts.size) return;
  const labels = currentLabels(nameOf);
  const json = JSON.stringify(labels);
  if (json === lastLabels) return;
  lastLabels = json;
  for (const port of collectPorts) port.postMessage({ type: 'labels', labels });
}

const BUSY_NOTE = 'Wait until the download has finished.';

function onCollectMessage(port, msg) {
  if (msg?.type === 'pick') {
    const refuse = (text) => port.postMessage({ type: 'refused', url: msg.url, text });
    if (state.busy) return refuse(BUSY_NOTE);
    if (state.mode === 'vsco') return refuse('Leave VSCO mode in the panel first (Back to tabs).');
    const pageUrl = port.sender?.tab?.url || msg.pageUrl;
    if (!isAllowedCollectUrl(msg.url, pageUrl)) {
      return refuse('This address cannot be collected from this page.');
    }
    if (msg.audio != null && msg.audio !== '' && !isAllowedCollectUrl(msg.audio, pageUrl)) {
      return refuse('This video’s audio address cannot be collected from this page.');
    }
    const key = pickKey(msg.url);
    // Alt+clicking a photo that is already collected removes it.
    if (state.entries.has(key) && state.picks.includes(key)) removePick(key);
    else addPick({ ...msg, pageUrl }, port.sender.tab.id);
  } else if (msg?.type === 'unpick') {
    // The page keeps the photo's badge until the labels drop it, so a refusal only needs a note.
    if (state.busy) return port.postMessage({ type: 'note', text: BUSY_NOTE });
    const key = pickKey(msg.url);
    if (state.picks.includes(key)) removePick(key);
    else sendLabels();
  }
}

const pickKey = (url) => `pick:${url}`;

function enterPicks() {
  state.mode = 'picks';
  state.picks = [];
  state.customOrder = false;
  setNaturalOrder([]);
}

function exitPicks() {
  for (const key of state.picks) forgetEntry(key);
  state.picks = [];
  state.mode = 'tabs';
  state.customOrder = false;
  state.order = [];
  lastLabels = '';
  for (const port of collectPorts) port.postMessage({ type: 'labels', labels: {} });
  renderPicks();
}

function addPick(msg, tabId) {
  if (!isAllowedCollectUrl(msg?.url, msg?.pageUrl)) return;
  if (msg.audio != null && msg.audio !== '' && !isAllowedCollectUrl(msg.audio, msg.pageUrl)) return;
  if (state.mode !== 'picks') enterPicks();
  const key = pickKey(msg.url);
  const entry = createEntry(key);
  const url = msg.url;
  entry.url = url;
  entry.title = msg.pageTitle ? `${msg.pageTitle} (${new URL(msg.pageUrl).hostname})` : msg.pageUrl || '';
  const { kind, audio } = msg;
  const page = { id: tabId, url: msg.pageUrl };
  entry.shown = msg.shown;
  // A streamed video found in page data comes with its audio file (or none, when the file has sound).
  entry.load = kind === 'streamed' ? () => loadVideoParts(url, audio, page) : () => loadImageUrl(url, page, kind);
  state.entries.set(key, entry);
  state.picks.push(key);
  setNaturalOrder([...state.picks]);
  renderPicks();
  els.source.hidden = true;
  renderVsco();
  renderGrid();
  startLoad(entry, entry.load);
}

function removePick(key) {
  forgetEntry(key);
  state.picks = state.picks.filter((k) => k !== key);
  setNaturalOrder([...state.picks]);
  renderGrid();
}

function renderPicks() {
  const on = state.mode === 'picks';
  els.picks.hidden = !on;
  els.picksClear.disabled = state.busy;
}

function listenToTabs() {
  const inWindow = (windowId) => windowId === state.windowId;
  chrome.tabs.onHighlighted.addListener(({ windowId }) => inWindow(windowId) && scheduleRefresh());
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => inWindow(windowId) && injectCollector(tabId));
  chrome.tabs.onCreated.addListener((tab) => inWindow(tab.windowId) && scheduleRefresh());
  chrome.tabs.onMoved.addListener((_id, { windowId }) => inWindow(windowId) && scheduleRefresh());
  chrome.tabs.onAttached.addListener((_id, { newWindowId }) => inWindow(newWindowId) && scheduleRefresh());
  chrome.tabs.onDetached.addListener((_id, { oldWindowId }) => inWindow(oldWindowId) && scheduleRefresh());
  chrome.tabs.onRemoved.addListener((tabId, { windowId }) => {
    forgetTab(tabId);
    if (inWindow(windowId)) scheduleRefresh();
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (!inWindow(tab.windowId)) return;
    if (!('url' in change || 'status' in change || 'title' in change || 'discarded' in change)) return;
    const entry = state.entries.get(tabKey(tabId));
    // A tab that failed while it was still loading gets another try once it has loaded.
    if (entry && change.status === 'complete' && entry.status === 'error' && !state.busy) startLoad(entry, () => loadTabImage(tab));
    if (change.status === 'complete' && tab.active) injectCollector(tabId);
    scheduleRefresh();
  });
}

async function init() {
  // ?windowId=N lets automated tests open this page in a tab aimed at another
  // window; the real side panel never passes it and uses its own window.
  const forcedWindow = Number(new URLSearchParams(location.search).get('windowId'));
  state.windowId = forcedWindow || (await chrome.windows.getCurrent()).id;

  const { settings } = await chrome.storage.local.get('settings');
  state.settings = normalizeSettings(settings);
  fillNamingForm();
  setupNaming();
  setupReordering();
  setupScrollKeys();

  els.useAll.addEventListener('change', () => {
    state.useAll = els.useAll.checked;
    refresh();
  });
  els.chooseFolder.addEventListener('click', chooseFolder);
  // The numbering menu sits just above the bottom bar, whose height changes with its messages.
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--bar-height', `${els.actions.offsetHeight}px`);
  }).observe(els.actions);
  els.vscoCollect.addEventListener('click', collectVsco);
  els.vscoCancel.addEventListener('click', () => {
    if (state.vsco) state.vsco.cancelled = true;
  });
  els.vscoExit.addEventListener('click', () => {
    exitVsco();
    refresh();
  });
  els.download.addEventListener('click', onDownload);
  els.picksClear.addEventListener('click', () => {
    exitPicks();
    refresh();
  });
  for (const el of document.querySelectorAll('.alt-click')) el.textContent = ALT_CLICK;
  if (IS_MAC) for (const el of document.querySelectorAll('.alt-key')) el.textContent = '⌥';

  state.folder = await folder.loadSavedFolder();
  renderFolder();
  // An empty file a closed panel left mid-save; without folder access, the next Download tries again.
  await folder.removeUnfinished();

  listenToTabs();
  chrome.runtime.onConnect.addListener(onCollectConnect);
  await startVideoData();
  addEventListener('pagehide', stopVideoData);
  await refresh();
  const [active] = await chrome.tabs.query({ windowId: state.windowId, active: true });
  if (active) injectCollector(active.id);
}

init().catch((err) => {
  console.error(err);
  els.counts.textContent = `Could not start: ${err?.message || err}`;
});
