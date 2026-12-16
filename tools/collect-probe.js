// Collect-mode probe. Paste into the DevTools console on Instagram, Facebook
// or VSCO, then Alt+click a photo. For the image under the pointer (even
// under an invisible overlay) it lists every size the page offers, loads
// each one to measure its real pixel size, and shows the largest.
//
//   Alt+click a photo   probe it (the site never sees the click, so no likes)
//   __probeReport()     one line per probed photo, for comparing sites
//   __probeStop()       remove the probe
//
// Nothing is downloaded to disk and nothing is sent anywhere.
(() => {
  if (window.__probeStop) window.__probeStop();
  const results = [];

  const abs = (u) => {
    try { return new URL(u, document.baseURI).href; } catch { return u; }
  };

  // Split at commas that start a new URL: Instagram writes "a 1080w,b 750w".
  const parseSrcset = (s) => (s || '')
    .split(/,(?=\s*(?:https?:|\/\/|\/|data:))/)
    .map((part) => part.trim().split(/\s+/))
    .filter(([u]) => u)
    .map(([u, d = '']) => ({ url: abs(u), descriptor: d }));

  // The one URL rule from the brainstorm: VSCO's original is the URL without ?w=.
  const ruleVariants = (url) => {
    try {
      const u = new URL(url);
      if (/^(im|img|i)\.vsco\.co$/i.test(u.hostname) && u.search) {
        u.search = '';
        return [u.href];
      }
    } catch { /* not a URL */ }
    return [];
  };

  function candidatesAt(x, y) {
    const found = new Map();
    let target = null;
    const add = (url, source, descriptor = '') => {
      if (!url || url.startsWith('data:') || url.startsWith('blob:')) return;
      const u = abs(url);
      const c = found.get(u);
      if (c) {
        c.source += `, ${source}`;
        c.descriptor ||= descriptor;
      } else {
        found.set(u, { url: u, source, descriptor });
      }
    };
    for (const el of document.elementsFromPoint(x, y)) {
      if (el instanceof HTMLImageElement) {
        target ||= el;
        for (const c of parseSrcset(el.getAttribute('srcset'))) add(c.url, 'srcset', c.descriptor);
        const pic = el.closest('picture');
        if (pic) {
          for (const s of pic.querySelectorAll('source')) {
            for (const c of parseSrcset(s.getAttribute('srcset'))) add(c.url, 'picture', c.descriptor);
          }
        }
        add(el.getAttribute('src'), 'src');
        add(el.currentSrc, 'SHOWN');
      } else if (el instanceof HTMLVideoElement) {
        add(el.getAttribute('poster'), 'video poster');
      } else if (el instanceof SVGImageElement) {
        add(el.href.baseVal, 'svg image');
      }
      const bg = getComputedStyle(el).backgroundImage;
      for (const m of bg.matchAll(/url\(["']?(.*?)["']?\)/g)) {
        target ||= el;
        add(m[1], 'css background');
      }
    }
    for (const c of [...found.values()]) {
      for (const v of ruleVariants(c.url)) add(v, 'VSCO rule (no ?w=)');
    }
    return { target, candidates: [...found.values()] };
  }

  // Loads the URL as an image (as the page itself would) to read its real size.
  const measure = (url) => new Promise((resolve) => {
    const im = new Image();
    const timer = setTimeout(() => resolve(null), 15000);
    im.onload = () => { clearTimeout(timer); resolve({ w: im.naturalWidth, h: im.naturalHeight }); };
    im.onerror = () => { clearTimeout(timer); resolve(null); };
    im.src = url;
  });

  const px = (m) => (m ? `${m.w}×${m.h}` : 'failed');
  const short = (u) => (u.length > 90 ? `${u.slice(0, 60)}…${u.slice(-25)}` : u);

  function flash(el) {
    if (!el) return;
    const old = el.style.outline;
    el.style.outline = '4px solid #2f80ed';
    setTimeout(() => { el.style.outline = old; }, 800);
  }

  async function probe(x, y) {
    const { target, candidates } = candidatesAt(x, y);
    flash(target);
    const site = location.hostname.replace(/^www\./, '');
    if (!candidates.length) {
      console.warn(`[probe] ${site}: no image found under the pointer`);
      return;
    }
    const sizes = await Promise.all(candidates.map((c) => measure(c.url)));
    const rows = candidates
      .map((c, i) => ({ ...c, size: sizes[i], area: sizes[i] ? sizes[i].w * sizes[i].h : -1 }))
      .sort((a, b) => b.area - a.area);
    const best = rows[0];
    const shown = rows.find((r) => r.source.includes('SHOWN'));
    console.group(`[probe] ${site}: largest ${px(best.size)} (${best.source}${best.descriptor ? ' ' + best.descriptor : ''})` +
      `, shown ${shown ? px(shown.size) : '?'}`);
    console.table(rows.map((r) => ({ size: px(r.size), source: r.source, descriptor: r.descriptor, url: short(r.url) })));
    console.log('largest:', best.url);
    console.groupEnd();
    results.push({
      site,
      largest: px(best.size),
      from: best.source,
      shown: shown ? px(shown.size) : '?',
      options: rows.length,
      page: location.href,
    });
  }

  const onClick = (e) => {
    if (!e.altKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    probe(e.clientX, e.clientY).catch((err) => console.error('[probe]', err));
  };
  // Swallow every other Alt+mouse event too, so the site can't treat two
  // probes as a double-click (an Instagram like) or start a drag.
  const block = (e) => {
    if (!e.altKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'auxclick'];

  window.addEventListener('click', onClick, true);
  for (const t of blocked) window.addEventListener(t, block, true);

  window.__probeReport = () => console.table(results);
  window.__probeStop = () => {
    window.removeEventListener('click', onClick, true);
    for (const t of blocked) window.removeEventListener(t, block, true);
    delete window.__probeStop;
    delete window.__probeReport;
    console.log('[probe] removed');
  };
  console.log('[probe] ready: Alt+click a photo. __probeReport() for a summary, __probeStop() to remove.');
})();
