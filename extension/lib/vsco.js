// VSCO gallery source: turns a VSCO profile gallery into a list of photos.
// Pure functions, shared by the panel and the tests. The parts that run
// inside the VSCO tab are in vsco-tab.js.
//
// What the site looks like (checked 2026-12-04):
// - The gallery HTML carries `window.__PRELOADED_STATE__ = {...}` in a
//   <script>. The page deletes the global once it has started, so only the
//   script text is useful. The text is a JS literal, not strict JSON: it
//   contains bare `undefined`.
// - state.medias.bySiteId[siteId] = { medias: [{type, image: id}], nextCursor }
//   in gallery order (newest first); state.entities.images[id] holds
//   { responsiveUrl, isVideo, width, height } with protocol-less URLs.
// - Later pages: GET /api/3.0/medias/profile?site_id=&limit=&cursor= returns
//   { media: [{type, image: {_id, responsive_url, is_video, ...}}], next_cursor }.
//   It needs the site's cookies, so it is called from inside the tab.
// - Dropping the ?w= parameter from an image URL gives the original file
//   (im.vsco.co redirects to img.vsco.co).

const HOSTS = new Set(['vsco.co', 'www.vsco.co']);
const IMAGE_HOSTS = new Set(['im.vsco.co', 'img.vsco.co', 'i.vsco.co']);
// VSCO usernames: letters, digits, '-', '_' and '.'.
const GALLERY_PATH = /^\/([A-Za-z0-9._-]+)\/gallery\/?$/;
// Top-level paths that are site pages, not profiles.
const RESERVED = new Set(['api', 'feed', 'search', 'user', 'spaces', 'discover', 'settings', 'studio']);

export const THUMB_WIDTH = 480;

/** True if `url` is on a VSCO origin (vsco.co or www.vsco.co). */
export function isVscoUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (u.protocol === 'https:' || u.protocol === 'http:') && HOSTS.has(u.hostname.toLowerCase());
}

/** The username if `url` is a VSCO profile gallery, else null. */
export function parseGalleryUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!HOSTS.has(u.hostname.toLowerCase())) return null;
  const m = GALLERY_PATH.exec(u.pathname);
  if (!m || RESERVED.has(m[1].toLowerCase())) return null;
  return m[1];
}

/** "im.vsco.co/a/b.jpg?w=480" or "//im…" or "https://im…" -> "https://im.vsco.co/a/b.jpg" */
export function originalUrl(responsiveUrl) {
  const s = String(responsiveUrl || '').trim().replace(/^(https?:)?\/\//i, '');
  if (!s) return '';
  let u;
  try {
    u = new URL(`https://${s}`);
  } catch {
    return '';
  }
  u.search = '';
  u.hash = '';
  return isVscoImageUrl(u.href) ? u.href : '';
}

/** The small version VSCO itself shows in the grid. */
export function thumbUrl(responsiveUrl, width = THUMB_WIDTH) {
  const orig = originalUrl(responsiveUrl);
  return orig ? `${orig}?w=${width}` : '';
}

const SAFE_IMAGE_EXTENSIONS = new Set(['jpg', 'png', 'gif', 'webp', 'avif', 'heic', 'heif', 'jxl', 'bmp', 'tif']);

/** Lower-case allowlisted image extension from the URL's file name, or "jpg" if unknown. */
export function extFromUrl(url) {
  try {
    const file = new URL(url).pathname.split('/').pop() || '';
    const m = /\.([A-Za-z0-9]{1,5})$/.exec(file);
    if (!m) return 'jpg';
    const raw = m[1].toLowerCase();
    const ext = raw === 'jpeg' ? 'jpg' : raw === 'tiff' ? 'tif' : raw;
    return SAFE_IMAGE_EXTENSIONS.has(ext) ? ext : 'jpg';
  } catch {
    return 'jpg';
  }
}

/** True for an image URL on VSCO's image hosts (im.vsco.co, img.vsco.co, i.vsco.co). */
export function isVscoImageUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && IMAGE_HOSTS.has(u.hostname.toLowerCase());
}

/** Media id in a link like /user/media/690d409d9131a7adc1e970bf. */
export function mediaIdFromHref(href) {
  const m = /\/media\/([A-Za-z0-9]+)/.exec(String(href || ''));
  return m ? m[1] : null;
}

/**
 * Parses the text of the __PRELOADED_STATE__ script (with or without the
 * `window.__PRELOADED_STATE__ =` part). Returns null if it can't be read.
 */
export function parseStateText(text) {
  if (typeof text !== 'string') return null;
  const marker = text.indexOf('__PRELOADED_STATE__');
  const start = text.indexOf('{', marker < 0 ? 0 : marker);
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(jsLiteralToJson(text.slice(start, end + 1)));
  } catch {
    return null;
  }
}

/** Replaces bare undefined / NaN / Infinity (outside strings) with null. */
function jsLiteralToJson(src) {
  const BARE = ['undefined', 'NaN', 'Infinity'];
  let out = '';
  let i = 0;
  let from = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"') {
      i++;
      while (i < src.length && src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }
    const word = BARE.find((w) => src.startsWith(w, i) && !/[\w$]/.test(src[i - 1] || '') && !/[\w$]/.test(src[i + w.length] || ''));
    if (word) {
      out += src.slice(from, i) + 'null';
      i += word.length;
      from = i;
      continue;
    }
    i++;
  }
  return out + src.slice(from);
}

/**
 * One gallery item. `kind` is 'image' or 'video'; only images are collected
 * for now, but videos are kept in the list (counted, not shown) so support
 * can be added later without changing the collectors.
 * @typedef {{key: string, mediaId: string, kind: 'image'|'video', fileName: string,
 *   originalUrl: string, thumbUrl: string, ext: string, width: number, height: number}} VscoItem
 */

/** @returns {VscoItem|null} */
export function makeItem({ id, type, responsiveUrl, isVideo, width, height }) {
  if (!id) return null;
  const kind = type === 'image' && !isVideo ? 'image' : 'video';
  const orig = responsiveUrl ? originalUrl(responsiveUrl) : '';
  if (kind === 'image' && !orig) return null;
  return {
    key: `vsco:${id}`,
    mediaId: String(id),
    kind,
    fileName: orig ? decodeURIComponent(new URL(orig).pathname.split('/').pop() || '') : '',
    originalUrl: orig,
    thumbUrl: orig ? thumbUrl(orig) : '',
    ext: orig ? extFromUrl(orig) : '',
    width: Number(width) || 0,
    height: Number(height) || 0,
  };
}

/**
 * Reads the gallery from the parsed state.
 * @returns {{status: 'ok', siteId: string, items: VscoItem[], nextCursor: string}
 *         | {status: 'missing'|'not-found'|'unavailable', reason: string}}
 */
export function readGalleryState(state, username) {
  if (!state || typeof state !== 'object' || !state.medias?.bySiteId || !state.entities) {
    return { status: 'missing', reason: 'The page’s photo list was not found (the page structure may have changed).' };
  }
  const byName = state.sites?.siteByUsername || {};
  const nameKey = Object.keys(byName).find((k) => k.toLowerCase() === String(username).toLowerCase());
  const siteInfo = nameKey ? byName[nameKey] : null;
  const site = siteInfo?.site;
  if (siteInfo?.error || (nameKey && !site)) {
    return { status: 'not-found', reason: `The account @${username} was not found or is not public.` };
  }
  let siteId = site?.id != null ? String(site.id) : '';
  const bySite = state.medias.bySiteId;
  if (!siteId || !bySite[siteId]) {
    const ids = Object.keys(bySite);
    if (ids.length === 1) siteId = ids[0];
  }
  const list = bySite[siteId];
  if (!list) {
    if (!nameKey) return { status: 'missing', reason: 'The page’s photo list was not found (the page structure may have changed).' };
    return { status: 'unavailable', reason: `The gallery of @${username} could not be read. It may be private or hidden.` };
  }
  const images = state.entities.images || {};
  const videos = state.entities.videos || {};
  const items = [];
  for (const m of list.medias || []) {
    const ref = m?.[m?.type];
    const id = typeof ref === 'object' && ref ? (ref._id || ref.id) : ref;
    const ent = (m?.type === 'image' ? images[id] : videos[id]) || images[id] || videos[id] || {};
    const item = makeItem({
      id,
      type: m?.type,
      responsiveUrl: ent.responsiveUrl || ent.responsive_url,
      isVideo: ent.isVideo ?? ent.is_video,
      width: ent.width,
      height: ent.height,
    });
    if (item) items.push(item);
  }
  return { status: 'ok', siteId, items, nextCursor: list.nextCursor || '' };
}

/** Items and the next cursor from one /api/3.0/medias/profile response. */
export function readApiPage(json) {
  const items = [];
  for (const m of json?.media || []) {
    const ent = m?.[m?.type];
    if (!ent || typeof ent !== 'object') continue;
    const item = makeItem({
      id: ent._id || ent.id,
      type: m.type,
      responsiveUrl: ent.responsive_url || ent.responsiveUrl,
      isVideo: ent.is_video ?? ent.isVideo,
      width: ent.width,
      height: ent.height,
    });
    if (item) items.push(item);
  }
  return { items, nextCursor: json?.next_cursor || '' };
}

/**
 * Items found by reading the page itself (fallback): links to /media/<id>
 * with the thumbnail shown in them, sorted top-to-bottom, left-to-right.
 * @param {{href: string, src: string, top: number, left: number}[]} links
 */
export function itemsFromDomLinks(links) {
  const sorted = [...links].sort((a, b) => (Math.abs(a.top - b.top) > 8 ? a.top - b.top : a.left - b.left));
  const items = [];
  for (const l of sorted) {
    const id = mediaIdFromHref(l.href);
    // Skip lazy-load placeholders (data: URIs, blank src) until the real thumbnail is in.
    if (!id || !isVscoImageUrl(l.src)) continue;
    const item = makeItem({ id, type: 'image', responsiveUrl: l.src, isVideo: !!l.isVideo });
    if (item) items.push(item);
  }
  return items;
}

/** Adds the items not seen before (by media id) to `seen`; returns the new ones. */
export function addNew(seen, items) {
  const fresh = [];
  for (const item of items) {
    if (seen.has(item.mediaId)) continue;
    seen.set(item.mediaId, item);
    fresh.push(item);
  }
  return fresh;
}
