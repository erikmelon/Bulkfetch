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
// A <video> that plays a file is collected as that file; a streamed one
// (blob:, data:, srcObject) is not yet, and gets a note.
//
// Not an ES module: injected files are classic scripts. The pure helpers are
// exposed for the unit tests when the file runs outside an extension.
(() => {
  /** Absolute URL, or the input unchanged when it cannot be parsed. */
  function absUrl(u, base) {
    try { return new URL(u, base).href; } catch { return u; }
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

  /**
   * The file a <video> plays: a page URL, a stream (blob:, data:, srcObject),
   * or null when it has no source at all.
   * @param {{currentSrc: string, sources: (string|null)[], srcObject?: boolean}} v
   *   sources: the src of each <source> child, in order
   * @returns {{url: string} | {streamed: true} | null}
   */
  function videoFile(v, base) {
    if (v.srcObject) return { streamed: true };
    // What plays wins. When Chrome can play none of the <source> files,
    // currentSrc stays empty and the first one is still worth saving.
    const url = v.currentSrc || v.sources.find(Boolean);
    if (!url) return null;
    if (/^(blob|data):/i.test(url)) return { streamed: true };
    return { url: absUrl(url, base) };
  }

  const api = { parseSrcset, originalVariants, chooseLargest, videoFile };
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) {
    globalThis.TidCollectTest = api;
    return;
  }
  if (globalThis.__tidCollectActive) return;
  globalThis.__tidCollectActive = true;

  const MEASURE_TIMEOUT_MS = 15_000;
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
  /** url -> badge text from the panel ("3", "…", "–", "!") */
  let labels = {};
  /** urls the panel has listed at least once */
  const confirmed = new Set();
  const pending = new Set();
  const measuring = new WeakSet();

  // ------------------------------------------------------------ overlay (badges, notes)
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    .b { position: fixed; min-width: 24px; height: 24px; padding: 0 7px; box-sizing: border-box;
         border-radius: 12px; background: #2563eb; color: #fff; font: 600 13px/24px system-ui, sans-serif;
         text-align: center; box-shadow: 0 1px 5px rgba(0,0,0,.45); border: 2px solid #fff; }
    .b.muted { background: #5f6673; }
    .b.err { background: #c62828; }
    .flash { position: fixed; border: 3px solid #2563eb; border-radius: 4px; box-sizing: border-box;
             transition: opacity .5s; }
    .note { position: fixed; max-width: 280px; padding: 6px 10px; border-radius: 6px;
            background: rgba(20,22,26,.92); color: #fff; font: 13px/1.35 system-ui, sans-serif; }
  </style>`;
  document.documentElement.append(host);
  const badges = new Map();

  function topmostAt(el) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1);
    const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 40), 1), innerHeight - 1);
    // Clipped elements (carousel slides off to the side) are not hit here.
    return document.elementsFromPoint(x, y).includes(el);
  }

  function drawBadges() {
    const wanted = new Map();
    for (const [url, el] of picked) {
      const text = pending.has(url) ? '…' : labels[url];
      if (text) wanted.set(url, { el, text });
    }
    for (const [url, b] of badges) {
      if (!wanted.has(url)) {
        b.remove();
        badges.delete(url);
      }
    }
    for (const [url, { el, text }] of wanted) {
      let b = badges.get(url);
      if (!b) {
        b = document.createElement('div');
        b.className = 'b';
        root.append(b);
        badges.set(url, b);
      }
      b.textContent = text;
      b.classList.toggle('muted', text === '–' || text === '…');
      b.classList.toggle('err', text === '!');
      const visible = el.isConnected && topmostAt(el);
      b.hidden = !visible;
      if (visible) {
        const r = el.getBoundingClientRect();
        b.style.left = `${Math.max(r.left, 0) + 8}px`;
        b.style.top = `${Math.max(r.top, 0) + 8}px`;
      }
    }
  }

  let frame = 0;
  const scheduleDraw = () => {
    // Hidden tabs get no animation frames; draw at once so the badges are
    // right when the tab is shown again.
    if (document.hidden) drawBadges();
    else if (!frame) frame = requestAnimationFrame(() => { frame = 0; drawBadges(); });
  };
  // Pages that build themselves with scripts move images without scrolling, so redraw now and then too.
  const timer = setInterval(scheduleDraw, 500);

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
  function note(text, point = lastPoint) {
    const n = document.createElement('div');
    n.className = 'note';
    n.textContent = text;
    n.style.left = `${Math.min(point.x + 12, innerWidth - 300)}px`;
    n.style.top = `${Math.min(point.y + 12, innerHeight - 60)}px`;
    root.append(n);
    setTimeout(() => n.remove(), 3500);
  }

  // ------------------------------------------------------------ finding the image
  /** The image element under the point and every URL the page offers for it. */
  function imageAt(x, y) {
    const base = document.baseURI;
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === host) continue;
      const found = new Map();
      const add = (url, shown = false) => {
        if (!url || /^(data|blob):/i.test(url)) return;
        const u = absUrl(url, base);
        const c = found.get(u);
        if (c) c.shown ||= shown;
        else found.set(u, { url: u, shown, width: 0, height: 0 });
      };
      if (el instanceof HTMLImageElement) {
        for (const c of parseSrcset(el.getAttribute('srcset'), base)) add(c.url);
        const pic = el.closest('picture');
        if (pic) {
          for (const s of pic.querySelectorAll('source')) {
            for (const c of parseSrcset(s.getAttribute('srcset'), base)) add(c.url);
          }
        }
        add(el.getAttribute('src'));
        add(el.currentSrc, true);
      } else if (el instanceof HTMLVideoElement) {
        const file = videoFile({
          currentSrc: el.currentSrc,
          sources: [...el.querySelectorAll('source')].map((s) => s.getAttribute('src')),
          srcObject: !!el.srcObject,
        }, base);
        // A streamed video is the click's target: don't take the poster behind it.
        if (file?.streamed) return { el, streamed: true };
        // The panel's tile reads the video's size itself.
        if (file) return { el, video: true, candidates: [{ url: file.url, shown: true, width: 0, height: 0 }] };
      } else if (el instanceof SVGImageElement) {
        add(el.href.baseVal, true);
      } else {
        const bg = getComputedStyle(el).backgroundImage;
        if (bg && bg !== 'none') for (const m of bg.matchAll(/url\(["']?(.*?)["']?\)/g)) add(m[1], true);
      }
      if (!found.size) continue;
      for (const c of [...found.values()]) for (const v of originalVariants(c.url)) add(v);
      return { el, candidates: [...found.values()] };
    }
    return null;
  }

  /** Loads the URL as an image, as the page itself would, to read its real size. */
  function measure(c) {
    return new Promise((resolve) => {
      const im = new Image();
      const done = () => {
        clearTimeout(t);
        im.onload = im.onerror = null;
        resolve();
      };
      const t = setTimeout(done, MEASURE_TIMEOUT_MS);
      im.onload = () => {
        c.width = im.naturalWidth;
        c.height = im.naturalHeight;
        done();
      };
      im.onerror = done;
      im.src = c.url;
    });
  }

  // ------------------------------------------------------------ clicks
  function swallow(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  async function onClick(e) {
    if (!e.altKey || e.button !== 0) return;
    swallow(e);
    lastPoint = { x: e.clientX, y: e.clientY };
    const hit = imageAt(e.clientX, e.clientY);
    if (!hit) {
      note('No image here.');
      return;
    }
    if (hit.streamed) {
      note('This video is streamed, not played from a file, so it can’t be collected yet.');
      return;
    }
    const known = urlOf.get(hit.el);
    if (known && picked.get(known) === hit.el) {
      // Not answered by the panel yet: a quick second click is ignored, so a
      // double-click doesn't add and then remove it.
      if (!(known in labels)) return;
      picked.delete(known);
      confirmed.delete(known);
      scheduleDraw();
      port.postMessage({ type: 'unpick', url: known });
      return;
    }
    // A quick second Alt+click while the first is still measuring is ignored,
    // so a double-click doesn't add and then remove the photo.
    if (measuring.has(hit.el)) return;
    measuring.add(hit.el);
    flash(hit.el);
    const placeholder = `pending:${Math.random()}`;
    picked.set(placeholder, hit.el);
    pending.add(placeholder);
    scheduleDraw();
    // A video plays one file; there are no sizes to compare.
    if (!hit.video) await Promise.all(hit.candidates.map(measure));
    measuring.delete(hit.el);
    picked.delete(placeholder);
    pending.delete(placeholder);
    const best = chooseLargest(hit.candidates);
    if (!best) {
      scheduleDraw();
      return;
    }
    // A second Alt+click on another element showing the same photo removes it
    // (the panel decides, since it knows every photo collected).
    picked.set(best.url, hit.el);
    urlOf.set(hit.el, best.url);
    scheduleDraw();
    port.postMessage({
      type: 'pick',
      kind: hit.video ? 'video' : 'image',
      url: best.url,
      width: best.width,
      height: best.height,
      pageTitle: document.title,
      pageUrl: location.href,
    });
  }

  function onOther(e) {
    if (e.altKey) swallow(e);
  }

  window.addEventListener('click', onClick, true);
  for (const t of BLOCKED) window.addEventListener(t, onOther, true);
  addEventListener('scroll', scheduleDraw, { capture: true, passive: true });
  addEventListener('resize', scheduleDraw, { passive: true });

  port.onMessage.addListener((msg) => {
    if (msg?.type === 'labels') {
      labels = msg.labels || {};
      // Photos the panel had and no longer has (removed there, or cleared) lose
      // their badge. A pick the panel has not answered yet is kept.
      for (const url of [...picked.keys()]) {
        if (url in labels) confirmed.add(url);
        else if (confirmed.has(url)) {
          picked.delete(url);
          confirmed.delete(url);
        }
      }
      scheduleDraw();
    } else if (msg?.type === 'refused') {
      picked.delete(msg.url);
      scheduleDraw();
      note(msg.text);
    } else if (msg?.type === 'note') {
      note(msg.text);
    }
  });

  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    // The panel closed (or this page went into the back/forward cache): stop catching clicks and remove everything this script added.
    window.removeEventListener('click', onClick, true);
    for (const t of BLOCKED) window.removeEventListener(t, onOther, true);
    removeEventListener('scroll', scheduleDraw, { capture: true });
    removeEventListener('resize', scheduleDraw);
    clearInterval(timer);
    if (frame) cancelAnimationFrame(frame);
    host.remove();
    globalThis.__tidCollectActive = false;
  });
})();
