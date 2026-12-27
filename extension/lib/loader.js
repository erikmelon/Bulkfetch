// Loads the image (or video) behind a tab. The tab's URL is used exactly as it is:
// signed CDN links (Instagram's oh/oe parameters) break if anything changes.
//
// 1. Plain fetch from the extension (host permission, no cookies).
// 2. If that does not give image bytes, run a small script inside the tab:
//    it reports the tab's own content type and, for an image, fetches the
//    bytes there, where the page's cookies and HTTP cache apply.
//
// A video is not downloaded here: its first bytes identify it, the download
// is cancelled, and the panel streams the file into the folder when saving.

import { extensionFor, isImageMime, isVideoMime, normalizeMime, resolveType } from './imagetype.js';
import { peekBytes, bodySize } from './stream.js';
import { isUsableTab, originOf, tabFetch } from './tabfetch.js';
import { isAllowedCollectUrl, isLocalPage } from './collect-url.js';
import { previewAddress, revokePreview } from './preview.js';

const FETCH_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = FETCH_TIMEOUT_MS; // the in-tab fetch may be just as slow
const VIDEO_STRATEGY_CACHE_MAX = 64;
/** @type {readonly ('withoutCookies'|'withCookies'|'tab')[]} */
const VIDEO_STRATEGIES = ['withoutCookies', 'withCookies', 'tab'];
/** @type {Map<string, 'withoutCookies'|'withCookies'|'tab'>} */
const videoStrategyCache = new Map();

function videoStrategyKey(url, pageUrl) {
  const mediaOrigin = originOf(url);
  const pageOrigin = originOf(pageUrl);
  if (!mediaOrigin || !pageOrigin) return '';
  if (!/^https?:\/\//i.test(mediaOrigin) || !/^https?:\/\//i.test(pageOrigin)) return '';
  return `${mediaOrigin}\0${pageOrigin}`;
}

function getCachedVideoStrategy(key) {
  if (!key) return undefined;
  const strategy = videoStrategyCache.get(key);
  if (strategy !== undefined) {
    videoStrategyCache.delete(key);
    videoStrategyCache.set(key, strategy);
  }
  return strategy;
}

function setCachedVideoStrategy(key, strategy) {
  if (!key) return;
  videoStrategyCache.delete(key);
  videoStrategyCache.set(key, strategy);
  if (videoStrategyCache.size > VIDEO_STRATEGY_CACHE_MAX) {
    const oldest = videoStrategyCache.keys().next().value;
    videoStrategyCache.delete(oldest);
  }
}

function deleteCachedVideoStrategy(key) {
  if (key) videoStrategyCache.delete(key);
}

/** @typedef {(url: string, init?: RequestInit) => Promise<Response>} Fetch how a file is fetched */
/** @type {Fetch} */
const withoutCookies = (url, init) => fetch(url, { ...init, credentials: 'omit' });
/** @type {Fetch} */
const withCookies = (url, init) => fetch(url, { ...init, credentials: 'include' });

/**
 * @typedef {{status: 'ready', kind: 'image', blob: Blob, mime: string, ext: string, source: 'direct'|'tab'}
 *         | {status: 'ready', kind: 'video', mime: string, ext: string, size: number, remoteUrl: string,
 *            finalUrl?: string, playUrl?: string, fetchFile: Fetch, source: 'direct'|'tab'}
 *         | {status: 'not-image', mime: string, reason: string}
 *         | {status: 'error', reason: string}} LoadResult
 */

/** @returns {Promise<LoadResult>} */
export async function loadTabImage(tab) {
  const url = tab.url || tab.pendingUrl || '';
  if (!url) return { status: 'error', reason: 'The tab has no address yet.' };

  const scheme = url.slice(0, url.indexOf(':') + 1).toLowerCase();
  if (!['http:', 'https:', 'data:', 'blob:', 'file:'].includes(scheme)) {
    return { status: 'not-image', mime: '', reason: 'Browser page, not an image' };
  }

  const isHttp = scheme === 'http:' || scheme === 'https:';
  const expectedOrigin = originOf(url);
  const guardOpts = { publicFailedReason: TAB_PUBLIC_FETCH_FAILED_REASON };
  const direct = await fetchDirect(url, isHttp ? notPrivate(withoutCookies, { url }, guardOpts) : withoutCookies);
  if (direct.status === 'ready') return isHttp ? playable(direct, false, { allowPrivate: isLocalPage(url) }) : direct;
  if (direct.blocked || direct.redirected) return { status: 'error', reason: direct.reason };

  const probe = isHttp && !expectedOrigin
    ? null
    : await runInTab(tab.id, { expectedOrigin, expectedUrl: url, noRedirect: Boolean(direct.publicRejected) });
  if (probe) {
    if (probe.redirected) return { status: 'error', reason: TAB_REDIRECT_BLOCKED_REASON };
    if (probe.error) return { status: 'error', reason: describeFailure(url, direct, probe) };
    if (isVideoMime(probe.contentType)) {
      if (direct.publicRejected) {
        const throughTab = await fetchDirect(url, tabFetch({ id: tab.id, url }, { redirect: 'manual' }));
        if (throughTab.status === 'ready') return { ...throughTab, source: 'tab' };
        if (throughTab.redirected) return { status: 'error', reason: TAB_REDIRECT_BLOCKED_REASON };
        return { status: 'error', reason: describeFailure(url, direct, probe) };
      }
      // A video tab whose file needs the site's cookies.
      const second = await fetchDirect(url, isHttp ? notPrivate(withCookies, { url }, guardOpts) : withCookies);
      if (second.status === 'ready') return isHttp ? playable(second, true, { allowPrivate: isLocalPage(url) }) : second;
      if (second.blocked || second.redirected) return { status: 'error', reason: second.reason };
      return { status: 'error', reason: describeFailure(url, second, probe) };
    }
    if (isImageMime(probe.contentType)) {
      if (probe.dataUrl) {
        const decoded = await decodeTabDataUrl(probe.dataUrl, probe.mime || probe.contentType);
        if (decoded.status === 'ready') return decoded;
      }
      return { status: 'error', reason: describeFailure(url, direct, probe) };
    }
    // The tab shows something other than an image. An HTTP error status
    // means a broken or expired image link rather than a normal page.
    if (direct.httpStatus >= 400) return { status: 'error', reason: describeFailure(url, direct, probe) };
    return notImage(normalizeMime(probe.contentType) || direct.mime);
  }

  if (direct.status === 'not-image') return notImage(direct.mime);
  return { status: 'error', reason: describeFailure(url, direct, null) };
}

/**
 * Loads an image URL collected from a page (collect mode). The URL is used
 * exactly as the page gave it.
 * 1. Plain fetch from the extension, without cookies.
 * 2. The same with the browser's cookies for that site, which is often
 *    another one than the page's: sites keep their files on a CDN.
 * 3. A fetch from inside the page it was collected from, with the page's
 *    cookies and referrer. Files of another site only load this way if their
 *    server allows it (CORS). An image is read whole; a video is saved
 *    through the page too, piece by piece (tabfetch.js).
 * @param {{id: number, url: string}} page the tab it was collected in, and that page's address
 * @param {'image'|'video'} kind what the page showed at the URL
 * @param {{allowLocalProxyFallback?: boolean}} [options]
 * @returns {Promise<LoadResult>}
 */
export async function loadImageUrl(url, page, kind, { allowLocalProxyFallback = false } = {}) {
  if (!isAllowedCollectUrl(url, page.url)) {
    return { status: 'error', reason: 'Blocked URL: only allowed HTTP(S) media addresses can be collected.' };
  }
  const guardOpts = { allowLocalProxyFallback: allowLocalProxyFallback === true };
  const allowPrivate = isLocalPage(page.url);
  const previewOpts = { allowPrivate, allowLocalProxyFallback: guardOpts.allowLocalProxyFallback };
  if (kind === 'video') {
    const cacheKey = videoStrategyKey(url, page?.url);
    const cached = getCachedVideoStrategy(cacheKey);
    const order = cached
      ? [cached, ...VIDEO_STRATEGIES.filter((s) => s !== cached)]
      : VIDEO_STRATEGIES;
    const attempts = {};
    for (const strategy of order) {
      if (strategy === 'withoutCookies') {
        if (attempts.withCookies?.publicRejected) continue;
        const res = await fetchDirect(url, notPrivate(withoutCookies, page, guardOpts));
        attempts.withoutCookies = res;
        if (res.status === 'ready') {
          setCachedVideoStrategy(cacheKey, 'withoutCookies');
          return playable(res, false, previewOpts);
        }
        if (res.blocked) {
          deleteCachedVideoStrategy(cacheKey);
          return playable(res, false, previewOpts);
        }
        if (res.redirected) {
          deleteCachedVideoStrategy(cacheKey);
          return { status: 'error', reason: res.reason };
        }
      } else if (strategy === 'withCookies') {
        if (attempts.withoutCookies?.publicRejected) {
          attempts.withCookies = attempts.withoutCookies;
          continue;
        }
        const res = await fetchDirect(url, notPrivate(withCookies, page, guardOpts));
        attempts.withCookies = res;
        if (res.status === 'ready') {
          setCachedVideoStrategy(cacheKey, 'withCookies');
          return playable(res, true, previewOpts);
        }
        if (res.blocked) {
          deleteCachedVideoStrategy(cacheKey);
          return playable(res, true, previewOpts);
        }
        if (res.redirected) {
          deleteCachedVideoStrategy(cacheKey);
          return { status: 'error', reason: res.reason };
        }
      } else {
        const noRedirect = Boolean(attempts.withoutCookies?.publicRejected || attempts.withCookies?.publicRejected);
        const res = await fetchDirect(url, tabFetch(page, noRedirect ? { redirect: 'manual' } : undefined));
        attempts.tab = res;
        if (res.status === 'ready') {
          if (noRedirect) deleteCachedVideoStrategy(cacheKey);
          else setCachedVideoStrategy(cacheKey, 'tab');
          return { ...res, source: 'tab' };
        }
        if (res.redirected) {
          deleteCachedVideoStrategy(cacheKey);
          return { status: 'error', reason: REDIRECT_BLOCKED_REASON };
        }
      }
    }
    deleteCachedVideoStrategy(cacheKey);
    const second = attempts.withCookies ?? attempts.withoutCookies;
    const throughPage = attempts.tab;
    const noRedirect = Boolean(attempts.withoutCookies?.publicRejected || attempts.withCookies?.publicRejected);
    // The page played it, so anything else is an error worth a Retry, not "not an image".
    if (second.status === 'not-image') return { status: 'error', reason: notVideoFile(second.mime) };
    // Refused by the server both ways: the link may have expired. Otherwise the page's own trouble is what to act on.
    if (throughPage.httpStatus) return { status: 'error', reason: describeFailure(url, second, null) };
    if (noRedirect) return { status: 'error', reason: second.reason };
    return { status: 'error', reason: `${second.reason}. Downloading it through the page failed too: ${throughPage.reason}` };
  }
  const direct = await fetchDirect(url, notPrivate(withoutCookies, page, guardOpts));
  if (direct.status === 'ready' || direct.blocked) return playable(direct, false, previewOpts);
  const second = direct.publicRejected
    ? direct
    : await fetchDirect(url, notPrivate(withCookies, page, guardOpts));
  if (second.status === 'ready' || second.blocked) return playable(second, true, previewOpts);
  // The page would follow the redirect that was refused here.
  if (second.redirected) return { status: 'error', reason: second.reason };
  const noRedirect = Boolean(direct.publicRejected || second.publicRejected);
  const inTab = await runInTab(page.id, { url, expectedOrigin: originOf(page?.url), noRedirect });
  if (inTab?.redirected) return { status: 'error', reason: REDIRECT_BLOCKED_REASON };
  if (inTab?.dataUrl) return decodeTabDataUrl(inTab.dataUrl, inTab.mime);
  if (direct.status === 'not-image') return notImage(direct.mime);
  return { status: 'error', reason: describeFailure(url, noRedirect ? second : direct, inTab) };
}

/**
 * Loads a streamed video collected from page data: the best video file and,
 * when the player plays sound separately, the audio file. Both are checked
 * like a video (first bytes, then cancelled); saving joins them into one MP4.
 * @param {{id: number, url: string}} page the tab it was collected in, and that page's address
 * @param {{allowLocalProxyFallback?: boolean}} [options]
 * @returns {Promise<LoadResult & {audioUrl?: string, fetchAudio?: Fetch}>}
 */
export async function loadVideoParts(video, audio, page, options = {}) {
  if (!isAllowedCollectUrl(video, page.url)) {
    return { status: 'error', reason: 'Blocked URL: only allowed HTTP(S) media addresses can be collected.' };
  }
  if (audio != null && audio !== '' && !isAllowedCollectUrl(audio, page.url)) {
    return { status: 'error', reason: 'The audio file: Blocked URL: only allowed HTTP(S) media addresses can be collected.' };
  }
  if (!audio) return loadImageUrl(video, page, 'video', options);
  const [picture, sound] = await Promise.all([
    loadImageUrl(video, page, 'video', options),
    loadImageUrl(audio, page, 'video', options),
  ]);
  if (sound.playUrl) void revokePreview(sound.playUrl);
  if (picture.status !== 'ready') {
    if (picture.playUrl) void revokePreview(picture.playUrl);
    return picture;
  }
  if (sound.status !== 'ready') {
    if (picture.playUrl) void revokePreview(picture.playUrl);
    return { status: 'error', reason: `The audio file: ${sound.reason}` };
  }
  return {
    ...picture, mime: 'video/mp4', ext: 'mp4', size: picture.size + sound.size,
    audioUrl: audio, fetchAudio: sound.fetchFile,
  };
}

/** Lets the panel play a video without following redirects, bound to its locality policy. */
async function playable(result, cookies, { allowPrivate = false, allowLocalProxyFallback = false } = {}) {
  if (result.kind !== 'video') return result;
  const playUrl = await previewAddress(result.finalUrl, cookies, { allowPrivate, allowLocalProxyFallback });
  return { ...result, playUrl };
}

function ready(blob, mime, source) {
  // Re-type the blob so it carries the real type, not the header's.
  const typed = blob.type === mime ? blob : new Blob([blob], { type: mime });
  return { status: 'ready', kind: 'image', blob: typed, mime, ext: extensionFor(mime), source };
}

/** Why a video's link gave no video file: a streaming playlist, or something else (often a web page). */
function notVideoFile(mime) {
  if (/mpegurl|dash\+xml/i.test(mime)) return `Streamed video (${mime}): it is played from many small files and can’t be saved yet`;
  return `Not a video file${mime ? ` (${mime})` : ''}: the site may only give it to its own player`;
}

function notImage(mime) {
  return { status: 'not-image', mime: mime || '', reason: mime ? `Not an image (${mime})` : 'Not an image' };
}

class BlockedError extends Error {}
class RedirectError extends Error {}
class PublicFetchError extends Error {}

const REDIRECT_BLOCKED_REASON = 'The link leads to another address, and Chrome couldn’t confirm that it is a public one. If you trust the link, open it in a tab of its own and save it from there';
const PUBLIC_FETCH_FAILED_REASON = 'Network error, or behind a local proxy: enable Local proxy fallback in Settings';
const TAB_PUBLIC_FETCH_FAILED_REASON = 'Network error, or Chrome couldn’t confirm that the address is public';
const TAB_REDIRECT_BLOCKED_REASON = 'The tab’s address redirected, and Chrome couldn’t confirm that the target is public';

/**
 * `fetchFile`, but a redirect or DNS resolution from a public page to a private
 * address fails.
 * fetch() doesn't tell where a redirect leads before following it, so:
 * 1. Chrome is asked to connect to public addresses only, on every redirect.
 * 2. If that fails, fail closed by default (throwing `PublicFetchError` so the
 *    caller skips `withCookies` and only retries through the page with
 *    `redirect: 'manual'`). When the user has explicitly enabled
 *    `allowLocalProxyFallback` (for browsing behind a local or private-network
 *    proxy where every connection counts as private), retry once without cookies
 *    and without following redirects (`credentials: 'omit'`, `redirect: 'manual'`).
 * Chrome versions that don't enforce the first step follow the redirect. Then
 * the address it led to is checked, and its answer is never read or saved.
 */
function notPrivate(fetchFile, page, { allowLocalProxyFallback = false, publicFailedReason = PUBLIC_FETCH_FAILED_REASON } = {}) {
  if (isLocalPage(page.url)) return fetchFile;
  return async (url, init) => {
    let res;
    try {
      res = await fetchFile(url, { ...init, targetAddressSpace: 'public' });
    } catch (err) {
      if (init?.signal?.aborted) throw err;
      if (allowLocalProxyFallback !== true) {
        throw new PublicFetchError(publicFailedReason);
      }
      const { targetAddressSpace: _ignored, ...fallbackInit } = init || {};
      res = await withoutCookies(url, { ...fallbackInit, credentials: 'omit', redirect: 'manual' });
      if (res.type === 'opaqueredirect') {
        throw new RedirectError(REDIRECT_BLOCKED_REASON);
      }
    }
    if (res.url && !isAllowedCollectUrl(res.url, page.url)) {
      res.body?.cancel().catch(() => {});
      throw new BlockedError('Blocked URL: it leads to an address on a private network');
    }
    return res;
  };
}

async function fetchDirect(url, fetchFile = withoutCookies) {
  let res;
  try {
    res = await fetchFile(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'timed out' : (err?.message || String(err));
    return {
      status: 'error',
      httpStatus: 0,
      reason,
      blocked: err instanceof BlockedError,
      redirected: err instanceof RedirectError || Boolean(err?.redirected),
      publicRejected: err instanceof PublicFetchError,
    };
  }
  if (!res.ok) {
    return { status: 'error', httpStatus: res.status, reason: `HTTP ${res.status}${res.statusText ? ' ' + res.statusText : ''}` };
  }
  const interrupted = (err) => ({ status: 'error', httpStatus: res.status, reason: `download interrupted (${err?.message || err})` });
  let peeked;
  try {
    peeked = await peekBytes(res.body ?? new Blob([]).stream(), 1024);
  } catch (err) {
    return interrupted(err);
  }
  const type = resolveType(peeked.head, res.headers.get('content-type'));
  const ext = type.sniffed ? extensionFor(type.mime) : null;
  if (type.kind === 'video' && ext) {
    peeked.stream.cancel().catch(() => {});
    return {
      status: 'ready', kind: 'video', mime: type.mime, ext,
      size: bodySize(res), remoteUrl: url, finalUrl: res.url || url, fetchFile, source: 'direct',
    };
  }
  if (!type.isImage || !ext) {
    peeked.stream.cancel().catch(() => {});
    return { status: 'not-image', httpStatus: res.status, mime: normalizeMime(res.headers.get('content-type')) };
  }
  let blob;
  try {
    blob = await new Response(peeked.stream).blob();
  } catch (err) {
    return interrupted(err);
  }
  return ready(blob, type.mime, 'direct');
}

async function decodeTabDataUrl(dataUrl, fallbackMime) {
  const blob = await (await fetch(dataUrl)).blob();
  const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
  const type = resolveType(head, fallbackMime);
  if (type.isImage) return ready(blob, type.mime, 'tab');
  return notImage(type.mime);
}

/**
 * Runs inside the tab. Must be self-contained: it is serialized and injected.
 * Verifies the tab is still on `expectedOrigin` (or `expectedUrl` for opaque-origin
 * probes). When `url` is null/omitted, probes the tab's document and fetches
 * `location.href` for image documents; otherwise fetches `url`.
 */
async function tabSideFetch(url = null, expectedOrigin = '', expectedUrl = '', noRedirect = false) {
  if (expectedOrigin) {
    if (expectedOrigin === 'null' || location.origin !== expectedOrigin) {
      return { error: 'Origin mismatch: the tab navigated away from the expected site' };
    }
  } else if (url != null || !expectedUrl || location.href !== expectedUrl) {
    return { error: 'Origin mismatch: the tab navigated away from the expected site' };
  }
  const out = url == null ? { contentType: document.contentType || '' } : {};
  if (url == null && !/^image\//i.test(out.contentType)) return out;
  try {
    // force-cache: reuse the bytes the tab already shows, even if the link has since expired.
    const init = { credentials: 'include', cache: 'force-cache' };
    if (noRedirect) init.redirect = 'manual';
    const res = await fetch(url ?? location.href, init);
    if (res.type === 'opaqueredirect') {
      out.redirected = true;
      return out;
    }
    out.httpStatus = res.status;
    out.mime = res.headers.get('content-type') || '';
    if (res.ok) {
      const blob = await res.blob();
      out.dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    }
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  return out;
}

async function runInTab(tabId, { url = null, expectedOrigin = '', expectedUrl = '', noRedirect = false } = {}) {
  if (typeof tabId !== 'number') return null;
  if (expectedOrigin === 'null') return null;
  if (url != null ? !expectedOrigin : (!expectedOrigin && !expectedUrl)) return null;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (expectedOrigin) {
      if (!isUsableTab(tab, expectedOrigin)) return null;
    } else {
      if (!tab || tab.discarded || tab.frozen) return null;
      if (tab.url !== expectedUrl) return null;
      if (tab.pendingUrl && tab.pendingUrl !== expectedUrl) return null;
    }
    // Chrome can freeze background tabs; an injection into one may not return
    // until the tab is unfrozen. Give up after a while so the tile can't stay
    // "loading" forever. The user can press Retry.
    const [injection] = await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId },
        func: tabSideFetch,
        args: [url, expectedOrigin, expectedUrl, noRedirect],
      }),
      PROBE_TIMEOUT_MS,
    );
    return injection?.result ?? null;
  } catch {
    // Discarded, frozen or not-yet-loaded tab, navigated away, an error page, or a page extensions may not script.
    return null;
  }
}

/** Resolves like `promise`, or rejects with a TimeoutError after `ms`. */
export function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException(`timed out after ${ms} ms`, 'TimeoutError')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Instagram and Facebook CDN links carry their expiry as a hex Unix time in `oe`. */
export function signedLinkExpiry(url) {
  try {
    const oe = new URL(url).searchParams.get('oe');
    if (!oe || !/^[0-9a-f]{6,10}$/i.test(oe)) return null;
    return new Date(Number.parseInt(oe, 16) * 1000);
  } catch {
    return null;
  }
}

function describeFailure(url, direct, probe) {
  const parts = [];
  if (direct?.reason) parts.push(direct.reason);
  if (probe?.httpStatus >= 400 && probe.httpStatus !== direct?.httpStatus) parts.push(`in tab: HTTP ${probe.httpStatus}`);
  if (probe?.error) parts.push(`in tab: ${probe.error}`);
  let reason = parts.join('; ') || 'could not load the image';
  const expiry = signedLinkExpiry(url);
  if (expiry && expiry.getTime() < Date.now()) {
    reason = `Link expired ${expiry.toLocaleString()} (${reason})`;
  } else if (direct?.httpStatus === 403 || direct?.httpStatus === 410) {
    reason += ' — the link may have expired';
  }
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}
