import {
  DEFAULT_SETTINGS, SEPARATORS, normalizeSettings, sanitizePrefix,
  planNames, findConflicts, resolvePlan, highestNumber, fileNameFor,
} from '../lib/naming.js';
import { loadTabImage } from '../lib/loader.js';
import * as folder from '../lib/folder.js';

const MAX_PARALLEL_LOADS = 4;
// Types Chrome cannot display. They are still saved, just without a preview.
const NO_PREVIEW_TYPES = new Set(['image/heic', 'image/heif', 'image/tiff', 'image/jxl']);

const $ = (id) => document.getElementById(id);
const els = {
  counts: $('counts'),
  source: $('source'),
  useAll: $('use-all'),
  useAllLabel: $('use-all-label'),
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
};

/**
 * @typedef {object} Entry
 * @property {number} tabId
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
  /** @type {Map<number, Entry>} cache of every tab seen, so re-selecting does not refetch */
  entries: new Map(),
  /** @type {number[]} tab ids in grid (= save) order */
  order: [],
  tabStripOrder: [],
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
  Object.assign(entry, { blob: null, mime: '', ext: '', width: 0, height: 0, objectUrl: '', reason: '' });
}

function startLoad(entry, tab) {
  const token = Symbol('load');
  entry.loadToken = token;
  clearImage(entry);
  entry.status = 'loading';
  updateTile(entry);
  entry.loading = (async () => {
    let result;
    try {
      result = await runLimited(async () => (entry.loadToken === token ? loadTabImage(tab) : null));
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

  els.source.hidden = !(single && tabs.length > 1);
  els.useAllLabel.textContent = `Use all ${tabs.length} tabs in this window`;
  const chosen = single && state.useAll ? tabs : highlighted;

  for (const tab of chosen) {
    const url = tab.url || tab.pendingUrl || '';
    let entry = state.entries.get(tab.id);
    if (!entry) {
      entry = createEntry(tab.id);
      state.entries.set(tab.id, entry);
    }
    entry.title = tab.title || '';
    if (entry.url !== url || !entry.loadToken) {
      entry.url = url;
      startLoad(entry, tab);
    }
  }

  const chosenIds = chosen.map((t) => t.id);
  state.tabStripOrder = chosenIds;
  if (state.customOrder) {
    const chosenSet = new Set(chosenIds);
    const kept = state.order.filter((id) => chosenSet.has(id));
    const keptSet = new Set(kept);
    state.order = [...kept, ...chosenIds.filter((id) => !keptSet.has(id))];
  } else {
    state.order = chosenIds;
  }
  renderGrid();
}

function forgetTab(tabId) {
  const entry = state.entries.get(tabId);
  if (!entry) return;
  entry.loadToken = null;
  clearImage(entry);
  entry.el.remove();
  state.entries.delete(tabId);
}

// ---------------------------------------------------------------- rendering

function createEntry(tabId) {
  const el = els.tileTemplate.content.firstElementChild.cloneNode(true);
  el.dataset.tabId = String(tabId);
  /** @type {Entry} */
  const entry = { tabId, url: '', title: '', status: 'loading', included: true, el };
  el.querySelector('input[type=checkbox]').addEventListener('change', (e) => {
    entry.included = e.target.checked;
    updateTile(entry);
    updateDerived();
  });
  el.querySelector('.retry').addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      startLoad(entry, await chrome.tabs.get(tabId));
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

  const img = el.querySelector('img');
  if (entry.objectUrl) {
    if (img.getAttribute('src') !== entry.objectUrl) img.src = entry.objectUrl;
  } else {
    img.removeAttribute('src');
  }

  const checkbox = el.querySelector('input[type=checkbox]');
  checkbox.checked = entry.included;
  checkbox.disabled = state.busy;

  const info = el.querySelector('.info');
  if (entry.status === 'ready') {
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

  // Header counts
  const shown = state.order.map((id) => state.entries.get(id));
  const count = (s) => shown.filter((e) => e.status === s).length;
  const parts = [];
  if (shown.length) parts.push(`${shown.length} tab${shown.length === 1 ? '' : 's'}`);
  if (count('ready')) parts.push(`${count('ready')} image${count('ready') === 1 ? '' : 's'}`);
  if (count('loading')) parts.push(`${count('loading')} loading`);
  if (count('not-image')) parts.push(`${count('not-image')} not an image`);
  if (count('error')) parts.push(`${count('error')} can’t load`);
  els.counts.textContent = parts.join(' · ');

  els.empty.hidden = shown.length > 0;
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
  els.download.disabled = state.busy || total === 0;
  els.download.textContent = total ? `Download ${total} image${total === 1 ? '' : 's'}` : 'Download';
}

// ---------------------------------------------------------------- reordering

let dragEl = null;

function commitDomOrder() {
  state.order = [...els.grid.children].map((el) => Number(el.dataset.tabId));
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
    e.dataTransfer.setData('text/plain', tile.dataset.tabId);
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

  // Keyboard: ⌥ + arrow keys move the focused tile, Space toggles it.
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
  try {
    await chrome.storage.local.set({ settings: state.settings });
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

async function renderFolder(message = '', isError = false) {
  const handle = state.folder;
  els.folderName.textContent = handle ? handle.name : 'No folder chosen';
  els.folderName.classList.toggle('unset', !handle);
  els.folderName.title = handle ? handle.name : '';
  els.chooseFolder.textContent = handle ? 'Change…' : 'Choose…';
  let hint = message;
  if (!hint) {
    if (!handle) hint = 'Pick any folder. It is remembered for next time.';
    else if ((await folder.permissionState(handle)) === 'granted') hint = 'Images are saved straight into this folder.';
    else hint = 'Chrome will ask you to allow access to this folder again when you download.';
  }
  els.folderHint.textContent = hint;
  els.folderHint.classList.toggle('warn', isError);
  els.folderHint.classList.toggle('hint', !isError);
}

/** Opens the folder dialog. Must be called from a click handler. */
async function chooseFolder() {
  try {
    const handle = await folder.pickFolder(state.folder);
    if (!handle) return null;
    state.folder = handle;
    await folder.saveFolder(handle);
    await renderFolder();
    return handle;
  } catch (err) {
    console.error(err);
    await renderFolder(`Could not use that folder: ${err?.message || err}`, true);
    return null;
  }
}

// ---------------------------------------------------------------- downloading

function setBusy(busy) {
  state.busy = busy;
  document.body.classList.toggle('panel-busy', busy);
  for (const el of [els.prefix, els.separator, els.chooseFolder, els.useAll, els.toggleAll, els.resetOrder,
    ...document.querySelectorAll('input[name=start], input[name=digits]')]) {
    el.disabled = busy;
  }
  for (const id of state.order) updateTile(state.entries.get(id));
  updateDerived();
}

function showProgress(done, total, text) {
  els.progress.hidden = false;
  els.progressFill.style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
  els.progressText.textContent = text;
}

function askConflict(conflicts, existingNames, folderName) {
  const s = state.settings;
  const highest = highestNumber(existingNames, s);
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

function describeWriteError(err) {
  switch (err?.name) {
    case 'NotAllowedError': return 'No permission to write to the folder';
    case 'NotFoundError': return 'The folder was moved or deleted';
    case 'QuotaExceededError': return 'Not enough disk space';
    case 'InvalidModificationError': return 'The file is in use or locked';
    default: return err?.message || String(err);
  }
}

function tabLabel(entry) {
  const t = entry.title && entry.title !== entry.url ? entry.title : entry.url;
  return t.length > 90 ? `${t.slice(0, 87)}…` : t;
}

function showSummary({ saved, attempted, failures, skippedExisting, notImages, folderName, cancelledMessage }) {
  if (cancelledMessage) {
    els.summaryTitle.textContent = 'Nothing saved';
    els.summaryText.textContent = cancelledMessage;
  } else {
    els.summaryTitle.textContent = failures.length === 0 && saved > 0
      ? `Saved ${saved} image${saved === 1 ? '' : 's'}`
      : `Saved ${saved} · Failed ${failures.length}`;
    const lines = [`${saved} of ${attempted} saved into “${folderName}”.`];
    if (failures.length) lines.push(`${failures.length} failed.`);
    if (skippedExisting) lines.push(`${skippedExisting} skipped because the name already existed.`);
    if (notImages) lines.push(`${notImages} tab${notImages === 1 ? ' was' : 's were'} not an image and ${notImages === 1 ? 'was' : 'were'} skipped.`);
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
      await renderFolder('Chrome was not allowed to write to this folder. Press Download again and choose “Allow”, or pick another folder.', true);
      return;
    }
  } catch (err) {
    await renderFolder(`Could not get access to the folder: ${err?.message || err}`, true);
    return;
  }
  await renderFolder();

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
      .map((e) => ({ blob: e.blob, ext: e.ext, title: e.title, url: e.url }));
    const failures = shown
      .filter((e) => e.included && e.status === 'error')
      .map((e) => ({ label: tabLabel(e), reason: e.reason || 'Could not load the image' }));
    const notImages = shown.filter((e) => e.status === 'not-image').length;
    const summaryBase = { saved: 0, attempted: items.length + failures.length, failures, skippedExisting: 0, notImages, folderName: dir.name };

    if (!items.length) {
      els.progress.hidden = true;
      showSummary({ ...summaryBase, cancelledMessage: failures.length ? 'None of the selected images could be loaded.' : 'No images are ticked.' });
      return;
    }

    let existing;
    try {
      existing = await folder.listFileNames(dir);
    } catch (err) {
      els.progress.hidden = true;
      await renderFolder(err?.name === 'NotFoundError'
        ? `The folder “${dir.name}” no longer exists. Choose another folder.`
        : `Could not read the folder: ${err?.message || err}`, true);
      return;
    }

    const names = planNames(items, state.settings);
    const conflicts = findConflicts(names, existing);
    let choice = 'overwrite';
    if (conflicts.length) {
      choice = await askConflict(conflicts, existing, dir.name);
      if (choice === 'cancel') {
        els.progress.hidden = true;
        return;
      }
    }
    const plan = resolvePlan(items, state.settings, existing, choice);

    let saved = 0;
    let skippedExisting = 0;
    for (let i = 0; i < plan.length; i++) {
      const { item, name, action } = plan[i];
      if (action === 'skip') {
        skippedExisting++;
        continue;
      }
      showProgress(i, plan.length, `Saving ${i + 1} of ${plan.length} — ${name}`);
      try {
        await folder.writeFile(dir, name, item.blob);
        saved++;
      } catch (err) {
        console.error('Write failed', name, err);
        failures.push({ label: `${name} (${tabLabel(item)})`, reason: describeWriteError(err) });
      }
    }
    showProgress(plan.length, plan.length,
      `Done: ${saved} saved${failures.length ? `, ${failures.length} failed` : ''}${skippedExisting ? `, ${skippedExisting} skipped` : ''}.`);
    showSummary({ ...summaryBase, saved, failures, skippedExisting });
  } catch (err) {
    console.error(err);
    showProgress(0, 0, `Stopped: ${err?.message || err}`);
  } finally {
    setBusy(false);
    if (state.refreshPending) {
      state.refreshPending = false;
      scheduleRefresh();
    }
  }
}

// ---------------------------------------------------------------- start

function listenToTabs() {
  const inWindow = (windowId) => windowId === state.windowId;
  chrome.tabs.onHighlighted.addListener(({ windowId }) => inWindow(windowId) && scheduleRefresh());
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
    const entry = state.entries.get(tabId);
    // A tab that failed while it was still loading gets another try once it has loaded.
    if (entry && change.status === 'complete' && entry.status === 'error' && !state.busy) startLoad(entry, tab);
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

  els.useAll.addEventListener('change', () => {
    state.useAll = els.useAll.checked;
    refresh();
  });
  els.chooseFolder.addEventListener('click', chooseFolder);
  els.download.addEventListener('click', onDownload);

  state.folder = await folder.loadSavedFolder();
  await renderFolder();

  listenToTabs();
  await refresh();
}

init().catch((err) => {
  console.error(err);
  els.counts.textContent = `Could not start: ${err?.message || err}`;
});
