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

const FETCH_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = FETCH_TIMEOUT_MS; // the in-tab fetch may be just as slow

/**
 * @typedef {{status: 'ready', kind: 'image', blob: Blob, mime: string, ext: string, source: 'direct'|'tab'}
 *         | {status: 'ready', kind: 'video', mime: string, ext: string, size: number, remoteUrl: string,
 *            credentials: RequestCredentials, source: 'direct'}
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

  const direct = await fetchDirect(url);
  if (direct.status === 'ready') return direct;

  const probe = await probeInTab(tab.id);
  if (probe) {
    if (isVideoMime(probe.contentType)) {
      // A video tab whose file needs the site's cookies.
      const withCookies = await fetchDirect(url, 'include');
      if (withCookies.status === 'ready') return withCookies;
      return { status: 'error', reason: describeFailure(url, direct, probe) };
    }
    if (isImageMime(probe.contentType)) {
      if (probe.dataUrl) {
        const blob = await (await fetch(probe.dataUrl)).blob();
        const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
        const type = resolveType(head, probe.mime || probe.contentType);
        if (type.isImage) return ready(blob, type.mime, 'tab');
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
 * 2. The same with the browser's cookies for that site.
 * 3. For an image only: a fetch from inside the page it was collected from,
 *    with the page's cookies, referrer and cache. Cross-site images only load
 *    this way if their server allows it (CORS). It reads the whole file into
 *    memory, so a video never takes this path.
 * @param {'image'|'video'} kind what the page showed at the URL
 * @returns {Promise<LoadResult>}
 */
export async function loadImageUrl(url, tabId, kind) {
  const direct = await fetchDirect(url);
  if (direct.status === 'ready') return direct;
  const withCookies = await fetchDirect(url, 'include');
  if (withCookies.status === 'ready') return withCookies;
  if (kind === 'video') {
    // The page played it, so anything else is an error worth a Retry, not "not an image".
    const reason = withCookies.status === 'not-image' ? notVideoFile(withCookies.mime) : describeFailure(url, withCookies, null);
    return { status: 'error', reason };
  }
  const inTab = await fetchInTab(tabId, url);
  if (inTab?.dataUrl) {
    const blob = await (await fetch(inTab.dataUrl)).blob();
    const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
    const type = resolveType(head, inTab.mime);
    if (type.isImage) return ready(blob, type.mime, 'tab');
    return notImage(type.mime);
  }
  if (direct.status === 'not-image') return notImage(direct.mime);
  return { status: 'error', reason: describeFailure(url, direct, inTab) };
}

/**
 * Loads a streamed video collected from page data: the best video file and,
 * when the player plays sound separately, the audio file. Both are checked
 * like a video (first bytes, then cancelled); saving joins them into one MP4.
 * @returns {Promise<LoadResult & {audioUrl?: string, audioCredentials?: RequestCredentials}>}
 */
export async function loadVideoParts(video, audio) {
  const picture = await loadImageUrl(video, undefined, 'video');
  if (picture.status !== 'ready' || !audio) return picture;
  const sound = await loadImageUrl(audio, undefined, 'video');
  if (sound.status !== 'ready') return { status: 'error', reason: `The audio file: ${sound.reason}` };
  return {
    ...picture, mime: 'video/mp4', ext: 'mp4', size: picture.size + sound.size,
    audioUrl: audio, audioCredentials: sound.credentials,
  };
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

async function fetchDirect(url, credentials = 'omit') {
  let res;
  try {
    res = await fetch(url, { credentials, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'timed out' : (err?.message || String(err));
    return { status: 'error', httpStatus: 0, reason };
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
  if (type.kind === 'video') {
    peeked.stream.cancel().catch(() => {});
    return {
      status: 'ready', kind: 'video', mime: type.mime, ext: extensionFor(type.mime),
      size: bodySize(res), remoteUrl: url, credentials, source: 'direct',
    };
  }
  if (!type.isImage) {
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

/**
 * Runs inside the tab. Must be self-contained: it is serialized and injected.
 * Returns the document's content type and, for an image, its bytes as a data URL.
 */
async function tabSideProbe() {
  const out = { contentType: document.contentType || '' };
  if (!/^image\//i.test(out.contentType)) return out;
  try {
    // force-cache: reuse the bytes the tab already shows, even if the link has since expired.
    const res = await fetch(location.href, { credentials: 'include', cache: 'force-cache' });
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

/** Runs inside the page an image was collected from. Must be self-contained. */
async function tabSideFetch(url) {
  const out = {};
  try {
    const res = await fetch(url, { credentials: 'include', cache: 'force-cache' });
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

async function fetchInTab(tabId, url) {
  if (typeof tabId !== 'number') return null;
  try {
    const [injection] = await withTimeout(
      chrome.scripting.executeScript({ target: { tabId }, func: tabSideFetch, args: [url] }),
      PROBE_TIMEOUT_MS,
    );
    return injection?.result ?? null;
  } catch {
    // The tab was closed, navigated to a page extensions may not script, or is frozen.
    return null;
  }
}

async function probeInTab(tabId) {
  if (typeof tabId !== 'number') return null;
  try {
    // Chrome can freeze background tabs; an injection into one may not return
    // until the tab is unfrozen. Give up after a while so the tile can't stay
    // "loading" forever. The user can press Retry.
    const [injection] = await withTimeout(
      chrome.scripting.executeScript({ target: { tabId }, func: tabSideProbe }),
      PROBE_TIMEOUT_MS,
    );
    return injection?.result ?? null;
  } catch {
    // Discarded, frozen or not-yet-loaded tab, an error page, or a page extensions may not script.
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
