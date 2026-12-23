// Image and video type detection. The real type is read from the file's first bytes
// ("magic numbers"); the Content-Type header is only a fallback. URL endings
// are never used, because signed CDN URLs hide them behind query strings.

const EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/apng': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/jxl': 'jxl',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/tiff': 'tif',
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/3gpp': '3gp',
  'video/3gpp2': '3g2',
  'video/x-msvideo': 'avi',
  'video/mpeg': 'mpg',
  'video/mp2t': 'ts',
  'video/ogg': 'ogv',
};

export const ALLOWED_EXTENSIONS = Object.freeze(new Set(Object.values(EXTENSIONS)));

const IMAGE_EXTENSIONS = new Set(Object.entries(EXTENSIONS).filter(([mime]) => mime.startsWith('image/')).map(([, ext]) => ext));

/** Whether an image can be saved with this extension. */
export function isImageExtension(ext) {
  return IMAGE_EXTENSIONS.has(ext.toLowerCase());
}

export function isAllowedExtension(ext) {
  return typeof ext === 'string' && ALLOWED_EXTENSIONS.has(ext.toLowerCase());
}

/** "image/JPEG; charset=binary" -> "image/jpeg". Returns '' for empty input. */
export function normalizeMime(header) {
  return String(header || '').split(';')[0].trim().toLowerCase();
}

export function isImageMime(mime) {
  return normalizeMime(mime).startsWith('image/');
}

export function isVideoMime(mime) {
  return normalizeMime(mime).startsWith('video/');
}

/** File extension (without dot) for an allowlisted image or video MIME type, or null. */
export function extensionFor(mime) {
  const m = normalizeMime(mime);
  return Object.hasOwn(EXTENSIONS, m) ? EXTENSIONS[m] : null;
}

function ascii(bytes, start, length) {
  let s = '';
  for (let i = start; i < start + length && i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function startsWith(bytes, sig, offset = 0) {
  if (bytes.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[offset + i] !== sig[i]) return false;
  return true;
}

/**
 * Detects the image type from the first bytes of a file.
 * @param {Uint8Array} bytes  at least the first ~64 bytes (1 KB for SVG)
 * @returns {string|null} MIME type, or null when the bytes are not a known image
 */
export function sniffImageType(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  const head6 = ascii(bytes, 0, 6);
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  if (ascii(bytes, 4, 4) === 'ftyp') {
    // ISO-BMFF container: AVIF or HEIC/HEIF. Check the major brand, then
    // the compatible brands (mif1 alone is ambiguous).
    const boxSize = (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
    const brands = [ascii(bytes, 8, 4)];
    for (let off = 16; off + 4 <= Math.min(boxSize, bytes.length); off += 4) brands.push(ascii(bytes, off, 4));
    if (brands.some((b) => b === 'avif' || b === 'avis')) return 'image/avif';
    if (brands.some((b) => ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(b))) return 'image/heic';
    if (brands.some((b) => b === 'mif1' || b === 'msf1')) return 'image/heif';
    return null;
  }
  if (startsWith(bytes, [0xff, 0x0a]) ||
      startsWith(bytes, [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a])) return 'image/jxl';
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return 'image/tiff';
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00]) && bytes.length > 5 && bytes[4] > 0) return 'image/x-icon';
  if (ascii(bytes, 0, 2) === 'BM' && bytes.length >= 26) return 'image/bmp';
  // SVG is text: look for an <svg element near the start.
  const text = ascii(bytes, 0, Math.min(bytes.length, 1024)).replace(/^﻿|^\xEF\xBB\xBF/, '').trimStart();
  if ((text.startsWith('<?xml') || text.startsWith('<svg') || text.startsWith('<!--') || text.startsWith('<!DOCTYPE svg')) &&
      /<svg[\s>]/i.test(text)) return 'image/svg+xml';
  return null;
}

// ISO-BMFF major brands that are not video: still images and audio.
const NOT_VIDEO_BRANDS = new Set(['avif', 'avis', 'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1',
  'M4A ', 'M4B ', 'M4P ', 'F4A ', 'F4B ']);

/**
 * Detects a video container from the first bytes of a file.
 * @param {Uint8Array} bytes  at least the first ~64 bytes
 * @returns {string|null} MIME type, or null when the bytes are not a known video container
 */
export function sniffVideoType(bytes) {
  if (!bytes || bytes.length < 12) return null;
  const box = ascii(bytes, 4, 4);
  if (box === 'ftyp') {
    const major = ascii(bytes, 8, 4);
    if (NOT_VIDEO_BRANDS.has(major)) return null;
    if (major === 'qt  ') return 'video/quicktime';
    if (major === 'M4V ') return 'video/x-m4v';
    if (major.startsWith('3g2')) return 'video/3gpp2';
    if (major.startsWith('3gp')) return 'video/3gpp';
    return 'video/mp4'; // isom, iso2…, mp41, mp42, avc1, dash…
  }
  // Older QuickTime files start with a movie box instead of ftyp.
  if (box === 'moov' || box === 'wide') return 'video/quicktime';
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    const header = ascii(bytes, 4, Math.min(bytes.length, 64) - 4);
    if (header.includes('webm')) return 'video/webm';
    if (header.includes('matroska')) return 'video/x-matroska';
    return null;
  }
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'AVI ') return 'video/x-msvideo';
  if (startsWith(bytes, [0x4f, 0x67, 0x67, 0x53, 0x00])) {
    const header = ascii(bytes, 0, Math.min(bytes.length, 1024));
    const audioOnly = (header.includes('\x01vorbis') || header.includes('OpusHead') || header.includes('\x7fFLAC')) &&
      !header.includes('\x80theora') && !header.includes('OVP80') && !header.includes('fishead');
    if (!audioOnly) return 'video/ogg';
    return null;
  }
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0xba]) || startsWith(bytes, [0x00, 0x00, 0x01, 0xb3])) return 'video/mpeg';
  if (bytes.length >= 189 && bytes[0] === 0x47) {
    let sync = true;
    for (let off = 188; off < bytes.length; off += 188) {
      if (bytes[off] !== 0x47) { sync = false; break; }
    }
    if (sync) return 'video/mp2t';
  }
  return null;
}

/**
 * Decides the real type of downloaded bytes from their magic numbers.
 * Never trusts an un-sniffed Content-Type header to classify bytes as media.
 * @returns {{ mime: string, kind: 'image'|'video'|null, isImage: boolean, sniffed: boolean }}
 */
export function resolveType(headBytes, headerMime) {
  const image = sniffImageType(headBytes);
  if (image) return { mime: image, kind: 'image', isImage: true, sniffed: true };
  const video = sniffVideoType(headBytes);
  if (video) return { mime: video, kind: 'video', isImage: false, sniffed: true };
  const header = normalizeMime(headerMime);
  return { mime: header || 'application/octet-stream', kind: null, isImage: false, sniffed: false };
}
