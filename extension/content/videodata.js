// Video data hook for collect mode. Streamed players (blob: Media Source, or a
// worker's MediaSourceHandle in srcObject) have no file URL on the <video>,
// and their requests may be invisible to the page. But the page's own data
// lists each video's qualities: a DASH manifest, the single files with sound
// next to it, its duration and ids. This script runs in the page's world
// (chrome.scripting, world MAIN) from when collect mode starts, reads that
// data from inline scripts, XHR responses and the fetch responses the page
// reads as text or JSON, and keeps a compact
// list per video. The collector (content/collect.js, isolated world) asks it
// for the clicked video by duration, link ids and played file names.
//
// Not an ES module: injected files are classic scripts. Outside a page (the
// unit tests) it only exposes its pure helpers.
(() => {
  const MEDIA_PATH = /\.(mp4|m4v|m4s|m4a|webm|mov)$/i;

  const fileName = (url) => {
    try { return decodeURIComponent(new URL(url).pathname.split('/').pop()); } catch { return ''; }
  };
  const isMediaUrl = (v) => {
    if (typeof v !== 'string' || !/^https?:/.test(v)) return false;
    try { return MEDIA_PATH.test(new URL(v).pathname); } catch { return false; }
  };
  // Thumbnail tracks (image) have a width too, so they are told apart first.
  const kindOf = (mime, w) => (/image/i.test(mime) ? 'image' : /audio/i.test(mime) ? 'audio' : (w || /video/i.test(mime)) ? 'video' : '?');

  // DASH manifest XML, read with regular expressions (no DOMParser, which a
  // page's Trusted Types policy may block).
  const attr = (tag, name) => (new RegExp(`\\b${name}="([^"]*)"`).exec(tag) || [])[1] || '';
  /** `rel` resolved against `base` as an http(s) URL, or '' when it can't be. */
  function resolve(rel, base) {
    try {
      const u = new URL(rel, base);
      return /^https?:$/.test(u.protocol) ? u.href : '';
    } catch { return ''; }
  }
  /** The first <BaseURL> in `xml` before `stop` (where the next level starts), resolved against `base`. */
  function levelBase(xml, stop, base) {
    const head = stop < 0 ? xml : xml.slice(0, stop);
    const rel = ((/<BaseURL>([^<]*)<\/BaseURL>/.exec(head) || [])[1] || '').replace(/&amp;/g, '&').trim();
    return rel ? resolve(rel, base) : base;
  }
  // BaseURLs are relative to the BaseURL of the level above (MPD, Period,
  // AdaptationSet), and at the top to the address the data came from.
  function parseMpd(xml, base) {
    const reps = [];
    const mpdBase = levelBase(xml, xml.search(/<Period\b/), base);
    for (const period of xml.matchAll(/<Period\b[^>]*>([\s\S]*?)<\/Period>/g)) {
      const periodBase = levelBase(period[1], period[1].search(/<AdaptationSet\b/), mpdBase);
      for (const set of period[1].matchAll(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g)) {
        const setMime = attr(set[1], 'mimeType') || attr(set[1], 'contentType');
        const setBase = levelBase(set[2], set[2].search(/<Representation\b/), periodBase);
        for (const r of set[2].matchAll(/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/g)) {
          const w = Number(attr(r[1], 'width')) || 0;
          const rel = ((/<BaseURL>([^<]*)<\/BaseURL>/.exec(r[2]) || [])[1] || '').replace(/&amp;/g, '&').trim();
          const url = rel && resolve(rel, setBase);
          if (!url) continue;
          reps.push({
            kind: kindOf(attr(r[1], 'mimeType') || setMime, w), w, h: Number(attr(r[1], 'height')) || 0,
            bw: Number(attr(r[1], 'bandwidth')) || 0, url, name: fileName(url),
          });
        }
      }
    }
    return reps;
  }
  const MPD_START = /^\s*(<\?xml|<MPD)/;
  function isMpdStart(s) {
    if (s.length < 4) return false;
    const c = s.charCodeAt(0);
    if (c === 60) return s.startsWith('<MPD') || s.startsWith('<?xml');
    if (c <= 32 || c >= 160) return MPD_START.test(s);
    return false;
  }
  // Text that may hold a quality list. Plain "MPD", because JSON often escapes the "<" (as \u003C).
  const LIST_HINT = /MPD|base_url|bitrateInfo/;
  const mpdDuration = (xml) => {
    const m = /mediaPresentationDuration="PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?"/.exec(xml);
    return m ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : 0;
  };

  /** Single-file URLs in an object: string fields, or arrays of objects with a URL field. */
  function singleFiles(node) {
    const out = [];
    if (!node || typeof node !== 'object' || Array.isArray(node)) return out;
    for (const v of Object.values(node)) {
      if (isMediaUrl(v)) out.push({ url: v, w: 0, h: 0 });
      else if (Array.isArray(v)) {
        for (const x of v) {
          if (!x || typeof x !== 'object' || x.base_url) continue;
          for (const v2 of Object.values(x)) {
            if (isMediaUrl(v2)) out.push({ url: v2, w: Number(x.width) || 0, h: Number(x.height) || 0 });
          }
        }
      }
    }
    return out;
  }

  // Durations (seconds) and ids near a quality list, to tie it to a <video>.
  const DURATION_KEY = /duration|length_in_second/i;
  const ID_KEY = /^(id|pk|code|shortcode|video_id|media_id|videoId|mediaId)$/;
  function metaOf(objs) {
    const durations = new Set();
    const ids = new Set();
    for (const o of objs) {
      for (const [k, v] of Object.entries(o)) {
        if (DURATION_KEY.test(k) && typeof v === 'number' && v > 0) durations.add(/ms|milli/i.test(k) ? v / 1000 : v);
        else if (ID_KEY.test(k) && (typeof v === 'string' || typeof v === 'number') && String(v).length >= 5) ids.add(String(v));
      }
    }
    return { durations: [...durations], ids: [...ids] };
  }

  /**
   * A video object that lists its qualities as bitrateInfo[]: files with sound
   * ("mp4"), and possibly silent ones ("dash") with their sound in
   * bitrateAudioInfo[]. Its length is only given in whole seconds, too coarse
   * to tell videos apart, so the list has none and only `post`, the id of the
   * post it belongs to, ties it to a <video>.
   * @param {object} item the object that holds the video: the post
   */
  function bitrateList(video, item) {
    const reps = [];
    const singles = [];
    for (const q of video.bitrateInfo) {
      const { Width, Height, UrlList } = q?.PlayAddr ?? {};
      // The play link among them gives a web page, not the file.
      const url = [UrlList].flat().find((u) => typeof u === 'string' && !u.includes('/aweme/v1/play'));
      if (!url || /bytevc2/i.test(q.CodecType)) continue; // H.266: Chrome can't play it
      const file = { w: Number(Width) || 0, h: Number(Height) || 0, bw: Number(q.Bitrate) || 0, url };
      if (/^dash$/i.test(q.Format)) reps.push({ kind: 'video', ...file, name: fileName(url) });
      else singles.push(file);
    }
    for (const a of video.bitrateAudioInfo ?? []) {
      const url = a?.UrlList?.MainUrl;
      if (url) reps.push({ kind: 'audio', w: 0, h: 0, bw: Number(a.Bitrate) || 0, url, name: fileName(url) });
    }
    return { reps, singles, durations: [], ids: [], post: String(video.id || item?.id || '') };
  }

  function isBaseUrlList(v) {
    if (!v.length || !v[0] || typeof v[0].base_url !== 'string') return false;
    for (let i = 1; i < v.length; i++) {
      if (!v[i] || typeof v[i].base_url !== 'string') return false;
    }
    return true;
  }

  function pushList(out, reps, xmlDuration, node, parent, stack) {
    const names = new Set(reps.map((r) => r.name));
    const singles = [...singleFiles(node), ...singleFiles(parent)].filter((f) => !names.has(fileName(f.url)));
    const ancestors = [];
    for (let i = stack.length - 1, end = Math.max(0, stack.length - 5); i >= end; i--) ancestors.push(stack[i]);
    const meta = metaOf(ancestors);
    if (xmlDuration) meta.durations.push(xmlDuration);
    out.push({ reps, singles, ...meta });
  }

  function walk(node, out, base, depth = 0, stack = []) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) {
      const nextDepth = depth + 1;
      for (let i = 0; i < node.length; i++) {
        const x = node[i];
        if (x && typeof x === 'object') walk(x, out, base, nextDepth, stack);
      }
      return;
    }
    const parent = stack.length ? stack[stack.length - 1] : undefined;
    stack.push(node);
    if (Array.isArray(node.bitrateInfo)) out.push(bitrateList(node, parent));
    let hasObj = false;
    for (const k in node) {
      if (!Object.hasOwn(node, k)) continue;
      const v = node[k];
      if (!v) continue;
      const t = typeof v;
      if (t === 'string') {
        if (isMpdStart(v)) {
          const reps = parseMpd(v, base);
          if (reps.length) pushList(out, reps, mpdDuration(v), node, parent, stack);
        }
      } else if (t === 'object') {
        hasObj = true;
        if (Array.isArray(v) && isBaseUrlList(v)) {
          const reps = v.map((x) => {
            const w = Number(x.width) || 0;
            return {
              kind: kindOf(x.mime_type || x.mimeType || x.content_type || '', w), w, h: Number(x.height) || 0,
              bw: Number(x.bandwidth || x.bitrate) || 0, url: x.base_url, name: fileName(x.base_url),
            };
          });
          if (reps.length) pushList(out, reps, 0, node, parent, stack);
        }
      }
    }
    if (hasObj) {
      const nextDepth = depth + 1;
      for (const k in node) {
        if (!Object.hasOwn(node, k)) continue;
        const v = node[k];
        if (v && typeof v === 'object') walk(v, out, base, nextDepth, stack);
      }
    }
    stack.pop();
  }

  /**
   * Quality lists found in one response or script text (JSON, one JSON
   * object per line, or a bare DASH manifest). `base` is the address it
   * came from, for relative URLs.
   * @returns {{reps: {kind: string, w: number, h: number, bw: number, url: string, name: string}[],
   *            singles: {url: string, w: number, h: number}[], durations: number[], ids: string[], post?: string}[]}
   */
  function listsFromText(text, base) {
    const out = [];
    const body = String(text || '').replace(/^\s*for \(;;\);/, '');
    if (MPD_START.test(body)) {
      // A bare manifest, as a player fetches it: no ids, its length is what ties it to a video.
      const reps = parseMpd(body, base);
      const seconds = mpdDuration(body);
      if (reps.length) out.push({ reps, singles: [], durations: seconds ? [seconds] : [], ids: [] });
      return out;
    }
    try {
      walk(JSON.parse(body), out, base);
      return out;
    } catch { /* maybe one object per line */ }
    for (const line of body.split('\n')) {
      if (!/^\s*[{[]/.test(line)) continue;
      try { walk(JSON.parse(line), out, base); } catch { /* not JSON */ }
    }
    // A script that assigns its data (window.__STATE__ = {...};).
    if (!out.length) for (const value of jsonIn(body)) walk(value, out, base);
    return out;
  }

  const REGEX_MAX = 1000;
  /**
   * Where the regular expression opened by the "/" at `start` ends, or -1 when
   * that "/" divides. Without this, the end of /^https?:\/\// reads as a comment
   * and /"/ as the start of a string, and the rest of the line is lost.
   */
  function regexEnd(text, start) {
    let p = start - 1;
    while (p >= 0 && /\s/.test(text[p])) p--;
    const before = text.slice(Math.max(0, p - 10), p + 1);
    // After a value a "/" divides; after an operator, an opening bracket or a keyword it opens a regex.
    const afterKeyword = /(?:^|[^\w$.])(?:return|typeof|case|in|of|do|else|void|delete|throw|new)$/.test(before);
    if (/(?:[\w$\]}"'`.]|\+\+|--)$/.test(before) && !afterKeyword) return -1;
    let inClass = false;
    const stop = Math.min(text.length, start + REGEX_MAX);
    for (let i = start + 1; i < stop && text[i] !== '\n'; i++) {
      const c = text[i];
      if (c === '\\') i++;
      else if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) {
        // ")" may end a value, (a + b) / 2, or a condition, if (x) /re/.test(y).
        return before.endsWith(')') && !/^[a-z]*\.(?:test|exec)\(/.test(text.slice(i + 1, i + 20)) ? -1 : i;
      }
    }
    return -1;
  }

  /** JSON objects and arrays inside script text that may hold lists. */
  function* jsonIn(text) {
    const len = text.length;
    const hintRe = new RegExp(LIST_HINT.source, 'g');
    const findHint = (from) => {
      hintRe.lastIndex = from;
      const m = hintRe.exec(text);
      return m ? m.index : -1;
    };
    let nextHint = findHint(0);
    const stack = [];
    const candidates = [];

    for (let i = 0; i < len; i++) {
      if (!stack.length && nextHint < 0) break;
      if (nextHint === i) {
        if (stack.length) stack[stack.length - 1].hasHint = true;
        nextHint = findHint(i + 1);
      }
      const c = text[i];
      if (c === '"' || c === "'" || c === '`') {
        if (c !== '"' && stack.length) stack[stack.length - 1].maybeJson = false;
        for (i++; i < len && text[i] !== c; i++) if (text[i] === '\\') i++;
        if (nextHint >= 0 && nextHint < i) {
          if (stack.length) stack[stack.length - 1].hasHint = true;
          nextHint = findHint(i + 1);
        }
        continue;
      }
      if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
        if (stack.length) stack[stack.length - 1].maybeJson = false;
        if (text[i + 1] === '/') {
          const nl = text.indexOf('\n', i + 2);
          i = nl < 0 ? len - 1 : nl;
        } else {
          const end = text.indexOf('*/', i + 2);
          i = end < 0 ? len - 1 : end + 1;
        }
        if (nextHint >= 0 && nextHint <= i) {
          if (stack.length) stack[stack.length - 1].hasHint = true;
          nextHint = findHint(i + 1);
        }
        continue;
      }
      if (c === '/') {
        const end = regexEnd(text, i);
        if (end > 0) {
          if (stack.length) stack[stack.length - 1].maybeJson = false;
          i = end;
          if (nextHint >= 0 && nextHint <= i) nextHint = findHint(i + 1);
          continue;
        }
      }
      if (c === '{' || c === '[') {
        stack.push({ open: c, start: i, hasHint: false, maybeJson: true });
        continue;
      }
      if (c === '}' || c === ']') {
        if (!stack.length) continue;
        const frame = stack.pop();
        if (frame.open !== (c === '}' ? '{' : '[')) frame.maybeJson = false;
        if (stack.length) {
          const parent = stack[stack.length - 1];
          if (frame.hasHint) parent.hasHint = true;
          if (!frame.maybeJson) parent.maybeJson = false;
        }
        if (frame.hasHint && frame.maybeJson) candidates.push([frame.start, i]);
        continue;
      }
      if (stack.length && stack[stack.length - 1].maybeJson) {
        if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ':' || c === ','
          || (c >= '0' && c <= '9') || c === '-' || c === '+' || c === '.') {
          continue;
        }
        if ((c === 'e' || c === 'E') && i > 0 && text[i - 1] >= '0' && text[i - 1] <= '9') {
          continue;
        }
        if (c === 't' && text.startsWith('true', i)) { i += 3; continue; }
        if (c === 'f' && text.startsWith('false', i)) { i += 4; continue; }
        if (c === 'n' && text.startsWith('null', i)) { i += 3; continue; }
        stack[stack.length - 1].maybeJson = false;
      }
    }

    candidates.sort((a, b) => a[0] - b[0]);
    let skipUntil = -1;
    let misses = 0;
    for (const [start, end] of candidates) {
      if (misses >= 200) break;
      if (start <= skipUntil) continue;
      try {
        yield JSON.parse(text.slice(start, end + 1));
        skipUntil = end;
      } catch {
        misses++;
      }
    }
  }

  /** A list's identity: the files it names (whole URLs: two videos' files may share a name). The same video often arrives in several responses. */
  const listKey = (l) => l.reps.map((r) => wholeFile(r.url)).sort().join(' ');
  /** One list per video; the newest copy wins. */
  function distinct(lists) {
    const byKey = new Map();
    for (const l of lists) byKey.set(listKey(l), l);
    return [...byKey.values()];
  }

  /**
   * The list for the clicked video, or null when the data doesn't say which.
   * @param {{duration: number, player?: string[], own?: string[], others?: string[], page?: string[], names?: string[]}} clicked
   *   player: ids on the element the clicked video sits in;
   *   own: ids from the links in the clicked video's post; others: from the links of the posts
   *   around it; page: from the page URL; names: media file names the page fetched
   */
  function matchVideo(lists, { duration, player = [], own = [], others = [], page = [], names = [] }) {
    const ownIds = new Set([...own, ...page]);
    const otherIds = new Set(others);
    // A list another post's link names (and the clicked post's doesn't) is that post's video.
    const elsewhere = (l) => l.ids.some((id) => otherIds.has(id)) && !l.ids.some((id) => ownIds.has(id));
    // Live runs: a video's data differs from its element by 0–0.015 s, other
    // videos by 0.0076 s or more. So: the nearest within 0.02 s (wider took
    // other reels when the clicked one's data wasn't seen), and only if the
    // next one is clearly farther away.
    const gap = (l) => Math.min(Infinity, ...l.durations.map((d) => Math.abs(d - duration)));
    const near = distinct(lists).filter((l) => gap(l) < 0.02 && !elsewhere(l)).sort((a, b) => gap(a) - gap(b));
    if (near.length === 1 || (near.length > 1 && gap(near[1]) > 3 * gap(near[0]) + 0.002)) return near[0];
    // A tie (many reels are exactly 15 s): an id in the post's links, then in the page URL, decides.
    for (const token of [...own, ...page]) {
      const byLink = near.filter((l) => l.ids.includes(token));
      if (byLink.length === 1) return byLink[0];
    }
    // Then the files the page fetched: they may include other videos' (a
    // player preloads the next reel), so only as a tie-breaker.
    const fetched = new Set(names);
    const byFiles = near.filter((l) => l.reps.some((r) => fetched.has(r.name)));
    if (byFiles.length === 1) return byFiles[0];
    // Lists without a length: only the post id on the player says whose they
    // are. The newest, as its signed links live longest.
    return lists.findLast((l) => l.post && player.includes(l.post)) ?? null;
  }

  /**
   * The URL without byte-range parameters, so it gives the whole file. The
   * rest is kept character for character: signed links break if anything
   * else changes, so the query is not re-encoded.
   */
  function wholeFile(url) {
    const q = url.indexOf('?');
    if (q < 0) return url;
    const kept = url.slice(q + 1).split('&').filter((p) => !/^(bytestart|byteend|range|byterange)=/i.test(p));
    return url.slice(0, q) + (kept.length ? `?${kept.join('&')}` : '');
  }

  /**
   * What to save for a list: the best video file and the best audio file
   * (joined when saving), else the best single file.
   * @returns {{video: string, audio: string|null, width: number, height: number} | null}
   */
  function bestParts(list) {
    const largest = (a, b) => (b.w * b.h - a.w * a.h) || (b.bw - a.bw);
    const [video] = list.reps.filter((r) => r.kind === 'video').sort(largest);
    const [audio] = list.reps.filter((r) => r.kind === 'audio').sort((a, b) => b.bw - a.bw);
    const [single] = [...list.singles].sort(largest);
    if (video && audio && !(single && single.w * single.h > video.w * video.h)) return { video: wholeFile(video.url), audio: wholeFile(audio.url), width: video.w, height: video.h };
    // A single file has sound: it beats a smaller pair, and any silent file.
    if (single) return { video: wholeFile(single.url), audio: null, width: single.w, height: single.h };
    if (video) return { video: wholeFile(video.url), audio: null, width: video.w, height: video.h };
    return null;
  }

  const api = { listsFromText, matchVideo, bestParts };
  if (typeof document === 'undefined') {
    globalThis.TidVideoDataTest = api;
    return;
  }

  // ------------------------------------------------------------ in the page
  // The page can see and fake everything here, as it can its own <video src>;
  // what it could make the extension fetch is the same as for any collected file.
  const ACTIVE = Symbol.for('tid-video-data');
  if (window[ACTIVE]) return;
  window[ACTIVE] = true;

  const MAX_LISTS = 400;
  // fetch() itself is left alone: the hook reads a response only when the
  // page reads it as text or JSON, so a page that streams (chat, events,
  // live text) downloads and keeps exactly what it would without it, and
  // every response behaves as it always does (clones, redirects, aborts).
  const SCAN_MAX_CHARS = 16 * 1024 * 1024;
  // The hook reads only while a collector in this tab says it is alive
  // (collect.js, every few seconds), or for this long after it started:
  // tabs loaded in the background while the panel is open, and tabs it never
  // got a stop from (the panel closed while another tab was active).
  const ALIVE_MS = 30_000;
  let aliveAt = performance.now();
  const reading = () => performance.now() - aliveAt < ALIVE_MS;

  /** @type {ReturnType<typeof listsFromText>} newest last */
  const lists = [];
  const scannedScripts = new WeakSet();

  function remember(found) {
    for (const l of found) lists.push(l);
    if (lists.length > MAX_LISTS) lists.splice(0, lists.length - MAX_LISTS);
  }
  function scan(text, base) {
    if (typeof text !== 'string' || text.length < 64 || text.length > SCAN_MAX_CHARS || !LIST_HINT.test(text)) return;
    remember(listsFromText(text, base));
  }
  function scanObject(value, base) {
    if (!value || typeof value !== 'object') return;
    const out = [];
    walk(value, out, base);
    if (out.length) remember(out);
  }
  // Data the page was built with (inline JSON or scripts), scanned when asked
  // so that scripts added after this hook started count too.
  function scanScripts() {
    for (const s of document.scripts) {
      if (s.src || scannedScripts.has(s)) continue;
      scannedScripts.add(s);
      scan(s.textContent, document.baseURI);
    }
  }

  const pageText = Response.prototype.text;
  const pageJson = Response.prototype.json;
  const hookedText = async function text() {
    const value = await pageText.call(this);
    if (reading()) try { scan(value, this.url); } catch { /* never the page's problem */ }
    return value;
  };
  const hookedJson = async function json() {
    const value = await pageJson.call(this);
    if (reading()) try { scanObject(value, this.url); } catch { /* never the page's problem */ }
    return value;
  };
  Response.prototype.text = hookedText;
  Response.prototype.json = hookedJson;
  const pageSend = XMLHttpRequest.prototype.send;
  function onXhrLoad() {
    try {
      if (this.responseType === '' || this.responseType === 'text') scan(this.responseText, this.responseURL);
      else if (this.responseType === 'json' && this.response) scanObject(this.response, this.responseURL);
    } catch { /* not readable */ }
  }
  const hookedSend = function send(...args) {
    if (reading()) this.addEventListener('load', onXhrLoad);
    return pageSend.apply(this, args);
  };
  XMLHttpRequest.prototype.send = hookedSend;

  /** Names of the media files the page has fetched, for breaking ties. */
  function fetchedNames() {
    const names = new Set();
    for (const e of performance.getEntriesByType('resource')) if (isMediaUrl(e.name)) names.add(fileName(e.name));
    return [...names];
  }

  // The collector (isolated world) asks with a JSON string; strings cross worlds intact.
  function onQuery(e) {
    let q;
    try { q = JSON.parse(e.detail); } catch { return; }
    scanScripts();
    const list = matchVideo(lists, { duration: Number(q.duration), player: q.player, own: q.own, others: q.others, page: q.page, names: fetchedNames() });
    const parts = list ? bestParts(list) : null;
    dispatchEvent(new CustomEvent('tid-video-answer', { detail: JSON.stringify({ id: q.id, parts }) }));
  }
  function alive() { aliveAt = performance.now(); }
  function stop() {
    // Where the page has replaced them on top of ours, ours stay in place and
    // stop reading once no collector says it is alive.
    if (Response.prototype.text === hookedText) Response.prototype.text = pageText;
    if (Response.prototype.json === hookedJson) Response.prototype.json = pageJson;
    if (XMLHttpRequest.prototype.send === hookedSend) XMLHttpRequest.prototype.send = pageSend;
    removeEventListener('tid-video-query', onQuery);
    removeEventListener('tid-video-stop', stop);
    removeEventListener('tid-video-alive', alive);
    delete window[ACTIVE];
  }
  addEventListener('tid-video-query', onQuery);
  addEventListener('tid-video-alive', alive);
  // Sent by the collector when the panel closes.
  addEventListener('tid-video-stop', stop);
})();
