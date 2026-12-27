// The target folder: chosen with the File System Access API, remembered
// between sessions by storing the directory handle in IndexedDB.

import { bodySize } from './stream.js';
import { isAllowedExtension } from './imagetype.js';

// The extension's old name, kept on purpose: a new name here would forget the user's saved folder.
const DB_NAME = 'tab-image-downloader';
const STORE = 'handles';
const KEY = 'lastFolder';
// Also kept from the old name, so Chrome's folder picker still opens where it last was.
const PICKER_ID = 'tab-image-downloader';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  const pending = new Promise((resolve, reject) => {
    const clear = () => { if (dbPromise === pending) dbPromise = null; };
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = clear;
      db.onversionchange = () => {
        clear();
        db.close();
      };
      resolve(db);
    };
    req.onerror = () => {
      clear();
      reject(req.error);
    };
  });
  dbPromise = pending;
  pending.catch(() => { if (dbPromise === pending) dbPromise = null; });
  return pending;
}

async function withStore(mode, fn) {
  let opening = openDb();
  let db = await opening;
  let tx;
  try {
    tx = db.transaction(STORE, mode);
  } catch (err) {
    if (err?.name !== 'InvalidStateError') throw err;
    if (dbPromise === opening) dbPromise = null;
    opening = openDb();
    db = await opening;
    tx = db.transaction(STORE, mode);
  }
  return await new Promise((resolve, reject) => {
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** @returns {Promise<FileSystemDirectoryHandle|null>} */
export async function loadSavedFolder() {
  try {
    return (await withStore('readonly', (s) => s.get(KEY))) ?? null;
  } catch (err) {
    console.warn('Could not read the saved folder', err);
    return null;
  }
}

export async function saveFolder(handle) {
  await withStore('readwrite', (s) => s.put(handle, KEY));
}

/**
 * Opens the macOS folder dialog. Must run inside a user gesture.
 * @returns {Promise<FileSystemDirectoryHandle|null>} null if the user cancelled
 */
export async function pickFolder(current) {
  const options = { id: PICKER_ID, mode: 'readwrite' };
  if (current) options.startIn = current;
  try {
    return await window.showDirectoryPicker(options);
  } catch (err) {
    if (err?.name === 'AbortError') return null;
    // The remembered folder may have been deleted; retry without startIn.
    if (current && err?.name !== 'SecurityError') {
      try {
        return await window.showDirectoryPicker({ id: PICKER_ID, mode: 'readwrite' });
      } catch (err2) {
        if (err2?.name === 'AbortError') return null;
        throw err2;
      }
    }
    throw err;
  }
}

/** 'granted' | 'prompt' | 'denied' without asking the user. */
async function permissionState(handle) {
  try {
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'prompt';
  }
}

/** Asks for write access if needed. Must run inside a user gesture. */
export async function ensureWritePermission(handle) {
  if ((await permissionState(handle)) === 'granted') return true;
  return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
}

/** Names of the files directly inside the folder. */
export async function listFileNames(handle) {
  const names = [];
  for await (const [name, entry] of handle.entries()) {
    if (entry.kind === 'file') names.push(name);
  }
  return names;
}

function assertAllowedFileName(name) {
  const s = String(name || '');
  const m = /\.([A-Za-z0-9]+)$/.exec(s);
  if (!m || !isAllowedExtension(m[1])) {
    throw new Error(`Refused to write unsupported file type: ${s}`);
  }
}

/**
 * Writes `data` to `name` in the folder, replacing any existing file.
 *
 * A Blob is written in one go. A Response or ReadableStream is piped into the
 * file chunk by chunk, so a large video never has to fit in memory. A function
 * is a writer: it gets a WritableStream to write into (bytes, or
 * FileSystemWritableFileStream's {type: 'write', data, position}); the file
 * is finished when it resolves, and counts as failed when it rejects.
 * Chrome only replaces the file when the write finishes; if it fails, an old
 * file keeps its content and a file this call created is removed.
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {string} name
 * @param {Blob|Response|ReadableStream<Uint8Array>|((writable: WritableStream) => Promise<void>)} data
 * @param {{ onProgress?: (written: number, total: number) => void, total?: number, existed?: boolean }} [options]
 *   onProgress is called after each streamed chunk; total is 0 when unknown.
 *   Pass `existed` when the caller already knows whether `name` exists in `dirHandle`
 *   to skip a redundant `getFileHandle(name)` probe.
 */
export async function writeFile(dirHandle, name, data, { onProgress, total, existed } = {}) {
  try {
    assertAllowedFileName(name);
  } catch (err) {
    if (data instanceof ReadableStream) data.cancel().catch(() => {});
    else if (data instanceof Response) data.body?.cancel().catch(() => {});
    throw err;
  }
  let fileExisted;
  if (typeof existed === 'boolean') {
    fileExisted = existed;
  } else {
    fileExisted = true;
    try {
      await dirHandle.getFileHandle(name);
    } catch (err) {
      if (err?.name === 'NotFoundError') fileExisted = false;
    }
  }
  const fileHandle = await dirHandle.getFileHandle(name, { create: true });
  let writable;
  let locked = null;
  try {
    writable = await fileHandle.createWritable();
    if (data instanceof Blob) {
      await writable.write(data);
      await writable.close();
    } else if (typeof data === 'function') {
      // The writer gets a stream of its own; this one stays locked to us.
      const out = locked = writable.getWriter();
      let written = 0;
      let closed = false;
      await data(new WritableStream({
        async write(chunk) {
          await out.write(chunk);
          // Bytes, or {type: 'write', data, position} as Mediabunny's StreamTarget writes.
          written += (ArrayBuffer.isView(chunk) ? chunk : chunk.data).byteLength;
          onProgress?.(written, total ?? 0);
        },
        async close() {
          closed = true;
          await out.close();
        },
      }));
      if (!closed) await out.close();
    } else {
      const isResponse = data instanceof Response;
      const source = isResponse ? (data.body ?? new Blob([]).stream()) : data;
      await source.pipeThrough(counter(total ?? (isResponse ? bodySize(data) : 0), onProgress)).pipeTo(writable);
    }
  } catch (err) {
    try { await (locked ?? writable)?.abort(); } catch { /* pipeTo already aborted it */ }
    if (!fileExisted) {
      try { await dirHandle.removeEntry(name); } catch { /* best effort */ }
    }
    throw err;
  }
}

// A panel that closes while it writes a file never gets to clean up: Chrome
// creates a new file empty and fills it only when the write finishes, so an
// empty file is left behind. The panel notes each file before writing it, and
// the next panel removes that file if it is still empty.
const UNFINISHED = 'unfinishedWrite';

/** Notes the file about to be written, for removeUnfinished. */
export async function noteUnfinished(dirHandle, name) {
  await withStore('readwrite', (s) => s.put({ dir: dirHandle, name }, UNFINISHED));
}

/**
 * Removes the noted file if it is empty: a write that never finished. A file
 * with content (finished, or an old one Chrome kept) stays, so the note can
 * stay too until the next file replaces it. Needs write access to the folder.
 */
export async function removeUnfinished() {
  let note;
  try {
    note = await withStore('readonly', (s) => s.get(UNFINISHED));
  } catch {
    return;
  }
  if (!note || (await permissionState(note.dir)) !== 'granted') return;
  try {
    const file = await (await note.dir.getFileHandle(note.name)).getFile();
    if (file.size === 0) await note.dir.removeEntry(note.name);
  } catch { /* the file or its folder is gone */ }
}

/** Passes chunks through unchanged and reports the running byte count. */
function counter(total, onProgress) {
  let written = 0;
  return new TransformStream({
    transform(chunk, c) {
      c.enqueue(chunk);
      written += chunk.byteLength;
      onProgress?.(written, total);
    },
  });
}
