// Plays a collected video or picker thumbnail without following redirects.
//
// A <video> or <img> pointed at the site's own link follows redirects, with
// the browser's cookies, so a public page could lead it to an address on the
// user's private network. Callers register an opaque token with explicit
// locality policy (`allowPrivate`) in session storage; the service worker
// (background.js) validates the token, enforces host and public-network checks
// for non-local pages/tabs, and refuses redirects.

import { isAllowedCollectUrl, isLocalPage, isPrivateOrLocalHost } from './collect-url.js';

const PREVIEW_PATH = '/video-preview';
const TOKEN_KEY_PREFIX = 'preview-token:';
const PREVIEW_TOKEN_TTL_MS = 60 * 60 * 1000;
const PRUNE_EVERY_N_WRITES = 100;

const memoryTokens = new Map();
let writesSincePrune = 0;

function hasSessionStorage() {
  return typeof globalThis.chrome?.storage?.session?.get === 'function'
    && typeof globalThis.chrome?.storage?.session?.set === 'function';
}

function defaultStore() {
  if (hasSessionStorage()) {
    const session = globalThis.chrome.storage.session;
    return {
      async get(token) {
        const key = `${TOKEN_KEY_PREFIX}${token}`;
        const data = await session.get(key);
        return data?.[key] ?? null;
      },
      async set(token, entry) {
        const key = `${TOKEN_KEY_PREFIX}${token}`;
        await session.set({ [key]: entry });
      },
      async delete(token) {
        if (typeof session.remove === 'function') {
          await session.remove(`${TOKEN_KEY_PREFIX}${token}`);
        }
      },
      async prune(nowMs) {
        if (typeof session.remove !== 'function') return;
        const all = await session.get(null);
        const expired = [];
        for (const [key, value] of Object.entries(all || {})) {
          if (!key.startsWith(TOKEN_KEY_PREFIX)) continue;
          if (!value || typeof value.expiresAt !== 'number' || value.expiresAt <= nowMs) {
            expired.push(key);
          }
        }
        if (expired.length) await session.remove(expired);
      },
    };
  }
  return {
    get(token) {
      return memoryTokens.get(token) ?? null;
    },
    set(token, entry) {
      memoryTokens.set(token, entry);
    },
    delete(token) {
      memoryTokens.delete(token);
    },
    prune(nowMs) {
      for (const [token, value] of memoryTokens) {
        if (!value || typeof value.expiresAt !== 'number' || value.expiresAt <= nowMs) {
          memoryTokens.delete(token);
        }
      }
    },
  };
}

function generateToken() {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseHttpUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Registers an opaque preview token and returns the extension preview address.
 * @param {string} url where the media bytes come from
 * @param {boolean} [cookies=false] whether the link requires the browser's cookies
 * @param {{allowPrivate?: boolean, store?: {get: Function, set: Function, delete?: Function, prune?: Function}, ttlMs?: number, now?: () => number}} [options]
 * @returns {Promise<string>}
 */
export async function previewAddress(
  url,
  cookies = false,
  { allowPrivate = false, store, ttlMs = PREVIEW_TOKEN_TTL_MS, now = Date.now } = {},
) {
  const parsed = parseHttpUrl(url);
  const allowPrivateHost = allowPrivate === true;
  if (!parsed || (!allowPrivateHost && isPrivateOrLocalHost(parsed.hostname))) {
    return PREVIEW_PATH;
  }

  const activeStore = store || defaultStore();
  const token = generateToken();
  const nowMs = now();
  const entry = {
    url,
    cookies: Boolean(cookies),
    allowPrivate: allowPrivateHost,
    expiresAt: nowMs + ttlMs,
  };

  try {
    await activeStore.set(token, entry);
  } catch {
    try {
      await activeStore.prune?.(nowMs);
      await activeStore.set(token, entry);
    } catch {
      return PREVIEW_PATH;
    }
  }

  writesSincePrune += 1;
  if (writesSincePrune >= PRUNE_EVERY_N_WRITES) {
    writesSincePrune = 0;
    Promise.resolve(activeStore.prune?.(nowMs)).catch(() => {});
  }

  return `${PREVIEW_PATH}?${new URLSearchParams({ token })}`;
}

/**
 * Validates a Pick from page thumbnail URL and returns a safe image `src`, or `''` if disallowed.
 * HTTP(S) URLs must pass `isAllowedCollectUrl(rawUrl, tabUrl)` and are registered as cookieless
 * preview tokens bound to `isLocalPage(tabUrl)`. Non-HTTP(S) values only allow `data:` and `blob:`.
 * @param {string} rawUrl
 * @param {string} tabUrl
 * @param {{store?: {get: Function, set: Function, delete?: Function, prune?: Function}, ttlMs?: number, now?: () => number}} [options]
 * @returns {Promise<string>}
 */
export async function pickerPreviewUrl(rawUrl, tabUrl, options = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return '';
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol === 'http:' || protocol === 'https:') {
    if (!isAllowedCollectUrl(rawUrl, tabUrl)) return '';
    const addr = await previewAddress(rawUrl, false, { ...options, allowPrivate: isLocalPage(tabUrl) });
    return addr.includes('token=') ? addr : '';
  }
  if (protocol === 'data:' || protocol === 'blob:') {
    return rawUrl;
  }
  return '';
}

async function resolvePreview(request, address, { store, now = Date.now } = {}) {
  const token = address.searchParams.get('token') || '';
  if (!token) return Response.error();

  const activeStore = store || defaultStore();
  let entry;
  try {
    entry = await activeStore.get(token);
  } catch {
    return Response.error();
  }
  if (!entry || typeof entry !== 'object') return Response.error();

  if (typeof entry.expiresAt !== 'number' || entry.expiresAt <= now()) {
    Promise.resolve(activeStore.delete?.(token)).catch(() => {});
    return Response.error();
  }

  const parsed = parseHttpUrl(entry.url);
  if (!parsed) return Response.error();

  const allowPrivate = entry.allowPrivate === true;
  if (!allowPrivate && isPrivateOrLocalHost(parsed.hostname)) {
    return Response.error();
  }

  const range = request.headers.get('range');
  const init = {
    credentials: entry.cookies === true ? 'include' : 'omit',
    redirect: 'error',
    headers: range ? { range } : {},
    signal: request.signal,
  };
  if (!allowPrivate) {
    init.targetAddressSpace = 'public';
  }
  return fetch(entry.url, init).catch(() => Response.error());
}

function requestOrigin(address) {
  if (address.origin && address.origin !== 'null') return address.origin;
  if (address.protocol === 'chrome-extension:' && address.host) {
    return `${address.protocol}//${address.host}`;
  }
  return '';
}

/**
 * The answer to a tile's or picker's preview request, or null when the request is for something else.
 * @param {Request} request
 * @param {string} origin the extension's own origin
 * @param {{store?: {get: Function, set: Function, delete?: Function}, now?: () => number}} [options]
 * @returns {Promise<Response>|null}
 */
export function answerPreview(request, origin, options = {}) {
  let address;
  try {
    address = new URL(request.url);
  } catch {
    return null;
  }
  if (requestOrigin(address) !== origin || address.pathname !== PREVIEW_PATH) return null;
  return resolvePreview(request, address, options);
}
