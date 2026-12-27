// Collect mode, the part that runs in the web page. The side panel injects
// this file into the active tab of its window (chrome.scripting, isolated
// world) and it stays active only while the panel is open: it connects a
// port to the panel and removes itself when that port closes.
//
// Alt+click (⌥-click on a Mac) an image to add it to the panel, Alt+click it
// again to remove it. The click never reaches the page, so a site cannot
// treat two Alt+clicks as a double-click (an Instagram like) or follow a link.
// The image under the pointer is found even beneath invisible overlays, and
// the largest size the page offers is chosen by loading each candidate and
// measuring it. VSCO thumbnails also get their original (the URL without ?w=).
// A <video> that plays a file is collected as that file. For a streamed one
// (blob:, data:, srcObject) the video data hook (content/videodata.js, in the
// page's world) is asked which files it plays: the best video file and its
// audio file, joined into one MP4 when saving.
//
// Not an ES module: injected files are classic scripts. The pure helpers are
// exposed for the unit tests when the file runs outside an extension.
(() => {
  /** Absolute URL, or the input unchanged when it cannot be parsed. */
  function absUrl(u, base) {
    try { return new URL(u, base).href; } catch { return u; }
  }

  function isPrivateIPv4(a, b, c) {
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }

  function parseIPv4(host) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!m) return null;
    const octets = m.slice(1).map(Number);
    return octets.some((n) => n < 0 || n > 255) ? null : octets;
  }

  function parseIPv6(addr) {
    const clean = addr.split('%')[0].toLowerCase();
    if (!clean) return null;
    const halves = clean.split('::');
    if (halves.length > 2) return null;
    const parseSide = (side) => {
      if (!side) return [];
      const parts = side.split(':');
      const words = [];
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part.includes('.')) {
          if (i !== parts.length - 1) return null;
          const v4 = parseIPv4(part);
          if (!v4) return null;
          words.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
        } else {
          if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
          words.push(Number.parseInt(part, 16));
        }
      }
      return words;
    };
    const left = parseSide(halves[0]);
    const right = halves.length === 2 ? parseSide(halves[1]) : [];
    if (!left || !right) return null;
    if (halves.length === 1) return left.length === 8 ? left : null;
    const missing = 8 - (left.length + right.length);
    return missing < 1 ? null : [...left, ...Array(missing).fill(0), ...right];
  }

  const LOCAL_SUFFIXES = ['localhost', 'local', 'internal', 'home.arpa', 'localdomain'];

  function isPrivateIPv6(addr) {
    const w = parseIPv6(addr);
    if (!w) return true;
    if (w.every((x) => x === 0)) return true;
    const prefixZero6 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0;
    if (prefixZero6 && w[6] === 0 && w[7] === 1) return true;
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) {
      return isPrivateIPv4(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0xffff && w[5] === 0) {
      return isPrivateIPv4(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    if (prefixZero6) return isPrivateIPv4(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return isPrivateIPv4(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0x0001) return true;
    if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return true;
    if (w[0] === 0x2002) return isPrivateIPv4(w[1] >> 8, w[1] & 0xff, w[2] >> 8);
    if ((w[0] & 0xfe00) === 0xfc00) return true;
    if ((w[0] & 0xffc0) === 0xfe80) return true;
    if ((w[0] & 0xffc0) === 0xfec0) return true;
    if ((w[0] & 0xff00) === 0xff00) return true;
    return false;
  }

  function isPrivateOrLocalHost(hostname) {
    if (typeof hostname !== 'string' || !hostname) return true;
    const raw = hostname.trim().toLowerCase();
    if (!raw) return true;
    if (raw.startsWith('[') && raw.endsWith(']')) return isPrivateIPv6(raw.slice(1, -1));
    if (raw.includes(':')) return isPrivateIPv6(raw);
    const host = raw.replace(/\.+$/, '');
    if (!host) return true;
    if (!host.includes('.')) return true;
    if (LOCAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return true;
    const v4 = parseIPv4(host);
    return v4 ? isPrivateIPv4(v4[0], v4[1], v4[2]) : false;
  }

  function parseHttpUrl(url) {
    if (typeof url !== 'string' || !url) return null;
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return u.hostname ? u : null;
    } catch { return null; }
  }

  /** Allows only http:/https: URLs and blocks private/local hosts from public pages. */
  function isAllowedCollectUrl(targetUrl, pageUrl) {
    const target = parseHttpUrl(targetUrl);
    if (!target) return false;
    if (!isPrivateOrLocalHost(target.hostname)) return true;
    const page = parseHttpUrl(pageUrl);
    return Boolean(page && isPrivateOrLocalHost(page.hostname));
  }

  /** Validates video/audio URLs returned by the MAIN-world video data hook. */
  function validateVideoParts(parts, pageUrl) {
    if (!parts || typeof parts.video !== 'string') return null;
    if (!isAllowedCollectUrl(parts.video, pageUrl)) return null;
    if (parts.audio != null && parts.audio !== '') {
      if (typeof parts.audio !== 'string' || !isAllowedCollectUrl(parts.audio, pageUrl)) return null;
    }
    return parts;
  }

  /**
   * Parses a srcset attribute. Splits only at commas that start a new URL,
   * because Instagram writes "a 1080w,b 750w" and URLs may contain commas.
   * @returns {{url: string, descriptor: string}[]}
   */
  function parseSrcset(srcset, base) {
    return String(srcset || '')
      .split(/,(?=\s*(?:https?:|\/\/|\/|data:))/)
      .map((part) => part.trim().split(/\s+/))
      .filter(([u]) => u)
      .map(([u, d = '']) => ({ url: absUrl(u, base), descriptor: d }));
  }

  /** Extra URLs worth trying for a candidate: VSCO's original is the URL without ?w=. */
  function originalVariants(url) {
    try {
      const u = new URL(url);
      if (/^(im|img|i)\.vsco\.co$/i.test(u.hostname) && u.search) {
        u.search = '';
        u.hash = '';
        return [u.href];
      }
    } catch { /* not a URL */ }
    return [];
  }

  /**
   * The candidate with the most pixels. Unmeasured candidates (failed to
   * load) lose to measured ones; among unmeasured, the one the page shows wins.
   * @param {{url: string, width: number, height: number, shown?: boolean}[]} candidates
   */
  function chooseLargest(candidates) {
    let best = null;
    const score = (c) => (c.width > 0 && c.height > 0 ? c.width * c.height : (c.shown ? -1 : -2));
    for (const c of candidates) if (!best || score(c) > score(best)) best = c;
    return best;
  }

  const MEASURE_TIMEOUT_MS = 15_000;
  const PROBE_STALL_MS = 3_000;
  const MEASURE_POLL_MS = 25;
  const DESCRIPTOR_TOLERANCE = 0.9;

  /**
   * Parses a srcset width ('1080w') or pixel density ('2x') descriptor.
   * @returns {{type: 'w'|'x', value: number} | null}
   */
  function parseDescriptor(descriptor) {
    const s = String(descriptor || '').trim();
    if (!s) return null;
    const wm = /^(\d+)w$/i.exec(s);
    if (wm) {
      const value = Number(wm[1]);
      return value > 0 ? { type: 'w', value } : null;
    }
    const xm = /^(\d+(?:\.\d+)?|\.\d+)x$/i.exec(s);
    if (xm) {
      const value = Number(xm[1]);
      return Number.isFinite(value) && value > 0 ? { type: 'x', value } : null;
    }
    return null;
  }

  /**
   * Orders candidates best-first: originalVariants entries first, width (w)
   * descriptors descending, density (x) descriptors descending, and undescribed
   * URLs last. Ties preserve input order.
   */
  function rankCandidates(candidates) {
    const rankOf = (c) => {
      if (c.original) return { tier: 0, value: 0 };
      const d = parseDescriptor(c.descriptor);
      if (d?.type === 'w') return { tier: 1, value: d.value };
      if (d?.type === 'x') return { tier: 2, value: d.value };
      return { tier: 3, value: 0 };
    };
    return [...candidates].sort((a, b) => {
      const ra = rankOf(a);
      const rb = rankOf(b);
      if (ra.tier !== rb.tier) return ra.tier - rb.tier;
      return rb.value - ra.value;
    });
  }

  function createCancelToken() {
    const listeners = [];
    return {
      aborted: false,
      onAbort(fn) {
        if (this.aborted) fn();
        else listeners.push(fn);
      },
      abort() {
        if (this.aborted) return;
        this.aborted = true;
        for (const fn of listeners.splice(0)) fn();
      },
    };
  }

  /**
   * Probes ranked unmeasured candidates with a single total timeout budget and
   * stall fallback, reusing already-measured dimensions and double-checking
   * wrong descriptors against measured sizes before selecting with chooseLargest.
   */
  function probeCandidates(candidates, measureFn, opts = {}) {
    const list = Array.isArray(candidates) ? candidates : [];
    if (!list.length) return Promise.resolve(null);

    const timeoutMs = opts.timeoutMs ?? MEASURE_TIMEOUT_MS;
    const stallMs = opts.stallMs ?? PROBE_STALL_MS;
    const now = opts.now ?? Date.now;
    const setTimer = opts.setTimeout ?? (typeof setTimeout === 'function' ? setTimeout : null);
    const clearTimer = opts.clearTimeout ?? (typeof clearTimeout === 'function' ? clearTimeout : null);

    const ranked = rankCandidates(list);
    const isMeasured = (c) => c.width > 0 && c.height > 0;
    const area = (c) => (isMeasured(c) ? c.width * c.height : 0);
    const hasMeasured = () => ranked.some(isMeasured);
    const maxMeasuredArea = (exclude) => {
      let best = 0;
      for (const c of ranked) {
        if (c !== exclude && isMeasured(c)) {
          const a = area(c);
          if (a > best) best = a;
        }
      }
      return best;
    };

    const matchesOwnClaim = (c) => {
      if (!isMeasured(c)) return false;
      if (area(c) < maxMeasuredArea(c)) return false;
      const d = parseDescriptor(c.descriptor);
      if (d?.type === 'w' && c.width < d.value * DESCRIPTOR_TOLERANCE) return false;
      if (d?.type === 'x') {
        for (const o of ranked) {
          if (o === c || !isMeasured(o)) continue;
          const od = parseDescriptor(o.descriptor);
          if (od?.type === 'x') {
            const expectedWidth = o.width * (d.value / od.value);
            if (c.width < expectedWidth * DESCRIPTOR_TOLERANCE) return false;
            if (od.value < d.value && area(c) <= area(o)) return false;
          }
        }
      }
      return true;
    };

    const canStopWith = (c, remaining) => {
      if (!matchesOwnClaim(c)) return false;
      const d = parseDescriptor(c.descriptor);
      if (!c.original && !d) return remaining.length === 0;
      for (const r of remaining) {
        if (r.original && !c.original) return false;
        const rd = parseDescriptor(r.descriptor);
        if (!r.original && !rd) return false;
        if (rd?.type === 'w' && c.width < rd.value) return false;
        if (d?.type === 'w' && rd?.type === 'x') return false;
        if (d?.type === 'x' && rd?.type === 'x' && rd.value > d.value) return false;
      }
      return true;
    };

    const unmeasured = ranked.filter((c) => !isMeasured(c));
    if (!unmeasured.length) return Promise.resolve(chooseLargest(list));

    const alreadyMeasured = ranked.filter(isMeasured);
    let suspect = false;
    for (const c of alreadyMeasured) {
      if (parseDescriptor(c.descriptor) && !matchesOwnClaim(c)) suspect = true;
    }
    if (!suspect && alreadyMeasured.some((c) => canStopWith(c, unmeasured))) {
      return Promise.resolve(chooseLargest(list));
    }

    const hasRankedSignal = ranked.some((c) => c.original || parseDescriptor(c.descriptor));
    const deadline = now() + timeoutMs;
    const remainingMs = () => Math.max(0, deadline - now());

    const waitRace = (promise, ms) => new Promise((resolve) => {
      if (!setTimer || !clearTimer || !Number.isFinite(ms)) {
        promise.then(() => resolve(true));
        return;
      }
      if (ms <= 0) return resolve(false);
      let done = false;
      const t = setTimer(() => {
        if (done) return;
        done = true;
        resolve(false);
      }, ms);
      promise.then(() => {
        if (done) return;
        done = true;
        clearTimer(t);
        resolve(true);
      });
    });

    const token = createCancelToken();
    const inFlight = new Set();
    const startProbe = (c) => {
      let raw;
      try { raw = measureFn(c, token); } catch { raw = Promise.resolve(); }
      const p = (raw && typeof raw.then === 'function' ? raw : Promise.resolve(raw))
        .catch(() => {})
        .finally(() => { inFlight.delete(p); });
      inFlight.add(p);
      return p;
    };

    const probeAll = async (targets) => {
      if (!targets.length) return;
      if (targets.length === 1) {
        const p = startProbe(targets[0]);
        const limit = hasMeasured() ? Math.min(stallMs, remainingMs()) : remainingMs();
        await waitRace(p, limit);
        return;
      }
      const ps = targets.map((c) => startProbe(c));
      const allDone = Promise.all(ps);
      if (hasMeasured()) {
        await waitRace(allDone, Math.min(stallMs, remainingMs()));
        return;
      }
      const firstMeasured = new Promise((resolve) => {
        let resolved = false;
        let pendingCount = ps.length;
        for (let i = 0; i < ps.length; i++) {
          const c = targets[i];
          ps[i].then(() => {
            pendingCount--;
            if (!resolved && (isMeasured(c) || pendingCount === 0)) {
              resolved = true;
              resolve();
            }
          });
        }
      });
      const gotOne = await waitRace(firstMeasured, remainingMs());
      if (!gotOne || inFlight.size === 0) return;
      await waitRace(allDone, Math.min(stallMs, remainingMs()));
    };

    return (async () => {
      try {
        if (!hasRankedSignal || suspect) {
          await probeAll(unmeasured);
          return chooseLargest(list);
        }

        const isDominated = (c) => ranked.some((m) => isMeasured(m) && canStopWith(m, [c]));
        for (let i = 0; i < unmeasured.length; i++) {
          const rem = remainingMs();
          if (rem <= 0) break;

          const c = unmeasured[i];
          if (isDominated(c)) continue;
          const rest = unmeasured.slice(i + 1);
          const p = startProbe(c);
          const waitLimit = (rest.length > 0 || hasMeasured())
            ? Math.min(stallMs, rem)
            : rem;
          const finished = await waitRace(p, waitLimit);
          if (!finished) continue;

          if (isMeasured(c)) {
            if (canStopWith(c, rest)) break;
            if (!matchesOwnClaim(c)) {
              if (rest.length > 0) await probeAll(rest);
              break;
            }
          }
        }

        if (!hasMeasured() && inFlight.size > 0 && remainingMs() > 0) {
          const anyDone = new Promise((resolve) => {
            let pendingCount = inFlight.size;
            let resolved = false;
            for (const p of inFlight) {
              p.then(() => {
                pendingCount--;
                if (!resolved && (hasMeasured() || pendingCount === 0)) {
                  resolved = true;
                  resolve();
                }
              });
            }
          });
          await waitRace(anyDone, remainingMs());
        }

        return chooseLargest(list);
      } finally {
        token.abort();
      }
    })();
  }

  /**
   * The file a <video> plays: a page URL, a stream (blob:, data:, srcObject),
   * or null when it has no source at all.
   * @param {{currentSrc: string, sources: (string|null)[], srcObject?: boolean}} v
   *   sources: the src of each <source> child, in order
   * @returns {{url: string} | {streamed: true} | null}
   */
  function videoFile(v, base, pageUrl = base) {
    if (v.srcObject) return { streamed: true };
    // What plays wins. When Chrome can play none of the <source> files,
    // currentSrc stays empty and the first one is still worth saving.
    const url = v.currentSrc || v.sources.find(Boolean);
    if (!url) return null;
    if (/^(blob|data):/i.test(url)) return { streamed: true };
    const resolved = absUrl(url, base);
    if (!isAllowedCollectUrl(resolved, pageUrl)) return null;
    return { url: resolved };
  }

  /** Extracts a readable filename from a URL path, or '' when unavailable. */
  function filenameFromUrl(url) {
    if (typeof url !== 'string' || !url) return '';
    try {
      const u = new URL(url);
      const seg = u.pathname.split('/').filter(Boolean).pop() || '';
      if (!seg) return '';
      let decoded = seg;
      try { decoded = decodeURIComponent(seg); } catch { /* keep raw segment */ }
      const cleaned = decoded.replace(/\s+/g, ' ').trim();
      if (!cleaned) return '';
      return cleaned.length > 80 ? `${cleaned.slice(0, 77)}…` : cleaned;
    } catch {
      return '';
    }
  }

  /**
   * Builds a concise display name and a screen-reader accessible label for a
   * scanned page item, falling back to position and dimensions when alt/title
   * metadata is absent.
   */
  function buildMediaLabel({ alt = '', ariaLabel = '', title = '', url = '', kind = 'image', index = 0, total = 0, width = 0, height = 0 } = {}) {
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const kindLabel = kind === 'image' ? 'Image' : 'Video';
    const rawName = clean(alt) || clean(ariaLabel) || clean(title) || filenameFromUrl(url);
    const position = index > 0 && total > 0 ? `${kindLabel} ${index} of ${total}` : kindLabel;
    const dims = width > 0 && height > 0 ? `${Math.round(width)} by ${Math.round(height)}` : '';
    const name = rawName || position;
    const parts = rawName ? [rawName, position, dims] : [position, dims];
    return { name, accessibleLabel: parts.filter(Boolean).join(', ') };
  }

  const api = {
    parseSrcset,
    parseDescriptor,
    originalVariants,
    rankCandidates,
    probeCandidates,
    chooseLargest,
    videoFile,
    isAllowedCollectUrl,
    validateVideoParts,
    filenameFromUrl,
    buildMediaLabel,
  };
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) {
    globalThis.TidCollectTest = api;
    return;
  }
  if (globalThis.__tidCollectActive) return;
  globalThis.__tidCollectActive = true;

  const BLOCKED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'auxclick'];

  let port;
  try {
    port = chrome.runtime.connect({ name: 'tid-collect' });
  } catch {
    globalThis.__tidCollectActive = false;
    return;
  }

  /** url -> element showing it, for badges and for removing with a second Alt+click. */
  const picked = new Map();
  /** element -> url */
  const urlOf = new WeakMap();
  /** url -> what its element showed when it was collected (see shownIn) */
  const shownFor = new Map();
  /** url -> badge text from the panel ("3", "…", "–", "!"): every URL the panel has collected, from any page */
  let labels = {};
  const pending = new Set();
  const measuring = new WeakSet();

  // ------------------------------------------------------------ overlay (badges, notes)
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    .b { position: fixed; min-width: 24px; height: 24px; padding: 0 6px; box-sizing: border-box;
         border: 2px solid #fff; border-radius: 12px; background: #111113; color: #ececef;
         font: 600 13px/20px system-ui, sans-serif; text-align: center; box-shadow: 0 2px 8px rgba(0,0,0,.4); }
    .b.muted { color: #a8a8b2; }
    .b.loading { background: #243b6b; color: #dce6ff; }
    .b.err { background: #fa746f; color: #490006; }
    .flash { position: fixed; border: 3px solid #7da6ff; outline: 2px solid #111113; border-radius: 4px;
             box-sizing: border-box; transition: opacity .5s; }
    .focus-ring { position: fixed; border: 3px solid #111113; outline: 3px solid #7da6ff;
                  box-shadow: 0 0 0 5px #fff, 0 2px 12px rgba(0,0,0,.45); border-radius: 4px;
                  box-sizing: border-box; pointer-events: none; }
    .note { position: fixed; max-width: 296px; padding: 6px 10px; box-sizing: border-box;
            border: 2px solid #fff; border-radius: 12px; background: #111113; color: #ececef;
            font: 13px/1.35 system-ui, sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.4); }
    @media (prefers-reduced-motion: reduce) { .flash { transition: none; } }
  </style>`;
  document.documentElement.append(host);
  const badges = new Map();
  let highlightedEl = null;
  let focusRing = null;
  let focusRingState = { visible: false, left: '', top: '', width: '', height: '' };

  // Persistent live regions inside the closed shadow root so Chrome's
  // accessibility tree announces collect notices (ARIA22/ARIA19) without
  // exposing them to page scripts.
  function createCollectAnnouncer() {
    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;margin:0;padding:0;border:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;pointer-events:none;';
    wrapper.setAttribute('data-tid-announcer', '');
    const polite = document.createElement('div');
    polite.setAttribute('role', 'status');
    polite.setAttribute('aria-live', 'polite');
    polite.setAttribute('aria-atomic', 'true');
    const assertive = document.createElement('div');
    assertive.setAttribute('role', 'alert');
    assertive.setAttribute('aria-live', 'assertive');
    assertive.setAttribute('aria-atomic', 'true');
    wrapper.append(polite, assertive);
    root.append(wrapper);

    const regions = { polite, assertive };
    const pending = { polite: null, assertive: null };
    const lastMessage = { polite: '', assertive: '' };
    let destroyed = false;

    const cancelPending = (channel) => {
      const handle = pending[channel];
      if (!handle) return;
      pending[channel] = null;
      if (handle.raf) cancelAnimationFrame(handle.id);
      else clearTimeout(handle.id);
    };

    return {
      announce(message, priority = 'polite', opts = {}) {
        if (destroyed) return false;
        const channel = priority === 'assertive' ? 'assertive' : 'polite';
        const text = typeof message === 'string' ? message.trim() : '';
        if (!text) {
          cancelPending(channel);
          regions[channel].textContent = '';
          lastMessage[channel] = '';
          return false;
        }
        if (opts?.dedupe && text === lastMessage[channel]) return false;
        cancelPending(channel);
        const region = regions[channel];
        region.textContent = '';
        lastMessage[channel] = text;
        const commit = () => {
          pending[channel] = null;
          if (!destroyed) region.textContent = text;
        };
        pending[channel] = typeof requestAnimationFrame === 'function' && !document.hidden
          ? { raf: true, id: requestAnimationFrame(commit) }
          : { raf: false, id: setTimeout(commit, 16) };
        return true;
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        cancelPending('polite');
        cancelPending('assertive');
        wrapper.remove();
      },
    };
  }
  const announcer = createCollectAnnouncer();

  /**
   * video element -> its player's box (null when none has an id), so that
   * scrolling doesn't search the page again for every frame. Emptied by each
   * poll and click: a player may get its post's id, or another box, later on.
   */
  let playerContainer = new WeakMap();

  function topmostAt(el, r) {
    if (r.width <= 0 || r.height <= 0 || r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight) {
      return false;
    }
    const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1);
    const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 40), 1), innerHeight - 1);
    // Clipped elements (carousel slides off to the side) are not hit here.
    return document.elementsFromPoint(x, y).includes(el);
  }

  /**
   * What a video element shows, to notice a feed that plays its next post in
   * the same element: the post id on the player, else the file it plays. '' for
   * a stream without an id (its blob: URL changes for one and the same video)
   * and for images.
   */
  function shownIn(el) {
    if (!(el instanceof HTMLVideoElement)) return '';
    return playerIds(el).join() || (/^https?:/.test(el.currentSrc) ? el.currentSrc : '');
  }
  const stillShows = (el, url) => !shownFor.has(url) || shownFor.get(url) === shownIn(el);

  function drawBadges() {
    const wanted = new Map();
    for (const [url, el] of picked) {
      const text = pending.has(url) ? '…' : labels[url];
      if (text) wanted.set(url, { el, text });
    }
    // Read phase: measure geometry and visibility before any DOM writes.
    const updates = [];
    for (const [url, { el, text }] of wanted) {
      let visible = false;
      let left = '';
      let top = '';
      if (el.isConnected && stillShows(el, url)) {
        const r = el.getBoundingClientRect();
        if (topmostAt(el, r)) {
          visible = true;
          left = `${Math.max(r.left, 0) + 8}px`;
          top = `${Math.max(r.top, 0) + 8}px`;
        }
      }
      updates.push({ url, text, visible, left, top });
    }
    let nextRing = null;
    if (highlightedEl) {
      if (highlightedEl.isConnected) {
        const r = highlightedEl.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight) {
          nextRing = {
            visible: true,
            left: `${r.left}px`,
            top: `${r.top}px`,
            width: `${r.width}px`,
            height: `${r.height}px`,
          };
        } else {
          nextRing = { visible: false, left: '', top: '', width: '', height: '' };
        }
      } else {
        highlightedEl = null;
        nextRing = { visible: false, left: '', top: '', width: '', height: '' };
      }
    } else if (focusRingState.visible) {
      nextRing = { visible: false, left: '', top: '', width: '', height: '' };
    }
    // Write phase: remove stale badges and apply only changed badge properties.
    for (const [url, b] of badges) {
      if (!wanted.has(url)) {
        b.remove();
        badges.delete(url);
      }
    }
    for (const { url, text, visible, left, top } of updates) {
      let b = badges.get(url);
      if (!b) {
        b = document.createElement('div');
        b.className = 'b';
        root.append(b);
        badges.set(url, b);
      }
      if (b.textContent !== text) b.textContent = text;
      const muted = text === '–';
      if (b.classList.contains('muted') !== muted) b.classList.toggle('muted', muted);
      const loading = text === '…';
      if (b.classList.contains('loading') !== loading) b.classList.toggle('loading', loading);
      const err = text === '!';
      if (b.classList.contains('err') !== err) b.classList.toggle('err', err);
      const hidden = !visible;
      if (b.hidden !== hidden) b.hidden = hidden;
      if (visible) {
        if (b.style.left !== left) b.style.left = left;
        if (b.style.top !== top) b.style.top = top;
      }
    }
    if (nextRing) {
      if (nextRing.visible) {
        if (!focusRing) {
          focusRing = document.createElement('div');
          focusRing.className = 'focus-ring';
          root.append(focusRing);
        }
        if (focusRing.hidden) focusRing.hidden = false;
        if (focusRingState.left !== nextRing.left) focusRing.style.left = nextRing.left;
        if (focusRingState.top !== nextRing.top) focusRing.style.top = nextRing.top;
        if (focusRingState.width !== nextRing.width) focusRing.style.width = nextRing.width;
        if (focusRingState.height !== nextRing.height) focusRing.style.height = nextRing.height;
      } else if (focusRing && !focusRing.hidden) {
        focusRing.hidden = true;
      }
      focusRingState = nextRing;
    }
  }

  let disconnected = false;
  let frame = 0;
  let timer = 0;
  const scheduleDraw = () => {
    if (disconnected) return;
    // Hidden tabs get no animation frames; draw at once so the badges are
    // right when the tab is shown again. Only the panel's messages get here then.
    if (document.hidden) drawBadges();
    else if (!frame) frame = requestAnimationFrame(() => { frame = 0; drawBadges(); });
  };
  const poll = () => {
    if (document.hidden) return;
    playerContainer = new WeakMap();
    scheduleDraw();
  };
  // Pages that build themselves with scripts move images without scrolling, so
  // redraw now and then too — only while visible and at least one item is picked.
  const syncTimer = () => {
    const want = !disconnected && picked.size > 0 && !document.hidden;
    if (want && !timer) {
      timer = setInterval(poll, 500);
    } else if (!want && timer) {
      clearInterval(timer);
      timer = 0;
    }
  };
  const onViewportChange = () => {
    if ((picked.size > 0 || highlightedEl) && !document.hidden) scheduleDraw();
  };
  const onVisibilityChange = () => {
    syncTimer();
    poll();
  };
  // Tells the video data hook (content/videodata.js) that collect mode is still on in this tab.
  const ALIVE_EVERY_MS = 5000;
  const sayAlive = () => dispatchEvent(new CustomEvent('tid-video-alive'));
  sayAlive();
  const aliveTimer = setInterval(sayAlive, ALIVE_EVERY_MS);

  function flash(el) {
    const r = el.getBoundingClientRect();
    const f = document.createElement('div');
    f.className = 'flash';
    Object.assign(f.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    root.append(f);
    setTimeout(() => { f.style.opacity = '0'; }, 250);
    setTimeout(() => f.remove(), 800);
  }

  let lastPoint = { x: 20, y: 20 };
  function note(text, point = lastPoint, priority = 'assertive') {
    const n = document.createElement('div');
    n.className = 'note';
    n.textContent = text;
    n.style.left = `${Math.min(point.x + 12, innerWidth - 300)}px`;
    n.style.top = `${Math.min(point.y + 12, innerHeight - 60)}px`;
    root.append(n);
    setTimeout(() => n.remove(), 3500);
    announcer.announce(text, priority);
  }

  // ------------------------------------------------------------ finding the image
  /** Resolves a single DOM element into its collectible media candidates, or null. */
  function resolveMediaElement(el, base = document.baseURI, pageUrl = location.href, computedStyle = null) {
    if (!el || el === host) return null;
    const found = new Map();
    const add = (url, { shown = false, descriptor = '', original = false, width = 0, height = 0 } = {}) => {
      if (!url || /^(data|blob):/i.test(url)) return;
      const u = absUrl(url, base);
      if (!isAllowedCollectUrl(u, pageUrl)) return;
      const c = found.get(u);
      if (c) {
        c.shown ||= shown;
        c.original ||= original;
        if (descriptor) {
          const cur = parseDescriptor(c.descriptor);
          const next = parseDescriptor(descriptor);
          if (!cur || (next && (next.type === cur.type ? next.value > cur.value : next.type === 'w'))) {
            c.descriptor = descriptor;
          }
        }
        if (width > 0 && height > 0 && (c.width <= 0 || c.height <= 0)) {
          c.width = width;
          c.height = height;
        }
      } else {
        found.set(u, {
          url: u,
          shown,
          descriptor,
          original,
          width: width > 0 && height > 0 ? width : 0,
          height: width > 0 && height > 0 ? height : 0,
        });
      }
    };
    if (el instanceof HTMLImageElement) {
      const srcset = el.getAttribute('srcset');
      for (const c of parseSrcset(srcset, base)) add(c.url, { descriptor: c.descriptor });
      const pic = el.closest?.('picture');
      if (pic) {
        for (const s of pic.querySelectorAll('source')) {
          for (const c of parseSrcset(s.getAttribute('srcset'), base)) add(c.url, { descriptor: c.descriptor });
        }
      }
      add(el.getAttribute('src'));
      // Responsive <img> elements (srcset or <picture>) scale naturalWidth/naturalHeight
      // by density/sizes, so only reuse DOM dimensions for plain single-source images.
      const domReady = !srcset && !pic && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0;
      add(el.currentSrc, {
        shown: true,
        width: domReady ? el.naturalWidth : 0,
        height: domReady ? el.naturalHeight : 0,
      });
    } else if (el instanceof HTMLVideoElement) {
      const file = videoFile({
        currentSrc: el.currentSrc,
        sources: [...(el.querySelectorAll?.('source') || [])].map((s) => s.getAttribute('src')),
        srcObject: !!el.srcObject,
      }, base, pageUrl);
      // A streamed video is the click's target: don't take the poster behind it.
      if (file?.streamed) return { el, streamed: true };
      // The panel's tile reads the video's size itself.
      if (file) return { el, video: true, candidates: [{ url: file.url, shown: true, width: 0, height: 0 }] };
    } else if (typeof SVGImageElement !== 'undefined' && el instanceof SVGImageElement) {
      add(el.href?.baseVal, { shown: true });
    } else if (computedStyle || typeof getComputedStyle === 'function') {
      const bg = (computedStyle || getComputedStyle(el))?.backgroundImage;
      if (bg && bg !== 'none') for (const m of bg.matchAll(/url\(["']?(.*?)["']?\)/g)) add(m[1], { shown: true });
    }
    if (!found.size) return null;
    for (const c of [...found.values()]) for (const v of originalVariants(c.url)) add(v, { original: true });
    return { el, candidates: [...found.values()] };
  }

  /** The image element under the point and every URL the page offers for it. */
  function imageAt(x, y) {
    const base = document.baseURI;
    const pageUrl = location.href;
    for (const el of document.elementsFromPoint(x, y)) {
      const hit = resolveMediaElement(el, base, pageUrl);
      if (hit) return hit;
    }
    return null;
  }

  const SCAN_MAX_ITEMS = 60;
  const SCAN_MAX_ELEMENTS = 3000;
  const SCAN_MIN_SIZE = 16;
  const SKIP_SCAN_TAGS = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'HEAD', 'NOSCRIPT', 'TEMPLATE', 'TITLE', 'BR', 'HR']);
  /** page-scoped itemId -> { el, hit } from the latest scan-page request */
  const scannedItems = new Map();
  /** Stable itemId per DOM element across rescans of the same document. */
  const scannedItemIds = new WeakMap();
  let scanSeq = 0;

  function isMediaElementTag(el) {
    return el instanceof HTMLImageElement
      || el instanceof HTMLVideoElement
      || (typeof SVGImageElement !== 'undefined' && el instanceof SVGImageElement);
  }

  function isVisibleElement(el, r, style) {
    if (!r || r.width < SCAN_MIN_SIZE || r.height < SCAN_MIN_SIZE) return false;
    if (typeof el.checkVisibility === 'function'
      && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      return false;
    }
    if (!style) return true;
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const opacity = Number.parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity <= 0) return false;
    return true;
  }

  function isInViewportRect(r) {
    return r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
  }

  function pickedInfoFor(el, hit) {
    const known = urlOf.get(el);
    if (known && picked.get(known) === el && stillShows(el, known)) {
      if (pending.has(known)) return { picked: true, badge: '…', pickedUrl: known };
      if (known in labels) return { picked: true, badge: labels[known], pickedUrl: known };
    }
    if (hit.candidates) {
      for (const c of hit.candidates) {
        if (c.url in labels) return { picked: true, badge: labels[c.url], pickedUrl: c.url };
      }
    }
    return { picked: false, badge: '', pickedUrl: '' };
  }

  /** Scans visible collectible items in document order without eagerly measuring srcset URLs. */
  function scanPage() {
    scannedItems.clear();
    const base = document.baseURI;
    const pageUrl = location.href;
    const found = [];
    const seenEls = new Set();

    // Pass 1: find every visible <img>, <video>, and SVG <image> without an element cap.
    const mediaEls = document.querySelectorAll?.('img, video, image') || [];
    for (const el of mediaEls) {
      if (el === host || host.contains?.(el)) continue;
      if (!isMediaElementTag(el) || seenEls.has(el)) continue;
      const r = el.getBoundingClientRect?.();
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
      if (!isVisibleElement(el, r, style)) continue;
      const hit = resolveMediaElement(el, base, pageUrl, style);
      if (!hit) continue;
      seenEls.add(el);
      found.push({ el, hit, r, inViewport: isInViewportRect(r) });
    }

    // Pass 2: scan for CSS background images, capped so huge pages stay responsive.
    const allEls = document.querySelectorAll?.('*') || [];
    let inspected = 0;
    let scanLimitReached = false;
    for (const el of allEls) {
      if (el === host || host.contains?.(el)) continue;
      if (SKIP_SCAN_TAGS.has(el.tagName) || seenEls.has(el) || isMediaElementTag(el)) continue;
      if (inspected >= SCAN_MAX_ELEMENTS) {
        scanLimitReached = true;
        break;
      }
      inspected++;

      const r = el.getBoundingClientRect?.();
      if (!r || r.width < SCAN_MIN_SIZE || r.height < SCAN_MIN_SIZE) continue;
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
      if (!style?.backgroundImage || style.backgroundImage === 'none') continue;
      if (!isVisibleElement(el, r, style)) continue;

      const hit = resolveMediaElement(el, base, pageUrl, style);
      if (!hit) continue;
      seenEls.add(el);
      found.push({ el, hit, r, inViewport: isInViewportRect(r) });
    }

    if (found.length > 1 && typeof found[0].el.compareDocumentPosition === 'function') {
      found.sort((a, b) => {
        if (a.el === b.el) return 0;
        const pos = a.el.compareDocumentPosition(b.el);
        if (pos & 4) return -1;
        if (pos & 2) return 1;
        return 0;
      });
    }

    let selected = found;
    if (found.length > SCAN_MAX_ITEMS) {
      const visibleFirst = found.filter((entry) => entry.inViewport);
      const rest = found.filter((entry) => !entry.inViewport);
      selected = [...visibleFirst, ...rest].slice(0, SCAN_MAX_ITEMS);
    }

    const total = selected.length;
    const pendingStills = [];
    const items = selected.map(({ el, hit, r, inViewport }, i) => {
      let id = scannedItemIds.get(el);
      if (!id) {
        id = `page-item-${++scanSeq}`;
        scannedItemIds.set(el, id);
      }
      scannedItems.set(id, { el, hit });
      const kind = hit.streamed ? 'streamed' : hit.video ? 'video' : 'image';
      let previewUrl = '';
      if (kind === 'image') {
        const shownCand = hit.candidates.find((c) => c.shown) || hit.candidates[0];
        previewUrl = shownCand?.url || '';
      } else {
        const rawPoster = el.poster || el.getAttribute?.('poster') || '';
        if (rawPoster) {
          const poster = absUrl(rawPoster, base);
          if (isAllowedCollectUrl(poster, pageUrl)) previewUrl = poster;
        }
        pendingStills.push({ id, el, inViewport, hasPoster: Boolean(previewUrl) });
      }
      const width = el instanceof HTMLImageElement
        ? (el.naturalWidth || Math.round(r.width))
        : el instanceof HTMLVideoElement
          ? (el.videoWidth || Math.round(r.width))
          : Math.round(r.width);
      const height = el instanceof HTMLImageElement
        ? (el.naturalHeight || Math.round(r.height))
        : el instanceof HTMLVideoElement
          ? (el.videoHeight || Math.round(r.height))
          : Math.round(r.height);
      const shownUrl = hit.candidates?.find((c) => c.shown)?.url || hit.candidates?.[0]?.url || '';
      const { name, accessibleLabel } = buildMediaLabel({
        alt: el.getAttribute?.('alt') || '',
        ariaLabel: el.getAttribute?.('aria-label') || '',
        title: el.getAttribute?.('title') || '',
        url: shownUrl,
        kind,
        index: i + 1,
        total,
        width,
        height,
      });
      const pickState = pickedInfoFor(el, hit);
      return {
        id,
        kind,
        previewUrl,
        name,
        accessibleLabel,
        width,
        height,
        inViewport,
        picked: pickState.picked,
        badge: pickState.badge,
        pickedUrl: pickState.pickedUrl,
        candidateUrls: (hit.candidates || []).map((c) => c.url),
      };
    });

    return {
      items,
      total: found.length,
      truncated: found.length > selected.length,
      scanLimitReached,
      pageTitle: document.title,
      pageUrl,
      pendingStills,
    };
  }

  function highlightItem(id) {
    if (!id) {
      highlightedEl = null;
      drawBadges();
      return;
    }
    const entry = scannedItems.get(id);
    if (!entry || !entry.el.isConnected) {
      highlightedEl = null;
      drawBadges();
      return;
    }
    const r = entry.el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) {
      entry.el.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
    highlightedEl = entry.el;
    drawBadges();
  }

  const ASK_TIMEOUT_MS = 3000;
  const NOT_FOUND_NOTE = 'This streamed video’s files aren’t in the page data seen so far. Reload the page with this panel open, then Alt+click it again.';
  const NOT_FOUND_PICKER_NOTE = 'This streamed video’s files aren’t in the page data seen so far. Reload the page with this panel open, then try again.';
  const LIVE_NOTE = 'This is a live stream. Live streams can’t be collected.';
  const NOT_LOADED_NOTE = 'This video hasn’t loaded yet. Play it for a moment, then Alt+click it again.';
  const NOT_LOADED_PICKER_NOTE = 'This video hasn’t loaded yet. Play it for a moment, then try again.';

  /**
   * Ids that may name the clicked video in page data: from the links in its
   * own post (the largest box around it that holds no other video), from the
   * links of the posts around that, and from the page URL.
   */
  function linkTokens(el) {
    const partsOf = (url) => {
      try {
        const u = new URL(url, location.href);
        return [...u.pathname.split('/'), ...u.searchParams.values()].filter((p) => p.length >= 5);
      } catch { return []; }
    };
    const own = new Set();
    const others = new Set();
    const linksIn = (box) => (box instanceof HTMLAnchorElement ? [box, ...box.querySelectorAll('a[href]')] : box.querySelectorAll('a[href]'));
    let post = el;
    while (post.parentElement && post.parentElement.querySelectorAll('video').length <= 1) post = post.parentElement;
    const page = partsOf(location.href);
    // The only video on the page: its "post" would be the whole page, and its
    // own link can't be told from a sidebar's. So links count neither way
    // there; the page address, the length and the fetched files decide.
    if (!post.parentElement) return { own: [], others: [], page };
    // A post that is itself a link (a card) counts its own link.
    for (const a of linksIn(post)) for (const p of partsOf(a.href)) own.add(p);
    let box = post.parentElement;
    for (let depth = 0; box && depth < 14 && others.size < 300; depth++, box = box.parentElement) {
      for (const a of linksIn(box)) for (const p of partsOf(a.href)) if (!own.has(p)) others.add(p);
    }
    return { own: [...own], others: [...others], page };
  }

  /**
   * Long numbers in the id of the nearest element around the video that has
   * one: players are often named after their post. A box that holds other
   * videos too isn't the player.
   */
  function findPlayerContainer(el) {
    for (let box = el; box && box.querySelectorAll('video').length <= 1; box = box.parentElement) {
      if (box.getAttribute('id')?.match(/\d{8,}/g)) return box;
    }
    return null;
  }

  function playerIds(el) {
    let box;
    if (playerContainer.has(el)) {
      box = playerContainer.get(el);
      if (box ? (!box.isConnected || (box !== el && !box.contains(el))) : !el.isConnected) {
        box = findPlayerContainer(el);
        playerContainer.set(el, box);
      }
    } else {
      box = findPlayerContainer(el);
      playerContainer.set(el, box);
    }
    return box?.getAttribute('id')?.match(/\d{8,}/g) || [];
  }

  const STILL_SIZE = 320;
  const STILL_DEFER_MAX = SCAN_MAX_ITEMS;
  let stillBatchSeq = 0;
  let cancelStillWait = null;

  function cancelPendingStills() {
    stillBatchSeq++;
    if (cancelStillWait) {
      const cancel = cancelStillWait;
      cancelStillWait = null;
      cancel();
    }
  }

  function yieldMacrotask() {
    return new Promise((resolve) => {
      const finish = () => {
        cancelStillWait = null;
        resolve();
      };
      const t = setTimeout(finish, 0);
      cancelStillWait = () => {
        clearTimeout(t);
        resolve();
      };
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve) => {
      try {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      } catch {
        resolve('');
      }
    });
  }

  /** What the video shows now, as a small JPEG data URL; '' when the page may not read its pixels. */
  function stillOf(video) {
    try {
      const { videoWidth: w, videoHeight: h } = video;
      if (!w) return ''; // nothing loaded yet
      const scale = Math.min(1, STILL_SIZE / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.8);
    } catch { return ''; }
  }

  /** Asynchronous fallback still encoder for posterless picker videos. */
  async function stillOfAsync(video) {
    try {
      if (!video || !video.isConnected) return '';
      const { videoWidth: w, videoHeight: h } = video;
      if (!w || !h) return '';
      const scale = Math.min(1, STILL_SIZE / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext?.('2d');
      if (!ctx) return '';
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      if (typeof canvas.toBlob === 'function') {
        const blob = await new Promise((resolve) => {
          try {
            canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.8);
          } catch {
            resolve(null);
          }
        });
        if (!blob || typeof FileReader !== 'function') return '';
        return await blobToDataUrl(blob);
      }
      return typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/jpeg', 0.8) : '';
    } catch {
      return '';
    }
  }

  /** Captures fallback stills one at a time off the synchronous scan path, prioritizing viewport and posterless videos. */
  async function captureDeferredStills(entries, requestId) {
    if (!entries.length) return;
    const batchId = ++stillBatchSeq;
    const prioritized = [
      ...entries.filter((entry) => entry.inViewport && !entry.hasPoster),
      ...entries.filter((entry) => entry.inViewport && entry.hasPoster),
      ...entries.filter((entry) => !entry.inViewport && !entry.hasPoster),
      ...entries.filter((entry) => !entry.inViewport && entry.hasPoster),
    ].slice(0, STILL_DEFER_MAX);

    for (const { id, el } of prioritized) {
      await yieldMacrotask();
      if (disconnected || batchId !== stillBatchSeq) return;
      if (!el.isConnected) continue;
      const previewUrl = await stillOfAsync(el);
      if (disconnected || batchId !== stillBatchSeq) return;
      if (!previewUrl || !el.isConnected) continue;
      try {
        port.postMessage({ type: 'scan-preview', requestId, id, previewUrl });
      } catch {
        return;
      }
    }
  }

  /** Asks the video data hook for a streamed video's files; null when it has no answer. */
  function askVideoData(video) {
    return new Promise((resolve) => {
      const id = `${Date.now()}-${Math.random()}`;
      const finish = (parts) => {
        removeEventListener('tid-video-answer', onAnswer);
        clearTimeout(timer);
        resolve(parts);
      };
      function onAnswer(e) {
        let answer;
        try { answer = JSON.parse(e.detail); } catch { return; }
        if (answer?.id === id) finish(validateVideoParts(answer.parts, location.href));
      }
      const timer = setTimeout(() => finish(null), ASK_TIMEOUT_MS);
      addEventListener('tid-video-answer', onAnswer);
      dispatchEvent(new CustomEvent('tid-video-query', { detail: JSON.stringify({ id, duration: video.duration, player: playerIds(video), ...linkTokens(video) }) }));
    });
  }

  /** Loads the URL as an image, as the page itself would, to read its real size. */
  function measure(c, token) {
    return new Promise((resolve) => {
      if (token?.aborted) return resolve();
      const im = new Image();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        clearInterval(poll);
        im.onload = im.onerror = null;
        resolve();
      };
      const readSize = () => {
        if (im.naturalWidth > 0 && im.naturalHeight > 0) {
          c.width = im.naturalWidth;
          c.height = im.naturalHeight;
          const incomplete = !im.complete;
          done();
          if (incomplete) im.src = '';
          return true;
        }
        return false;
      };
      const t = setTimeout(done, MEASURE_TIMEOUT_MS);
      const poll = setInterval(readSize, MEASURE_POLL_MS);
      token?.onAbort(() => {
        if (settled) return;
        done();
        im.src = '';
      });
      im.onload = () => {
        if (!readSize()) done();
      };
      im.onerror = done;
      im.src = c.url;
      readSize();
    });
  }

  // ------------------------------------------------------------ clicks
  function swallow(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  /** Shared pick and unpick pipeline used by pointer Alt+click and sidepanel toggle-item. */
  async function toggleMediaHit(hit, { fromPicker = false, id = null, requestId = null } = {}) {
    const reportError = (text) => {
      if (fromPicker) {
        port.postMessage({ type: 'picker-status', requestId, id, status: 'error', text });
      } else {
        note(text);
      }
    };
    const known = urlOf.get(hit.el);
    if (known && picked.get(known) === hit.el && stillShows(hit.el, known)) {
      // Not answered by the panel yet: a quick second click is ignored, so a
      // double-click doesn't add and then remove it.
      if (!(known in labels)) {
        if (fromPicker) {
          port.postMessage({
            type: 'picker-status',
            requestId,
            id,
            status: 'busy',
            text: 'This item is still being added. Try again in a moment.',
          });
        }
        return;
      }
      // The badge goes when the panel's labels drop it: a busy panel keeps the photo.
      port.postMessage({ type: 'unpick', url: known, itemId: id, requestId });
      return;
    }
    if (fromPicker && hit.candidates) {
      const matched = hit.candidates.find((c) => c.url in labels);
      if (matched) {
        port.postMessage({ type: 'unpick', url: matched.url, itemId: id, requestId });
        return;
      }
    }
    if (hit.streamed && !Number.isFinite(hit.el.duration)) {
      // NaN: nothing loaded yet; Infinity: a live stream. Neither can be found by its length.
      reportError(hit.el.duration === Infinity ? LIVE_NOTE : (fromPicker ? NOT_LOADED_PICKER_NOTE : NOT_LOADED_NOTE));
      return;
    }
    // A quick second Alt+click while the first is still measuring is ignored,
    // so a double-click doesn't add and then remove the photo.
    if (measuring.has(hit.el)) {
      if (fromPicker) {
        port.postMessage({
          type: 'picker-status',
          requestId,
          id,
          status: 'busy',
          text: 'Still checking this item’s sizes. Try again in a moment.',
        });
      }
      return;
    }
    measuring.add(hit.el);
    flash(hit.el);
    const isVideo = hit.streamed || hit.video;
    const shown = shownIn(hit.el);
    const still = isVideo ? stillOf(hit.el) : '';
    const placeholder = `pending:${Math.random()}`;
    picked.set(placeholder, hit.el);
    pending.add(placeholder);
    syncTimer();
    scheduleDraw();
    let best = null;
    if (hit.streamed) {
      const parts = await askVideoData(hit.el);
      if (parts) best = { url: parts.video, audio: parts.audio, width: parts.width, height: parts.height };
    } else if (hit.video) {
      // A video plays one file; there are no sizes to compare.
      best = chooseLargest(hit.candidates);
    } else {
      best = await probeCandidates(hit.candidates, measure, { timeoutMs: MEASURE_TIMEOUT_MS, stallMs: PROBE_STALL_MS });
    }
    measuring.delete(hit.el);
    picked.delete(placeholder);
    pending.delete(placeholder);
    if (!best) {
      if (hit.streamed) reportError(fromPicker ? NOT_FOUND_PICKER_NOTE : NOT_FOUND_NOTE);
      else if (fromPicker) reportError('Could not read this item from the page.');
      syncTimer();
      scheduleDraw();
      return;
    }
    // A second Alt+click on another element showing the same photo removes it
    // (the panel decides, since it knows every photo collected).
    picked.set(best.url, hit.el);
    urlOf.set(hit.el, best.url);
    shownFor.set(best.url, shown);
    syncTimer();
    scheduleDraw();
    port.postMessage({
      type: 'pick',
      // 'streamed': url is the best video file, audio its audio file (or null when the video file has sound).
      kind: hit.streamed ? 'streamed' : hit.video ? 'video' : 'image',
      audio: best.audio ?? null,
      url: best.url,
      width: best.width,
      height: best.height,
      // For a tile that can't play the file itself.
      shown: isVideo ? {
        still, duration: hit.el.duration, width: best.width || hit.el.videoWidth, height: best.height || hit.el.videoHeight,
      } : null,
      pageTitle: document.title,
      pageUrl: location.href,
      itemId: id,
      requestId,
    });
  }

  // Only the user's own clicks count: a page can make click events of its own,
  // and must not be able to collect files with them.
  async function onClick(e) {
    if (!e.isTrusted || !e.altKey || e.button !== 0) return;
    swallow(e);
    lastPoint = { x: e.clientX, y: e.clientY };
    playerContainer = new WeakMap();
    const hit = imageAt(e.clientX, e.clientY);
    if (!hit) {
      note('No image here.');
      return;
    }
    await toggleMediaHit(hit);
  }

  function onOther(e) {
    if (e.isTrusted && e.altKey) swallow(e);
  }

  window.addEventListener('click', onClick, true);
  for (const t of BLOCKED) window.addEventListener(t, onOther, true);
  addEventListener('scroll', onViewportChange, { capture: true, passive: true });
  addEventListener('resize', onViewportChange, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);

  port.onMessage.addListener((msg) => {
    if (msg?.type === 'labels') {
      const listed = labels;
      labels = msg.labels || {};
      // Photos the panel had and no longer has (removed there, cleared, or
      // removed by an Alt+click, also one this page made after a reload) lose
      // their badge. A pick the panel has not answered yet is kept.
      for (const url of [...picked.keys()]) {
        if (url in listed && !(url in labels)) picked.delete(url);
      }
      syncTimer();
      scheduleDraw();
    } else if (msg?.type === 'refused') {
      picked.delete(msg.url);
      syncTimer();
      scheduleDraw();
      note(msg.text);
    } else if (msg?.type === 'note') {
      note(msg.text);
    } else if (msg?.type === 'scan-page') {
      cancelPendingStills();
      playerContainer = new WeakMap();
      const { pendingStills, ...result } = scanPage();
      port.postMessage({ type: 'scan-result', requestId: msg.requestId, ...result });
      if (pendingStills.length) void captureDeferredStills(pendingStills, msg.requestId);
    } else if (msg?.type === 'highlight-item') {
      highlightItem(msg.id ?? null);
    } else if (msg?.type === 'toggle-item') {
      playerContainer = new WeakMap();
      const entry = scannedItems.get(msg.id);
      if (!entry || !entry.el.isConnected) {
        port.postMessage({
          type: 'picker-status',
          requestId: msg.requestId,
          id: msg.id,
          status: 'stale',
          text: 'That item is no longer on the page. Activate Refresh list to update the list.',
        });
        return;
      }
      const freshHit = resolveMediaElement(entry.el) || entry.hit;
      entry.hit = freshHit;
      void toggleMediaHit(freshHit, { fromPicker: true, id: msg.id, requestId: msg.requestId });
    }
  });

  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    disconnected = true;
    cancelPendingStills();
    highlightedEl = null;
    focusRing = null;
    focusRingState = { visible: false, left: '', top: '', width: '', height: '' };
    scannedItems.clear();
    // The panel closed (or this page went into the back/forward cache): stop catching clicks and remove everything this script added.
    window.removeEventListener('click', onClick, true);
    for (const t of BLOCKED) window.removeEventListener(t, onOther, true);
    removeEventListener('scroll', onViewportChange, { capture: true });
    removeEventListener('resize', onViewportChange);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (timer) {
      clearInterval(timer);
      timer = 0;
    }
    clearInterval(aliveTimer);
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    host.remove();
    announcer.destroy();
    // Collect mode is over: the video data hook restores the page's fetch and XHR.
    dispatchEvent(new CustomEvent('tid-video-stop'));
    globalThis.__tidCollectActive = false;
  });
})();
