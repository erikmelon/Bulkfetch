// File naming: prefix + separator + zero-padded number + extension,
// e.g. House_01.jpg. Pure functions, shared by the panel and the tests.

export const DEFAULT_SETTINGS = Object.freeze({
  prefix: 'House',
  separator: '_',
  start: 1,
  digits: 2,
});

export const SEPARATORS = Object.freeze([
  { value: '_', label: 'Underscore  _' },
  { value: '-', label: 'Hyphen  -' },
  { value: ' ', label: 'Space' },
  { value: '.', label: 'Dot  .' },
  { value: '', label: 'None' },
]);

// Characters macOS (and other systems) cannot or should not have in names.
const ILLEGAL = /[\/\\:*?"<>|\u0000-\u001f\u007f]/g;

/** Removes characters that are not allowed in file names. */
export function sanitizePrefix(prefix) {
  return String(prefix ?? '')
    .replace(ILLEGAL, '')
    .replace(/^[.\s]+/, '') // a leading dot would hide the file in Finder
    .replace(/\s+$/, '')
    .slice(0, 120);
}

/** Brings stored or typed settings into their allowed ranges. */
export function normalizeSettings(raw = {}) {
  const s = { ...DEFAULT_SETTINGS, ...raw };
  const separator = SEPARATORS.some((o) => o.value === s.separator) ? s.separator : DEFAULT_SETTINGS.separator;
  return {
    prefix: sanitizePrefix(s.prefix),
    separator,
    start: Number(s.start) === 0 ? 0 : 1,
    digits: [1, 2, 3].includes(Number(s.digits)) ? Number(s.digits) : DEFAULT_SETTINGS.digits,
  };
}

export function formatNumber(n, digits) {
  return String(n).padStart(digits, '0');
}

/** Name without extension for number n, e.g. "House_07". */
export function stemFor(settings, n) {
  const num = formatNumber(n, settings.digits);
  return settings.prefix ? `${settings.prefix}${settings.separator}${num}` : num;
}

export function fileNameFor(settings, n, ext) {
  return `${stemFor(settings, n)}.${ext}`;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Number in an existing file name that follows this naming pattern, any
 * extension and any number of digits (House_7.png, House_012.jpg ...).
 * Comparison ignores case, as the default macOS file system does.
 * @returns {number|null}
 */
export function numberInName(name, settings) {
  const lead = settings.prefix ? escapeRegExp(settings.prefix + settings.separator) : '';
  const re = new RegExp(`^${lead}(\\d+)\\.[a-z0-9]{1,5}$`, 'i');
  const m = re.exec(name);
  return m ? Number.parseInt(m[1], 10) : null;
}

/** Highest number among existing names that follow the pattern, or null. */
export function highestNumber(names, settings) {
  let max = null;
  for (const name of names) {
    const n = numberInName(name, settings);
    if (n !== null && (max === null || n > max)) max = n;
  }
  return max;
}

/**
 * Names for a list of items in order, numbered from `firstNumber`.
 * @param {{ext: string}[]} items
 */
export function planNames(items, settings, firstNumber = settings.start) {
  return items.map((item, i) => fileNameFor(settings, firstNumber + i, item.ext));
}

/** Names in the plan that already exist (case-insensitive). */
export function findConflicts(names, existingNames) {
  const existing = new Set([...existingNames].map((n) => n.toLowerCase()));
  return names.filter((n) => existing.has(n.toLowerCase()));
}

/**
 * Final write plan after the user's answer to the existing-files prompt.
 * @param {'overwrite'|'skip'|'continue'} choice
 * @returns {{item: any, name: string, action: 'write'|'skip'}[]}
 */
export function resolvePlan(items, settings, existingNames, choice) {
  const existing = new Set([...existingNames].map((n) => n.toLowerCase()));
  if (choice === 'continue') {
    const highest = highestNumber(existingNames, settings);
    const first = highest === null ? settings.start : Math.max(settings.start, highest + 1);
    return planNames(items, settings, first).map((name, i) => ({ item: items[i], name, action: 'write' }));
  }
  return planNames(items, settings).map((name, i) => ({
    item: items[i],
    name,
    action: choice === 'skip' && existing.has(name.toLowerCase()) ? 'skip' : 'write',
  }));
}

/** "0:42", "1:05", "1:02:03"; '' when the duration is unknown. */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const t = Math.round(seconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** 'image', 'video' or 'file' (a mix), for counts like "Download 3 videos". */
export function itemNoun(items) {
  const videos = items.filter((x) => x.kind === 'video').length;
  if (!videos) return 'image';
  return videos === items.length ? 'video' : 'file';
}

/** "12 KB", "20.0 MB", "3.50 GB"; '' when unknown (0). */
export function formatSize(bytes) {
  if (!(bytes > 0)) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
