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
export const TOKEN_KEY_PREFIX = 'preview-token:';

const memoryTokens = new Map();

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
      async deleteMany(tokens) {
        if (typeof session.remove === 'function' && tokens.length) {
          await session.remove(tokens.map((t) => `${TOKEN_KEY_PREFIX}${t}`));
        }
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
    deleteMany(tokens) {
      for (const token of tokens) memoryTokens.delete(token);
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

function previewTokenFromAddress(address) {
  if (typeof address !== 'string' || !address) return '';
  try {
    const parsed = new URL(address, 'https://extension.invalid');
    if (parsed.pathname !== PREVIEW_PATH) return '';
    return parsed.searchParams.get('token') || '';
  } catch {
    return '';
  }
}

/**
 * Registers an opaque preview token and returns the extension preview address.
 * Tokens remain valid until removed via `revokePreview` (when their tile or list item goes away),
 * or by `panel-cleanup.js` once no panel is open.
 * @param {string} url where the media bytes come from
 * @param {boolean} [cookies=false] whether the link requires the browser's cookies
 * @param {{allowPrivate?: boolean, allowLocalProxyFallback?: boolean, store?: {get: Function, set: Function, delete?: Function, deleteMany?: Function}}} [options]
 * @returns {Promise<string>}
 */
export async function previewAddress(
  url,
  cookies = false,
  { allowPrivate = false, allowLocalProxyFallback = false, store } = {},
) {
  const parsed = parseHttpUrl(url);
  const allowPrivateHost = allowPrivate === true;
  if (!parsed || (!allowPrivateHost && isPrivateOrLocalHost(parsed.hostname))) {
    return PREVIEW_PATH;
  }

  const activeStore = store || defaultStore();
  const token = generateToken();
  const entry = {
    url,
    cookies: Boolean(cookies),
    allowPrivate: allowPrivateHost,
    allowLocalProxyFallback: allowLocalProxyFallback === true,
  };

  try {
    await activeStore.set(token, entry);
  } catch {
    return PREVIEW_PATH;
  }

  return `${PREVIEW_PATH}?${new URLSearchParams({ token })}`;
}

/**
 * Removes registered preview token(s) when their tile or picker list item goes away.
 * @param {string|Iterable<string>} addresses one or more preview addresses
 * @param {{store?: {delete?: Function, deleteMany?: Function}}} [options]
 * @returns {Promise<void>}
 */
export async function revokePreview(addresses, { store } = {}) {
  const list = typeof addresses === 'string' ? [addresses] : addresses;
  if (!list) return;
  const tokens = [];
  for (const addr of list) {
    const token = previewTokenFromAddress(addr);
    if (token) tokens.push(token);
  }
  if (!tokens.length) return;
  const activeStore = store || defaultStore();
  try {
    if (typeof activeStore.deleteMany === 'function') {
      await activeStore.deleteMany(tokens);
    } else if (typeof activeStore.delete === 'function') {
      await Promise.all(tokens.map((token) => activeStore.delete(token)));
    }
  } catch {
    // Best-effort cleanup.
  }
}

/**
 * Validates a Pick from page thumbnail URL and returns a safe image `src`, or `''` if disallowed.
 * HTTP(S) URLs must pass `isAllowedCollectUrl(rawUrl, tabUrl)` and are registered as cookieless
 * preview tokens bound to `isLocalPage(tabUrl)`. Non-HTTP(S) values only allow `data:` and `blob:`.
 * @param {string} rawUrl
 * @param {string} tabUrl
 * @param {{allowLocalProxyFallback?: boolean, store?: {get: Function, set: Function, delete?: Function, deleteMany?: Function}}} [options]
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

async function resolvePreview(request, address, { store } = {}) {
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

  const parsed = parseHttpUrl(entry.url);
  if (!parsed) return Response.error();

  const allowPrivate = entry.allowPrivate === true;
  if (!allowPrivate && isPrivateOrLocalHost(parsed.hostname)) {
    return Response.error();
  }

  const range = request.headers.get('range');
  const headers = range ? { range } : {};
  const init = {
    credentials: entry.cookies === true ? 'include' : 'omit',
    redirect: 'error',
    headers,
    signal: request.signal,
  };
  if (allowPrivate) {
    return fetch(entry.url, init).catch(() => Response.error());
  }
  try {
    return await fetch(entry.url, { ...init, targetAddressSpace: 'public' });
  } catch {
    if (request.signal?.aborted || entry.allowLocalProxyFallback !== true) {
      return Response.error();
    }
    return fetch(entry.url, {
      credentials: 'omit',
      redirect: 'error',
      headers,
      signal: request.signal,
    }).catch(() => Response.error());
  }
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
 * @param {{store?: {get: Function, set: Function, delete?: Function}}} [options]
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
