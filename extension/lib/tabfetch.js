// Fetches through an open page of a site. Some servers give a file only to
// the site's own pages: they want the site's address as Referer, which an
// extension can't send. A small script in the page makes the request, with the
// page's cookies and Referer, and hands the bytes over piece by piece, each
// one when the panel asks for it, so a large file never sits in memory whole.

/**
 * A fetch()-like function that makes its requests from a page of the site
 * `page.url` is on: tab `page.id` while it shows that site, else any other tab
 * that does. Supports `headers` and `signal`; the file's server must allow
 * the page to read it (CORS).
 * @param {{id: number, url: string}} page the tab a file was found in, and its address then
 * @returns {(url: string, init?: {headers?: HeadersInit, signal?: AbortSignal}) => Promise<Response>}
 */
export function tabFetch(page) {
  return async (url, { headers, signal } = {}) => {
    signal?.throwIfAborted();
    const tabId = await tabOfSite(page);
    const name = `tid-tab-fetch-${crypto.randomUUID()}`;
    await abortable(chrome.scripting.executeScript({ target: { tabId }, func: serveInPage, args: [name], injectImmediately: true }), signal);
    const port = chrome.tabs.connect(tabId, { name, frameId: 0 });

    let waiting = null; // the one question the page hasn't answered yet
    let failure = null;
    const fail = (err) => {
      failure ??= err;
      waiting?.reject(failure);
      waiting = null;
      port.disconnect();
    };
    const ask = (msg) => new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      waiting = { resolve, reject };
      port.postMessage(msg);
    });
    port.onMessage.addListener((msg) => {
      if (msg.type === 'error') return fail(new Error(msg.message));
      waiting?.resolve(msg);
      waiting = null;
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      fail(new Error('The page it is downloaded through was closed or left'));
    });
    signal?.addEventListener('abort', () => fail(signal.reason), { once: true });

    const head = await ask({ type: 'start', url: String(url), headers: [...new Headers(headers)] });
    const body = new ReadableStream({
      async pull(c) {
        const { data } = await ask({ type: 'next' });
        if (data !== undefined) return c.enqueue(fromBase64(data));
        c.close();
        port.disconnect();
      },
      cancel: () => port.disconnect(),
    }, { highWaterMark: 0 });
    return new Response(body, { status: head.status, statusText: head.statusText, headers: head.headers });
  };
}

const originOf = (url) => { try { return new URL(url).origin; } catch { return ''; } };

async function tabOfSite({ id, url }) {
  const origin = originOf(url);
  // Discarded and frozen tabs (which Chrome does to old background tabs) can't answer.
  const tabs = (await chrome.tabs.query({})).filter((t) => originOf(t.url) === origin && !t.discarded && !t.frozen);
  const tab = tabs.find((t) => t.id === id) ?? tabs[0];
  if (!tab) throw new Error(`Open or switch to a page on ${new URL(url).host} and try again: this file is only given to the site’s own pages`);
  return tab.id;
}

/** `promise`, or a rejection as soon as `signal` aborts (a script put into a frozen tab may never return). */
function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    promise.then(resolve, reject);
  });
}

function fromBase64(text) {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/**
 * Runs inside the page, for one request. Must be self-contained: it is
 * serialized and injected. Messages carry JSON only, so bytes go as base64.
 */
function serveInPage(name) {
  const onConnect = (port) => {
    if (port.name !== name) return;
    chrome.runtime.onConnect.removeListener(onConnect);
    const aborter = new AbortController();
    port.onDisconnect.addListener(() => aborter.abort());
    let reader;
    const toBase64 = (bytes) => {
      let raw = '';
      for (let i = 0; i < bytes.length; i += 32768) raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(raw);
    };
    const answer = async (msg) => {
      if (msg.type === 'start') {
        const res = await fetch(msg.url, { credentials: 'include', headers: msg.headers, signal: aborter.signal });
        reader = res.body?.getReader();
        return { type: 'head', status: res.status, statusText: res.statusText, headers: [...res.headers] };
      }
      const { done, value } = reader ? await reader.read() : { done: true };
      return done ? { type: 'end' } : { type: 'data', data: toBase64(value) };
    };
    port.onMessage.addListener(async (msg) => {
      let reply;
      try { reply = await answer(msg); } catch (err) { reply = { type: 'error', message: err?.message || String(err) }; }
      if (!aborter.signal.aborted) port.postMessage(reply);
    });
  };
  chrome.runtime.onConnect.addListener(onConnect);
}
