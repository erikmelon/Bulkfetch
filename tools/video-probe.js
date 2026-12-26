// Video probe. Paste into the DevTools console on a page with videos, scroll
// on to videos that load after the paste (so the probe sees their data), let
// one play for a few seconds, then Alt+click it. The probe pauses the other
// videos, jumps the clicked one forward so it fetches more, watches for six
// seconds, then reports how the page plays that video and what a downloader
// would have to fetch:
//
//   - the <video> element: its src, <source> children, poster, size, and
//     whether the src is a blob: URL (Media Source Extensions: the page feeds
//     the player pieces it fetched itself) or a plain file URL;
//   - the media files the video fetched in those six seconds, with the
//     byte-range pieces of one file grouped together;
//   - for each file: its type, full size, picture size, and whether it holds
//     video, audio or both (read from the first 256 KB), or an HLS/DASH
//     playlist;
//   - video file URLs found in the page's own data (inline scripts, and
//     fetch/XHR responses received after the probe was pasted), and whether
//     the clicked video's files appear there in a list of its qualities
//     (a DASH manifest), with the best quality and the single-file URLs
//     (with sound?) stored next to it.
//
//   Alt+click a video      probe it (the site never sees the click)
//   __videoReport()        one line per probed video, for comparing sites
//   __videoData(n = 15)    inspect up to n video URLs found in page data
//   __videoInspect(url)    inspect one URL
//   __videoStop()          remove the probe
//
// It only reads URLs the page itself uses (the first 256 KB of each media
// file it inspects). Nothing is saved and nothing is sent anywhere else.
(() => {
  if (window.__videoStop) window.__videoStop();
  const results = [];
  const dataUrls = new Map(); // url -> {key, from}
  const ownFetches = new Map(); // url -> how many times the probe fetched it
  let manifestsInData = 0;
  // Structured page data: objects that list a video's qualities (a DASH
  // manifest, or an array of {base_url, width, ...}), with the single-file
  // URLs found next to them. Used to find the clicked video's best quality.
  const mediaObjects = [];
  const fileNames = new Map(); // media file name -> where it was seen
  performance.setResourceTimingBufferSize(20000);

  const MEDIA_PATH = /\.(mp4|m4v|m4s|m4a|webm|mov|ts|m3u8|mpd)$/i;
  const RANGE_PARAMS = ['bytestart', 'byteend', 'range', 'byterange'];
  const HEAD_BYTES = 256 * 1024;
  const WATCH_MS = 6000;

  const short = (u) => (u.length > 100 ? `${u.slice(0, 64)}…${u.slice(-30)}` : u);
  const mb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
  const pathOf = (url) => { try { return new URL(url).pathname; } catch { return url; } };
  const looksLikeMedia = (url) => MEDIA_PATH.test(pathOf(url));

  // Drops byte-range query parameters, so the pieces of one file group together.
  const fileKey = (url) => {
    try {
      const u = new URL(url);
      for (const p of RANGE_PARAMS) u.searchParams.delete(p);
      return u.href;
    } catch { return url; }
  };
  const fileName = (url) => {
    try { return decodeURIComponent(new URL(url.replace(/&amp;/g, '&'), location.href).pathname.split('/').pop()); } catch { return ''; }
  };
  const hasRangeParam = (url) => {
    try { const u = new URL(url); return RANGE_PARAMS.some((p) => u.searchParams.has(p)); } catch { return false; }
  };

  // ---- Page data: URLs of video files the page's own data mentions.
  const URL_VALUE = /"(\w+)"\s*:\s*"((?:https?:)?(?:\\\/|\/){2}[^"\s]+)"/g;
  const CONTEXT_KEY = /"(\w*(?:video|playable|browser_native|progressive|hls|dash|stream)\w*)"/gi;
  // DASH manifest XML, read with regular expressions (no DOMParser, which a
  // page's Trusted Types policy may block).
  const attr = (tag, name) => (new RegExp(`\\b${name}="([^"]*)"`).exec(tag) || [])[1] || '';
  function parseMpd(xml) {
    const reps = [];
    for (const set of xml.matchAll(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g)) {
      const setMime = attr(set[1], 'mimeType') || attr(set[1], 'contentType');
      for (const r of set[2].matchAll(/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/g)) {
        const mime = attr(r[1], 'mimeType') || setMime;
        const w = Number(attr(r[1], 'width')) || 0;
        const h = Number(attr(r[1], 'height')) || 0;
        const url = ((/<BaseURL>([^<]*)<\/BaseURL>/.exec(r[2]) || [])[1] || '').replace(/&amp;/g, '&').trim();
        reps.push({ kind: /audio/i.test(mime) ? 'audio' : (w || /video/i.test(mime)) ? 'video' : '?', w, h, bw: Number(attr(r[1], 'bandwidth')) || 0, url, name: fileName(url) });
      }
    }
    return reps;
  }
  const isMediaUrl = (v) => typeof v === 'string' && /^https?:/.test(v) && looksLikeMedia(v);
  // Single-file URLs in an object: string fields, or arrays of {url|..._url}.
  function singleFiles(node) {
    const out = [];
    if (!node || typeof node !== 'object' || Array.isArray(node)) return out;
    for (const [k, v] of Object.entries(node)) {
      if (isMediaUrl(v)) out.push({ key: k, url: v, w: 0, h: 0 });
      else if (Array.isArray(v)) {
        for (const x of v) {
          if (!x || typeof x !== 'object' || x.base_url) continue;
          for (const [k2, v2] of Object.entries(x)) {
            if (isMediaUrl(v2)) out.push({ key: `${k}[].${k2}`, url: v2, w: Number(x.width) || 0, h: Number(x.height) || 0 });
          }
        }
      }
    }
    return out;
  }
  // Durations (seconds) and ids in an object, to tie a quality list to the
  // clicked video without seeing its network requests.
  const DURATION_KEY = /duration|length_in_second/i;
  const ID_KEY = /^(id|pk|code|shortcode|video_id|media_id|videoId|mediaId)$/;
  function metaOf(objs) {
    const durations = new Set();
    const ids = new Set();
    for (const o of objs) {
      if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
      for (const [k, v] of Object.entries(o)) {
        if (DURATION_KEY.test(k) && typeof v === 'number' && v > 0) {
          durations.add(/ms|milli/i.test(k) ? v / 1000 : v);
        } else if (ID_KEY.test(k) && (typeof v === 'string' || typeof v === 'number') && String(v).length >= 5) {
          ids.add(String(v));
        }
      }
    }
    return { durations: [...durations], ids: [...ids] };
  }
  const mpdDuration = (xml) => {
    const m = /mediaPresentationDuration="PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?"/.exec(xml);
    return m ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) : 0;
  };
  function walk(node, parent, from, depth = 0, chain = []) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) { for (const x of node) walk(x, parent, from, depth + 1, chain); return; }
    const ancestors = [node, ...chain].slice(0, 5);
    for (const [k, v] of Object.entries(node)) {
      let reps = null;
      let xmlDuration = 0;
      if (typeof v === 'string' && /^\s*(<\?xml|<MPD)/.test(v)) { reps = parseMpd(v); xmlDuration = mpdDuration(v); }
      else if (Array.isArray(v) && v.length && v.every((x) => x && typeof x.base_url === 'string')) {
        reps = v.map((x) => {
          const mime = x.mime_type || x.mimeType || x.content_type || '';
          const w = Number(x.width) || 0;
          return { kind: /audio/i.test(mime) ? 'audio' : (w || /video/i.test(mime)) ? 'video' : '?', w, h: Number(x.height) || 0, bw: Number(x.bandwidth || x.bitrate) || 0, url: x.base_url, name: fileName(x.base_url) };
        });
      }
      if (reps && reps.length) {
        const singles = [...singleFiles(node), ...singleFiles(parent)].filter((f) => !reps.some((r) => r.name === fileName(f.url)));
        const meta = metaOf(ancestors);
        if (xmlDuration) meta.durations.push(xmlDuration);
        mediaObjects.push({ from, key: k, reps, singles, ...meta });
      }
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, node, from, depth + 1, ancestors);
  }
  function parseJson(text, from) {
    const body = text.replace(/^\s*for \(;;\);/, '');
    try { walk(JSON.parse(body), null, from); return; } catch { /* maybe one object per line */ }
    for (const line of body.split('\n')) {
      if (!/^\s*[{[]/.test(line)) continue;
      try { walk(JSON.parse(line), null, from); } catch { /* not JSON */ }
    }
  }

  function scanText(text, from) {
    if (!text || text.length < 20) return;
    manifestsInData += (text.match(/"\w*dash_manifest\w*"\s*:\s*"</g) || []).length;
    for (const m of text.matchAll(/[A-Za-z0-9_-]{16,}\.(?:mp4|m4s|m4a|m4v|webm)/g)) {
      if (!fileNames.has(m[0])) fileNames.set(m[0], from);
    }
    if (/^\s*(for \(;;\);)?\s*[{[]/.test(text)) parseJson(text, from);
    for (const m of text.matchAll(URL_VALUE)) {
      let url;
      try { url = JSON.parse(`"${m[2]}"`); } catch { url = m[2].replace(/\\\//g, '/'); }
      if (url.startsWith('//')) url = location.protocol + url;
      if (!looksLikeMedia(url) || dataUrls.has(url)) continue;
      const before = text.slice(Math.max(0, m.index - 400), m.index);
      const ctx = [...before.matchAll(CONTEXT_KEY)].pop();
      dataUrls.set(url, { key: ctx && ctx[1] !== m[1] ? `${ctx[1]} › ${m[1]}` : m[1], from });
    }
  }
  for (const s of document.scripts) if (!s.src) scanText(s.textContent, 'inline script');

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const ct = res.headers.get('content-type') || '';
      if (/json|javascript|text|html/i.test(ct)) {
        res.clone().text().then((t) => scanText(t, 'fetch')).catch(() => {});
      }
    } catch { /* not readable */ }
    return res;
  };
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', () => {
      try {
        if (this.responseType === '' || this.responseType === 'text') scanText(this.responseText, 'xhr');
        else if (this.responseType === 'json') scanText(JSON.stringify(this.response), 'xhr');
      } catch { /* not readable */ }
    });
    return origSend.apply(this, args);
  };

  // ---- The <video> under the pointer, even under an overlay.
  function videoAt(x, y) {
    const stack = document.elementsFromPoint(x, y);
    for (const el of stack) if (el instanceof HTMLVideoElement) return el;
    let el = stack[0];
    for (let i = 0; el && i < 12; i++, el = el.parentElement) {
      for (const v of el.querySelectorAll('video')) {
        const r = v.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return v;
      }
    }
    return null;
  }

  // ---- Media files the page fetched, grouped by file.
  function mediaFiles(since = 0) {
    const groups = new Map();
    const skip = new Map(ownFetches);
    for (const e of performance.getEntriesByType('resource')) {
      const url = e.name;
      if (/^(data|blob):/.test(url)) continue;
      if (skip.get(url) > 0) { skip.set(url, skip.get(url) - 1); continue; } // the probe's own
      if (e.startTime < since) continue;
      const ct = e.contentType || '';
      const media = looksLikeMedia(url) || /^(video|audio)\/|mpegurl|dash\+xml/i.test(ct);
      if (!media) continue;
      const key = fileKey(url);
      const g = groups.get(key) || { url: key, pieces: 0, byRange: false, initiator: e.initiatorType, type: ct, last: 0 };
      g.pieces++;
      g.byRange ||= hasRangeParam(url);
      g.last = Math.max(g.last, e.responseEnd);
      groups.set(key, g);
    }
    return [...groups.values()].sort((a, b) => b.last - a.last);
  }

  async function readHead(res) {
    const reader = res.body.getReader();
    const chunks = [];
    let n = 0;
    while (n < HEAD_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      n += value.length;
    }
    reader.cancel().catch(() => {});
    const buf = new Uint8Array(Math.min(n, HEAD_BYTES));
    let o = 0;
    for (const c of chunks) {
      const part = c.subarray(0, buf.length - o);
      buf.set(part, o);
      o += part.length;
      if (o >= buf.length) break;
    }
    return buf;
  }

  // What one file holds: tracks for MP4/WebM, variants for HLS/DASH playlists.
  function describe(buf) {
    const text = new TextDecoder('latin1').decode(buf);
    if (text.startsWith('#EXTM3U')) {
      const variants = (text.match(/#EXT-X-STREAM-INF/g) || []).length;
      const audio = /#EXT-X-MEDIA:[^\n]*TYPE=AUDIO/.test(text);
      const segments = (text.match(/#EXTINF/g) || []).length;
      return { format: 'HLS playlist', tracks: variants ? `${variants} variants${audio ? ', separate audio' : ''}` : `${segments} segments` };
    }
    if (/<MPD[\s>]/.test(text)) {
      const sets = [...text.matchAll(/<AdaptationSet[^>]*?(?:contentType|mimeType)="([^"]+)"/g)].map((m) => m[1]);
      return { format: 'DASH manifest', tracks: sets.join(' + ') || '?' };
    }
    if (text.slice(4, 8) === 'ftyp' || text.includes('moov') || text.includes('moof')) {
      const handlers = new Set();
      for (let i = text.indexOf('hdlr'); i !== -1; i = text.indexOf('hdlr', i + 4)) {
        handlers.add(text.slice(i + 12, i + 16));
      }
      const tracks = [handlers.has('vide') && 'video', handlers.has('soun') && 'audio'].filter(Boolean);
      const fragmented = text.includes('mvex') || text.includes('moof');
      // Picture size from the track header (tkhd): 16.16 fixed-point width and
      // height after the matrix; the offset depends on the box version.
      let res = '';
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      for (let i = text.indexOf('tkhd'); i !== -1; i = text.indexOf('tkhd', i + 4)) {
        const c = i + 4;
        const at = buf[c] === 1 ? c + 88 : c + 76;
        if (at + 8 > buf.length) continue;
        const w = dv.getUint32(at) >>> 16;
        const h = dv.getUint32(at + 4) >>> 16;
        if (w && h) res = `${w}×${h}`;
      }
      return {
        format: `MP4${fragmented ? ' (fragmented)' : ''}`,
        tracks: tracks.length ? tracks.join(' + ') : 'no track info in first 256 KB (index may be at the end)',
        res,
      };
    }
    if (text.startsWith('\x1a\x45\xdf\xa3')) {
      const tracks = [/V_(VP8|VP9|AV1|MPEG4)/.test(text) && 'video', /A_(OPUS|VORBIS|AAC)/.test(text) && 'audio'].filter(Boolean);
      return { format: 'WebM', tracks: tracks.join(' + ') || '?' };
    }
    if (buf[0] === 0x47) return { format: 'MPEG-TS segment', tracks: '?' };
    return { format: 'unknown', tracks: '?' };
  }

  async function inspect(url) {
    const out = { url, status: '', type: '', size: '?', format: '', tracks: '', res: '', note: '' };
    let res;
    for (const credentials of ['omit', 'include']) {
      try {
        ownFetches.set(url, (ownFetches.get(url) || 0) + 1);
        res = await origFetch(url, { headers: { Range: `bytes=0-${HEAD_BYTES - 1}` }, credentials, cache: 'no-store' });
        if (res.ok) break;
      } catch (err) {
        out.note = `fetch failed (${err.message || err})`;
      }
    }
    if (!res) return out;
    out.status = res.status;
    out.type = res.headers.get('content-type') || '?';
    const range = res.headers.get('content-range');
    const total = range ? Number(range.split('/')[1]) : res.status === 200 ? Number(res.headers.get('content-length')) : NaN;
    if (total > 0) out.size = mb(total);
    if (!res.ok) { out.note ||= 'not OK'; return out; }
    out.note = res.status === 206 ? '' : 'server ignored Range';
    Object.assign(out, describe(await readHead(res)));
    return out;
  }

  function verdict(srcKind, files) {
    const has = (t) => files.some((f) => f.tracks === t);
    if (files.some((f) => f.tracks === 'video + audio')) return 'ONE FILE WITH VIDEO + AUDIO';
    if (has('video') && has('audio')) return 'SEPARATE VIDEO AND AUDIO FILES (needs muxing)';
    if (files.some((f) => f.format === 'HLS playlist')) return 'HLS PLAYLIST';
    if (files.some((f) => f.format === 'DASH manifest')) return 'DASH MANIFEST';
    if (has('video')) return 'VIDEO-ONLY FILE FOUND (audio not seen: is the video muted or silent?)';
    return srcKind === 'blob' ? 'STREAMED, FILES NOT IDENTIFIED' : 'UNKNOWN';
  }

  function flash(el) {
    if (!el) return;
    const old = el.style.outline;
    el.style.outline = '4px solid #eb5757';
    setTimeout(() => { el.style.outline = old; }, 800);
  }

  async function probe(x, y) {
    const site = location.hostname.replace(/^www\./, '');
    const v = videoAt(x, y);
    if (!v) { console.warn(`[video-probe] ${site}: no <video> under the pointer`); return; }
    flash(v);
    const src = v.currentSrc || v.getAttribute('src') || '';
    const srcKind = !src ? (v.srcObject ? 'srcObject' : 'none') : src.startsWith('blob:') ? 'blob' : 'file';
    const element = {
      currentSrc: src ? short(src) : '(none)',
      'src kind': srcKind === 'blob' ? 'blob: (Media Source Extensions or a Blob)'
        : srcKind === 'srcObject' ? `srcObject (${v.srcObject?.constructor?.name || '?'}; a MediaSourceHandle means the player runs in a worker)` : srcKind,
      sources: [...v.querySelectorAll('source')].map((s) => `${s.type || '?'} ${short(s.src)}`).join(' | ') || '(none)',
      poster: v.poster ? short(v.poster) : '(none)',
      size: `${v.videoWidth}×${v.videoHeight}`,
      duration: Number.isFinite(v.duration) ? `${v.duration.toFixed(1)} s` : String(v.duration),
      state: `${v.paused ? 'paused' : 'playing'}, muted ${v.muted}, readyState ${v.readyState}`,
    };

    // Make the clicked video fetch while the others are quiet: pause the
    // others, then jump past what this one has buffered.
    const t0 = performance.now();
    let paused = 0;
    for (const o of document.querySelectorAll('video')) {
      if (o !== v && !o.paused) { o.pause(); paused++; }
    }
    let jumped = '';
    if (Number.isFinite(v.duration) && v.duration > 2) {
      let end = v.currentTime;
      for (let i = 0; i < v.buffered.length; i++) {
        if (v.buffered.start(i) <= end + 0.5) end = Math.max(end, v.buffered.end(i));
      }
      const target = Math.min(v.duration - 0.5, end + 1);
      if (target > v.currentTime + 0.5) { v.currentTime = target; jumped = `${target.toFixed(1)} s`; }
    }
    v.play().catch(() => {});
    console.log(`[video-probe] ${site}: watching what this video fetches for ${WATCH_MS / 1000} s` +
      ` (paused ${paused} other video${paused === 1 ? '' : 's'}${jumped ? `, jumped to ${jumped}` : ''})…`);
    await new Promise((r) => setTimeout(r, WATCH_MS));

    const fresh = mediaFiles(t0);
    const all = mediaFiles();
    // A plain file src is the answer itself; don't mix in other videos' files.
    const picked = (fresh.length ? fresh : srcKind === 'file' ? [] : all).slice(0, 8);
    const toInspect = [...picked.map((g) => g.url)];
    if (srcKind === 'file') toInspect.unshift(src);
    const inspected = await Promise.all([...new Set(toInspect)].map(inspect));
    const groupOf = (url) => picked.find((g) => g.url === url);

    // Find this video in the page data by the names of the files it plays.
    const names = new Set(inspected.map((f) => fileName(f.url)).filter(Boolean));
    const inData = [...names].filter((n) => fileNames.has(n));
    const newestFirst = [...mediaObjects].reverse();
    const byFiles = newestFirst.find((o) => o.reps.some((r) => names.has(r.name)));
    // By duration: the element knows it to the millisecond. Take the nearest
    // list within 0.05 s, and only if the next one is clearly farther (live
    // runs: matches differ by 0–0.015 s; other videos by 0.0076 s or more).
    const gap = (o) => Math.min(...o.durations.map((d) => Math.abs(d - v.duration)), Infinity);
    const near = Number.isFinite(v.duration)
      ? newestFirst.filter((o) => gap(o) < 0.05).sort((a, b) => gap(a) - gap(b)) : [];
    const byDuration = near.length && (near.length === 1 || gap(near[1]) > 3 * gap(near[0]) + 0.002)
      ? near.filter((o) => gap(o) === gap(near[0])) : near;
    const distinct = (list) => new Set(list.map((o) => o.reps.map((r) => r.name).sort().join())).size;
    // By link: ids in the links of the post around the video.
    const tokens = new Set(location.pathname.split('/').filter((p) => p.length >= 5));
    let box = v;
    for (let i = 0; box && i < 14; i++, box = box.parentElement) {
      for (const a of box.querySelectorAll('a[href]')) {
        for (const part of new URL(a.href, location.href).pathname.split('/')) if (part.length >= 5) tokens.add(part);
        for (const val of new URL(a.href, location.href).searchParams.values()) if (val.length >= 5) tokens.add(val);
      }
      if (tokens.size > 40) break;
    }
    const byLink = newestFirst.filter((o) => o.ids.some((id) => tokens.has(id)));
    const obj = byFiles
      || (byLink.length && distinct(byLink) === 1 ? byLink[0] : null)
      || (byDuration.length && distinct(byDuration) === 1 ? byDuration[0] : null);
    const how = byFiles ? 'its files' : obj === byLink[0] ? 'post link' : obj ? 'duration' : '';
    const matchLine = `match by files: ${byFiles ? 'yes' : 'no'}; by duration (${Number.isFinite(v.duration) ? v.duration.toFixed(2) : '?'} s): ` +
      `${distinct(byDuration)} candidate${distinct(byDuration) === 1 ? '' : 's'}; by post link: ${distinct(byLink)} candidate${distinct(byLink) === 1 ? '' : 's'}`;
    let best = '';
    let singlesInspected = [];
    if (obj) {
      const vids = obj.reps.filter((r) => r.kind === 'video').sort((a, b) => (b.w * b.h - a.w * a.h) || (b.bw - a.bw));
      const auds = obj.reps.filter((r) => r.kind === 'audio');
      best = vids.length ? `${vids[0].w}×${vids[0].h}` : '?';
      const seen = new Set();
      const singles = obj.singles.filter((f) => !seen.has(f.url) && seen.add(f.url)).slice(0, 4);
      singlesInspected = await Promise.all(singles.map(async (f) => ({ ...f, r: await inspect(f.url) })));
      obj.summary = { videoReps: vids.length, audioReps: auds.length, best };
      obj.vids = vids;
    }

    console.group(`[video-probe] ${site}: ${verdict(srcKind, inspected)}`);
    console.log('<video> element');
    console.table(element);
    console.log(fresh.length
      ? `media files this video fetched after the click (${all.length} media files on the page in all)`
      : srcKind === 'file' ? 'the video\'s own file (its src)'
      : `this video fetched nothing new after the click, so these are the latest of all ${all.length} media files on the page: they may belong to other videos`);
    console.table(inspected.map((f) => {
      const g = groupOf(f.url);
      return {
        format: f.format, tracks: f.tracks, res: f.res, size: f.size, type: f.type, status: f.status,
        pieces: g ? `${g.pieces}${g.byRange ? ' (byte-range params)' : ''}` : 'element src',
        by: g ? g.initiator : 'video',
        note: f.note,
        url: short(f.url),
      };
    }));
    if (obj) {
      console.log(matchLine);
      console.log(`found in page data by ${how} (${obj.from}, key "${obj.key}"): ${obj.summary.videoReps} video qualities, best ${best};` +
        ` ${obj.summary.audioReps} audio; ${singlesInspected.length} single-file URLs next to it`);
      console.table(obj.vids.map((r) => ({ size: `${r.w}×${r.h}`, bandwidth: r.bw, playing: names.has(r.name) ? 'yes' : '', file: r.name })));
      if (singlesInspected.length) {
        console.table(singlesInspected.map((f) => ({ key: f.key, tracks: f.r.tracks, res: f.r.res || (f.w ? `${f.w}×${f.h}` : ''), format: f.r.format, status: f.r.status, url: short(f.url) })));
      }
    } else {
      console.log(matchLine);
      console.log(`not found as a quality list in page data` +
        `${inData.length ? ` (but ${inData.length} of its file names appear in the data as text)` : ' (its file names are not in the data seen since the paste)'}`);
    }
    console.log(`page data: ${dataUrls.size} video file URLs, ${mediaObjects.length} quality lists, ${manifestsInData} embedded DASH manifests. __videoData() inspects the URLs.`);
    console.log('full URLs:', inspected.map((f) => f.url));
    console.groupEnd();

    results.push({
      site,
      verdict: verdict(srcKind, inspected),
      'files from': fresh.length ? 'this video' : srcKind === 'file' ? 'src' : 'whole page',
      src: srcKind,
      size: element.size,
      duration: element.duration,
      files: inspected.map((f) => `${f.tracks}${f.res ? ' ' + f.res : ''} ${f.size}`).join(' | '),
      'in data': obj ? `yes (${how}), best ${best}` : inData.length ? 'name only' : 'no',
      match: matchLine.replace(/^match /, ''),
      'single file': singlesInspected.map((f) => `${f.r.tracks} ${f.r.res}`).join(' | ') || '-',
      'data URLs': dataUrls.size,
      page: location.href,
    });
  }

  const onClick = (e) => {
    if (!e.altKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    probe(e.clientX, e.clientY).catch((err) => console.error('[video-probe]', err));
  };
  // Swallow every other Alt+mouse event too, so the site can't treat two
  // probes as a double-click (a like) or start a drag.
  const block = (e) => {
    if (!e.altKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'auxclick'];
  window.addEventListener('click', onClick, true);
  for (const t of blocked) window.addEventListener(t, block, true);

  window.__videoReport = () => console.table(results);
  window.__videoInspect = async (url) => { const r = await inspect(url); console.table([r]); return r; };
  window.__videoData = async (n = 15) => {
    const list = [...dataUrls.entries()].slice(0, n);
    const rows = await Promise.all(list.map(async ([url, info]) => {
      const r = await inspect(url);
      return { key: info.key, from: info.from, format: r.format, tracks: r.tracks, res: r.res, size: r.size, status: r.status, note: r.note, url: short(url) };
    }));
    console.log(`[video-probe] ${dataUrls.size} video URLs in page data, ${manifestsInData} embedded DASH manifests; inspected ${rows.length}`);
    console.table(rows);
    console.log('full URLs:', list.map(([u]) => u));
  };
  window.__videoStop = () => {
    window.removeEventListener('click', onClick, true);
    for (const t of blocked) window.removeEventListener(t, block, true);
    if (window.fetch !== origFetch) window.fetch = origFetch;
    XMLHttpRequest.prototype.send = origSend;
    for (const k of ['__videoStop', '__videoReport', '__videoInspect', '__videoData']) delete window[k];
    console.log('[video-probe] removed');
  };
  console.log('[video-probe] ready: play a video for a few seconds, then Alt+click it. ' +
    '__videoReport() for a summary, __videoData() for URLs in page data, __videoStop() to remove.');
})();
