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

// ------------------------------------------------------------ VSCO
import {
  parseGalleryUrl, originalUrl, thumbUrl, extFromUrl, mediaIdFromHref, parseStateText,
  readGalleryState, readApiPage, itemsFromDomLinks, addNew,
} from '../extension/lib/vsco.js';

// Trimmed from the real testaccount88 page (2026-12-04), plus one video.
const VSCO_STATE = 'window.__PRELOADED_STATE__ = {"companionApp":{"appName":""},"rudderStack":{"dataStorage":undefined,"note":"undefined in a string stays"},'
  + '"entities":{"images":{'
  + '"690d409d9131a7adc1e970bf":{"id":"690d409d9131a7adc1e970bf","isVideo":false,"width":1366,"height":2048,"responsiveUrl":"im.vsco.co/aws-us-west-2/180240/201136361/690d409d9131a7adc1e970bf/vsco_110625.jpg"},'
  + '"690d408d9131a7adc1e970be":{"id":"690d408d9131a7adc1e970be","isVideo":false,"width":1366,"height":2048,"responsiveUrl":"im.vsco.co/aws-us-west-2/180240/201136361/690d408d9131a7adc1e970be/vsco_110625.jpg"},'
  + '"673bd9b510ac28001503f203":{"id":"673bd9b510ac28001503f203","isVideo":false,"width":4072,"height":6108,"responsiveUrl":"im.vsco.co/aws-us-west-2/180240/201136361/673bd9b510ac28001503f203/DSCF3046_DxO.jpg"}},'
  + '"videos":{"aaaa":{"id":"aaaa","isVideo":true}}},'
  + '"medias":{"byId":{},"bySiteId":{"201136361":{"medias":[{"type":"image","image":"690d409d9131a7adc1e970bf"},{"type":"video","video":"aaaa"},'
  + '{"type":"image","image":"690d408d9131a7adc1e970be"},{"type":"image","image":"673bd9b510ac28001503f203"}],"nextCursor":"","reqStatus":2,"errorMsg":""}}},'
  + '"sites":{"siteByUsername":{"testaccount88":{"error":"","site":{"id":201136361,"name":"Test"}}}}};';

test('VSCO gallery URLs are recognised, other pages are not', () => {
  assert.equal(parseGalleryUrl('https://vsco.co/testaccount88/gallery'), 'testaccount88');
  assert.equal(parseGalleryUrl('https://www.vsco.co/some.user_1/gallery/'), 'some.user_1');
  assert.equal(parseGalleryUrl('https://vsco.co/testaccount88/media/690d409d9131a7adc1e970bf'), null);
  assert.equal(parseGalleryUrl('https://vsco.co/testaccount88'), null);
  assert.equal(parseGalleryUrl('https://vsco.co/feed/gallery'), null);
  assert.equal(parseGalleryUrl('https://evil.example/vsco.co/x/gallery'), null);
  assert.equal(parseGalleryUrl('chrome://newtab/'), null);
});

test('VSCO URLs: original without ?w=, thumbnail, extension, media id', () => {
  const r = 'im.vsco.co/aws-us-west-2/180240/201136361/690d409d/vsco_110625.jpg';
  assert.equal(originalUrl(r), `https://${r}`);
  assert.equal(originalUrl(`https://${r}?w=480`), `https://${r}`);
  assert.equal(originalUrl(`//${r}?w=480&dpr=2`), `https://${r}`);
  assert.equal(thumbUrl(r), `https://${r}?w=480`);
  assert.equal(extFromUrl(`https://${r}`), 'jpg');
  assert.equal(extFromUrl('https://im.vsco.co/a/b/IMG_1.PNG'), 'png');
  assert.equal(extFromUrl('https://im.vsco.co/a/b/photo.jpeg'), 'jpg');
  assert.equal(extFromUrl('https://im.vsco.co/a/b/noext'), 'jpg');
  assert.equal(mediaIdFromHref('/testaccount88/media/690d409d9131a7adc1e970bf'), '690d409d9131a7adc1e970bf');
});

test('VSCO state script (not strict JSON) is parsed in gallery order, videos marked', () => {
  const state = parseStateText(VSCO_STATE);
  assert.ok(state);
  assert.equal(state.rudderStack.dataStorage, null);
  assert.equal(state.rudderStack.note, 'undefined in a string stays');
  const g = readGalleryState(state, 'TestAccount88');
  assert.equal(g.status, 'ok');
  assert.equal(g.siteId, '201136361');
  assert.equal(g.nextCursor, '');
  assert.deepEqual(g.items.map((i) => [i.mediaId, i.kind]), [
    ['690d409d9131a7adc1e970bf', 'image'], ['aaaa', 'video'],
    ['690d408d9131a7adc1e970be', 'image'], ['673bd9b510ac28001503f203', 'image']]);
  const first = g.items[0];
  assert.equal(first.originalUrl, 'https://im.vsco.co/aws-us-west-2/180240/201136361/690d409d9131a7adc1e970bf/vsco_110625.jpg');
  assert.equal(first.fileName, 'vsco_110625.jpg');
  assert.deepEqual([first.width, first.height, first.ext], [1366, 2048, 'jpg']);
});

test('VSCO: same file name, different media id, both kept; repeats dropped', () => {
  const g = readGalleryState(parseStateText(VSCO_STATE), 'testaccount88');
  const seen = new Map();
  assert.equal(addNew(seen, g.items).length, 4);
  assert.equal(addNew(seen, g.items).length, 0);
  assert.equal([...seen.values()].filter((i) => i.fileName === 'vsco_110625.jpg').length, 2);
});

test('VSCO: missing state, unknown account and broken text are told apart', () => {
  assert.equal(parseStateText('<html>no state</html>'), null);
  assert.equal(parseStateText('window.__PRELOADED_STATE__ = {"a":'), null);
  assert.equal(readGalleryState(null, 'x').status, 'missing');
  assert.equal(readGalleryState({ companionApp: {} }, 'x').status, 'missing');
  const gone = { medias: { bySiteId: {} }, entities: {}, sites: { siteByUsername: { nobody: { error: 'Not found', site: null } } } };
  assert.equal(readGalleryState(gone, 'nobody').status, 'not-found');
  const hidden = { medias: { bySiteId: {} }, entities: {}, sites: { siteByUsername: { hid: { error: '', site: { id: 5 } } } } };
  assert.equal(readGalleryState(hidden, 'hid').status, 'unavailable');
  const empty = { medias: { bySiteId: { 5: { medias: [], nextCursor: '' } } }, entities: { images: {} }, sites: { siteByUsername: { e: { error: '', site: { id: 5 } } } } };
  const g = readGalleryState(empty, 'e');
  assert.equal(g.status, 'ok');
  assert.equal(g.items.length, 0);
});

test('VSCO API page and page-link fallback give the same item shape', () => {
  const page = readApiPage({
    media: [
      { type: 'image', image: { _id: 'b1', responsive_url: 'im.vsco.co/x/1/b1/vsco_1.jpg', is_video: false, width: 2048, height: 2048 } },
      { type: 'video', video: { _id: 'v1', is_video: true } },
    ],
    next_cursor: 'abc',
  });
  assert.equal(page.nextCursor, 'abc');
  assert.deepEqual(page.items.map((i) => [i.mediaId, i.kind, i.width]), [['b1', 'image', 2048], ['v1', 'video', 0]]);
  assert.equal(readApiPage({ media: [] }).nextCursor, '');
  // Page links come column by column; the result is row by row.
  const dom = itemsFromDomLinks([
    { href: '/u/media/a', src: 'https://im.vsco.co/x/a/1.jpg?w=480', top: 475, left: 939 },
    { href: '/u/media/e', src: 'https://im.vsco.co/x/e/5.jpg?w=480', top: 915, left: 939 },
    { href: '/u/media/b', src: 'https://im.vsco.co/x/b/2.jpg?w=480', top: 478, left: 1241 },
    { href: '/u/media/c', src: '', top: 475, left: 1542 },
    { href: '/u/media/d', src: 'data:image/gif;base64,R0lGOD', top: 475, left: 1844 },
  ]);
  assert.deepEqual(dom.map((i) => i.mediaId), ['a', 'b', 'e']);
  assert.equal(dom[0].originalUrl, 'https://im.vsco.co/x/a/1.jpg');
});

// ------------------------------------------------------------ collect mode (content/collect.js)
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// The collector is a classic script for injection; outside an extension it
// only exposes its pure helpers.
const collectCtx = { URL };
vm.runInNewContext(readFileSync(new URL('../extension/content/collect.js', import.meta.url), 'utf8'), collectCtx);
const { parseSrcset, originalVariants, chooseLargest } = collectCtx.TidCollectTest;
const plain = (x) => JSON.parse(JSON.stringify(x));

test('collect: srcset is split at URL starts, also without spaces and with commas in URLs', () => {
  assert.deepEqual(plain(parseSrcset('https://cdn.x/a.jpg?a=1,2&oh=z 1080w,https://cdn.x/b.jpg 750w', 'https://x.com/')), [
    { url: 'https://cdn.x/a.jpg?a=1,2&oh=z', descriptor: '1080w' },
    { url: 'https://cdn.x/b.jpg', descriptor: '750w' },
  ]);
  assert.deepEqual(plain(parseSrcset('/p/a.jpg 1x, /p/b.jpg 2x', 'https://site.test/page')).map((c) => c.url),
    ['https://site.test/p/a.jpg', 'https://site.test/p/b.jpg']);
  assert.deepEqual(plain(parseSrcset('', 'https://x.com/')), []);
});

test('collect: VSCO thumbnails get their original, other URLs nothing', () => {
  assert.deepEqual(plain(originalVariants('https://im.vsco.co/1/abc/vsco_1.jpg?w=480&dpr=2')), ['https://im.vsco.co/1/abc/vsco_1.jpg']);
  assert.deepEqual(plain(originalVariants('https://im.vsco.co/1/abc/vsco_1.jpg')), []);
  // Signed Meta links must never be changed.
  assert.deepEqual(plain(originalVariants('https://scontent.cdninstagram.com/v/a.jpg?oh=1&oe=2')), []);
});

test('collect: the largest measured candidate wins; the shown one if none could be measured', () => {
  const pick = (cs) => chooseLargest(cs)?.url;
  assert.equal(pick([
    { url: 'a', width: 750, height: 957, shown: true },
    { url: 'b', width: 864, height: 1102 },
    { url: 'c', width: 0, height: 0 },
  ]), 'b');
  assert.equal(pick([{ url: 'a', width: 0, height: 0 }, { url: 'b', width: 0, height: 0, shown: true }]), 'b');
  assert.equal(pick([]), undefined);
});
