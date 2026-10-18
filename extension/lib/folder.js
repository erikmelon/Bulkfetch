// The target folder: chosen with the File System Access API, remembered
// between sessions by storing the directory handle in IndexedDB.

const DB_NAME = 'tab-image-downloader';
const STORE = 'handles';
const KEY = 'lastFolder';
const PICKER_ID = 'tab-image-downloader';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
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
export async function permissionState(handle) {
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

/** Writes a blob to `name` in the folder, replacing any existing file. */
export async function writeFile(dirHandle, name, blob) {
  const fileHandle = await dirHandle.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch { /* already closed */ }
    throw err;
  }
}
