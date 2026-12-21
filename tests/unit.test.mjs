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
  assert.deepEqual(resolveType(str('<html>'), 'text/html; charset=utf-8'), { mime: 'text/html', kind: null, isImage: false, sniffed: false });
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

// Chrome and the Web Store refuse a manifest whose name or description is too long.
test('manifest: name and description fit Chrome\'s limits (45 and 132 characters)', () => {
  const manifest = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.name.length <= 45, `name is ${manifest.name.length} characters`);
  assert.ok(manifest.description.length <= 132, `description is ${manifest.description.length} characters`);
});

// ------------------------------------------------------------ collect mode (content/collect.js)
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// The collector is a classic script for injection; outside an extension it
// only exposes its pure helpers.
const collectCtx = { URL };
vm.runInNewContext(readFileSync(new URL('../extension/content/collect.js', import.meta.url), 'utf8'), collectCtx);
const { parseSrcset, originalVariants, chooseLargest, videoFile } = collectCtx.TidCollectTest;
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

test('collect: a video playing a file gives that file, also when it has other <source> files', () => {
  const base = 'https://site.test/post/1';
  assert.deepEqual(plain(videoFile({ currentSrc: 'https://cdn.test/v/a.mp4?sig=1,2', sources: [] }, base)),
    { url: 'https://cdn.test/v/a.mp4?sig=1,2' });
  // Chrome skipped the WebM and plays the MP4.
  assert.deepEqual(plain(videoFile({ currentSrc: 'https://site.test/v/b.mp4', sources: ['/v/a.webm', '/v/b.mp4'] }, base)),
    { url: 'https://site.test/v/b.mp4' });
});

test('collect: a streamed video (blob:, data: or srcObject) is told apart from a file', () => {
  const base = 'https://site.test/post/1';
  assert.deepEqual(plain(videoFile({ currentSrc: 'blob:https://site.test/1a2b', sources: [] }, base)), { streamed: true });
  assert.deepEqual(plain(videoFile({ currentSrc: 'data:video/mp4;base64,AAAA', sources: [] }, base)), { streamed: true });
  // A MediaStream or MediaSourceHandle in srcObject leaves currentSrc empty.
  assert.deepEqual(plain(videoFile({ currentSrc: '', sources: [], srcObject: true }, base)), { streamed: true });
});

test('collect: a video Chrome cannot play gives its first <source> file; one with no source gives nothing', () => {
  const base = 'https://site.test/post/1';
  assert.deepEqual(plain(videoFile({ currentSrc: '', sources: [null, '', '/v/b.mp4', '/v/c.webm'] }, base)),
    { url: 'https://site.test/v/b.mp4' });
  assert.equal(videoFile({ currentSrc: '', sources: [] }, base), null);
  assert.equal(videoFile({ currentSrc: '', sources: [null] }, base), null);
});

// ------------------------------------------------------------ streamed saves
import { writeFile } from '../extension/lib/folder.js';
import { peekBytes, idleAbort } from '../extension/lib/stream.js';

const bytesOf = (n, seed = 0) => Uint8Array.from({ length: n }, (_, i) => (i + seed) % 251);
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
/** A stream of `data` in `size`-byte chunks; errors instead of chunk number `failAt` if given. */
function chunked(data, size, { failAt = -1 } = {}) {
  let i = 0;
  let pos = 0;
  const state = { cancelled: false };
  const stream = new ReadableStream({
    pull(c) {
      if (i++ === failAt) return c.error(new TypeError('network error'));
      if (pos >= data.length) return c.close();
      c.enqueue(data.slice(pos, pos += size));
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  return Object.assign(stream, { state });
}

/**
 * A stand-in for FileSystemDirectoryHandle. Like Chrome, a file's new content
 * only replaces the old one when the writable is closed; abort keeps the old.
 */
function fakeDir(initial = {}, { failAfterBytes = Infinity } = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name)) {
        if (!create) throw new DOMException('not found', 'NotFoundError');
        files.set(name, new Uint8Array());
      }
      return {
        async createWritable() {
          const parts = [];
          let written = 0;
          const w = new WritableStream({
            async write(chunk) {
              const b = chunk instanceof Blob ? new Uint8Array(await chunk.arrayBuffer()) : new Uint8Array(chunk);
              written += b.length;
              if (written > failAfterBytes) throw new DOMException('disk full', 'QuotaExceededError');
              parts.push(b);
            },
            close() { files.set(name, concat(parts)); },
          });
          // FileSystemWritableFileStream also has write() on the stream itself.
          w.write = async (data) => {
            const writer = w.getWriter();
            try { await writer.write(data); } finally { writer.releaseLock(); }
          };
          return w;
        },
      };
    },
    async removeEntry(name) { files.delete(name); },
  };
}

test('writeFile: a Blob is written as before', async () => {
  const dir = fakeDir();
  await writeFile(dir, 'a.jpg', new Blob([bytesOf(10)]));
  assert.deepEqual(dir.files.get('a.jpg'), bytesOf(10));
});

test('writeFile: a Response is streamed in chunks, with progress against Content-Length', async () => {
  const data = bytesOf(10_000);
  const dir = fakeDir();
  const seen = [];
  const res = new Response(chunked(data, 1024), { headers: { 'content-length': '10000' } });
  await writeFile(dir, 'v.mp4', res, { onProgress: (done, total) => seen.push([done, total]) });
  assert.deepEqual(dir.files.get('v.mp4'), data);
  assert.equal(seen.length, 10);
  assert.deepEqual(seen[0], [1024, 10000]);
  assert.deepEqual(seen.at(-1), [10000, 10000]);
});

test('writeFile: total is unknown (0) for compressed or unsized bodies; a ReadableStream takes an explicit total', async () => {
  const dir = fakeDir();
  let last;
  await writeFile(dir, 'a.bin', new Response(chunked(bytesOf(50), 20), { headers: { 'content-length': '30', 'content-encoding': 'gzip' } }),
    { onProgress: (...a) => { last = a; } });
  assert.deepEqual(last, [50, 0]);
  await writeFile(dir, 'b.bin', new Response(chunked(bytesOf(50), 20)), { onProgress: (...a) => { last = a; } });
  assert.deepEqual(last, [50, 0]);
  await writeFile(dir, 'c.bin', chunked(bytesOf(50), 20), { total: 50, onProgress: (...a) => { last = a; } });
  assert.deepEqual(last, [50, 50]);
  assert.deepEqual(dir.files.get('c.bin'), bytesOf(50));
});

test('writeFile: a download that breaks off leaves no new file and keeps an old one', async () => {
  const dir = fakeDir({ 'old.mp4': bytesOf(5, 9) });
  await assert.rejects(writeFile(dir, 'new.mp4', chunked(bytesOf(5000), 1000, { failAt: 3 })), /network error/);
  assert.equal(dir.files.has('new.mp4'), false);
  await assert.rejects(writeFile(dir, 'old.mp4', chunked(bytesOf(5000), 1000, { failAt: 3 })), /network error/);
  assert.deepEqual(dir.files.get('old.mp4'), bytesOf(5, 9));
});

test('writeFile: a failing disk stops the download and reports the disk error', async () => {
  const dir = fakeDir({}, { failAfterBytes: 2500 });
  const src = chunked(bytesOf(10_000), 1000);
  await assert.rejects(writeFile(dir, 'v.mp4', src), (err) => err.name === 'QuotaExceededError');
  assert.equal(src.state.cancelled, true);
  assert.equal(dir.files.has('v.mp4'), false);
  // The Blob path cleans up the same way.
  await assert.rejects(writeFile(dir, 'b.jpg', new Blob([bytesOf(3000)])), (err) => err.name === 'QuotaExceededError');
  assert.equal(dir.files.has('b.jpg'), false);
});

test('peekBytes: reads the first bytes across chunks and gives back the whole stream', async () => {
  const data = bytesOf(5000);
  const { head, stream } = await peekBytes(chunked(data, 300), 1024);
  assert.ok(head.length >= 1024);
  assert.deepEqual(head, data.slice(0, head.length));
  assert.deepEqual(new Uint8Array(await new Response(stream).arrayBuffer()), data);

  const short = await peekBytes(chunked(bytesOf(10), 4), 1024);
  assert.deepEqual(short.head, bytesOf(10));
  assert.deepEqual(new Uint8Array(await new Response(short.stream).arrayBuffer()), bytesOf(10));
});

test('peekBytes: cancelling the returned stream cancels the source', async () => {
  const src = chunked(bytesOf(5000), 300);
  const { stream } = await peekBytes(src, 100);
  await stream.cancel();
  assert.equal(src.state.cancelled, true);
});

test('idleAbort: aborts only after a quiet spell; touch() resets it, done() stops it', async () => {
  const quiet = idleAbort(30);
  await sleepMs(60);
  assert.equal(quiet.signal.aborted, true);
  assert.equal(quiet.signal.reason.name, 'TimeoutError');

  const busy = idleAbort(40);
  for (let i = 0; i < 4; i++) { await sleepMs(20); busy.touch(); }
  assert.equal(busy.signal.aborted, false);
  busy.done();
  await sleepMs(60);
  assert.equal(busy.signal.aborted, false);
});

function sleepMs(ms) { return new Promise((r) => setTimeout(r, ms)); }

test('sizeProgress: MB with one decimal, "of" only when the total is known', async () => {
  const { sizeProgress } = await import('../extension/lib/stream.js');
  assert.equal(sizeProgress(12_900_000, 48_000_000), '12.3 of 45.8 MB');
  assert.equal(sizeProgress(5 * 1024 * 1024, 0), '5.0 MB');
  assert.equal(sizeProgress(0, 1024 * 1024), '0.0 of 1.0 MB');
});

// ------------------------------------------------------------ videos in tabs
import { sniffVideoType } from '../extension/lib/imagetype.js';
import { loadTabImage } from '../extension/lib/loader.js';
import { formatDuration, formatSize, itemNoun } from '../extension/lib/naming.js';
import http from 'node:http';

const enc = (s) => new TextEncoder().encode(s);
const box = (size, ...parts) => new Uint8Array([0, 0, 0, size, ...parts.flatMap((p) => [...(typeof p === 'string' ? enc(p) : p)])]);
const ebml = (doctype) => new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, ...enc(doctype), 0x42, 0x87]);

test('video containers are recognised from their first bytes', () => {
  assert.equal(sniffVideoType(box(0x20, 'ftypisom', [0, 0, 2, 0], 'isomiso2avc1mp41')), 'video/mp4');
  assert.equal(sniffVideoType(box(0x18, 'ftypmp42', [0, 0, 0, 0], 'mp42isom')), 'video/mp4');
  assert.equal(sniffVideoType(box(0x18, 'ftypdash', [0, 0, 0, 0], 'iso6mp41')), 'video/mp4');
  assert.equal(sniffVideoType(box(0x14, 'ftypqt  ', [0, 0, 2, 0], 'qt  ')), 'video/quicktime');
  assert.equal(sniffVideoType(box(0x14, 'ftyp3gp4', [0, 0, 0, 0], '3gp4')), 'video/3gpp');
  assert.equal(sniffVideoType(ebml('webm')), 'video/webm');
  assert.equal(sniffVideoType(ebml('matroska')), 'video/x-matroska');
  assert.equal(sniffVideoType(enc('RIFF\0\0\0\0AVI LIST')), 'video/x-msvideo');
  // Not videos: audio-only MP4, HEIC/AVIF images, a web page.
  assert.equal(sniffVideoType(box(0x14, 'ftypM4A ', [0, 0, 0, 0], 'M4A ')), null);
  assert.equal(sniffVideoType(box(0x18, 'ftypheic', [0, 0, 0, 0], 'mif1heic')), null);
  assert.equal(sniffVideoType(box(0x1c, 'ftypavif', [0, 0, 0, 0], 'avifmif1miaf')), null);
  assert.equal(sniffVideoType(enc('<!doctype html>')), null);
});

test('resolveType tells images and videos apart; the bytes win over the header', () => {
  const mp4 = box(0x18, 'ftypisom', [0, 0, 2, 0], 'isommp41');
  assert.deepEqual(resolveType(mp4, 'image/jpeg'), { mime: 'video/mp4', kind: 'video', isImage: false, sniffed: true });
  assert.deepEqual(resolveType(enc('????'), 'video/webm'), { mime: 'video/webm', kind: 'video', isImage: false, sniffed: false });
  assert.equal(resolveType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'video/mp4').kind, 'image');
  assert.equal(resolveType(enc('<html>'), 'text/html').kind, null);
  assert.equal(resolveType(box(0x14, 'ftypM4A ', [0, 0, 0, 0], 'M4A '), 'audio/mp4').kind, null);
});

test('video extensions come from the container', () => {
  assert.equal(extensionFor('video/mp4'), 'mp4');
  assert.equal(extensionFor('video/quicktime'), 'mov');
  assert.equal(extensionFor('video/webm'), 'webm');
  assert.equal(extensionFor('video/x-matroska'), 'mkv');
  assert.equal(extensionFor('video/3gpp'), '3gp');
  assert.equal(extensionFor('video/x-msvideo'), 'avi');
  assert.equal(extensionFor('video/x-flv'), 'flv');
});

test('formatSize: KB below 1 MB, then MB and GB', () => {
  assert.equal(formatSize(11_913), '12 KB');
  assert.equal(formatSize(500), '1 KB');
  assert.equal(formatSize(20 * 1024 * 1024 + 1000), '20.0 MB');
  assert.equal(formatSize(3.5 * 1024 ** 3), '3.50 GB');
  assert.equal(formatSize(0), '');
});

test('formatDuration and itemNoun', () => {
  assert.equal(formatDuration(42.4), '0:42');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3723), '1:02:03');
  assert.equal(formatDuration(NaN), '');
  assert.equal(formatDuration(Infinity), '');
  assert.equal(itemNoun([{ kind: 'image' }, {}]), 'image');
  assert.equal(itemNoun([{ kind: 'video' }]), 'video');
  assert.equal(itemNoun([{ kind: 'video' }, { kind: 'image' }]), 'file');
  assert.equal(itemNoun([]), 'image');
});

test('a tab showing a video becomes a video item without downloading the whole file', async () => {
  const SIZE = 8 * 1024 * 1024;
  const head = box(0x18, 'ftypisom', [0, 0, 2, 0], 'isommp41');
  let sent = 0;
  let closedEarly = false;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': SIZE });
    res.on('close', () => { closedEarly = sent < SIZE; });
    res.write(head);
    sent = head.length;
    const chunk = Buffer.alloc(64 * 1024);
    const pump = () => {
      while (sent < SIZE && !res.destroyed) {
        sent += chunk.length;
        if (!res.write(chunk)) return res.once('drain', pump);
      }
      if (!res.destroyed) res.end();
    };
    setTimeout(pump, 50);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/clip.mp4?sig=abc`;
  try {
    const result = await loadTabImage({ id: 1, url });
    assert.equal(result.status, 'ready');
    assert.equal(result.kind, 'video');
    assert.equal(result.mime, 'video/mp4');
    assert.equal(result.ext, 'mp4');
    assert.equal(result.size, SIZE);
    assert.equal(result.remoteUrl, url);
    assert.equal(result.blob, undefined);
    await sleepMs(200);
    assert.equal(closedEarly, true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
