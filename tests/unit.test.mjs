// Run with: node --test tests/unit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSettings, sanitizePrefix, fileNameFor, planNames, findConflicts,
  resolvePlan, highestNumber, numberInName,
} from '../extension/lib/naming.js';
import { sniffImageType, extensionFor, resolveType } from '../extension/lib/imagetype.js';
import { signedLinkExpiry, withTimeout } from '../extension/lib/loader.js';

const S = normalizeSettings({ prefix: 'House', separator: '_', start: 1, digits: 2 });
const jpgs = (n) => Array.from({ length: n }, () => ({ ext: 'jpg' }));

test('names follow prefix, separator, start and digits', () => {
  assert.deepEqual(planNames(jpgs(3), S), ['House_01.jpg', 'House_02.jpg', 'House_03.jpg']);
  assert.equal(planNames(jpgs(10), S)[9], 'House_10.jpg');
  const s0 = normalizeSettings({ prefix: 'Flat', separator: '-', start: 0, digits: 3 });
  assert.deepEqual(planNames([{ ext: 'webp' }, { ext: 'png' }], s0), ['Flat-000.webp', 'Flat-001.png']);
  assert.equal(fileNameFor(normalizeSettings({ prefix: '', separator: '_', start: 1, digits: 1 }), 7, 'jpg'), '7.jpg');
});

test('settings are clamped and prefixes sanitized', () => {
  assert.deepEqual(normalizeSettings({ start: 5, digits: 9, separator: '#' }), { prefix: 'House', separator: '_', start: 1, digits: 2 });
  assert.equal(sanitizePrefix('  ..My/Ho:use*?  '), 'MyHouse');
});

test('existing numbers are found across extensions and case', () => {
  const names = ['House_01.jpg', 'house_14.WEBP', 'House_x.jpg', 'Other_99.jpg', 'House_007.png', '.DS_Store'];
  assert.equal(numberInName('House_14.webp', S), 14);
  assert.equal(highestNumber(names, S), 14);
  assert.equal(highestNumber(['a.txt'], S), null);
});

test('conflict choices: overwrite, skip, continue', () => {
  const existing = ['House_01.jpg', 'House_03.jpg', 'notes.txt'];
  const items = jpgs(3);
  assert.deepEqual(findConflicts(planNames(items, S), existing), ['House_01.jpg', 'House_03.jpg']);
  assert.deepEqual(resolvePlan(items, S, existing, 'overwrite').map((p) => [p.name, p.action]),
    [['House_01.jpg', 'write'], ['House_02.jpg', 'write'], ['House_03.jpg', 'write']]);
  assert.deepEqual(resolvePlan(items, S, existing, 'skip').map((p) => [p.name, p.action]),
    [['House_01.jpg', 'skip'], ['House_02.jpg', 'write'], ['House_03.jpg', 'skip']]);
  assert.deepEqual(resolvePlan(items, S, existing, 'continue').map((p) => p.name),
    ['House_04.jpg', 'House_05.jpg', 'House_06.jpg']);
});

test('image types come from bytes, not from the URL or a wrong header', () => {
  const b = (...xs) => new Uint8Array(xs);
  const str = (s) => new TextEncoder().encode(s);
  assert.equal(sniffImageType(b(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
  assert.equal(sniffImageType(b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), 'image/png');
  assert.equal(sniffImageType(str('GIF89a......')), 'image/gif');
  assert.equal(sniffImageType(str('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffImageType(b(0, 0, 0, 0x1c, ...str('ftypavif'), 0, 0, 0, 0, ...str('avifmif1'))), 'image/avif');
  assert.equal(sniffImageType(b(0, 0, 0, 0x18, ...str('ftypheic'), 0, 0, 0, 0, ...str('mif1heic'))), 'image/heic');
  assert.equal(sniffImageType(str('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg">')), 'image/svg+xml');
  assert.equal(sniffImageType(str('<!doctype html><html>')), null);
  // A WebP served as image/jpeg is saved as .webp.
  const t = resolveType(str('RIFF\0\0\0\0WEBPVP8 '), 'image/jpeg');
  assert.equal(extensionFor(t.mime), 'webp');
  assert.deepEqual(resolveType(str('<html>'), 'text/html; charset=utf-8'), { mime: 'text/html', isImage: false, sniffed: false });
  assert.equal(extensionFor('image/jpeg'), 'jpg');
  assert.equal(extensionFor('image/svg+xml'), 'svg');
  assert.equal(extensionFor('image/x-portable-pixmap'), 'porta');
});

test('Instagram oe parameter is read as an expiry time', () => {
  const d = signedLinkExpiry('https://scontent-arn2-1.cdninstagram.com/v/t51/849891050_n.jpg?stp=x&oh=00_abc&oe=6AD90C99');
  assert.equal(d.getTime(), 0x6AD90C99 * 1000);
  assert.equal(signedLinkExpiry('https://example.com/a.jpg'), null);
});

test('withTimeout passes results through and gives up on a promise that never settles', async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 1000), 7);
  await assert.rejects(withTimeout(Promise.reject(new Error('boom')), 1000), /boom/);
  await assert.rejects(withTimeout(new Promise(() => {}), 20), (err) => err.name === 'TimeoutError');
});
