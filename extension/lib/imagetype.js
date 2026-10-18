// Image type detection. The real type is read from the file's first bytes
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
};

/** "image/JPEG; charset=binary" -> "image/jpeg". Returns '' for empty input. */
export function normalizeMime(header) {
  return String(header || '').split(';')[0].trim().toLowerCase();
}

export function isImageMime(mime) {
  return normalizeMime(mime).startsWith('image/');
}

/** File extension (without dot) for an image MIME type. */
export function extensionFor(mime) {
  const m = normalizeMime(mime);
  if (EXTENSIONS[m]) return EXTENSIONS[m];
  // Unknown image/* subtype: use a filesystem-safe version of the subtype.
  const sub = m.startsWith('image/') ? m.slice(6).replace(/^x-/, '').replace(/\+.*$/, '') : '';
  const safe = sub.replace(/[^a-z0-9]/g, '').slice(0, 5);
  return safe || 'img';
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

/**
 * Decides the real type of downloaded bytes.
 * @returns {{ mime: string, isImage: boolean, sniffed: boolean }}
 */
export function resolveType(headBytes, headerMime) {
  const sniffed = sniffImageType(headBytes);
  if (sniffed) return { mime: sniffed, isImage: true, sniffed: true };
  const header = normalizeMime(headerMime);
  return { mime: header || 'application/octet-stream', isImage: isImageMime(header), sniffed: false };
}
