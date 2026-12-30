import {
  DEFAULT_SETTINGS, SEPARATORS, normalizeSettings, sanitizePrefix,
  planNames, findConflicts, resolvePlan, highestNumber, fileNameFor, formatDuration, formatSize, itemNoun,
} from '../lib/naming.js';
import { loadTabImage, loadImageUrl, loadVideoParts } from '../lib/loader.js';
import { isAllowedCollectUrl, isScriptablePageUrl } from '../lib/collect-url.js';
import { pickerPreviewUrl, revokePreview } from '../lib/preview.js';
import { joinTracks } from '../lib/mux.js';
import { extensionFor, resolveType } from '../lib/imagetype.js';
import * as folder from '../lib/folder.js';
import * as vsco from '../lib/vsco.js';
import * as vscoTab from '../lib/vsco-tab.js';
import { peekBytes, idleAbort, bodySize, sizeProgress } from '../lib/stream.js';
import { createAnnouncer } from '../lib/announce.js';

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
const COLLECT_URL_CORE_SCRIPT = 'lib/collect-url-core.js';
const ANNOUNCE_CORE_SCRIPT = 'lib/announce-core.js';
const COLLECT_SCRIPT = 'content/collect.js';
const VIDEO_DATA_SCRIPT = 'content/videodata.js';
const COLLECT_PORT = 'tid-collect';
const PICKER_RESCAN_DEBOUNCE_MS = 250;

const $ = (id) => document.getElementById(id);
const els = {
  counts: $('counts'),
  source: $('source'),
  useAll: $('use-all'),
  useAllLabel: $('use-all-label'),
  gridSection: $('grid-section'),
  grid: $('grid'),
  empty: $('empty'),
  tileReorderMenu: $('tile-reorder-menu'),
  tileReorderItem: $('tile-reorder-item'),
  reorderEarlier: $('reorder-earlier'),
  reorderLater: $('reorder-later'),
  reorderFirst: $('reorder-first'),
  reorderLast: $('reorder-last'),
  reorderPosition: $('reorder-position'),
  toggleAll: $('toggle-all'),
  resetOrder: $('reset-order'),
  helpButton: $('help-button'),
  prefix: $('prefix'),
  separator: $('separator'),
  namePreview: $('name-preview'),
  nameWarning: $('name-warning'),
  folderName: $('folder-name'),
  folderHint: $('folder-hint'),
  chooseFolder: $('choose-folder'),
  numberingButton: $('numbering-button'),
  numbering: $('numbering'),
  allowLocalProxyFallback: $('allow-local-proxy-fallback'),
  actions: $('actions'),
  download: $('download'),
  progress: $('progress'),
  progressBar: $('progress-bar'),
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
  pagePicker: $('page-picker'),
  pagePickerToggle: $('page-picker-toggle'),
  pagePickerRefresh: $('page-picker-refresh'),
  pagePickerUnavailable: $('page-picker-unavailable'),
  pagePickerStatus: $('page-picker-status'),
  pagePickerPanel: $('page-picker-panel'),
  pagePickerList: $('page-picker-list'),
  pickerItemTemplate: $('picker-item-template'),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const announcer = createAnnouncer({ className: 'visually-hidden' });
let lastNameWarning = '';
let lastVscoNote = '';

/**
 * @typedef {object} Entry
 * @property {string} [previewUrl] thumbnail shown when there is no blob yet (VSCO)
 * @property {string} [remoteUrl] file fetched only when saving (VSCO originals, videos)
 * @property {string} [playUrl] what the tile plays, when not remoteUrl itself (collected videos, see lib/preview.js)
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
 * @property {boolean} [saved]
 * @property {Blob} [blob]
 * @property {string} [ext]
 * @property {number} [width]
 * @property {number} [height]
 * @property {string} [objectUrl]
 * @property {string} [reason]
 * @property {Promise<void>} [loading]
 * @property {symbol} [loadToken]
 * @property {HTMLLIElement} el
 * @property {HTMLImageElement} img
 * @property {HTMLVideoElement} video
 * @property {HTMLInputElement} checkbox
 * @property {HTMLElement} info
 * @property {HTMLButtonElement} retry
 * @property {HTMLElement} fname
 * @property {HTMLButtonElement} numButton
 * @property {HTMLElement} num
 */

const state = {
  windowId: null,
  settings: { ...DEFAULT_SETTINGS },
  allowLocalProxyFallback: false,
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
  /** @type {{folder: FileSystemDirectoryHandle|null, prefix: string, start: number, highWater: number}|null} */
  picksNumbering: null,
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
  /** @type {{id: number, url: string}|null} */
  activeTab: null,
  pagePicker: {
    open: false,
    scanning: false,
    tabId: null,
    tabUrl: '',
    items: [],
    total: 0,
    truncated: false,
    scanLimitReached: false,
    highlightedId: null,
    pendingIds: new Set(),
    pendingPreviews: new Map(),
    itemEls: new Map(),
    requestSeq: 0,
    scanRequestId: null,
    scanIsRefresh: false,
    scanIsAuto: false,
    rescanTimer: null,
  },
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
  if (entry.playUrl) void revokePreview(entry.playUrl);
  if (entry.kind === 'video') entry.remoteUrl = '';
  Object.assign(entry, {
    playUrl: '', audioUrl: '', fetchAudio: null,
    blob: null, ext: '', width: 0, height: 0, objectUrl: '', reason: '',
    kind: 'image', fetchFile: null, size: 0, duration: 0, noPreview: false, saved: false,
  });
}

function startLoad(entry, load) {
  const token = Symbol('load');
  entry.loadToken = token;
  clearImage(entry);
  entry.status = 'loading';
  updateTile(entry);
  scheduleDerived();
  entry.loading = (async () => {
    let result;
    try {
      result = await runLimited(async () => (entry.loadToken === token ? load() : null));
    } catch (err) {
      result = { status: 'error', reason: err?.message || String(err) };
    }
    if (!result || entry.loadToken !== token) {
      if (result?.playUrl) void revokePreview(result.playUrl);
      return;
    }
    await applyResult(entry, result);
    if (entry.loadToken === token) {
      updateTile(entry);
      scheduleDerived();
    }
  })();
}

async function applyResult(entry, result) {
  if (result.status !== 'ready') {
    entry.status = result.status;
    entry.reason = result.reason;
    return;
  }
  if (result.kind === 'video') {
    // Nothing is downloaded yet. The tile's <video> shows the first frame and
    // reads the size and duration (see createEntry); saving streams the file.
    Object.assign(entry, {
      status: 'ready', kind: 'video', ext: result.ext, size: result.size,
      remoteUrl: result.remoteUrl, playUrl: result.playUrl || '', fetchFile: result.fetchFile,
      audioUrl: result.audioUrl || '', fetchAudio: result.fetchAudio || null,
    });
    // A file only its page may fetch: the tile can't play it, so it shows what the page showed (if any).
    if (result.source === 'tab') {
      entry.noPreview = true;
      if (entry.shown) {
        const { still, width, height, duration } = entry.shown;
        Object.assign(entry, { previewUrl: still, width, height, duration });
      }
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
  Object.assign(entry, { status: 'ready', blob: result.blob, ext: result.ext });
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

  const activeTab = tabs.find((t) => t.active) || highlighted[0] || null;
  const prevActiveTabId = state.activeTab?.id ?? null;
  state.activeTab = activeTab ? { id: activeTab.id, url: activeTab.pendingUrl || activeTab.url || '' } : null;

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
  renderPagePicker();
  if (state.pagePicker.open && prevActiveTabId !== state.activeTab?.id) {
    clearPendingPickerRescan();
    clearPageHighlight(prevActiveTabId);
    if (state.activeTab && isScriptablePageUrl(state.activeTab.url)) {
      void scanActivePage();
    } else {
      resetPagePickerItems();
    }
  }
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
    const newTitle = tab.title || '';
    const titleChanged = entry.title !== newTitle;
    entry.title = newTitle;
    if (entry.url !== url || !entry.loadToken) {
      entry.url = url;
      startLoad(entry, () => loadTabImage(tab));
    } else if (titleChanged) {
      updateTile(entry);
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
  const img = el.querySelector('img');
  const video = el.querySelector('video');
  const checkbox = el.querySelector('input[type=checkbox]');
  const info = el.querySelector('.info');
  const retry = el.querySelector('.retry');
  const fname = el.querySelector('.fname');
  const numButton = el.querySelector('.num-button');
  const num = el.querySelector('.num');
  /** @type {Entry} */
  const entry = {
    url: '', title: '', status: 'loading', included: true, saved: false,
    el, img, video, checkbox, info, retry, fname, numButton, num,
  };
  video.addEventListener('loadedmetadata', () => {
    if (entry.kind !== 'video') return;
    Object.assign(entry, { width: video.videoWidth, height: video.videoHeight, duration: video.duration, noPreview: false });
    updateTile(entry);
  });
  video.addEventListener('error', () => {
    if (entry.kind !== 'video' || !video.getAttribute('src')) return;
    entry.noPreview = true;
    // A collected video shows what the page showed.
    if (entry.shown?.still) {
      const { still, width, height, duration } = entry.shown;
      Object.assign(entry, { previewUrl: still, width, height, duration });
    }
    updateTile(entry);
  });
  checkbox.addEventListener('change', (e) => {
    entry.included = e.target.checked;
    if (entry.included) entry.saved = false;
    updateTile(entry);
    updateDerived();
  });
  retry.addEventListener('click', async (e) => {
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

function renderGrid({ deferDerived = false } = {}) {
  const wanted = state.order.map((id) => state.entries.get(id).el);
  const wantedSet = new Set(wanted);
  let child = els.grid.firstElementChild;
  while (child) {
    const next = child.nextElementSibling;
    if (!wantedSet.has(child)) child.remove();
    child = next;
  }
  let cursor = els.grid.firstElementChild;
  for (const el of wanted) {
    if (cursor === el) cursor = cursor.nextElementSibling;
    else els.grid.insertBefore(el, cursor);
  }
  if (reorderMenuKey && !state.order.includes(reorderMenuKey)) {
    closeReorderMenu({ restoreFocus: false });
  }
  if (deferDerived) scheduleDerived();
  else updateDerived();
  if (isReorderMenuOpen()) syncReorderMenu({ reposition: true });
}

function updateNumButtonLabel(entry, index, total) {
  if (!entry.numButton) return;
  const numText = (entry.num?.textContent || '').trim();
  const fname = entry.fname.textContent;
  const name = fname && !['Skipped', 'Saved', 'Waiting…', 'Not an image', 'Can’t load'].includes(fname)
    ? fname
    : (entry.title || entry.url);
  const parts = numText ? [numText, 'change save order'] : ['Change save order'];
  if (name) parts.push(name);
  if (total > 0) parts.push(`position ${index + 1} of ${total}`);
  const label = `${parts.join(', ')}.`;
  if (entry.numButton.getAttribute('aria-label') !== label) {
    entry.numButton.setAttribute('aria-label', label);
  }
}

function updateCheckboxLabel(entry) {
  const label = [entry.title || entry.url, entry.fname.textContent, entry.info.textContent]
    .filter(Boolean)
    .join('. ');
  if (entry.checkbox.getAttribute('aria-label') !== label) {
    entry.checkbox.setAttribute('aria-label', label);
  }
}

function tileFocusTarget(entry) {
  if (!entry) return null;
  if (entry.status === 'error' && !entry.retry.hidden && !entry.retry.disabled) return entry.retry;
  if ((entry.status === 'ready' || entry.status === 'loading') && !entry.checkbox.disabled) return entry.checkbox;
  if (entry.numButton && !entry.numButton.disabled) return entry.numButton;
  return null;
}

function isHiddenInTree(el) {
  for (let cur = el; cur; cur = cur.parentElement) {
    if (cur.hidden) return true;
  }
  return false;
}

function isFocusableControl(el) {
  if (!el || el.disabled) return false;
  if (isHiddenInTree(el)) return false;
  return typeof el.focus === 'function';
}

function firstFocusableControl(candidates) {
  for (const candidate of candidates) {
    if (isFocusableControl(candidate)) return candidate;
  }
  return null;
}

function nearbyStripFallback() {
  return firstFocusableControl([
    els.pagePicker?.hidden ? null : els.pagePickerToggle,
    els.source?.hidden ? null : els.useAll,
    els.toggleAll,
    els.helpButton,
  ]);
}

function restoreDownloadFocus(dialog = null) {
  if (els.summaryDialog?.open || els.conflictDialog?.open) return;
  const active = document.activeElement;
  const focusLost = !active
    || active === document.body
    || Boolean(dialog?.contains?.(active))
    || (active === els.download && els.download.disabled);
  if (!focusLost) return;
  const target = firstFocusableControl([
    els.download,
    els.chooseFolder,
    tileFocusTarget(state.entries.get(state.order[0])),
    els.prefix,
    els.numberingButton,
    els.pagePicker?.hidden ? null : els.pagePickerToggle,
    els.toggleAll,
    els.helpButton,
  ]);
  target?.focus?.();
}

function ignoreRepeatEnter(el) {
  el?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.repeat) e.preventDefault();
  });
}

function updateTile(entry) {
  const { el, img, video, checkbox, info, retry } = entry;
  const hadFocus = Boolean(el.contains?.(document.activeElement));
  if (!el.classList.contains(entry.status)) {
    el.classList.remove('loading', 'ready', 'not-image', 'error');
    el.classList.add(entry.status);
  }
  const excluded = !entry.included && entry.status === 'ready';
  if (el.classList.contains('excluded') !== excluded) el.classList.toggle('excluded', excluded);
  const saved = excluded && Boolean(entry.saved);
  if (el.classList.contains('saved') !== saved) el.classList.toggle('saved', saved);
  const draggable = !state.busy;
  if (el.draggable !== draggable) el.draggable = draggable;

  const isVideo = entry.kind === 'video' && entry.status === 'ready';
  if (el.classList.contains('video') !== isVideo) el.classList.toggle('video', isVideo);
  const videoSrc = isVideo && !entry.noPreview ? `${entry.playUrl || entry.remoteUrl}#t=0.1` : '';
  if (video.getAttribute('src') !== (videoSrc || null)) {
    if (videoSrc) video.src = videoSrc;
    else { video.removeAttribute('src'); video.load(); }
  }

  const src = entry.objectUrl || entry.previewUrl || '';
  if (src) {
    if (entry.previewUrl && !entry.objectUrl && img.loading !== 'lazy') img.loading = 'lazy';
    if (img.getAttribute('src') !== src) img.src = src;
  } else if (img.hasAttribute('src')) {
    img.removeAttribute('src');
  }

  if (checkbox.checked !== entry.included) checkbox.checked = entry.included;
  if (checkbox.disabled !== state.busy) checkbox.disabled = state.busy;
  if (entry.numButton && entry.numButton.disabled !== state.busy) entry.numButton.disabled = state.busy;

  let infoText;
  if (entry.status === 'ready' && entry.kind === 'video') {
    const type = entry.ext.toUpperCase();
    const parts = entry.width ? [`${entry.width} × ${entry.height}`] : [];
    const dur = formatDuration(entry.duration);
    if (dur) parts.push(dur);
    if (entry.size) parts.push(formatSize(entry.size));
    parts.push(entry.noPreview && !entry.previewUrl ? `${type} video · no preview` : type);
    infoText = parts.join(' · ');
  } else if (entry.status === 'ready') {
    const type = entry.ext.toUpperCase();
    infoText = entry.width ? `${entry.width} × ${entry.height} · ${type}` : `${type} · no preview`;
  } else if (entry.status === 'loading') {
    infoText = 'Loading…';
  } else {
    infoText = entry.reason || '';
  }
  if (info.textContent !== infoText) info.textContent = infoText;
  const retryHidden = entry.status !== 'error' || state.busy;
  if (retry.hidden !== retryHidden) retry.hidden = retryHidden;

  const label = entry.title && entry.title !== entry.url ? `${entry.title}\n${entry.url}` : entry.url;
  if (el.title !== label) el.title = label;
  const itemName = entry.title || entry.url;
  const retryLabel = [itemName ? `Retry ${itemName}` : 'Retry', infoText].filter(Boolean).join('. ');
  if (retry.getAttribute('aria-label') !== retryLabel) retry.setAttribute('aria-label', retryLabel);
  updateCheckboxLabel(entry);

  if (hadFocus && !(document.activeElement === entry.numButton && !entry.numButton.disabled)) {
    const target = tileFocusTarget(entry);
    if (target && document.activeElement !== target) target.focus();
  }
}

/** First save number for the current source: continues from the session high-water mark in Collection mode. */
function picksFirstNumber() {
  const s = state.settings;
  const n = state.picksNumbering;
  if (
    state.mode === 'picks'
    && n
    && n.folder === state.folder
    && n.prefix === s.prefix
    && n.start === s.start
  ) {
    return Math.max(s.start, n.highWater + 1);
  }
  return s.start;
}

/** Items that will be saved, in grid order. */
function saveItems() {
  const items = [];
  for (let i = 0; i < state.order.length; i++) {
    const entry = state.entries.get(state.order[i]);
    if (entry.included && entry.status === 'ready') items.push(entry);
  }
  return items;
}

let derivedFrame = 0;

function scheduleDerived() {
  if (derivedFrame) return;
  derivedFrame = requestAnimationFrame(() => {
    derivedFrame = 0;
    updateDerived();
  });
}

function flushDerived() {
  if (!derivedFrame) return;
  cancelAnimationFrame(derivedFrame);
  derivedFrame = 0;
  updateDerived();
}

/** Numbers, names, counts, preview and button state: everything derived from order + settings. */
function updateDerived() {
  if (derivedFrame) {
    cancelAnimationFrame(derivedFrame);
    derivedFrame = 0;
  }

  const orderLen = state.order.length;
  const entries = new Array(orderLen);
  const items = [];
  let readyCount = 0;
  let videoCount = 0;
  let loadingCount = 0;
  let notImageCount = 0;
  let errorCount = 0;
  let pendingIncluded = 0;
  let anyIncluded = false;
  let anyToggleable = false;

  for (let i = 0; i < orderLen; i++) {
    const entry = state.entries.get(state.order[i]);
    entries[i] = entry;
    const { status, included } = entry;
    if (status === 'ready') {
      readyCount++;
      anyToggleable = true;
      if (entry.kind === 'video') videoCount++;
      if (included) {
        anyIncluded = true;
        items.push(entry);
      }
    } else if (status === 'loading') {
      loadingCount++;
      anyToggleable = true;
      if (included) {
        anyIncluded = true;
        pendingIncluded++;
      }
    } else if (status === 'not-image') {
      notImageCount++;
    } else if (status === 'error') {
      errorCount++;
    }
  }

  const firstNumber = picksFirstNumber();
  const names = planNames(items, state.settings, firstNumber);
  const needNameMap = state.mode === 'picks' && collectPorts.size > 0;
  const nameOf = needNameMap ? new Map() : null;
  let itemIdx = 0;

  for (let i = 0; i < orderLen; i++) {
    const entry = entries[i];
    let numText = '';
    let fnameText;
    if (entry.status === 'ready' && entry.included) {
      const number = firstNumber + itemIdx;
      const name = names[itemIdx++];
      numText = String(number);
      fnameText = name;
      if (nameOf) nameOf.set(entry, number);
    } else if (entry.status === 'loading') {
      fnameText = entry.included ? 'Waiting…' : 'Skipped';
    } else if (entry.status === 'ready') {
      fnameText = entry.saved ? 'Saved' : 'Skipped';
    } else if (entry.status === 'not-image') {
      fnameText = 'Not an image';
    } else {
      fnameText = 'Can’t load';
    }
    if (entry.num.textContent !== numText) entry.num.textContent = numText;
    const numbered = Boolean(numText);
    if (entry.numButton && entry.numButton.classList.contains('numbered') !== numbered) {
      entry.numButton.classList.toggle('numbered', numbered);
    }
    if (entry.fname.textContent !== fnameText) entry.fname.textContent = fnameText;
    updateNumButtonLabel(entry, i, orderLen);
    updateCheckboxLabel(entry);
  }

  // Top bar: the counts line names the source, the icon follows it
  if (document.body.dataset.source !== state.mode) document.body.dataset.source = state.mode;
  const parts = [];
  if (state.mode === 'vsco') {
    parts.push(`VSCO @${state.vsco.username}`);
    if (orderLen) parts.push(`${orderLen} photo${orderLen === 1 ? '' : 's'}`);
    if (state.vsco.videos) parts.push(`${state.vsco.videos} video${state.vsco.videos === 1 ? '' : 's'} skipped`);
  } else if (state.mode === 'picks') {
    parts.push(`${orderLen} collected`);
  } else if (orderLen) {
    parts.push(`${orderLen} tab${orderLen === 1 ? '' : 's'}`);
  }
  if (state.mode === 'tabs') {
    const images = readyCount - videoCount;
    if (images) parts.push(`${images} image${images === 1 ? '' : 's'}`);
    if (videoCount) parts.push(`${videoCount} video${videoCount === 1 ? '' : 's'}`);
  }
  if (loadingCount) parts.push(`${loadingCount} loading`);
  if (notImageCount) parts.push(`${notImageCount} not an image`);
  if (errorCount) parts.push(`${errorCount} can’t load`);
  const countsText = parts.join(' · ');
  if (els.counts.textContent !== countsText) els.counts.textContent = countsText;

  const emptyHidden = orderLen > 0 || state.mode !== 'tabs';
  if (els.empty.hidden !== emptyHidden) els.empty.hidden = emptyHidden;
  const toggleAllText = anyIncluded ? 'Untick all' : 'Tick all';
  if (els.toggleAll.textContent !== toggleAllText) els.toggleAll.textContent = toggleAllText;
  const toggleAllHidden = !anyToggleable;
  if (els.toggleAll.hidden !== toggleAllHidden) els.toggleAll.hidden = toggleAllHidden;
  const resetOrderHidden = !state.customOrder;
  if (els.resetOrder.hidden !== resetOrderHidden) els.resetOrder.hidden = resetOrderHidden;

  // Name preview
  const s = state.settings;
  let previewText;
  if (items.length === 0) {
    previewText = `e.g. ${fileNameFor(s, firstNumber, 'jpg')}`;
  } else if (items.length === 1) {
    previewText = `${names[0]}  (1 file)`;
  } else {
    previewText = `${names[0]} … ${names[names.length - 1]}  (${items.length} files)`;
  }
  if (els.namePreview.textContent !== previewText) els.namePreview.textContent = previewText;
  if (els.namePreview.title !== previewText) els.namePreview.title = previewText;
  const warnings = [];
  if (els.prefix.value && sanitizePrefix(els.prefix.value) !== els.prefix.value.trim()) {
    warnings.push('Characters that can’t be used in file names (/ : \\ * ? " < > |) are left out.');
  }
  const lastNumber = firstNumber + items.length - 1;
  const maxForDigits = 10 ** s.digits - 1;
  if (items.length && lastNumber > maxForDigits) {
    warnings.push(`Numbers above ${maxForDigits} use more than ${s.digits} digit${s.digits === 1 ? '' : 's'}, so Finder may sort them out of order.`);
  }
  const warningText = warnings.join(' ');
  const warningHidden = warnings.length === 0;
  if (els.nameWarning.textContent !== warningText) els.nameWarning.textContent = warningText;
  if (els.nameWarning.hidden !== warningHidden) els.nameWarning.hidden = warningHidden;
  if (warningText !== lastNameWarning) {
    lastNameWarning = warningText;
    if (warningText) announcer.announce(warningText, 'polite');
  }

  // Download button
  const total = items.length + pendingIncluded;
  const downloadDisabled = state.busy || total === 0 || !!state.vsco?.collecting;
  if (els.download.disabled !== downloadDisabled) els.download.disabled = downloadDisabled;
  const noun = itemNoun(items);
  const downloadText = total ? `Download ${total} ${noun}${total === 1 ? '' : 's'}` : 'Download';
  if (els.download.textContent !== downloadText) els.download.textContent = downloadText;

  sendLabels(nameOf);
  if (isReorderMenuOpen()) syncReorderMenu({ reposition: false });
}

// ---------------------------------------------------------------- reordering

let dragEl = null;
let reorderMenuKey = null;
let reorderDismissedKey = null;
let reorderRestoreFocusOnClose = false;

function isReorderMenuOpen() {
  return Boolean(els.tileReorderMenu?.matches?.(':popover-open'));
}

function setReorderButtonExpanded(key, expanded) {
  const btn = state.entries.get(key)?.numButton;
  if (btn) btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
}

function reorderMenuControls() {
  return [
    els.reorderEarlier,
    els.reorderLater,
    els.reorderFirst,
    els.reorderLast,
    els.reorderPosition,
  ].filter(Boolean);
}

function focusReorderMenu() {
  const firstEnabled = reorderMenuControls().find((el) => !el.disabled);
  (firstEnabled || els.tileReorderMenu)?.focus?.();
}

function positionReorderMenu(anchor) {
  const menu = els.tileReorderMenu;
  if (!menu || !anchor?.getBoundingClientRect || !menu.getBoundingClientRect) return;
  const margin = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--margin')) || 10;
  const anchorRect = anchor.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const maxLeft = Math.max(margin, innerWidth - menuRect.width - margin);
  const left = Math.min(Math.max(anchorRect.left, margin), maxLeft);
  const below = anchorRect.bottom + 6;
  const above = anchorRect.top - menuRect.height - 6;
  const preferredTop = below + menuRect.height <= innerHeight - margin ? below : above;
  const maxTop = Math.max(margin, innerHeight - menuRect.height - margin);
  const top = Math.min(Math.max(preferredTop, margin), maxTop);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function syncReorderMenu({ reposition = false, preserveFocus = false } = {}) {
  if (!reorderMenuKey || !isReorderMenuOpen()) return;
  const index = state.order.indexOf(reorderMenuKey);
  const entry = state.entries.get(reorderMenuKey);
  if (index < 0 || !entry) {
    closeReorderMenu({ restoreFocus: false });
    return;
  }
  const total = state.order.length;
  if (els.tileReorderItem) {
    const fname = entry.fname.textContent;
    const itemName = fname && !['Skipped', 'Saved', 'Waiting…', 'Not an image', 'Can’t load'].includes(fname)
      ? fname
      : (entry.title || entry.url);
    els.tileReorderItem.textContent = itemName
      ? `${itemName} — position ${index + 1} of ${total}`
      : `Position ${index + 1} of ${total}`;
  }
  const locked = state.busy || total <= 1;
  const atFirst = locked || index === 0;
  const atLast = locked || index === total - 1;
  if (els.reorderEarlier) els.reorderEarlier.disabled = atFirst;
  if (els.reorderFirst) els.reorderFirst.disabled = atFirst;
  if (els.reorderLater) els.reorderLater.disabled = atLast;
  if (els.reorderLast) els.reorderLast.disabled = atLast;
  if (els.reorderPosition) {
    if (els.reorderPosition.children.length !== total) {
      els.reorderPosition.replaceChildren(
        ...Array.from({ length: total }, (_, i) => new Option(String(i + 1), String(i + 1))),
      );
    }
    els.reorderPosition.value = String(index + 1);
    els.reorderPosition.disabled = locked;
  }
  if (preserveFocus && document.activeElement?.disabled && els.tileReorderMenu?.contains?.(document.activeElement)) {
    focusReorderMenu();
  }
  if (reposition && entry.numButton) positionReorderMenu(entry.numButton);
}

function openReorderMenu(key) {
  if (state.busy || !els.tileReorderMenu) return;
  const entry = state.entries.get(key);
  if (!entry || !state.order.includes(key)) return;
  if (reorderMenuKey && reorderMenuKey !== key) setReorderButtonExpanded(reorderMenuKey, false);
  reorderMenuKey = key;
  reorderRestoreFocusOnClose = false;
  setReorderButtonExpanded(key, true);
  if (!isReorderMenuOpen()) els.tileReorderMenu.showPopover?.();
  syncReorderMenu({ reposition: true });
  focusReorderMenu();
}

function closeReorderMenu({ restoreFocus = false } = {}) {
  reorderRestoreFocusOnClose = restoreFocus;
  if (isReorderMenuOpen()) {
    els.tileReorderMenu.hidePopover?.();
  } else if (reorderMenuKey) {
    setReorderButtonExpanded(reorderMenuKey, false);
    reorderMenuKey = null;
    reorderRestoreFocusOnClose = false;
  }
}

function commitDomOrder() {
  state.order = [...els.grid.children].map((el) => el.dataset.key);
  state.customOrder = state.order.some((id, i) => id !== state.tabStripOrder[i]);
  updateDerived();
}

function moveTileToIndex(tile, targetIndex, { boundaryDirection } = {}) {
  if (!tile || state.busy) return false;
  const children = [...els.grid.children];
  const total = children.length;
  const currentIndex = children.indexOf(tile);
  if (currentIndex < 0 || total === 0) return false;
  const clamped = Math.max(0, Math.min(total - 1, targetIndex));
  if (clamped === currentIndex) {
    if (boundaryDirection) {
      const fname = tile.querySelector('.fname')?.textContent?.trim();
      const boundary = boundaryDirection === 'back' ? 'Already first' : 'Already last';
      const message = fname ? `${boundary}, ${fname}.` : `${boundary}.`;
      announcer.announce(message, 'polite');
    }
    return false;
  }
  if (clamped < currentIndex) {
    els.grid.insertBefore(tile, children[clamped]);
  } else {
    els.grid.insertBefore(tile, children[clamped].nextElementSibling);
  }
  commitDomOrder();
  const fname = tile.querySelector('.fname')?.textContent?.trim();
  const position = clamped + 1;
  const message = fname
    ? `Moved to position ${position} of ${total}, ${fname}.`
    : `Moved to position ${position} of ${total}.`;
  announcer.announce(message, 'polite');
  return true;
}

function setupReordering() {
  const moveActiveTileTo = (targetIndex) => {
    if (!reorderMenuKey || state.busy) return;
    const entry = state.entries.get(reorderMenuKey);
    if (!entry) return;
    if (moveTileToIndex(entry.el, targetIndex)) {
      entry.el.scrollIntoView?.({ block: 'nearest' });
      syncReorderMenu({ reposition: true, preserveFocus: true });
    }
  };

  els.grid.addEventListener('pointerdown', (e) => {
    const numBtn = e.target.closest?.('.num-button');
    const key = numBtn?.closest?.('.tile')?.dataset.key;
    reorderDismissedKey = key && key === reorderMenuKey && isReorderMenuOpen() ? key : null;
  });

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

  // Clicking a tile outside its own controls focuses its available control without toggling it,
  // so Alt+arrow and Space work right after a click.
  els.grid.addEventListener('click', (e) => {
    const numBtn = e.target.closest?.('.num-button');
    if (numBtn) {
      const key = numBtn.closest?.('.tile')?.dataset.key;
      const dismissed = reorderDismissedKey;
      reorderDismissedKey = null;
      if (!key || state.busy || dismissed === key) return;
      openReorderMenu(key);
      return;
    }
    const tile = e.target.closest?.('.tile');
    if (!tile || e.target.closest?.('button, input, label')) return;
    tileFocusTarget(state.entries.get(tile.dataset.key))?.focus({ preventScroll: true });
  });

  // Keyboard: Alt (⌥) + arrow keys move the focused tile; native controls handle Space/Enter.
  els.grid.addEventListener('keydown', (e) => {
    const tile = e.target.closest?.('.tile');
    if (!tile || state.busy) return;
    if (e.altKey && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const focused = e.target;
      const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
      const currentIndex = [...els.grid.children].indexOf(tile);
      moveTileToIndex(tile, back ? currentIndex - 1 : currentIndex + 1, {
        boundaryDirection: back ? 'back' : 'forward',
      });
      focused.focus?.();
    }
  });

  els.reorderEarlier?.addEventListener('click', () => {
    const index = state.order.indexOf(reorderMenuKey);
    if (index > 0) moveActiveTileTo(index - 1);
  });
  els.reorderLater?.addEventListener('click', () => {
    const index = state.order.indexOf(reorderMenuKey);
    if (index >= 0 && index < state.order.length - 1) moveActiveTileTo(index + 1);
  });
  els.reorderFirst?.addEventListener('click', () => moveActiveTileTo(0));
  els.reorderLast?.addEventListener('click', () => moveActiveTileTo(state.order.length - 1));
  els.reorderPosition?.addEventListener('change', () => {
    const target = Number(els.reorderPosition.value) - 1;
    if (Number.isInteger(target)) moveActiveTileTo(target);
  });

  els.tileReorderMenu?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') reorderRestoreFocusOnClose = true;
  });
  els.tileReorderMenu?.addEventListener('toggle', (e) => {
    if (e.newState !== 'closed') return;
    const closedKey = reorderMenuKey;
    const shouldRestore = reorderRestoreFocusOnClose;
    reorderRestoreFocusOnClose = false;
    reorderMenuKey = null;
    if (closedKey) setReorderButtonExpanded(closedKey, false);
    if (!closedKey || state.busy) return;
    const entry = state.entries.get(closedKey);
    const focusLost = !document.activeElement
      || document.activeElement === document.body
      || els.tileReorderMenu.contains?.(document.activeElement);
    if (entry && state.order.includes(closedKey) && !entry.numButton?.disabled && (shouldRestore || focusLost)) {
      entry.numButton.focus?.();
    }
  });

  const repositionOpenReorderMenu = () => {
    if (!isReorderMenuOpen() || !reorderMenuKey) return;
    const entry = state.entries.get(reorderMenuKey);
    if (entry?.numButton) positionReorderMenu(entry.numButton);
  };
  els.gridSection?.addEventListener('scroll', repositionOpenReorderMenu, { passive: true });
  addEventListener('resize', repositionOpenReorderMenu);

  els.resetOrder.addEventListener('click', () => {
    const hadFocus = document.activeElement === els.resetOrder;
    state.customOrder = false;
    state.order = [...state.tabStripOrder];
    renderGrid();
    if (hadFocus) {
      const focusTarget = (!els.toggleAll.hidden && !els.toggleAll.disabled && els.toggleAll)
        || (els.helpButton && !els.helpButton.hidden && !els.helpButton.disabled && els.helpButton)
        || tileFocusTarget(state.entries.get(state.order[0]));
      focusTarget?.focus?.();
    }
    announcer.announce('Order reset.', 'polite');
  });

  // Reset order moves the focus here while Enter may still be down. Without this,
  // the repeated key press would untick every item.
  ignoreRepeatEnter(els.toggleAll);

  els.toggleAll.addEventListener('click', () => {
    const shown = state.order.map((id) => state.entries.get(id));
    const anyIncluded = shown.some((e) => e.included && e.status !== 'not-image' && e.status !== 'error');
    for (const e of shown) {
      e.included = !anyIncluded;
      if (e.included) e.saved = false;
      updateTile(e);
    }
    updateDerived();
  });
}

// In pinned mode only the grid scrolls; in unpinned mode the document scrolls.
// Scroll keys from outside the grid are passed on to the active scroller, except
// keys the focused control uses itself.
const PAGE_SCROLL = 0.875;
const LINE_SCROLL_PX = 40;
function setupScrollKeys() {
  document.addEventListener('keydown', (e) => {
    const { target, key } = e;
    const grid = els.gridSection;
    if (e.altKey || e.ctrlKey || e.metaKey || grid.contains(target) || els.pagePickerPanel?.contains(target)) return;
    if (document.querySelector('dialog[open], :popover-open')) return;
    const scroller = getComputedStyle(grid).overflowY !== 'visible' && grid.scrollHeight > grid.clientHeight
      ? grid : document.scrollingElement;
    if (!scroller) return;
    const page = scroller.clientHeight * PAGE_SCROLL;
    const inText = target === els.prefix;
    let top;
    if (key === 'PageDown') top = page;
    else if (key === 'PageUp') top = -page;
    else if (key === ' ' && target === document.body) top = e.shiftKey ? -page : page;
    else if (key === 'ArrowDown' && !inText) top = LINE_SCROLL_PX;
    else if (key === 'ArrowUp' && !inText) top = -LINE_SCROLL_PX;
    else if (key === 'Home' && !inText) top = -scroller.scrollHeight;
    else if (key === 'End' && !inText) top = scroller.scrollHeight;
    else return;
    e.preventDefault();
    scroller.scrollBy({ top });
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
  if (els.allowLocalProxyFallback) els.allowLocalProxyFallback.checked = state.allowLocalProxyFallback;
}

const SETTINGS_SAVE_DEBOUNCE_MS = 250;
let settingsSaveTimer = 0;
let settingsSavePending = false;

function settingsToStore() {
  // In VSCO mode the prefix is a per-gallery suggestion; the user's own prefix stays saved.
  return state.mode === 'vsco' && state.savedPrefix !== null
    ? { ...state.settings, prefix: state.savedPrefix } : state.settings;
}

async function writeSettingsNow() {
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = 0;
  settingsSavePending = false;
  try {
    await chrome.storage.local.set({ settings: settingsToStore() });
  } catch (err) {
    console.warn('Could not save settings', err);
  }
}

function scheduleSettingsSave() {
  settingsSavePending = true;
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => {
    void writeSettingsNow();
  }, SETTINGS_SAVE_DEBOUNCE_MS);
}

function flushSettingsSave() {
  if (!settingsSavePending) return;
  void writeSettingsNow();
}

function saveSettings({ defer = false } = {}) {
  const prev = state.settings;
  state.settings = normalizeSettings({
    prefix: els.prefix.value,
    separator: els.separator.value,
    start: document.querySelector('input[name=start]:checked')?.value,
    digits: document.querySelector('input[name=digits]:checked')?.value,
  });
  if (state.settings.prefix !== prev.prefix || state.settings.start !== prev.start) {
    state.picksNumbering = null;
  }
  if (defer) {
    scheduleDerived();
    scheduleSettingsSave();
  } else {
    updateDerived();
    void writeSettingsNow();
  }
}

function setupNaming() {
  els.prefix.addEventListener('input', () => saveSettings({ defer: true }));
  for (const el of [els.separator, ...document.querySelectorAll('input[name=start], input[name=digits]')]) {
    el.addEventListener('input', () => saveSettings());
  }
  els.prefix.addEventListener('change', () => {
    els.prefix.value = state.settings.prefix;
    updateDerived();
    flushSettingsSave();
  });
  els.allowLocalProxyFallback?.addEventListener('change', () => {
    state.allowLocalProxyFallback = Boolean(els.allowLocalProxyFallback.checked);
    chrome.storage.local.set({ allowLocalProxyFallback: state.allowLocalProxyFallback }).catch((err) => {
      console.warn('Could not save proxy fallback setting', err);
    });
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
    state.picksNumbering = null;
    await folder.saveFolder(handle);
    renderFolder();
    updateDerived();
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
    els.allowLocalProxyFallback, ...document.querySelectorAll('input[name=start], input[name=digits]')]) {
    if (el) el.disabled = busy;
  }
  if (busy && els.numbering.matches(':popover-open')) els.numbering.hidePopover();
  if (busy) closeReorderMenu({ restoreFocus: false });
  renderVsco();
  renderPicks();
  renderPagePicker();
  for (const id of state.order) updateTile(state.entries.get(id));
  updateDerived();
}

function showProgress(done, total, text) {
  els.progress.hidden = false;
  if (total > 0) {
    const pct = Math.max(0, Math.min(100, Math.round((done / total) * 100)));
    els.progressFill.style.width = `${pct}%`;
    els.progressBar.setAttribute('aria-valuenow', String(pct));
  } else {
    els.progressFill.style.width = '0%';
    els.progressBar.removeAttribute('aria-valuenow');
  }
  els.progressBar.setAttribute('aria-valuetext', text);
  els.progressText.textContent = text;
}

function askConflict(conflicts, highest, folderName, firstNumber = state.settings.start) {
  const s = state.settings;
  const first = highest === null ? firstNumber : Math.max(firstNumber, highest + 1);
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
  const recheck = resolveType(head, res.headers.get('content-type'));
  const ext = recheck.sniffed && recheck.kind === kind ? extensionFor(recheck.mime) : null;
  if (!ext) {
    stream.cancel().catch(() => {});
    throw new Error(kind === 'video' ? 'The link no longer gives a video' : 'The original file is not an image');
  }
  return { stream, total: bodySize(res), ext };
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

function showSummary({ saved, attempted, failures, skippedExisting, notImages, videos = 0, unticked = 0, noun = 'image', folderName, cancelledMessage }) {
  if (cancelledMessage) {
    els.summaryTitle.textContent = 'Nothing saved';
    els.summaryText.textContent = cancelledMessage;
  } else {
    els.summaryTitle.textContent = failures.length === 0 && saved > 0
      ? `Saved ${saved} ${noun}${saved === 1 ? '' : 's'}`
      : `Saved ${saved} · Failed ${failures.length}`;
    const lines = [`${saved} of ${attempted} saved into “${folderName}”.`];
    if (unticked) {
      lines.push(unticked === 1 ? 'The saved item was unticked.' : 'Saved items were unticked.');
    }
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
  flushDerived();
  flushSettingsSave();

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

    const shown = state.order.map((key) => ({ key, entry: state.entries.get(key) }));
    // Snapshot, so closing a tab mid-download cannot pull the bytes away.
    const items = shown
      .filter(({ entry: e }) => e.included && e.status === 'ready')
      .map(({ key, entry: e }) => ({
        key,
        blob: e.blob, remoteUrl: e.remoteUrl, kind: e.kind === 'video' ? 'video' : 'image', fetchFile: e.fetchFile,
        audioUrl: e.audioUrl, fetchAudio: e.fetchAudio, size: e.size,
        ext: e.ext, title: e.title, url: e.url,
        // Its extension is only a guess from the link until the file is downloaded.
        extMayChange: !e.blob && e.kind !== 'video',
      }));
    const failures = shown
      .filter(({ entry: e }) => e.included && e.status === 'error')
      .map(({ entry: e }) => ({ label: tabLabel(e), reason: e.reason || 'Could not load the image' }));
    const notImages = shown.filter(({ entry: e }) => e.status === 'not-image').length;
    const videos = state.mode === 'vsco' ? state.vsco.videos : 0;
    const summaryBase = { saved: 0, attempted: items.length + failures.length, failures, skippedExisting: 0, notImages, videos, unticked: 0, noun: itemNoun(items), folderName: dir.name };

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

    const firstNumber = picksFirstNumber();
    const names = planNames(items, state.settings, firstNumber);
    const conflicts = findConflicts(names, existing, items);
    let choice = 'overwrite';
    let highest;
    if (conflicts.length) {
      highest = highestNumber(existing, state.settings);
      choice = await askConflict(conflicts, highest, dir.name, firstNumber);
      if (choice === 'cancel') return;
    }
    const plan = resolvePlan(items, state.settings, existing, choice, { highest, firstNumber });

    let saved = 0;
    let unticked = 0;
    let maxWritten = null;
    let skippedExisting = 0;
    let fetched = 0;
    for (let i = 0; i < plan.length; i++) {
      const { item, name, number, action } = plan[i];
      if (action === 'skip') {
        skippedExisting++;
        continue;
      }
      const label = `Saving ${i + 1} of ${plan.length} — ${name}`;
      showProgress(i, plan.length, label);
      let idle = null;
      let saveName = name;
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
            const remote = await openRemote(item.remoteUrl, { kind: item.kind, fetchFile: item.fetchFile, signal: idle.signal });
            data = remote.stream;
            total = remote.total;
            if (remote.ext !== item.ext) {
              // Only names that may change were checked against the folder's files under any extension.
              if (!item.extMayChange) {
                data.cancel().catch(() => {});
                throw new Error('The link now gives another type of file');
              }
              saveName = name.replace(/\.[^.]+$/, `.${remote.ext}`);
            }
          }
        }
        let painted = 0;
        // If this panel closes before the file is written, the next one removes the empty file Chrome leaves.
        await folder.noteUnfinished(dir, saveName);
        await folder.writeFile(dir, saveName, data, {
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
        if (state.mode === 'picks') {
          if (maxWritten === null || number > maxWritten) maxWritten = number;
          const entry = state.entries.get(item.key);
          if (entry) {
            entry.included = false;
            entry.saved = true;
            unticked++;
          }
        }
      } catch (err) {
        console.error('Write failed', saveName, err);
        failures.push({ label: `${saveName} (${tabLabel(item)})`, reason: describeWriteError(err) });
      } finally {
        idle?.done();
      }
    }
    if (state.mode === 'picks' && maxWritten !== null) {
      const prev = state.picksNumbering;
      const sameKey = prev
        && prev.folder === dir
        && prev.prefix === state.settings.prefix
        && prev.start === state.settings.start;
      state.picksNumbering = {
        folder: dir,
        prefix: state.settings.prefix,
        start: state.settings.start,
        highWater: sameKey ? Math.max(prev.highWater, maxWritten) : maxWritten,
      };
    }
    showSummary({ ...summaryBase, saved, failures, skippedExisting, unticked });
  } catch (err) {
    console.error(err);
    // No dialog follows this one, so it goes in the message line.
    renderFolder(`Stopped: ${err?.message || err}`);
  } finally {
    els.progress.hidden = true;
    setBusy(false);
    restoreDownloadFocus(els.conflictDialog);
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
  flushSettingsSave();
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
  flushSettingsSave();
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
      width: item.width,
      height: item.height,
      previewUrl: item.thumbUrl,
      remoteUrl: item.originalUrl,
    });
    updateTile(entry);
    state.entries.set(item.key, entry);
    v.keys.push(item.key);
  }
  if (fresh.length) {
    setNaturalOrder([...v.keys]);
    renderGrid({ deferDerived: true });
  }
  renderVsco();
  return fresh.length;
}

function renderVsco() {
  const offer = state.vscoOffer;
  const v = state.vsco;
  const active = document.activeElement;
  const collectHadFocus = Boolean(els.vscoCollect && active === els.vscoCollect);
  const cancelHadFocus = Boolean(els.vscoCancel && active === els.vscoCancel);
  els.vsco.hidden = state.mode === 'picks' || (!offer && !v);
  if (els.vsco.hidden) {
    lastVscoNote = '';
    if (collectHadFocus || cancelHadFocus) nearbyStripFallback()?.focus?.();
    return;
  }
  const user = v?.username || offer.username;
  els.vscoTitle.textContent = `VSCO gallery · @${user}`;
  els.vscoHint.hidden = !!v;
  els.vscoCollect.hidden = !!v?.collecting;
  els.vscoCollect.textContent = v?.done || v?.error ? 'Collect again' : `Collect all photos from @${user}`;
  els.vscoCollect.disabled = state.busy || !offer;
  els.vscoCancel.hidden = !v?.collecting;
  els.vscoExit.hidden = !v || v.collecting || state.busy;

  if (collectHadFocus && (els.vscoCollect.hidden || els.vscoCollect.disabled)) {
    firstFocusableControl([els.vscoCancel, els.vscoExit, nearbyStripFallback()])?.focus?.();
  } else if (cancelHadFocus && (els.vscoCancel.hidden || els.vscoCancel.disabled)) {
    firstFocusableControl([els.vscoCollect, els.vscoExit, nearbyStripFallback()])?.focus?.();
  }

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
  const noteText = v?.note || '';
  els.vscoNote.textContent = noteText;
  els.vscoNote.hidden = !noteText;
  if (noteText !== lastVscoNote) {
    lastVscoNote = noteText;
    if (noteText) announcer.announce(noteText, 'polite');
  }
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

const IS_MAC = /Mac/i.test(navigator.userAgentData?.platform ?? '');
const ALT_CLICK = IS_MAC ? '⌥-click' : 'Alt+click';
const FOREIGN_PORT_RELEASE_MS = 1000;
/** @type {Set<chrome.runtime.Port>} */
const collectPorts = new Set();
/** @type {Map<number, Set<(port: chrome.runtime.Port) => void>>} */
const portWaiters = new Map();
let lastLabels = '';

/** Runs the collector in a tab. Pages extensions can't script (chrome://, the Web Store) are skipped. */
function injectCollector(tabId) {
  // The video data hook first (in the page's world), so the collector can ask it at once.
  chrome.scripting.executeScript({ target: { tabId }, files: [VIDEO_DATA_SCRIPT], world: 'MAIN', injectImmediately: true }).catch(() => {});
  chrome.scripting.executeScript({ target: { tabId }, files: [COLLECT_URL_CORE_SCRIPT, ANNOUNCE_CORE_SCRIPT, COLLECT_SCRIPT] }).catch(() => {});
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
  const tabId = port.sender?.tab?.id;
  if (tabId != null && portWaiters.has(tabId)) {
    const waiters = portWaiters.get(tabId);
    portWaiters.delete(tabId);
    for (const resolve of waiters) resolve(port);
  }
  port.onDisconnect.addListener(() => {
    // Reading lastError marks it as handled, e.g. when the page went into the back/forward cache.
    void chrome.runtime.lastError;
    collectPorts.delete(port);
    if (tabId != null && state.pagePicker.tabId === tabId && !portForTab(tabId)) {
      clearPendingPickerRescan();
      state.pagePicker.highlightedId = null;
      clearPendingPickerItems();
    }
  });
  port.onMessage.addListener((msg) => onCollectMessage(port, msg));
  port.postMessage({ type: 'labels', labels: currentLabels() });
}

function portForTab(tabId) {
  if (tabId == null) return null;
  for (const port of collectPorts) {
    if (port.sender?.tab?.id === tabId) return port;
  }
  return null;
}

function waitForPort(tabId, timeoutMs = 2000) {
  const existing = portForTab(tabId);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (port) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const set = portWaiters.get(tabId);
      if (set) {
        set.delete(finish);
        if (!set.size) portWaiters.delete(tabId);
      }
      resolve(port);
    };
    if (!portWaiters.has(tabId)) portWaiters.set(tabId, new Set());
    portWaiters.get(tabId).add(finish);
    const timer = setTimeout(() => finish(null), timeoutMs);
  });
}

/** Badge text per collected URL: its number, or a mark when it won't be saved. */
function currentLabels(nameOf = null) {
  const labels = {};
  if (state.mode !== 'picks') return labels;
  if (!nameOf) {
    const items = saveItems();
    const firstNumber = picksFirstNumber();
    nameOf = new Map(items.map((e, i) => [e, firstNumber + i]));
  }
  for (const key of state.picks) {
    const entry = state.entries.get(key);
    const planned = nameOf.get(entry);
    labels[entry.url] = planned !== undefined ? String(planned)
      : entry.status === 'loading' ? '…'
        : entry.status === 'ready' ? '–' : '!';
  }
  return labels;
}

function sendLabels(nameOf) {
  const labels = currentLabels(nameOf);
  syncPagePickerStates(labels);
  if (!collectPorts.size) return;
  const json = JSON.stringify(labels);
  if (json === lastLabels) return;
  lastLabels = json;
  for (const port of collectPorts) port.postMessage({ type: 'labels', labels });
}

const BUSY_NOTE = 'Wait until the download has finished.';

function onCollectMessage(port, msg) {
  if (msg?.type === 'pick') {
    const item = msg.itemId ? findPickerItem(msg.itemId) : null;
    if (msg.itemId) finishPendingPickerItem(msg.itemId);
    const refuse = (text) => {
      port.postMessage({ type: 'refused', url: msg.url, text });
      if (msg.itemId) announcePickerStatus(text, { error: true });
    };
    if (state.busy) return refuse(BUSY_NOTE);
    if (state.mode === 'vsco') return refuse('Leave the VSCO gallery in the panel first (Back to tabs).');
    const pageUrl = port.sender?.tab?.url || msg.pageUrl;
    if (!isAllowedCollectUrl(msg.url, pageUrl)) {
      return refuse('This address cannot be collected from this page.');
    }
    if (msg.audio != null && msg.audio !== '' && !isAllowedCollectUrl(msg.audio, pageUrl)) {
      return refuse('This video’s audio address cannot be collected from this page.');
    }
    const key = pickKey(msg.url);
    // Alt+clicking a photo that is already collected removes it.
    if (state.entries.has(key) && state.picks.includes(key)) {
      if (item) item.pickedUrl = '';
      removePick(key);
      if (item) announcePickerStatus(`Removed ${item.name} from collection.`);
    } else {
      if (item) item.pickedUrl = msg.url;
      addPick({ ...msg, pageUrl }, port.sender.tab.id);
      if (item) announcePickerStatus(`Added ${item.name} to collection.`);
    }
  } else if (msg?.type === 'unpick') {
    const item = msg.itemId ? findPickerItem(msg.itemId) : null;
    if (msg.itemId) finishPendingPickerItem(msg.itemId);
    // The page keeps the photo's badge until the labels drop it, so a refusal only needs a note.
    if (state.busy) {
      port.postMessage({ type: 'note', text: BUSY_NOTE });
      if (msg.itemId) announcePickerStatus(BUSY_NOTE, { error: true });
      return;
    }
    const key = pickKey(msg.url);
    if (state.picks.includes(key)) {
      if (item) item.pickedUrl = '';
      removePick(key);
      if (item) announcePickerStatus(`Removed ${item.name} from collection.`);
    } else {
      sendLabels();
    }
  } else if (msg?.type === 'scan-result') {
    handleScanResult(port, msg);
  } else if (msg?.type === 'scan-preview') {
    handleScanPreview(port, msg);
  } else if (msg?.type === 'picker-status') {
    if (msg.id) finishPendingPickerItem(msg.id);
    if (msg.text) announcePickerStatus(msg.text, { error: msg.status !== 'busy' });
  }
}

const pickKey = (url) => `pick:${url}`;

function enterPicks() {
  state.mode = 'picks';
  state.picks = [];
  state.picksNumbering = null;
  state.customOrder = false;
  setNaturalOrder([]);
}

function exitPicks() {
  for (const key of state.picks) forgetEntry(key);
  state.picks = [];
  state.picksNumbering = null;
  state.mode = 'tabs';
  state.customOrder = false;
  state.order = [];
  lastLabels = '';
  for (const port of collectPorts) port.postMessage({ type: 'labels', labels: {} });
  syncPagePickerStates({});
  renderPicks();
}

function addPick(msg, tabId) {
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
  entry.load = kind === 'streamed'
    ? () => loadVideoParts(url, audio, page, { allowLocalProxyFallback: state.allowLocalProxyFallback })
    : () => loadImageUrl(url, page, kind, { allowLocalProxyFallback: state.allowLocalProxyFallback });
  state.entries.set(key, entry);
  state.picks.push(key);
  setNaturalOrder([...state.picks]);
  renderPicks();
  els.source.hidden = true;
  renderVsco();
  renderGrid({ deferDerived: true });
  startLoad(entry, entry.load);
}

function removePick(key) {
  forgetEntry(key);
  state.picks = state.picks.filter((k) => k !== key);
  setNaturalOrder([...state.picks]);
  renderGrid({ deferDerived: true });
}

function renderPicks() {
  const on = state.mode === 'picks';
  els.picks.hidden = !on;
  els.picksClear.disabled = state.busy;
}

// ---------------------------------------------------------------- sidepanel page picker

function findPickerItem(id) {
  return state.pagePicker.items.find((item) => item.id === id) || null;
}

function announcePickerStatus(text, { error = false } = {}) {
  if (!els.pagePickerStatus) return;
  els.pagePickerStatus.classList.toggle('error', Boolean(error));
  const msg = String(text || '');
  if (msg && els.pagePickerStatus.textContent === msg) {
    els.pagePickerStatus.textContent = '';
    requestAnimationFrame(() => {
      if (els.pagePickerStatus) els.pagePickerStatus.textContent = msg;
    });
  } else {
    els.pagePickerStatus.textContent = msg;
  }
}

function finishPendingPickerItem(id) {
  state.pagePicker.pendingIds.delete(id);
  const refs = state.pagePicker.itemEls.get(id);
  if (refs?.btn) refs.btn.removeAttribute('aria-busy');
}

function clearPendingPickerItems() {
  for (const id of [...state.pagePicker.pendingIds]) finishPendingPickerItem(id);
}

function clearPageHighlight(tabId = state.pagePicker.tabId) {
  state.pagePicker.highlightedId = null;
  const port = portForTab(tabId);
  if (port) {
    try { port.postMessage({ type: 'highlight-item', id: null }); } catch { /* port closed */ }
  }
}

function clearPendingPickerRescan() {
  if (state.pagePicker.rescanTimer !== null) {
    clearTimeout(state.pagePicker.rescanTimer);
    state.pagePicker.rescanTimer = null;
  }
}

function scheduleSameDocumentRescan(tabId) {
  clearPendingPickerRescan();
  state.pagePicker.rescanTimer = setTimeout(() => {
    state.pagePicker.rescanTimer = null;
    if (state.busy || !state.pagePicker.open) return;
    if (state.activeTab?.id !== tabId || !isScriptablePageUrl(state.activeTab.url)) return;
    void scanActivePage({ auto: Boolean(portForTab(tabId)) });
  }, PICKER_RESCAN_DEBOUNCE_MS);
}

function revokePickerPreviews(items = state.pagePicker.items) {
  const urls = items.map((item) => item.safePreviewUrl).filter(Boolean);
  if (urls.length) void revokePreview(urls);
}

function resetPagePickerItems() {
  revokePickerPreviews();
  state.pagePicker.tabUrl = '';
  state.pagePicker.items = [];
  state.pagePicker.total = 0;
  state.pagePicker.truncated = false;
  state.pagePicker.scanLimitReached = false;
  state.pagePicker.itemEls.clear();
  state.pagePicker.pendingIds.clear();
  state.pagePicker.pendingPreviews.clear();
  els.pagePickerList?.replaceChildren();
}

function renderPagePicker() {
  if (!els.pagePicker) return;
  const hideForVsco = state.mode === 'vsco';
  els.pagePicker.hidden = hideForVsco;
  if (hideForVsco) {
    if (state.pagePicker.open) {
      state.pagePicker.open = false;
      clearPendingPickerRescan();
      clearPageHighlight();
      resetPagePickerItems();
    }
    return;
  }
  const url = state.activeTab?.url || '';
  const scriptable = isScriptablePageUrl(url);
  if (!scriptable && state.pagePicker.open) {
    state.pagePicker.open = false;
    clearPendingPickerRescan();
    clearPageHighlight();
    resetPagePickerItems();
    announcePickerStatus('');
  }
  const open = state.pagePicker.open && scriptable;
  if (els.pagePickerToggle) {
    els.pagePickerToggle.disabled = state.busy || !scriptable;
    els.pagePickerToggle.setAttribute('aria-expanded', String(open));
  }
  if (els.pagePickerRefresh) {
    els.pagePickerRefresh.hidden = !open;
    els.pagePickerRefresh.disabled = state.busy || !scriptable;
  }
  if (els.pagePickerPanel) {
    els.pagePickerPanel.hidden = !open;
  }
  if (els.pagePickerUnavailable) {
    const unavailableText = scriptable || !url
      ? (!url ? 'Switch to a web page to pick items from it.' : '')
      : 'Chrome blocks extensions from reading this page. Switch to a regular web page to pick items.';
    els.pagePickerUnavailable.textContent = unavailableText;
    els.pagePickerUnavailable.hidden = !unavailableText;
  }
}

function pickerItemDetails(item) {
  const parts = [item.kind === 'image' ? 'Image' : 'Video'];
  if (item.width > 0 && item.height > 0) parts.push(`${item.width} × ${item.height}`);
  return parts.join(' · ');
}

function syncPagePickerStates(labels = currentLabels()) {
  if (!state.pagePicker.items.length) return;
  for (const item of state.pagePicker.items) {
    let badge = '';
    if (item.pickedUrl && item.pickedUrl in labels) {
      badge = labels[item.pickedUrl];
    } else if (item.candidateUrls?.length) {
      const matched = item.candidateUrls.find((u) => u in labels);
      if (matched) {
        item.pickedUrl = matched;
        badge = labels[matched];
      } else {
        item.pickedUrl = '';
      }
    } else {
      item.pickedUrl = '';
    }
    const isPicked = Boolean(badge);
    item.picked = isPicked;
    item.badge = badge;
    const refs = state.pagePicker.itemEls.get(item.id);
    if (!refs) continue;
    const pressed = String(isPicked);
    if (refs.btn.getAttribute('aria-pressed') !== pressed) refs.btn.setAttribute('aria-pressed', pressed);
    if (refs.badge.textContent !== badge) refs.badge.textContent = badge;
  }
}

function renderPagePickerList() {
  if (!els.pagePickerList || !els.pickerItemTemplate) return;
  const activeEl = document.activeElement;
  const focusedId = activeEl && els.pagePickerList.contains(activeEl)
    ? activeEl.closest?.('.picker-item-btn')?.dataset?.itemId || null
    : null;
  state.pagePicker.itemEls.clear();
  const labels = currentLabels();
  const nodes = state.pagePicker.items.map((item) => {
    const li = els.pickerItemTemplate.content.firstElementChild.cloneNode(true);
    const btn = li.querySelector('.picker-item-btn');
    const img = li.querySelector('img');
    const nameEl = li.querySelector('.picker-name');
    const detailsEl = li.querySelector('.picker-details');
    const badgeEl = li.querySelector('.picker-badge');

    btn.dataset.itemId = item.id;
    btn.classList.toggle('video', item.kind !== 'image');
    img.addEventListener('error', () => {
      if (item.fallbackPreviewUrl && !item.fallbackUsed) {
        const prev = item.safePreviewUrl;
        item.fallbackUsed = true;
        item.posterFailed = true;
        item.safePreviewUrl = item.fallbackPreviewUrl;
        if (prev) void revokePreview(prev);
        img.src = item.fallbackPreviewUrl;
        return;
      }
      item.posterFailed = true;
      if (img.hasAttribute('src')) img.removeAttribute('src');
    });
    if (item.safePreviewUrl) {
      img.src = item.safePreviewUrl;
    } else {
      img.removeAttribute('src');
    }
    nameEl.textContent = item.name || (item.kind === 'video' ? 'Video' : 'Image');
    detailsEl.textContent = pickerItemDetails(item);

    state.pagePicker.itemEls.set(item.id, { li, btn, img, badge: badgeEl });
    return li;
  });
  els.pagePickerList.replaceChildren(...nodes);
  syncPagePickerStates(labels);
  if (focusedId) {
    state.pagePicker.itemEls.get(focusedId)?.btn?.focus({ preventScroll: true });
  }
}

function applyScanPreview(id, previewUrl) {
  const item = findPickerItem(id);
  const refs = state.pagePicker.itemEls.get(id);
  if (!item || !refs?.img || refs.img.isConnected === false) return;
  item.fallbackPreviewUrl = previewUrl;
  if (!item.safePreviewUrl || item.posterFailed) {
    const prev = item.safePreviewUrl;
    item.fallbackUsed = true;
    item.safePreviewUrl = previewUrl;
    if (prev) void revokePreview(prev);
    refs.img.src = previewUrl;
  }
}

function handleScanPreview(port, msg) {
  if (!state.pagePicker.open || msg.requestId !== state.pagePicker.scanRequestId) return;
  const senderTabId = port.sender?.tab?.id;
  const expectedTabId = state.pagePicker.scanning ? state.activeTab?.id : state.pagePicker.tabId;
  if (expectedTabId != null && senderTabId != null && senderTabId !== expectedTabId) return;
  if (!msg.id || typeof msg.previewUrl !== 'string' || !/^data:image\//i.test(msg.previewUrl)) return;
  if (state.pagePicker.scanning) {
    state.pagePicker.pendingPreviews.set(msg.id, msg.previewUrl);
    return;
  }
  applyScanPreview(msg.id, msg.previewUrl);
}

async function handleScanResult(port, msg) {
  if (msg.requestId !== state.pagePicker.scanRequestId || !state.pagePicker.open) return;
  const requestId = msg.requestId;
  const tabId = port.sender?.tab?.id ?? state.activeTab?.id ?? null;
  const tabUrl = port.sender?.tab?.url || state.activeTab?.url || '';
  const rawItems = Array.isArray(msg.items) ? msg.items : [];
  const safePreviewUrls = await Promise.all(
    rawItems.map((item) => pickerPreviewUrl(item.previewUrl, tabUrl, {
      allowLocalProxyFallback: state.allowLocalProxyFallback,
    })),
  );
  if (requestId !== state.pagePicker.scanRequestId || !state.pagePicker.open) {
    void revokePreview(safePreviewUrls);
    return;
  }
  revokePickerPreviews();
  const prevCount = state.pagePicker.items.length;
  const prevTotal = state.pagePicker.total;
  state.pagePicker.scanning = false;
  state.pagePicker.tabId = tabId;
  state.pagePicker.tabUrl = tabUrl;
  state.pagePicker.items = rawItems.map((item, i) => ({
    ...item,
    safePreviewUrl: safePreviewUrls[i],
  }));
  state.pagePicker.total = Number(msg.total) || state.pagePicker.items.length;
  state.pagePicker.truncated = Boolean(msg.truncated);
  state.pagePicker.scanLimitReached = Boolean(msg.scanLimitReached);
  state.pagePicker.pendingIds.clear();
  renderPagePickerList();
  if (state.pagePicker.pendingPreviews.size) {
    const pending = [...state.pagePicker.pendingPreviews.entries()];
    state.pagePicker.pendingPreviews.clear();
    for (const [id, previewUrl] of pending) applyScanPreview(id, previewUrl);
  }
  renderPagePicker();

  const count = state.pagePicker.items.length;
  if (state.pagePicker.scanIsAuto && count === prevCount && state.pagePicker.total === prevTotal) return;
  const prefix = state.pagePicker.scanIsRefresh ? 'Refreshed: ' : '';
  if (count === 0) {
    announcePickerStatus(state.pagePicker.scanLimitReached
      ? `${prefix}No items found in the first part of this page. Some background images on long pages may not be listed.`
      : `${prefix}No collectible images or videos found on this page.`);
  } else if (state.pagePicker.truncated) {
    announcePickerStatus(`${prefix}Showing ${count} of ${state.pagePicker.total} items on this page. Scroll the page and activate Refresh list to see more.`);
  } else {
    announcePickerStatus(`${prefix}Found ${count} ${count === 1 ? 'item' : 'items'} on this page.`);
  }
}

async function scanActivePage({ refresh: isRefresh = false, auto = false } = {}) {
  clearPendingPickerRescan();
  const tab = state.activeTab;
  if (!tab || !isScriptablePageUrl(tab.url)) {
    renderPagePicker();
    return;
  }
  const requestId = ++state.pagePicker.requestSeq;
  const supersedesManual = auto && state.pagePicker.scanning && !state.pagePicker.scanIsAuto;
  state.pagePicker.scanRequestId = requestId;
  state.pagePicker.scanIsRefresh = isRefresh || (supersedesManual && state.pagePicker.scanIsRefresh);
  state.pagePicker.scanIsAuto = auto && !supersedesManual;
  state.pagePicker.scanning = true;
  state.pagePicker.pendingPreviews.clear();
  renderPagePicker();
  if (!auto) {
    announcePickerStatus(isRefresh ? 'Refreshing list…' : 'Scanning page for images and videos…');
  }

  let port = portForTab(tab.id);
  if (!port) {
    injectCollector(tab.id);
    port = await waitForPort(tab.id, 2500);
  }
  if (state.pagePicker.scanRequestId !== requestId || !state.pagePicker.open) return;
  if (!port) {
    state.pagePicker.scanning = false;
    renderPagePicker();
    announcePickerStatus('Could not connect to this page. Reload the tab and try again.', { error: true });
    return;
  }
  try {
    port.postMessage({ type: 'scan-page', requestId });
  } catch {
    state.pagePicker.scanning = false;
    renderPagePicker();
    announcePickerStatus('Could not scan this page. Reload the tab and try again.', { error: true });
  }
}

function setupPagePicker() {
  if (!els.pagePickerToggle || !els.pagePickerList) return;
  els.pagePickerToggle.addEventListener('click', () => {
    if (state.busy || !isScriptablePageUrl(state.activeTab?.url || '')) return;
    state.pagePicker.open = !state.pagePicker.open;
    renderPagePicker();
    if (state.pagePicker.open) {
      void scanActivePage();
    } else {
      clearPendingPickerRescan();
      clearPageHighlight();
      resetPagePickerItems();
      announcePickerStatus('');
    }
  });
  els.pagePickerRefresh?.addEventListener('click', () => {
    if (state.busy || state.pagePicker.scanning || !state.pagePicker.open) return;
    clearPendingPickerRescan();
    clearPageHighlight();
    void scanActivePage({ refresh: true });
  });
  els.pagePickerList.addEventListener('focusin', (e) => {
    const btn = e.target.closest?.('.picker-item-btn');
    if (!btn) return;
    const id = btn.dataset.itemId;
    if (!id || state.pagePicker.highlightedId === id) return;
    state.pagePicker.highlightedId = id;
    const port = portForTab(state.pagePicker.tabId ?? state.activeTab?.id);
    if (port) {
      try { port.postMessage({ type: 'highlight-item', id }); } catch { /* port closed */ }
    }
  });
  els.pagePickerList.addEventListener('focusout', (e) => {
    if (els.pagePickerList.contains(e.relatedTarget)) return;
    clearPageHighlight();
  });
  els.pagePickerList.addEventListener('click', (e) => {
    const btn = e.target.closest?.('.picker-item-btn');
    if (!btn) return;
    if (state.busy) {
      announcePickerStatus(BUSY_NOTE, { error: true });
      return;
    }
    const id = btn.dataset.itemId;
    if (!id || state.pagePicker.pendingIds.has(id)) return;
    const port = portForTab(state.pagePicker.tabId ?? state.activeTab?.id);
    if (!port) {
      announcePickerStatus('Connection to the page was lost. Activate Refresh list to reconnect.', { error: true });
      return;
    }
    const requestId = ++state.pagePicker.requestSeq;
    state.pagePicker.pendingIds.add(id);
    btn.setAttribute('aria-busy', 'true');
    try {
      port.postMessage({ type: 'toggle-item', id, requestId });
    } catch {
      finishPendingPickerItem(id);
      announcePickerStatus('Connection to the page was lost. Activate Refresh list to reconnect.', { error: true });
    }
  });
}

function listenToTabs() {
  const inWindow = (windowId) => windowId === state.windowId;
  chrome.tabs.onHighlighted.addListener(({ windowId }) => inWindow(windowId) && scheduleRefresh());
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    if (!inWindow(windowId)) return;
    if (state.activeTab?.id !== tabId) clearPendingPickerRescan();
    injectCollector(tabId);
    scheduleRefresh();
  });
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
    if (tab.active && state.pagePicker.open && ('url' in change || change.status === 'complete')) {
      state.activeTab = { id: tabId, url: tab.pendingUrl || tab.url || '' };
      const sameDocument = Boolean(portForTab(tabId));
      if (!sameDocument) {
        clearPendingPickerRescan();
        clearPageHighlight(tabId);
        resetPagePickerItems();
      }
      renderPagePicker();
      if (!state.busy && state.pagePicker.open && isScriptablePageUrl(state.activeTab.url)) {
        if (change.status === 'complete' || tab.status === 'complete') {
          if (sameDocument) {
            scheduleSameDocumentRescan(tabId);
          } else {
            clearPendingPickerRescan();
            void scanActivePage({ auto: false });
          }
        } else {
          clearPendingPickerRescan();
          if (!sameDocument) {
            state.pagePicker.scanRequestId = ++state.pagePicker.requestSeq;
            state.pagePicker.scanning = true;
            renderPagePicker();
            announcePickerStatus('Loading page…');
          }
        }
      }
    }
    scheduleRefresh();
  });
}

async function init() {
  // ?windowId=N lets automated tests open this page in a tab aimed at another
  // window; the real side panel never passes it and uses its own window.
  const forcedWindow = Number(new URLSearchParams(location.search).get('windowId'));
  state.windowId = forcedWindow || (await chrome.windows.getCurrent()).id;

  const { settings, allowLocalProxyFallback } = await chrome.storage.local.get(['settings', 'allowLocalProxyFallback']);
  state.settings = normalizeSettings(settings);
  state.allowLocalProxyFallback = allowLocalProxyFallback === true;
  fillNamingForm();
  setupNaming();
  setupReordering();
  setupScrollKeys();
  setupPagePicker();

  els.useAll.addEventListener('change', () => {
    state.useAll = els.useAll.checked;
    refresh();
  });
  els.chooseFolder.addEventListener('click', chooseFolder);
  // The numbering menu sits just above the bottom bar, whose height changes with its messages.
  // Also mirror the 28em unpin threshold when root font-size is scaled via CSS.
  const updateLayoutMetrics = () => {
    const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    document.documentElement.classList.toggle('unpinned', innerHeight <= 28 * rootFontSize);
    document.documentElement.style.setProperty('--bar-height', `${els.actions.offsetHeight}px`);
  };
  new ResizeObserver(updateLayoutMetrics).observe(els.actions);
  addEventListener('resize', updateLayoutMetrics);
  updateLayoutMetrics();
  for (const el of [els.helpButton, els.pagePickerToggle, els.vscoCollect, els.vscoCancel, els.vscoExit, els.chooseFolder, els.download]) {
    ignoreRepeatEnter(el);
  }
  els.summaryDialog?.addEventListener('close', () => restoreDownloadFocus(els.summaryDialog));
  els.vscoCollect.addEventListener('click', collectVsco);
  els.vscoCancel.addEventListener('click', () => {
    if (state.vsco) state.vsco.cancelled = true;
  });
  els.vscoExit.addEventListener('click', async () => {
    const hadFocus = Boolean(els.vscoExit && document.activeElement === els.vscoExit);
    exitVsco();
    await refresh();
    if (hadFocus) {
      const active = document.activeElement;
      const focusLost = !active || active === document.body || active === els.vscoExit;
      if (focusLost) {
        firstFocusableControl([
          els.vsco?.hidden ? null : els.vscoCollect,
          nearbyStripFallback(),
        ])?.focus?.();
      }
    }
    announcer.announce('Back to tabs.', 'polite');
  });
  els.download.addEventListener('click', onDownload);
  els.picksClear.addEventListener('click', async () => {
    const hadFocus = Boolean(
      els.picksClear && (document.activeElement === els.picksClear || els.picks?.contains?.(document.activeElement)),
    );
    exitPicks();
    await refresh();
    if (hadFocus) {
      const active = document.activeElement;
      const focusLost = !active || active === document.body || active === els.picksClear || Boolean(els.picks?.contains?.(active));
      if (focusLost) nearbyStripFallback()?.focus?.();
    }
    announcer.announce('Collection cleared. Back to tabs.', 'polite');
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
  addEventListener('pagehide', () => {
    flushSettingsSave();
    stopVideoData();
    const previewUrls = [
      ...[...state.entries.values()].map((e) => e.playUrl),
      ...state.pagePicker.items.map((item) => item.safePreviewUrl),
    ].filter(Boolean);
    if (previewUrls.length) void revokePreview(previewUrls);
  });
  await refresh();
  const [active] = await chrome.tabs.query({ windowId: state.windowId, active: true });
  if (active) injectCollector(active.id);
}

init().catch((err) => {
  console.error(err);
  els.counts.textContent = `Could not start: ${err?.message || err}`;
});
