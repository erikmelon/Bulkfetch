// Fetches through an open page of a site. Some servers give a file only to
// the site's own pages: they want the site's address as Referer, which an
// extension can't send. A small script in the page makes the request, with the
// page's cookies and Referer, and streams the bytes over a persistent
// multiplexed port using credit-based pipelining so a large file never sits in
// memory whole.

import { isAllowedCollectUrl, isLocalPage } from './collect-url.js';

const BRIDGE_PORT_NAME = 'tid-tab-fetch-bridge';
const WINDOW_BYTES = 1024 * 1024; // 1 MiB max in-flight credit window per stream
const CREDIT_THRESHOLD = 256 * 1024; // replenish credit once 256 KiB is consumed
const DISCONNECT_ERROR = 'The page it is downloaded through was closed or left';

/** @type {Map<string, Promise<Bridge>>} */
const bridges = new Map();
let nextRequestId = 0;
const bridgeKey = (tabId, origin) => `${tabId}\0${origin}`;

/**
 * A fetch()-like function that makes its requests from a page of the site
 * `page.url` is on: tab `page.id` while it shows that site, else any other tab
 * that does. Supports `headers` and `signal`; the file's server must allow
 * the page to read it (CORS).
 * @param {{id: number, url: string}} page the tab a file was found in, and its address then
 * @returns {(url: string, init?: {headers?: HeadersInit, signal?: AbortSignal}) => Promise<Response>}
 */
export function tabFetch(page) {
  const noRedirect = !isLocalPage(page.url);
  return async (url, { headers, signal } = {}) => {
    signal?.throwIfAborted();
    const expectedOrigin = originOf(page?.url);
    if (!expectedOrigin) throw new Error('Cannot fetch through this page: invalid or opaque origin');
    const tabId = await abortable(tabOfSite(page), signal);
    const bridge = await getBridge(tabId, expectedOrigin, signal);
    signal?.throwIfAborted();

    const id = ++nextRequestId;
    let headResolve;
    let headReject;
    const headPromise = new Promise((resolve, reject) => {
      headResolve = resolve;
      headReject = reject;
    });

    const req = {
      id,
      headResolve,
      headReject,
      headSettled: false,
      controller: null,
      queue: [],
      waitPull: null,
      ended: false,
      error: null,
      pendingCredit: 0,
      finished: false,
      onAbort: null,
      fail: null,
      grantCredit: null,
      cleanup: null,
    };

    const cleanup = () => {
      if (req.finished) return;
      req.finished = true;
      bridge.requests.delete(id);
      if (signal && req.onAbort) signal.removeEventListener('abort', req.onAbort);
    };

    const fail = (err, notifyPage = false) => {
      if (req.finished) return;
      req.error = err;
      req.queue.length = 0;
      if (notifyPage && !bridge.disconnected) {
        try { bridge.port.postMessage({ type: 'cancel', id }); } catch { /* port already closed */ }
      }
      cleanup();
      if (!req.headSettled) {
        req.headSettled = true;
        req.headReject(err);
      } else if (req.controller) {
        try { req.controller.error(err); } catch { /* stream already closed/errored */ }
        const wake = req.waitPull;
        req.waitPull = null;
        wake?.();
      }
    };

    const grantCredit = (bytes) => {
      if (req.finished || req.ended || bridge.disconnected) return;
      req.pendingCredit += bytes;
      if (req.pendingCredit >= CREDIT_THRESHOLD) {
        const grant = req.pendingCredit;
        req.pendingCredit = 0;
        try { bridge.port.postMessage({ type: 'credit', id, bytes: grant }); } catch { /* port closed */ }
      }
    };

    req.cleanup = cleanup;
    req.fail = fail;
    req.grantCredit = grantCredit;
    bridge.requests.set(id, req);

    if (signal) {
      if (signal.aborted) {
        cleanup();
        throw signal.reason;
      }
      req.onAbort = () => fail(signal.reason, true);
      signal.addEventListener('abort', req.onAbort, { once: true });
    }

    try {
      bridge.port.postMessage({
        type: 'start',
        id,
        url: String(url),
        headers: [...new Headers(headers)],
        credit: WINDOW_BYTES,
        noRedirect,
        expectedOrigin,
      });
    } catch {
      bridge.evict();
      fail(new Error(DISCONNECT_ERROR));
    }

    const head = await headPromise;
    if (noRedirect && head.url && !isAllowedCollectUrl(head.url, page.url)) {
      const blocked = new Error('Blocked URL: it leads to an address on a private network');
      fail(blocked, true);
      throw blocked;
    }
    const isNullBody = head.status === 204 || head.status === 205 || head.status === 304;
    if (isNullBody) {
      cleanup();
      return new Response(null, { status: head.status, statusText: head.statusText, headers: head.headers });
    }

    const body = new ReadableStream({
      start(c) {
        req.controller = c;
        if (req.error) {
          c.error(req.error);
          cleanup();
        } else if (req.ended && req.queue.length === 0) {
          c.close();
          cleanup();
        }
      },
      pull(c) {
        if (req.queue.length > 0) {
          const chunk = req.queue.shift();
          c.enqueue(chunk);
          grantCredit(chunk.byteLength);
          if (req.queue.length === 0 && req.ended) {
            c.close();
            cleanup();
          }
          return;
        }
        if (req.ended) {
          c.close();
          cleanup();
          return;
        }
        if (req.error) {
          c.error(req.error);
          cleanup();
          return;
        }
        return new Promise((resolve) => { req.waitPull = resolve; });
      },
      cancel() {
        if (!req.finished && !req.ended && !bridge.disconnected) {
          try { bridge.port.postMessage({ type: 'cancel', id }); } catch { /* port closed */ }
        }
        req.queue.length = 0;
        const wake = req.waitPull;
        req.waitPull = null;
        wake?.();
        cleanup();
      },
    }, { highWaterMark: 0 });

    return new Response(body, { status: head.status, statusText: head.statusText, headers: head.headers });
  };
}

/**
 * Returns the cached persistent bridge for `tabId`, creating and injecting it
 * once if needed. Concurrent callers share the same setup promise.
 */
async function getBridge(tabId, expectedOrigin, signal) {
  const key = bridgeKey(tabId, expectedOrigin);
  let pending = bridges.get(key);
  if (!pending) {
    pending = openBridge(tabId, expectedOrigin);
    bridges.set(key, pending);
    pending.catch(() => {
      if (bridges.get(key) === pending) bridges.delete(key);
    });
  }
  const bridge = await abortable(pending, signal);
  if (bridge.disconnected || bridge.origin !== expectedOrigin) {
    if (bridges.get(key) === pending) bridges.delete(key);
    return getBridge(tabId, expectedOrigin, signal);
  }
  return bridge;
}

async function openBridge(tabId, expectedOrigin) {
  const key = bridgeKey(tabId, expectedOrigin);
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: serveInPage,
    args: [BRIDGE_PORT_NAME, expectedOrigin],
    injectImmediately: true,
  });
  const injection = results?.[0];
  if (injection?.error) {
    throw new Error(String(injection.error.message || injection.error));
  }
  const port = chrome.tabs.connect(tabId, { name: BRIDGE_PORT_NAME, frameId: 0 });
  const requests = new Map();
  const bridge = {
    tabId,
    origin: expectedOrigin,
    port,
    requests,
    disconnected: false,
    evict() {
      bridge.disconnected = true;
      const cur = bridges.get(key);
      if (cur) cur.then((b) => { if (b === bridge && bridges.get(key) === cur) bridges.delete(key); }, () => {});
    },
  };

  port.onMessage.addListener((msg) => {
    const req = requests.get(msg.id);
    if (!req || req.finished) return;
    if (msg.type === 'head') {
      if (!req.headSettled) {
        req.headSettled = true;
        req.headResolve(msg);
      }
      return;
    }
    if (msg.type === 'data') {
      const chunk = fromBase64(msg.data);
      if (req.waitPull && req.controller) {
        const wake = req.waitPull;
        req.waitPull = null;
        req.controller.enqueue(chunk);
        req.grantCredit(chunk.byteLength);
        wake();
      } else {
        req.queue.push(chunk);
      }
      return;
    }
    if (msg.type === 'end') {
      req.ended = true;
      if (req.waitPull && req.controller) {
        const wake = req.waitPull;
        req.waitPull = null;
        req.controller.close();
        req.cleanup();
        wake();
      } else if (req.controller && req.queue.length === 0) {
        req.controller.close();
        req.cleanup();
      }
      return;
    }
    if (msg.type === 'error') {
      req.fail(new Error(msg.message));
    }
  });

  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    bridge.evict();
    const err = new Error(DISCONNECT_ERROR);
    for (const req of [...requests.values()]) req.fail(err);
    requests.clear();
  });

  return bridge;
}

const originOf = (url) => {
  try {
    const origin = new URL(url).origin;
    return origin && origin !== 'null' ? origin : '';
  } catch {
    return '';
  }
};
const isUsableTab = (tab, origin) => Boolean(
  origin
  && tab
  && originOf(tab.url) === origin
  && (!tab.pendingUrl || originOf(tab.pendingUrl) === origin)
  && !tab.discarded
  && !tab.frozen
);

async function tabOfSite({ id, url }) {
  const origin = originOf(url);
  if (!origin) throw new Error('Cannot fetch through this page: invalid or opaque origin');
  // Check the preferred tab directly before falling back to an origin-scoped query.
  if (typeof id === 'number' && typeof chrome.tabs.get === 'function') {
    try {
      const preferred = await chrome.tabs.get(id);
      if (isUsableTab(preferred, origin)) return preferred.id;
    } catch {
      // Tab closed or unavailable; fall through to origin-scoped query.
    }
  }
  let tabs;
  let queryFilter = {};
  try {
    const parsed = new URL(url);
    // Chrome match patterns forbid port numbers, so scope by protocol + hostname and filter exact origin below.
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      queryFilter = { url: `${parsed.protocol}//${parsed.hostname}/*` };
    }
  } catch { /* fall back to empty filter */ }
  try {
    tabs = await chrome.tabs.query(queryFilter);
  } catch {
    tabs = await chrome.tabs.query({});
  }
  // Discarded and frozen tabs (which Chrome does to old background tabs) can't answer.
  const usable = tabs.filter((t) => isUsableTab(t, origin));
  const tab = usable.find((t) => t.id === id) ?? usable[0];
  if (!tab) throw new Error(`Open or switch to a page on ${new URL(url).host} and try again: this file is only given to the site’s own pages`);
  return tab.id;
}

/** `promise`, or a rejection as soon as `signal` aborts (a script put into a frozen tab may never return). */
function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

// Fast base64 codec: native Uint8Array.{toBase64,fromBase64} when available,
// with a lookup-table fallback for Chrome 116+ (and Node 22).
const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_ENC = new TextEncoder().encode(B64_ALPHA);
const B64_DEC = new Uint8Array(256);
for (let i = 0; i < 64; i++) B64_DEC[B64_ALPHA.charCodeAt(i)] = i;
const B64_PAIR = new Uint16Array(4096);
for (let i = 0; i < 64; i++) {
  for (let j = 0; j < 64; j++) {
    B64_PAIR[(i << 6) | j] = B64_ALPHA.charCodeAt(i) | (B64_ALPHA.charCodeAt(j) << 8);
  }
}
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const UTF8_DECODER = new TextDecoder('utf-8');
const UTF8_ENCODER = new TextEncoder();
const ENC_SCRATCH_BUF = new ArrayBuffer(Math.ceil((256 * 1024) / 3) * 4);
const ENC_SCRATCH_U8 = new Uint8Array(ENC_SCRATCH_BUF);
const ENC_SCRATCH_U32 = new Uint32Array(ENC_SCRATCH_BUF);
const DEC_SCRATCH = new Uint8Array(Math.ceil((256 * 1024) / 3) * 4);

export function toBase64(bytes) {
  if (typeof Uint8Array.prototype.toBase64 === 'function') return bytes.toBase64();
  const len = bytes.length;
  if (!len) return '';
  const outLen = ((len + 2) / 3 | 0) * 4;
  const useScratch = outLen <= ENC_SCRATCH_U8.length;
  const u8 = useScratch ? ENC_SCRATCH_U8 : new Uint8Array(outLen);
  let i = 0;
  let o = 0;
  const end = len - 2;
  if (LITTLE_ENDIAN) {
    const u32 = useScratch ? ENC_SCRATCH_U32 : new Uint32Array(u8.buffer);
    let o32 = 0;
    while (i < end) {
      const b0 = bytes[i++];
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      u32[o32++] = B64_PAIR[(b0 << 4) | (b1 >>> 4)] | (B64_PAIR[((b1 & 15) << 8) | b2] << 16);
    }
    o = o32 << 2;
  } else {
    while (i < end) {
      const n = (bytes[i++] << 16) | (bytes[i++] << 8) | bytes[i++];
      u8[o++] = B64_ENC[n >>> 18];
      u8[o++] = B64_ENC[(n >>> 12) & 63];
      u8[o++] = B64_ENC[(n >>> 6) & 63];
      u8[o++] = B64_ENC[n & 63];
    }
  }
  if (i < len) {
    const b0 = bytes[i++];
    u8[o++] = B64_ENC[b0 >>> 2];
    if (i < len) {
      const b1 = bytes[i];
      u8[o++] = B64_ENC[((b0 & 3) << 4) | (b1 >>> 4)];
      u8[o++] = B64_ENC[(b1 & 15) << 2];
      u8[o++] = 61;
    } else {
      u8[o++] = B64_ENC[(b0 & 3) << 4];
      u8[o++] = 61;
      u8[o++] = 61;
    }
  }
  return UTF8_DECODER.decode(outLen === u8.length ? u8 : u8.subarray(0, outLen));
}

export function fromBase64(text) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
  const len = text.length;
  if (!len) return new Uint8Array(0);
  const src = len <= DEC_SCRATCH.length ? DEC_SCRATCH : new Uint8Array(len);
  UTF8_ENCODER.encodeInto(text, src);
  let pad = 0;
  if (src[len - 1] === 61) pad++;
  if (len > 1 && src[len - 2] === 61) pad++;
  const out = new Uint8Array(((len >>> 2) * 3) - pad);
  let i = 0;
  let o = 0;
  const mainEnd = pad ? len - 4 : len;
  while (i < mainEnd) {
    const n = (B64_DEC[src[i++]] << 18)
      | (B64_DEC[src[i++]] << 12)
      | (B64_DEC[src[i++]] << 6)
      | B64_DEC[src[i++]];
    out[o++] = n >>> 16;
    out[o++] = (n >>> 8) & 255;
    out[o++] = n & 255;
  }
  if (pad) {
    const a = B64_DEC[src[i++]];
    const b = B64_DEC[src[i++]];
    out[o++] = (a << 2) | (b >>> 4);
    if (pad === 1) {
      const c = B64_DEC[src[i++]];
      out[o++] = ((b & 15) << 4) | (c >>> 2);
    }
  }
  return out;
}

/**
 * Runs inside the page, installed once per tab lifecycle. Must be completely
 * self-contained: it is serialized and injected by chrome.scripting.executeScript.
 * Multiplexes concurrent requests over a persistent port with credit-based
 * flow control and chunk coalescing.
 */
function serveInPage(portName, expectedOrigin) {
  if (!expectedOrigin || expectedOrigin === 'null' || location.origin !== expectedOrigin) {
    throw new Error('Origin mismatch: the tab navigated away from the originating site');
  }
  const SENTINEL = '__tidTabFetchBridge';
  if (globalThis[SENTINEL]) return;
  globalThis[SENTINEL] = true;

  const DEFAULT_CREDIT = 1024 * 1024;
  const COALESCE_MIN = 128 * 1024;
  const CHUNK_MAX = 256 * 1024;

  const hasNativeBase64 = typeof Uint8Array.prototype.toBase64 === 'function';
  let toBase64;
  if (hasNativeBase64) {
    toBase64 = (bytes) => bytes.toBase64();
  } else {
    const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const b64Enc = new TextEncoder().encode(alpha);
    const b64Pair = new Uint16Array(4096);
    for (let i = 0; i < 64; i++) {
      for (let j = 0; j < 64; j++) {
        b64Pair[(i << 6) | j] = alpha.charCodeAt(i) | (alpha.charCodeAt(j) << 8);
      }
    }
    const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
    const utf8Decoder = new TextDecoder('utf-8');
    const scratchBuf = new ArrayBuffer(Math.ceil(CHUNK_MAX / 3) * 4);
    const scratchU8 = new Uint8Array(scratchBuf);
    const scratchU32 = new Uint32Array(scratchBuf);
    toBase64 = (bytes) => {
      const len = bytes.length;
      if (!len) return '';
      const outLen = ((len + 2) / 3 | 0) * 4;
      const useScratch = outLen <= scratchU8.length;
      const u8 = useScratch ? scratchU8 : new Uint8Array(outLen);
      let i = 0;
      let o = 0;
      const end = len - 2;
      if (littleEndian) {
        const u32 = useScratch ? scratchU32 : new Uint32Array(u8.buffer);
        let o32 = 0;
        while (i < end) {
          const b0 = bytes[i++];
          const b1 = bytes[i++];
          const b2 = bytes[i++];
          u32[o32++] = b64Pair[(b0 << 4) | (b1 >>> 4)] | (b64Pair[((b1 & 15) << 8) | b2] << 16);
        }
        o = o32 << 2;
      } else {
        while (i < end) {
          const n = (bytes[i++] << 16) | (bytes[i++] << 8) | bytes[i++];
          u8[o++] = b64Enc[n >>> 18];
          u8[o++] = b64Enc[(n >>> 12) & 63];
          u8[o++] = b64Enc[(n >>> 6) & 63];
          u8[o++] = b64Enc[n & 63];
        }
      }
      if (i < len) {
        const b0 = bytes[i++];
        u8[o++] = b64Enc[b0 >>> 2];
        if (i < len) {
          const b1 = bytes[i];
          u8[o++] = b64Enc[((b0 & 3) << 4) | (b1 >>> 4)];
          u8[o++] = b64Enc[(b1 & 15) << 2];
          u8[o++] = 61;
        } else {
          u8[o++] = b64Enc[(b0 & 3) << 4];
          u8[o++] = 61;
          u8[o++] = 61;
        }
      }
      return utf8Decoder.decode(outLen === u8.length ? u8 : u8.subarray(0, outLen));
    };
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== portName) return;
    if (location.origin !== expectedOrigin) {
      try { port.disconnect(); } catch { /* port already closed */ }
      return;
    }
    const active = new Map();
    let portClosed = false;

    const safePost = (msg) => {
      if (portClosed) return false;
      try {
        port.postMessage(msg);
        return true;
      } catch {
        portClosed = true;
        return false;
      }
    };

    const abortEntry = (entry) => {
      entry.closed = true;
      entry.aborter.abort();
      const wake = entry.wake;
      entry.wake = null;
      wake?.();
    };

    port.onDisconnect.addListener(() => {
      portClosed = true;
      for (const entry of active.values()) abortEntry(entry);
      active.clear();
    });

    const waitForCredit = async (entry) => {
      while (entry.credit <= 0 && !entry.closed && !entry.aborter.signal.aborted && !portClosed) {
        await new Promise((resolve) => { entry.wake = resolve; });
        entry.wake = null;
      }
    };

    const sendBytes = async (id, entry, bytes) => {
      for (let off = 0; off < bytes.byteLength; off += CHUNK_MAX) {
        await waitForCredit(entry);
        if (entry.closed || entry.aborter.signal.aborted || portClosed) return false;
        const slice = off === 0 && bytes.byteLength <= CHUNK_MAX
          ? bytes
          : bytes.subarray(off, Math.min(off + CHUNK_MAX, bytes.byteLength));
        entry.credit -= slice.byteLength;
        if (!safePost({ type: 'data', id, data: toBase64(slice) })) return false;
      }
      return true;
    };

    const runRequest = async (msg) => {
      const { id, url, headers } = msg;
      const entry = {
        aborter: new AbortController(),
        credit: typeof msg.credit === 'number' && msg.credit > 0 ? msg.credit : DEFAULT_CREDIT,
        wake: null,
        closed: false,
      };
      active.set(id, entry);
      let reader = null;
      try {
        const requiredOrigin = msg.expectedOrigin || expectedOrigin;
        if (!requiredOrigin || requiredOrigin === 'null' || location.origin !== requiredOrigin) {
          throw new Error('Origin mismatch: the tab navigated away from the originating site');
        }
        const fetchInit = { credentials: 'include', headers, signal: entry.aborter.signal };
        if (msg.noRedirect) fetchInit.redirect = 'manual';
        const res = await fetch(url, fetchInit);
        if (entry.closed || portClosed) return;
        if (res.type === 'opaqueredirect') {
          res.body?.cancel().catch(() => {});
          if (!entry.closed && !entry.aborter.signal.aborted && !portClosed) {
            safePost({ type: 'error', id, message: 'the link redirected' });
          }
          return;
        }
        if (!safePost({ type: 'head', id, status: res.status, statusText: res.statusText, headers: [...res.headers], url: res.url || '' })) return;
        reader = res.body?.getReader();
        if (reader) {
          let buf = null;
          let buffered = 0;
          let firstSent = false;
          readLoop: while (!entry.closed && !entry.aborter.signal.aborted && !portClosed) {
            if (buffered === 0 && entry.credit <= 0) {
              await waitForCredit(entry);
              if (entry.closed || entry.aborter.signal.aborted || portClosed) break;
            }
            const { done, value } = await reader.read();
            if (entry.closed || entry.aborter.signal.aborted || portClosed) break;
            if (done) {
              if (buffered > 0) await sendBytes(id, entry, buf.subarray(0, buffered));
              break;
            }
            if (!value || !value.byteLength) continue;
            if (!firstSent) {
              firstSent = true;
              if (!(await sendBytes(id, entry, value))) break;
              continue;
            }
            if (buffered === 0 && value.byteLength >= COALESCE_MIN) {
              if (!(await sendBytes(id, entry, value))) break;
              continue;
            }
            if (!buf) buf = new Uint8Array(CHUNK_MAX);
            let offset = 0;
            while (offset < value.byteLength) {
              const take = Math.min(CHUNK_MAX - buffered, value.byteLength - offset);
              buf.set(value.subarray(offset, offset + take), buffered);
              buffered += take;
              offset += take;
              if (buffered >= CHUNK_MAX) {
                if (!(await sendBytes(id, entry, buf.subarray(0, buffered)))) break readLoop;
                buffered = 0;
              }
            }
          }
        }
        if (!entry.closed && !entry.aborter.signal.aborted && !portClosed) {
          safePost({ type: 'end', id });
        }
      } catch (err) {
        if (!entry.closed && !entry.aborter.signal.aborted && !portClosed) {
          safePost({ type: 'error', id, message: err?.message || String(err) });
        }
      } finally {
        entry.closed = true;
        active.delete(id);
        if (reader) reader.cancel().catch(() => {});
      }
    };

    port.onMessage.addListener((msg) => {
      if (msg.type === 'start') {
        runRequest(msg);
      } else if (msg.type === 'credit') {
        const entry = active.get(msg.id);
        if (entry && !entry.closed) {
          entry.credit += msg.bytes;
          const wake = entry.wake;
          entry.wake = null;
          wake?.();
        }
      } else if (msg.type === 'cancel') {
        const entry = active.get(msg.id);
        if (entry) {
          active.delete(msg.id);
          abortEntry(entry);
        }
      }
    });
  });
}
