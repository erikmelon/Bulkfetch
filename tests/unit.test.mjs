// Run with: node --test tests/unit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSettings, sanitizePrefix, fileNameFor, planNames, findConflicts,
  resolvePlan, highestNumber,
} from '../extension/lib/naming.js';
import { sniffImageType, extensionFor, resolveType } from '../extension/lib/imagetype.js';
import { releaseNotes } from '../tools/release-notes.mjs';
import { sharedFiles } from '../tools/check-shared-files.mjs';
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

test('an image whose type may change conflicts with every image of that name', () => {
  const settings = { prefix: 'House', separator: '_', start: 1, digits: 2 };
  const items = [{ ext: 'jpg', extMayChange: true }, { ext: 'jpg', extMayChange: true }, { ext: 'jpg' }];
  const names = planNames(items, settings);
  const existing = ['house_01.webp', 'House_02.mp4', 'House_03.webp'];
  assert.deepEqual(findConflicts(names, existing, items), ['house_01.webp']);
  assert.deepEqual(resolvePlan(items, settings, existing, 'skip').map((p) => p.action), ['skip', 'write', 'write']);
});

test('existing numbers are found across extensions and case', () => {
  const names = ['House_01.jpg', 'house_14.WEBP', 'House_x.jpg', 'Other_99.jpg', 'House_007.png', '.DS_Store'];
  assert.equal(highestNumber(names, S), 14);
  assert.equal(highestNumber(['a.txt'], S), null);

  // Regex metacharacters in prefix and dot separator match literally.
  const meta = normalizeSettings({ prefix: 'My.House (1)+[a]', separator: '.', start: 1, digits: 2 });
  assert.equal(highestNumber(['MyXHouse (1)+[a].99.jpg', 'my.house (1)+[a].03.PNG', 'My.House (1)+[a]X50.jpg', 'My.House (1)+[a].12.webp'], meta), 12);

  // Empty prefix matches bare numbered files only.
  const bare = normalizeSettings({ prefix: '', separator: '_', start: 1, digits: 2 });
  assert.equal(highestNumber(['House_99.jpg', '02.png', '15.JPG', '_20.jpg'], bare), 15);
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

  // Precomputed highest is reused without rescanning, including null and 0.
  assert.deepEqual(resolvePlan(items, S, existing, 'continue', { highest: 10 }).map((p) => p.name),
    ['House_11.jpg', 'House_12.jpg', 'House_13.jpg']);
  assert.deepEqual(resolvePlan(items, S, existing, 'continue', { highest: null }).map((p) => p.name),
    ['House_01.jpg', 'House_02.jpg', 'House_03.jpg']);
  assert.deepEqual(resolvePlan(items, S, existing, 'continue', { highest: undefined }).map((p) => p.name),
    ['House_04.jpg', 'House_05.jpg', 'House_06.jpg']);
  const s0 = normalizeSettings({ prefix: 'House', separator: '_', start: 0, digits: 2 });
  assert.deepEqual(resolvePlan(jpgs(2), s0, ['House_00.jpg'], 'continue', { highest: 0 }).map((p) => p.name),
    ['House_01.jpg', 'House_02.jpg']);
  assert.deepEqual(resolvePlan(jpgs(2), s0, ['House_05.jpg'], 'continue', { highest: null }).map((p) => p.name),
    ['House_00.jpg', 'House_01.jpg']);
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
  assert.equal(sniffImageType(b(0xef, 0xbb, 0xbf, ...str('<svg xmlns="http://www.w3.org/2000/svg">'))), 'image/svg+xml');
  assert.equal(sniffImageType(str('<!doctype html><html>')), null);
  // A WebP served as image/jpeg is saved as .webp.
  const t = resolveType(str('RIFF\0\0\0\0WEBPVP8 '), 'image/jpeg');
  assert.equal(extensionFor(t.mime), 'webp');
  assert.deepEqual(resolveType(str('<html>'), 'text/html; charset=utf-8'), { mime: 'text/html', kind: null, isImage: false, sniffed: false });
  assert.equal(extensionFor('image/jpeg'), 'jpg');
  assert.equal(extensionFor('image/svg+xml'), 'svg');
  assert.equal(extensionFor('image/x-portable-pixmap'), null);
  assert.equal(extensionFor('video/html'), null);
  assert.equal(extensionFor('video/exe'), null);
  assert.equal(extensionFor('__proto__'), null);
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
  isVscoUrl, isVscoImageUrl, parseGalleryUrl, originalUrl, thumbUrl, extFromUrl, mediaIdFromHref, parseStateText,
  readGalleryState, readApiPage, itemsFromDomLinks, addNew,
} from '../extension/lib/vsco.js';
import * as vscoTab from '../extension/lib/vsco-tab.js';

// The shape of a real gallery page (2026-12-04) with made-up names and ids, plus one video.
const VSCO_STATE = 'window.__PRELOADED_STATE__ = {"companionApp":{"appName":""},"rudderStack":{"dataStorage":undefined,"note":"undefined in a string stays"},'
  + '"entities":{"images":{'
  + '"aaaaaaaaaaaaaaaaaaaaaa01":{"id":"aaaaaaaaaaaaaaaaaaaaaa01","isVideo":false,"width":1366,"height":2048,"responsiveUrl":"im.vsco.co/aws-us-west-2/100000/100000001/aaaaaaaaaaaaaaaaaaaaaa01/vsco_110625.jpg"},'
  + '"aaaaaaaaaaaaaaaaaaaaaa02":{"id":"aaaaaaaaaaaaaaaaaaaaaa02","isVideo":false,"width":1366,"height":2048,"responsiveUrl":"im.vsco.co/aws-us-west-2/100000/100000001/aaaaaaaaaaaaaaaaaaaaaa02/vsco_110625.jpg"},'
  + '"aaaaaaaaaaaaaaaaaaaaaa03":{"id":"aaaaaaaaaaaaaaaaaaaaaa03","isVideo":false,"width":4072,"height":6108,"responsiveUrl":"im.vsco.co/aws-us-west-2/100000/100000001/aaaaaaaaaaaaaaaaaaaaaa03/IMG_0001.jpg"}},'
  + '"videos":{"aaaa":{"id":"aaaa","isVideo":true}}},'
  + '"medias":{"byId":{},"bySiteId":{"100000001":{"medias":[{"type":"image","image":"aaaaaaaaaaaaaaaaaaaaaa01"},{"type":"video","video":"aaaa"},'
  + '{"type":"image","image":"aaaaaaaaaaaaaaaaaaaaaa02"},{"type":"image","image":"aaaaaaaaaaaaaaaaaaaaaa03"}],"nextCursor":"","reqStatus":2,"errorMsg":""}}},'
  + '"sites":{"siteByUsername":{"exampleuser":{"error":"","site":{"id":100000001,"name":"Test"}}}}};';

test('VSCO gallery URLs are recognised, other pages are not', () => {
  assert.equal(parseGalleryUrl('https://vsco.co/exampleuser/gallery'), 'exampleuser');
  assert.equal(parseGalleryUrl('https://www.vsco.co/some.user_1/gallery/'), 'some.user_1');
  assert.equal(parseGalleryUrl('https://vsco.co/exampleuser/media/aaaaaaaaaaaaaaaaaaaaaa01'), null);
  assert.equal(parseGalleryUrl('https://vsco.co/exampleuser'), null);
  assert.equal(parseGalleryUrl('https://vsco.co/feed/gallery'), null);
  assert.equal(parseGalleryUrl('https://evil.example/vsco.co/x/gallery'), null);
  assert.equal(parseGalleryUrl('chrome://newtab/'), null);
});

test('VSCO URLs: original without ?w=, thumbnail, extension, media id', () => {
  const r = 'im.vsco.co/aws-us-west-2/100000/100000001/abc123/vsco_110625.jpg';
  assert.equal(originalUrl(r), `https://${r}`);
  assert.equal(originalUrl(`https://${r}?w=480`), `https://${r}`);
  assert.equal(originalUrl(`//${r}?w=480&dpr=2`), `https://${r}`);
  assert.equal(thumbUrl(r), `https://${r}?w=480`);
  assert.equal(extFromUrl(`https://${r}`), 'jpg');
  assert.equal(extFromUrl('https://im.vsco.co/a/b/IMG_1.PNG'), 'png');
  assert.equal(extFromUrl('https://im.vsco.co/a/b/photo.jpeg'), 'jpg');
  assert.equal(extFromUrl('https://im.vsco.co/a/b/noext'), 'jpg');
  assert.equal(extFromUrl('https://im.vsco.co/a/b/file.html'), 'jpg');
  assert.equal(extFromUrl('https://im.vsco.co/a/b/file.exe'), 'jpg');
  assert.equal(extFromUrl('https://im.vsco.co/a/b/file.svg'), 'jpg');
  assert.equal(mediaIdFromHref('/exampleuser/media/aaaaaaaaaaaaaaaaaaaaaa01'), 'aaaaaaaaaaaaaaaaaaaaaa01');
});

test('VSCO state script (not strict JSON) is parsed in gallery order, videos marked', () => {
  const state = parseStateText(VSCO_STATE);
  assert.ok(state);
  assert.equal(state.rudderStack.dataStorage, null);
  assert.equal(state.rudderStack.note, 'undefined in a string stays');
  const g = readGalleryState(state, 'ExampleUser');
  assert.equal(g.status, 'ok');
  assert.equal(g.siteId, '100000001');
  assert.equal(g.nextCursor, '');
  assert.deepEqual(g.items.map((i) => [i.mediaId, i.kind]), [
    ['aaaaaaaaaaaaaaaaaaaaaa01', 'image'], ['aaaa', 'video'],
    ['aaaaaaaaaaaaaaaaaaaaaa02', 'image'], ['aaaaaaaaaaaaaaaaaaaaaa03', 'image']]);
  const first = g.items[0];
  assert.equal(first.originalUrl, 'https://im.vsco.co/aws-us-west-2/100000/100000001/aaaaaaaaaaaaaaaaaaaaaa01/vsco_110625.jpg');
  assert.equal(first.fileName, 'vsco_110625.jpg');
  assert.deepEqual([first.width, first.height, first.ext], [1366, 2048, 'jpg']);
});

test('VSCO: same file name, different media id, both kept; repeats dropped', () => {
  const g = readGalleryState(parseStateText(VSCO_STATE), 'exampleuser');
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

test('VSCO origin and image host checks reject non-VSCO hosts', () => {
  assert.equal(isVscoUrl('https://vsco.co/exampleuser/gallery'), true);
  assert.equal(isVscoUrl('https://www.vsco.co/exampleuser/media/123'), true);
  assert.equal(isVscoUrl('http://VSCO.CO/feed'), true);
  assert.equal(isVscoUrl('https://other.example/profile'), false);
  assert.equal(isVscoUrl('https://vsco.co.evil.example/a/gallery'), false);
  assert.equal(isVscoUrl('https://evil.vsco.co/a/gallery'), false);
  assert.equal(isVscoUrl('https://im.vsco.co/a/b.jpg'), false);
  assert.equal(isVscoUrl('chrome://extensions/'), false);
  assert.equal(isVscoUrl('javascript:alert(1)'), false);
  assert.equal(isVscoUrl(''), false);

  assert.equal(isVscoImageUrl('https://im.vsco.co/a/b.jpg'), true);
  assert.equal(isVscoImageUrl('https://img.vsco.co/a/b.jpg'), true);
  assert.equal(isVscoImageUrl('http://i.vsco.co/a/b.jpg'), true);
  assert.equal(isVscoImageUrl('https://127.0.0.1:8080/canary.jpg'), false);
  assert.equal(isVscoImageUrl('https://im.vsco.co.evil.example/a/b.jpg'), false);
  assert.equal(isVscoImageUrl('https://user:pass@im.vsco.co/a/b.jpg'), false);
  assert.equal(isVscoImageUrl('data:image/png;base64,AAAA'), false);

  assert.equal(originalUrl('127.0.0.1:8080/canary.jpg'), '');
  assert.equal(originalUrl('https://other.example/photo.jpg?w=480'), '');
  assert.equal(originalUrl('im.vsco.co@evil.example/photo.jpg'), '');
  assert.equal(originalUrl('https://im.vsco.co.evil.example/photo.jpg'), '');
  assert.equal(originalUrl('javascript:alert(1)'), '');
  assert.equal(originalUrl('img.vsco.co/a/b.jpg?w=480'), 'https://img.vsco.co/a/b.jpg');
  assert.equal(originalUrl('i.vsco.co/a/b.jpg?w=480'), 'https://i.vsco.co/a/b.jpg');

  const parsedPage = readApiPage({
    media: [
      { type: 'image', image: { _id: 'canary1', responsive_url: '127.0.0.1:8080/canary.jpg', is_video: false } },
      { type: 'image', image: { _id: 'evil2', responsive_url: 'https://evil.example/pic.jpg', is_video: false } },
    ],
  });
  assert.deepEqual(parsedPage.items, []);

  const stateWithCanary = {
    entities: { images: { canary1: { id: 'canary1', isVideo: false, responsiveUrl: '127.0.0.1:8080/canary.jpg' } } },
    medias: { bySiteId: { 1: { medias: [{ type: 'image', image: 'canary1' }], nextCursor: '' } } },
    sites: { siteByUsername: { testuser: { error: '', site: { id: 1 } } } },
  };
  assert.deepEqual(readGalleryState(stateWithCanary, 'testuser').items, []);
});

test('vsco-tab refuses to inject or fetch when tab is not on VSCO (pre-check and TOCTOU)', async () => {
  const prevChrome = globalThis.chrome;
  try {
    // 1. Pre-injection guard blocks non-VSCO tab.url and non-VSCO tab.pendingUrl.
    let executeCalls = 0;
    let fetchCalls = 0;
    const mockTab = { id: 1, url: 'https://other.example/profile' };
    globalThis.chrome = {
      tabs: { get: async () => mockTab },
      scripting: {
        executeScript: async () => {
          executeCalls++;
          return [{ result: null }];
        },
      },
    };
    await assert.rejects(vscoTab.readStateScript(1, 'alice'), /VSCO/);
    await assert.rejects(vscoTab.fetchApiPage(1, 'site123', 'cursor1'), /VSCO/);
    await assert.rejects(vscoTab.scrollAndRead(1, 0), /VSCO/);
    assert.equal(executeCalls, 0);

    // In-flight navigation away from VSCO via pendingUrl is also rejected.
    mockTab.url = 'https://vsco.co/alice/gallery';
    mockTab.pendingUrl = 'https://other.example/profile';
    await assert.rejects(vscoTab.fetchApiPage(1, 'site123', 'cursor1'), /VSCO/);
    assert.equal(executeCalls, 0);
    delete mockTab.pendingUrl;

    // 2. TOCTOU guard inside each injected function blocks execution if location changed.
    let scrolled = false;
    let injectedLocation = new URL('https://other.example/profile');
    globalThis.chrome = {
      tabs: { get: async () => ({ id: 1, url: 'https://vsco.co/alice/gallery' }) },
      scripting: {
        executeScript: async ({ func, args }) => {
          executeCalls++;
          const sandbox = {
            location: injectedLocation,
            URLSearchParams,
            setTimeout,
            fetch: async () => {
              fetchCalls++;
              return { ok: true, status: 200, json: async () => ({ media: [], next_cursor: '' }), text: async () => '' };
            },
            window: { scrollTo: () => { scrolled = true; }, innerHeight: 800, scrollY: 0, scrollX: 0 },
            document: { scripts: [], documentElement: { scrollHeight: 800 }, querySelectorAll: () => [] },
          };
          const fn = vm.runInNewContext(`(${func.toString()})`, sandbox);
          try {
            return [{ result: await fn(...args) }];
          } catch (err) {
            return [{ error: { message: err.message } }];
          }
        },
      },
    };
    await assert.rejects(vscoTab.readStateScript(1, 'alice'), /VSCO/);
    await assert.rejects(vscoTab.fetchApiPage(1, 'site123', 'cursor1'), /VSCO/);
    await assert.rejects(vscoTab.scrollAndRead(1, 0), /VSCO/);
    assert.equal(fetchCalls, 0);
    assert.equal(scrolled, false);

    // 3. Valid VSCO origin succeeds.
    injectedLocation = new URL('https://vsco.co/alice/gallery');
    const ok = await vscoTab.fetchApiPage(1, 'site123', 'cursor1');
    assert.deepEqual(JSON.parse(JSON.stringify(ok)), { httpStatus: 200, json: { media: [], next_cursor: '' } });
    assert.equal(fetchCalls, 1);
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

// Chrome and the Web Store refuse a manifest whose name or description is too long.
test('manifest: name and description fit Chrome\'s limits (45 and 132 characters)', () => {
  const manifest = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.name.length <= 45, `name is ${manifest.name.length} characters`);
  assert.ok(manifest.description.length <= 132, `description is ${manifest.description.length} characters`);
});

test('changelog: the newest version is the manifest\'s, with a date and text', () => {
  const { version } = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  // Changes waiting for the next version may stand above it.
  const [entry] = changelog.split(/^## /m).slice(1).filter((e) => !/^Unreleased\s/.test(e));
  const [heading, ...body] = entry.split(/\r?\n/);
  assert.match(heading, /^\d+(\.\d+)+ — \d{4}-\d{2}-\d{2}$/);
  assert.equal(heading.split(' ')[0], version, `CHANGELOG.md has no entry for ${version} at the top`);
  assert.ok(body.join('').trim(), `the entry for ${version} is empty`);
});

test('release notes: the version\'s own changelog entry, with links to files at its tag', () => {
  const changelog = '# Changelog\r\n\r\n## Unreleased\r\n\r\n- Later.\r\n\r\n## 1.2.0 — 2026-01-02\r\n\r\n- **New:** a [page](PAGE.md) and a [site](https://example.com/).\r\n\r\n## 1.1.0 — 2026-01-01\r\n\r\n- Old.\r\n';
  assert.equal(
    releaseNotes(changelog, '1.2.0'),
    '- **New:** a [page](https://github.com/erikmelon/Bulkfetch/blob/v1.2.0/PAGE.md) and a [site](https://example.com/).',
  );
  assert.equal(releaseNotes(changelog, '1.1.0'), '- Old.');
  assert.throws(() => releaseNotes(changelog, '1.2'), /no entry for 1\.2$/);
});

test('shared files: only older pull requests that change the same extension file are named', () => {
  const changed = new Map([
    [14, ['extension/lib/naming.js']],
    [12, ['extension/sidepanel/sidepanel.js', 'extension/lib/folder.js', 'extension/lib/folder.js', 'README.md']],
    [11, ['tests/unit.test.mjs', 'README.md']],
    [10, ['extension/lib/naming.js']],
    [13, ['extension/lib/naming.js', 'extension/lib/folder.js', 'tests/unit.test.mjs', 'README.md']],
  ]);
  assert.deepEqual(sharedFiles(13, changed), [
    { number: 10, files: ['extension/lib/naming.js'] },
    { number: 12, files: ['extension/lib/folder.js'] },
  ]);
  assert.deepEqual(sharedFiles(11, changed), [], 'tests and docs may be shared');
  assert.deepEqual(sharedFiles(10, changed), [], 'the oldest one may go first');
});

test('download links: give the ZIP that the release workflow publishes, never the main branch', () => {
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  assert.match(read('.github/workflows/release.yml'), /gh release create "\$tag" Bulkfetch\.zip /);
  for (const file of ['README.md', 'docs/index.html']) {
    const links = read(file).match(/https:[^\s"')]+\.zip/g) ?? [];
    assert.ok(links.length, `${file} has a download link`);
    for (const link of links) assert.equal(link, 'https://github.com/erikmelon/Bulkfetch/releases/latest/download/Bulkfetch.zip', file);
  }
});

// ------------------------------------------------------------ collect mode (content/collect.js)
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// The collector is a classic script for injection; outside an extension it
// only exposes its pure helpers.
const COLLECT_URL_CORE_SRC = readFileSync(new URL('../extension/lib/collect-url-core.js', import.meta.url), 'utf8');
const ANNOUNCE_CORE_SRC = readFileSync(new URL('../extension/lib/announce-core.js', import.meta.url), 'utf8');
const COLLECT_SRC = readFileSync(new URL('../extension/content/collect.js', import.meta.url), 'utf8');
function runCollectorInContext(ctx, { includeUrlCore = true, includeAnnouncer = true } = {}) {
  vm.createContext(ctx);
  if (includeUrlCore) vm.runInContext(COLLECT_URL_CORE_SRC, ctx);
  if (includeAnnouncer) vm.runInContext(ANNOUNCE_CORE_SRC, ctx);
  vm.runInContext(COLLECT_SRC, ctx);
}
const collectCtx = { URL, setTimeout, clearTimeout };
runCollectorInContext(collectCtx);
const {
  parseSrcset,
  parseDescriptor,
  originalVariants,
  rankCandidates,
  probeCandidates,
  chooseLargest,
  videoFile,
} = collectCtx.TidCollectTest;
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

test('collect: parseDescriptor parses valid width and density descriptors and rejects invalid ones', () => {
  assert.deepEqual(plain(parseDescriptor('1080w')), { type: 'w', value: 1080 });
  assert.deepEqual(plain(parseDescriptor(' 2048W ')), { type: 'w', value: 2048 });
  assert.deepEqual(plain(parseDescriptor('2x')), { type: 'x', value: 2 });
  assert.deepEqual(plain(parseDescriptor('1.5X')), { type: 'x', value: 1.5 });
  assert.deepEqual(plain(parseDescriptor('.5x')), { type: 'x', value: 0.5 });
  for (const bad of ['', null, undefined, '0w', '0x', '-100w', '100px', 'abc', '1.5w']) {
    assert.equal(parseDescriptor(bad), null, `expected null for ${String(bad)}`);
  }
});

test('collect: rankCandidates orders originals, then w desc, then x desc, then undescribed, preserving ties', () => {
  const ranked = plain(rankCandidates([
    { url: 'https://cdn.test/plain.jpg', descriptor: '' },
    { url: 'https://cdn.test/d1.jpg', descriptor: '1x' },
    { url: 'https://cdn.test/w720.jpg', descriptor: '720w' },
    { url: 'https://cdn.test/w2048.avif', descriptor: '2048w' },
    { url: 'https://cdn.test/d2.jpg', descriptor: '2x' },
    { url: 'https://cdn.test/w2048.webp', descriptor: '2048w' },
    { url: 'https://cdn.test/orig.jpg', descriptor: '', original: true },
  ]));
  assert.deepEqual(ranked.map((c) => c.url), [
    'https://cdn.test/orig.jpg',
    'https://cdn.test/w2048.avif',
    'https://cdn.test/w2048.webp',
    'https://cdn.test/w720.jpg',
    'https://cdn.test/d2.jpg',
    'https://cdn.test/d1.jpg',
    'https://cdn.test/plain.jpg',
  ]);
});

test('collect: already-measured currentSrc short-circuits with zero probes when it is alone or meets top w', async () => {
  let calls = 0;
  const measure = async () => { calls++; };

  const single = [{ url: 'https://cdn.test/only.jpg', shown: true, width: 1200, height: 900 }];
  const bestSingle = await probeCandidates(single, measure);
  assert.equal(bestSingle.url, 'https://cdn.test/only.jpg');
  assert.equal(calls, 0);

  const responsive = [
    { url: 'https://cdn.test/480.jpg', descriptor: '480w', width: 0, height: 0 },
    { url: 'https://cdn.test/1080.jpg', descriptor: '1080w', width: 0, height: 0 },
    { url: 'https://cdn.test/2048.jpg', descriptor: '2048w', shown: true, width: 2048, height: 1536 },
  ];
  const bestResp = await probeCandidates(responsive, measure);
  assert.equal(bestResp.url, 'https://cdn.test/2048.jpg');
  assert.equal(calls, 0);
});

test('collect: 6-width srcset invokes measurement once instead of six times', async () => {
  const probed = [];
  const sizes = new Map([
    ['https://cdn.test/320.jpg', [320, 240]],
    ['https://cdn.test/480.jpg', [480, 360]],
    ['https://cdn.test/720.jpg', [720, 540]],
    ['https://cdn.test/1080.jpg', [1080, 810]],
    ['https://cdn.test/1440.jpg', [1440, 1080]],
    ['https://cdn.test/2048.jpg', [2048, 1536]],
  ]);
  const candidates = [320, 480, 720, 1080, 1440, 2048].map((w) => ({
    url: `https://cdn.test/${w}.jpg`,
    descriptor: `${w}w`,
    shown: w === 480,
    width: w === 480 ? 480 : 0,
    height: w === 480 ? 360 : 0,
  }));
  const best = await probeCandidates(candidates, async (c) => {
    probed.push(c.url);
    const [w, h] = sizes.get(c.url);
    c.width = w;
    c.height = h;
  });
  assert.equal(best.url, 'https://cdn.test/2048.jpg');
  assert.deepEqual(probed, ['https://cdn.test/2048.jpg']);
});

test('collect: VSCO originalVariants probes first and falls back to srcset on failure', async () => {
  const probedOk = [];
  const makeCandidates = () => [
    { url: 'https://im.vsco.co/1/abc/photo.jpg?w=480', descriptor: '480w', shown: true, width: 480, height: 600 },
    { url: 'https://im.vsco.co/1/abc/photo.jpg?w=1080', descriptor: '1080w', width: 0, height: 0 },
    { url: 'https://im.vsco.co/1/abc/photo.jpg', descriptor: '', original: true, width: 0, height: 0 },
  ];

  const okBest = await probeCandidates(makeCandidates(), async (c) => {
    probedOk.push(c.url);
    if (c.original) { c.width = 2400; c.height = 3000; }
  });
  assert.equal(okBest.url, 'https://im.vsco.co/1/abc/photo.jpg');
  assert.deepEqual(probedOk, ['https://im.vsco.co/1/abc/photo.jpg']);

  const probedFallback = [];
  const fbBest = await probeCandidates(makeCandidates(), async (c) => {
    probedFallback.push(c.url);
    if (!c.original) { c.width = 1080; c.height = 1350; }
  });
  assert.equal(fbBest.url, 'https://im.vsco.co/1/abc/photo.jpg?w=1080');
  assert.deepEqual(probedFallback, [
    'https://im.vsco.co/1/abc/photo.jpg',
    'https://im.vsco.co/1/abc/photo.jpg?w=1080',
  ]);
});

test('collect: tied top w descriptors fall back across formats, and undescribed sets measure all candidates', async () => {
  const probedPic = [];
  const picBest = await probeCandidates([
    { url: 'https://cdn.test/p.avif', descriptor: '2048w', width: 0, height: 0 },
    { url: 'https://cdn.test/p.webp', descriptor: '2048w', width: 0, height: 0 },
    { url: 'https://cdn.test/p.jpg', descriptor: '2048w', width: 0, height: 0 },
    { url: 'https://cdn.test/p-480.jpg', descriptor: '480w', shown: true, width: 480, height: 360 },
  ], async (c) => {
    probedPic.push(c.url);
    if (c.url.endsWith('.webp')) { c.width = 2048; c.height = 1536; }
  });
  assert.equal(picBest.url, 'https://cdn.test/p.webp');
  assert.deepEqual(probedPic, ['https://cdn.test/p.avif', 'https://cdn.test/p.webp']);

  const probedBg = [];
  const bgBest = await probeCandidates([
    { url: 'https://cdn.test/bg1.jpg', descriptor: '', shown: true, width: 0, height: 0 },
    { url: 'https://cdn.test/bg2.jpg', descriptor: '', width: 0, height: 0 },
  ], async (c) => {
    probedBg.push(c.url);
    if (c.url.endsWith('bg1.jpg')) { c.width = 600; c.height = 400; }
    else { c.width = 1600; c.height = 1200; }
  });
  assert.equal(bgBest.url, 'https://cdn.test/bg2.jpg');
  assert.equal(probedBg.length, 2);

  // Undescribed src that isn't in srcset must be measured before stopping,
  // while smaller srcset widths dominated by the top w candidate are still skipped.
  const probedSrc = [];
  const srcBest = await probeCandidates([
    { url: 'https://cdn.test/320.jpg', descriptor: '320w', width: 0, height: 0 },
    { url: 'https://cdn.test/640.jpg', descriptor: '640w', width: 0, height: 0 },
    { url: 'https://cdn.test/1080.jpg', descriptor: '1080w', shown: true, width: 0, height: 0 },
    { url: 'https://cdn.test/original.jpg', descriptor: '', width: 0, height: 0 },
  ], async (c) => {
    probedSrc.push(c.url);
    if (c.url.endsWith('1080.jpg')) { c.width = 1080; c.height = 1350; }
    if (c.url.endsWith('original.jpg')) { c.width = 2000; c.height = 1500; }
  });
  assert.equal(srcBest.url, 'https://cdn.test/original.jpg');
  assert.deepEqual(probedSrc, ['https://cdn.test/1080.jpg', 'https://cdn.test/original.jpg']);
});

test('collect: mixed w and x candidates do not stop at a w candidate while x candidates remain', async () => {
  const probed = [];
  const best = await probeCandidates([
    { url: 'https://cdn.test/320.png', descriptor: '320w', width: 0, height: 0 },
    { url: 'https://cdn.test/640.png', descriptor: '640w', shown: true, width: 0, height: 0 },
    { url: 'https://cdn.test/1080.png', descriptor: '1x', width: 0, height: 0 },
    { url: 'https://cdn.test/2000.png', descriptor: '2x', width: 0, height: 0 },
  ], async (c) => {
    probed.push(c.url);
    if (c.url.endsWith('320.png')) { c.width = 320; c.height = 240; }
    if (c.url.endsWith('640.png')) { c.width = 640; c.height = 480; }
    if (c.url.endsWith('1080.png')) { c.width = 1080; c.height = 810; }
    if (c.url.endsWith('2000.png')) { c.width = 2000; c.height = 1500; }
  });
  assert.equal(best.url, 'https://cdn.test/2000.png');
  assert.deepEqual(probed, ['https://cdn.test/640.png', 'https://cdn.test/2000.png']);
});

test('collect: wrong w and x descriptors keep checking remaining candidates so the real largest wins', async () => {
  // Top 2048w candidate lies and is actually 400x300; 720w is actually 1600x1200.
  const probedW = [];
  const bestW = await probeCandidates([
    { url: 'https://cdn.test/a.jpg', descriptor: '480w', shown: true, width: 480, height: 360 },
    { url: 'https://cdn.test/b.jpg', descriptor: '720w', width: 0, height: 0 },
    { url: 'https://cdn.test/c.jpg', descriptor: '2048w', width: 0, height: 0 },
  ], async (c) => {
    probedW.push(c.url);
    if (c.url.endsWith('c.jpg')) { c.width = 400; c.height = 300; }
    if (c.url.endsWith('b.jpg')) { c.width = 1600; c.height = 1200; }
  });
  assert.equal(bestW.url, 'https://cdn.test/b.jpg');
  assert.deepEqual(probedW, ['https://cdn.test/c.jpg', 'https://cdn.test/b.jpg']);

  // Already-measured currentSrc claims 2048w but is actually 320x240: must not short-circuit.
  const probedShown = [];
  const bestShown = await probeCandidates([
    { url: 'https://cdn.test/fake-big.jpg', descriptor: '2048w', shown: true, width: 320, height: 240 },
    { url: 'https://cdn.test/real-big.jpg', descriptor: '1080w', width: 0, height: 0 },
  ], async (c) => {
    probedShown.push(c.url);
    c.width = 1400;
    c.height = 1050;
  });
  assert.equal(bestShown.url, 'https://cdn.test/real-big.jpg');
  assert.deepEqual(probedShown, ['https://cdn.test/real-big.jpg']);

  // 2x candidate is smaller than 1x currentSrc: must keep checking remaining candidates.
  const probedX = [];
  const bestX = await probeCandidates([
    { url: 'https://cdn.test/1x.jpg', descriptor: '1x', shown: true, width: 800, height: 600 },
    { url: 'https://cdn.test/2x.jpg', descriptor: '2x', width: 0, height: 0 },
    { url: 'https://cdn.test/fallback.jpg', descriptor: '', width: 0, height: 0 },
  ], async (c) => {
    probedX.push(c.url);
    if (c.url.endsWith('2x.jpg')) { c.width = 500; c.height = 375; }
    if (c.url.endsWith('fallback.jpg')) { c.width = 1800; c.height = 1350; }
  });
  assert.equal(bestX.url, 'https://cdn.test/fallback.jpg');
  assert.deepEqual(probedX, ['https://cdn.test/2x.jpg', 'https://cdn.test/fallback.jpg']);
});

test('collect: stuck top candidate does not hold up the pick and total wait never exceeds timeoutMs', async () => {
  const probed = [];
  let abortedStuck = false;
  const t0 = Date.now();
  const best = await probeCandidates([
    { url: 'https://cdn.test/480.jpg', descriptor: '480w', shown: true, width: 480, height: 360 },
    { url: 'https://cdn.test/1080.jpg', descriptor: '1080w', width: 0, height: 0 },
    { url: 'https://cdn.test/2048.jpg', descriptor: '2048w', width: 0, height: 0 },
  ], (c, token) => {
    probed.push(c.url);
    if (c.url.endsWith('2048.jpg')) {
      return new Promise((resolve) => {
        token.onAbort(() => { abortedStuck = true; resolve(); });
      });
    }
    c.width = 1080;
    c.height = 810;
    return Promise.resolve();
  }, { timeoutMs: 400, stallMs: 40 });
  const elapsed = Date.now() - t0;
  assert.equal(best.url, 'https://cdn.test/1080.jpg');
  assert.deepEqual(probed, ['https://cdn.test/2048.jpg', 'https://cdn.test/1080.jpg']);
  assert.equal(abortedStuck, true);
  assert.ok(elapsed < 250, `expected stuck fallback well under timeoutMs, got ${elapsed}ms`);

  // When every candidate hangs, total wait is capped by timeoutMs (not timeoutMs per candidate)
  // and chooseLargest still returns the shown candidate.
  const t1 = Date.now();
  const hungBest = await probeCandidates([
    { url: 'https://cdn.test/h1.jpg', descriptor: '2048w', width: 0, height: 0 },
    { url: 'https://cdn.test/h2.jpg', descriptor: '1440w', width: 0, height: 0 },
    { url: 'https://cdn.test/h3.jpg', descriptor: '1080w', width: 0, height: 0 },
    { url: 'https://cdn.test/shown.jpg', descriptor: '480w', shown: true, width: 0, height: 0 },
  ], (_c, token) => new Promise((resolve) => { token.onAbort(resolve); }), { timeoutMs: 90, stallMs: 30 });
  const hungElapsed = Date.now() - t1;
  assert.equal(hungBest.url, 'https://cdn.test/shown.jpg');
  assert.ok(hungElapsed < 220, `expected total wait bounded by timeoutMs, got ${hungElapsed}ms`);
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

// ------------------------------------------------------------ video data (content/videodata.js)
const videoDataCtx = { URL, URLSearchParams };
vm.runInNewContext(readFileSync(new URL('../extension/content/videodata.js', import.meta.url), 'utf8'), videoDataCtx);
const { listsFromText, matchVideo, bestParts } = videoDataCtx.TidVideoDataTest;

const CDN = 'https://cdn.test/v';
/** A DASH manifest as the sites embed it: two video sizes and one audio, in entity-escaped XML. */
const mpd = (seconds, tag) => `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration="PT${seconds}S"><Period>`
  + `<AdaptationSet contentType="video" mimeType="video/mp4">`
  + `<Representation id="1" bandwidth="600000" width="720" height="1280"><BaseURL>${CDN}/${tag}_v720.mp4?bytestart=0&amp;byteend=999&amp;oh=s1</BaseURL></Representation>`
  + `<Representation id="2" bandwidth="2400000" width="1080" height="1920"><BaseURL>${CDN}/${tag}_v1080.mp4?oh=s2</BaseURL></Representation>`
  + `</AdaptationSet><AdaptationSet contentType="audio" mimeType="audio/mp4">`
  + `<Representation id="3" bandwidth="64000"><BaseURL>${CDN}/${tag}_a.mp4?oh=s3</BaseURL></Representation>`
  + `</AdaptationSet></Period></MPD>`;
/** Instagram-shaped: a media object with code, pk, duration, single files and an embedded manifest. */
const igMedia = (code, seconds, tag) => ({
  code, pk: `31${code.length}0000000${seconds * 1000}`, video_duration: seconds,
  video_versions: [{ width: 720, height: 1280, url: `${CDN}/${tag}_single720.mp4?oh=s4` }],
  video_dash_manifest: mpd(seconds, tag),
});
const igResponse = (...media) => JSON.stringify({ data: { connection: { edges: media.map((m) => ({ node: { media: m } })) } } });

test('video data: an Instagram-shaped response gives one list per video, with its files, duration and ids', () => {
  const lists = plain(listsFromText(igResponse(igMedia('ReelAAA1', 11.113, 'a'))));
  assert.equal(lists.length, 1);
  const [l] = lists;
  assert.deepEqual(l.reps.map((r) => `${r.kind} ${r.w}x${r.h} ${r.url}`), [
    'video 720x1280 https://cdn.test/v/a_v720.mp4?bytestart=0&byteend=999&oh=s1',
    'video 1080x1920 https://cdn.test/v/a_v1080.mp4?oh=s2',
    'audio 0x0 https://cdn.test/v/a_a.mp4?oh=s3',
  ]);
  assert.deepEqual(l.singles.map((x) => x.url), ['https://cdn.test/v/a_single720.mp4?oh=s4']);
  assert.ok(l.durations.some((d) => Math.abs(d - 11.113) < 1e-9), JSON.stringify(l.durations));
  assert.ok(l.ids.includes('ReelAAA1'), JSON.stringify(l.ids));
});

/** Facebook-shaped: "for (;;);" prefix, the manifest in dash_manifests[], single files in progressive_urls[], duration in ms two levels up. */
const fbResponse = (id, ms, tag) => 'for (;;);' + JSON.stringify({ data: { video: {
  id, playable_duration_in_ms: ms,
  videoDeliveryResponseFragment: { videoDeliveryResponseResult: {
    dash_manifests: [{ manifest_xml: mpd(ms / 1000, tag) }],
    progressive_urls: [
      { progressive_url: `${CDN}/${tag}_sd.mp4?oe=1`, metadata: { quality: 'SD' } },
      { progressive_url: `${CDN}/${tag}_hd.mp4?oe=1`, metadata: { quality: 'HD' } },
    ],
  } },
} } });

test('video data: a Facebook-shaped response gives the manifest, the single files next to it, and the duration in seconds', () => {
  const lists = plain(listsFromText(fbResponse('1234567890123', 57910, 'f')));
  assert.equal(lists.length, 1);
  const [l] = lists;
  assert.equal(l.reps.length, 3);
  assert.deepEqual(l.singles.map((x) => x.url), ['https://cdn.test/v/f_sd.mp4?oe=1', 'https://cdn.test/v/f_hd.mp4?oe=1']);
  // From playable_duration_in_ms and from the manifest: both in seconds.
  assert.ok(l.durations.length === 2 && l.durations.every((d) => Math.abs(d - 57.91) < 1e-9), JSON.stringify(l.durations));
  assert.ok(l.ids.includes('1234567890123'));
});

test('video data: lists of {base_url, ...} objects and one JSON object per line are read too; other text gives nothing', () => {
  const line1 = JSON.stringify({ media: { code: 'PostBBB2', video_duration: 9.5, items: [
    // A DASH entry's other URLs (here a backup copy) are video only: not single files with sound.
    { base_url: `${CDN}/b_v.mp4`, backup_url: `${CDN}/b_v_backup.mp4`, width: 1440, height: 2560, bandwidth: 3000000, mime_type: 'video/mp4' },
    { base_url: `${CDN}/b_a.mp4`, bandwidth: 96000, mime_type: 'audio/mp4' },
  ] } });
  const lists = plain(listsFromText(`${line1}\nnot json\n${igResponse(igMedia('ReelCCC3', 15, 'c'))}`));
  assert.equal(lists.length, 2);
  assert.deepEqual(lists[0].reps.map((r) => `${r.kind} ${r.w} ${r.bw} ${r.name}`), ['video 1440 3000000 b_v.mp4', 'audio 0 96000 b_a.mp4']);
  assert.ok(lists[0].ids.includes('PostBBB2') && lists[0].durations.includes(9.5));
  assert.deepEqual(lists[0].singles, []);
  assert.deepEqual(plain(listsFromText('<html>no data</html>')), []);
  assert.deepEqual(plain(listsFromText(JSON.stringify({ a: { b: 'https://cdn.test/v/x.mp4' } }))), []);
});

test('video data: manifests without an XML declaration, durations in hours and minutes, string single files; template-only entries and short ids are left out', () => {
  const manifest = '<MPD mediaPresentationDuration="PT1H2M5.5S"><Period><AdaptationSet mimeType="video/mp4">'
    + '<Representation width="1920" height="1080" bandwidth="5000000"><BaseURL>https://cdn.test/v/long.mp4</BaseURL></Representation>'
    + '<Representation width="3840" height="2160"><SegmentTemplate media="seg-$Number$.m4s"/></Representation>'
    + '</AdaptationSet></Period></MPD>';
  const lists = plain(listsFromText(JSON.stringify({ video: {
    id: 42, video_id: '5551234567', dash_manifest: manifest,
    browser_native_hd_url: 'https://cdn.test/v/long_hd.mp4?oe=1', thumbnail: 'https://cdn.test/v/poster.jpg',
  } })));
  assert.equal(lists.length, 1);
  const [l] = lists;
  assert.deepEqual(l.reps.map((r) => r.name), ['long.mp4']);
  assert.ok(l.durations.includes(3725.5), JSON.stringify(l.durations));
  assert.deepEqual(l.singles.map((x) => x.url), ['https://cdn.test/v/long_hd.mp4?oe=1']);
  assert.deepEqual(l.ids, ['5551234567']);
});

test('video data: relative BaseURLs resolve through the manifest\'s own BaseURLs, then the address the data came from', () => {
  const manifest = '<?xml version="1.0"?><MPD mediaPresentationDuration="PT9S"><BaseURL>https://cdn.test/x/</BaseURL><Period>'
    + '<AdaptationSet mimeType="video/mp4"><Representation width="640" height="360"><BaseURL>R_v360.mp4?oh=1</BaseURL></Representation></AdaptationSet>'
    + '<AdaptationSet mimeType="audio/mp4"><BaseURL>sound/</BaseURL><Representation bandwidth="64000"><BaseURL>R_a.mp4</BaseURL></Representation></AdaptationSet>'
    // Only web addresses count.
    + '<AdaptationSet mimeType="video/mp4"><Representation width="9999" height="9999"><BaseURL>javascript:void(0)</BaseURL></Representation></AdaptationSet>'
    + '</Period></MPD>';
  const [l] = plain(listsFromText(JSON.stringify({ media: { code: 'ReelRRR1', dash: manifest } }), 'https://site.test/reels/ReelRRR1/'));
  assert.deepEqual(l.reps.map((r) => r.url), ['https://cdn.test/x/R_v360.mp4?oh=1', 'https://cdn.test/x/sound/R_a.mp4']);
  const bare = manifest.replace('<BaseURL>https://cdn.test/x/</BaseURL>', '');
  const [m] = plain(listsFromText(JSON.stringify({ media: { code: 'ReelRRR1', dash: bare } }), 'https://site.test/reels/ReelRRR1/'));
  assert.deepEqual(m.reps.map((r) => r.url), ['https://site.test/reels/ReelRRR1/R_v360.mp4?oh=1', 'https://site.test/reels/ReelRRR1/sound/R_a.mp4']);
});

test('video data: a bare DASH manifest (as a player fetches it) gives one list, its files relative to the manifest', () => {
  const manifest = '<?xml version="1.0"?>\n<MPD mediaPresentationDuration="PT12.5S"><Period>'
    + '<AdaptationSet mimeType="video/mp4"><Representation width="1280" height="720"><BaseURL>J_v720.mp4</BaseURL></Representation></AdaptationSet>'
    + '<AdaptationSet mimeType="audio/mp4"><Representation bandwidth="96000"><BaseURL>J_a.mp4</BaseURL></Representation></AdaptationSet>'
    + '</Period></MPD>';
  const lists = plain(listsFromText(manifest, 'https://cdn.test/m/J.mpd?sig=1'));
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].reps.map((r) => r.url), ['https://cdn.test/m/J_v720.mp4', 'https://cdn.test/m/J_a.mp4']);
  assert.deepEqual(lists[0].durations, [12.5]);
});

test('video data: data a script assigns (window.__STATE__ = {...}) is read too', () => {
  const media = { ...igMedia('ReelJJJ1', 21.5, 'j'), caption: 'only a } in this text' };
  const script = `window.__SETTINGS__ = { locale: 'en' };\nwindow.__STATE__ = ${igResponse(media)};\nrender("{ not json }");`;
  const lists = plain(listsFromText(script));
  assert.equal(lists.length, 1);
  assert.ok(lists[0].ids.includes('ReelJJJ1'));
  // JSON inside a JavaScript object literal (not JSON itself) is found too.
  const literal = `App.init({ el: '#root', onReady() { start(); }, state: ${igResponse(igMedia('ReelKKK2', 8, 'k'))} });`;
  assert.ok(plain(listsFromText(literal)).some((l) => l.ids.includes('ReelKKK2')));
});

test('video data: regular expressions before the data on the same line do not hide it', () => {
  const data = `window.__STATE__ = ${igResponse(igMedia('ReelRGX1', 9, 'r'))};`;
  for (const code of [
    'u.replace(/^https?:\\/\\//, "");', // its end looks like a comment
    's.replace(/"/g, "");', "s.replace(/'/g, '');", 'var q = /[/"]/;', // quotes that open no string
    'if (x) /"/.test(y);', 'return /\\/*"/.test(s);',
    'x = (a + b) / 2; y = "/";', 'x = a[0] / 2; z = b / 3;', 'x = i++ / 2;', // divisions
  ]) {
    for (const script of [`${code}${data}`, `(function () { ${code}${data} })();`]) {
      assert.equal(plain(listsFromText(script)).length, 1, script.slice(0, 60));
    }
  }
});

test('video data: deeply nested JS wrappers around valid JSON extract cleanly without quadratic stalls', () => {
  const payload = JSON.stringify({
    meta: { flag: true, empty: null, disabled: false, rate: 1.5e-2, count: 2E+3, note: 'escaped \\"quote\\" and \\\\' },
    data: { connection: { edges: [{ node: { media: igMedia('ReelNEST1', 14.25, 'n') } }] } },
  });
  const depth = 250;
  const open = '{ fn: function() { return '.repeat(depth);
  const close = '; } }'.repeat(depth);
  const script = `// don't break on comment apostrophe {\nwindow.__BOOT__ = ${open}${payload}${' '.repeat(200_000)}${close};`;
  const t0 = performance.now();
  const lists = plain(listsFromText(script));
  const elapsedMs = performance.now() - t0;
  assert.equal(lists.length, 1);
  assert.ok(lists[0].ids.includes('ReelNEST1'));
  assert.ok(lists[0].durations.some((d) => Math.abs(d - 14.25) < 1e-9));
  assert.equal(lists[0].singles.length, 1);
  assert.ok(elapsedMs < 1000, `expected linear scan (< 1000 ms), took ${elapsedMs.toFixed(1)} ms`);
});

test('video data: multiple JSON assignments in one script yield each outermost object once', () => {
  const script = [
    `window.__A__ = ${igResponse(igMedia('ReelMMM1', 10, 'm1'))};`,
    `window.__B__ = ${igResponse(igMedia('ReelMMM2', 20, 'm2'))};`,
  ].join('\n');
  const lists = plain(listsFromText(script));
  assert.equal(lists.length, 2);
  assert.ok(lists[0].ids.includes('ReelMMM1'));
  assert.ok(lists[1].ids.includes('ReelMMM2'));
});

test('video data: non-JSON JS literals with LIST_HINT are skipped while inner valid JSON still extracts', () => {
  const valid = igResponse(igMedia('ReelNNN1', 12, 'n1'));
  // Single quotes, template literals, trailing comma, unquoted `true` key, and mismatched brackets.
  const script = [
    `const a = { tag: 'MPD', tpl: \`base_url \${1}\` };`,
    `const b = { true: "MPD", nested: ${valid}, };`,
    `const c = [ { "bad": "bitrateInfo" ] };`,
  ].join('\n');
  const lists = plain(listsFromText(script));
  assert.equal(lists.length, 1);
  assert.ok(lists[0].ids.includes('ReelNNN1'));
});

test('video data: unclosed outer brackets still allow valid inner JSON objects to extract', () => {
  const valid = igResponse(igMedia('ReelUUU1', 16.5, 'u1'));
  const script = `function boot() { const cfg = [ { state: ${valid} `;
  const lists = plain(listsFromText(script));
  assert.equal(lists.length, 1);
  assert.ok(lists[0].ids.includes('ReelUUU1'));
  assert.ok(lists[0].durations.some((d) => Math.abs(d - 16.5) < 1e-9));
});

test('video data: a thumbnail track in the manifest is not a video', () => {
  const manifest = '<MPD mediaPresentationDuration="PT9S"><Period>'
    + '<AdaptationSet contentType="image" mimeType="image/jpeg"><Representation width="3840" height="2160"><BaseURL>https://cdn.test/v/tiles.jpg</BaseURL></Representation></AdaptationSet>'
    + '<AdaptationSet mimeType="video/mp4"><Representation width="640" height="360"><BaseURL>https://cdn.test/v/t_v.mp4</BaseURL></Representation></AdaptationSet>'
    + '</Period></MPD>';
  const [l] = plain(listsFromText(JSON.stringify({ media: { code: 'ReelTTT1', dash: manifest } })));
  assert.deepEqual(l.reps.filter((r) => r.kind === 'video').map((r) => r.name), ['t_v.mp4']);
});

test('video data: a field next to the manifest that names one of its own files is not a single file', () => {
  const lists = plain(listsFromText(JSON.stringify({ media: { code: 'PostEEE5', video_url: `${CDN}/e_v.mp4`, items: [
    { base_url: `${CDN}/e_v.mp4`, width: 720, height: 1280, mime_type: 'video/mp4' },
    { base_url: `${CDN}/e_a.mp4`, mime_type: 'audio/mp4' },
  ] } })));
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].singles, []);
});

const listOf = (code, seconds, tag) => listsFromText(igResponse(igMedia(code, seconds, tag)))[0];
const codeOf = (l) => l?.ids.find((id) => /^Reel/.test(id)) ?? null;

test('match: the nearest duration within 0.05 s wins when it is clearly nearer than the next', () => {
  // Durations from live run 4: the clicked reel's element said 11.113332.
  const lists = [listOf('ReelAAA1', 11.113334, 'a'), listOf('ReelBBB2', 13.001723, 'b'), listOf('ReelCCC3', 11.1209, 'c')];
  assert.equal(codeOf(matchVideo(lists, { duration: 11.113332, names: [] })), 'ReelAAA1');
});

test('match: equal durations are told apart by the id in the post link or the page URL', () => {
  // Many reels are exactly 15 s long.
  const lists = [listOf('ReelAAA1', 15, 'a'), listOf('ReelBBB2', 15, 'b')];
  assert.equal(codeOf(matchVideo(lists, { duration: 15.0003, own: ['someaccount', 'ReelBBB2'] })), 'ReelBBB2');
  assert.equal(codeOf(matchVideo(lists, { duration: 15.0003, page: ['reels', 'ReelAAA1'] })), 'ReelAAA1');
});

test('match: in a feed, a video named by another post\'s link is not the clicked one', () => {
  const lists = [listOf('ReelAAA1', 15, 'a'), listOf('ReelBBB2', 15, 'b')];
  // The clicked post's own link isn't in the data seen; the only list that is near belongs to the next post.
  assert.equal(matchVideo([lists[1]], { duration: 15, own: ['ReelZZZ9'], others: ['ReelBBB2'] }), null);
  // Its own link names it, the feed's other links name the others.
  assert.equal(codeOf(matchVideo(lists, { duration: 15, own: ['ReelAAA1'], others: ['ReelAAA1', 'ReelBBB2'] })), 'ReelAAA1');
  assert.equal(codeOf(matchVideo(lists, { duration: 15, own: [], others: ['ReelAAA1'] })), 'ReelBBB2');
});

test('match: the same video seen in two responses counts once', () => {
  const lists = [listOf('ReelAAA1', 15, 'a'), listOf('ReelAAA1', 15, 'a'), listOf('ReelBBB2', 21, 'b')];
  assert.equal(codeOf(matchVideo(lists, { duration: 15, names: [] })), 'ReelAAA1');
});

test('match: the page URL counts as the clicked video\'s own, even when the feed beside it links there too', () => {
  const lists = [listOf('ReelAAA1', 15, 'a'), listOf('ReelBBB2', 15, 'b')];
  assert.equal(codeOf(matchVideo(lists, { duration: 15, page: ['reels', 'ReelAAA1'], others: ['ReelAAA1', 'ReelBBB2'] })), 'ReelAAA1');
});

test('match: two videos whose files share names in different folders are two videos', () => {
  const at = (dir, code) => ({ reps: [
    { kind: 'video', w: 640, h: 360, bw: 0, url: `${CDN}/${dir}/Q_v360.mp4`, name: 'Q_v360.mp4' },
    { kind: 'audio', w: 0, h: 0, bw: 0, url: `${CDN}/${dir}/Q_a.mp4`, name: 'Q_a.mp4' },
  ], singles: [], durations: [15], ids: [code] });
  assert.equal(matchVideo([at('k1', 'ReelKKK1'), at('l2', 'ReelLLL2')], { duration: 15, own: ['ReelKKK1'] })?.ids[0], 'ReelKKK1');
});

test('match: a tie the links cannot break is broken by the files the page fetched', () => {
  const lists = [listOf('ReelAAA1', 15, 'a'), listOf('ReelBBB2', 15, 'b')];
  assert.equal(codeOf(matchVideo(lists, { duration: 15, names: ['a_v720.mp4', 'a_a.mp4'] })), 'ReelAAA1');
});

test('match: no answer when nothing is near, when a tie stays a tie, or when the duration is unknown', () => {
  const a = listOf('ReelAAA1', 15, 'a');
  const b = listOf('ReelBBB2', 15, 'b');
  assert.equal(matchVideo([a, b], { duration: 15.06, own: ['ReelAAA1'] }), null);
  // Live runs: a video's own data was at most 0.015 s off. Another reel 0.025 s longer is not it.
  assert.equal(matchVideo([listOf('ReelOTH9', 15.025, 'o')], { duration: 15 }), null);
  assert.equal(codeOf(matchVideo([listOf('ReelOWN1', 20.014, 'o')], { duration: 20 })), 'ReelOWN1');
  assert.equal(matchVideo([a, b], { duration: 15, names: ['a_a.mp4', 'b_a.mp4'] }), null);
  // Two near but not clearly apart: 0.010 vs 0.012 s away.
  assert.equal(matchVideo([listOf('ReelAAA1', 20.010, 'a'), listOf('ReelBBB2', 19.988, 'b')], { duration: 20, names: [] }), null);
  assert.equal(matchVideo([a], { duration: NaN, names: [] }), null);
  assert.equal(matchVideo([], { duration: 15, names: [] }), null);
});

test('best parts: the largest video file and the best audio file', () => {
  assert.deepEqual(plain(bestParts(listOf('ReelAAA1', 15, 'a'))),
    { video: 'https://cdn.test/v/a_v1080.mp4?oh=s2', audio: 'https://cdn.test/v/a_a.mp4?oh=s3', width: 1080, height: 1920 });
});

const repsList = (reps, singles = []) => ({ reps: reps.map((r) => ({ bw: 0, w: 0, h: 0, name: r.url.split('/').pop(), ...r })), singles, durations: [15], ids: [] });

test('best parts: at the same size the higher bitrate wins, and the best audio is the one with the highest bitrate', () => {
  const l = repsList([
    { kind: 'video', w: 1080, h: 1920, bw: 1000000, url: `${CDN}/v_low.mp4` },
    { kind: 'video', w: 1080, h: 1920, bw: 2500000, url: `${CDN}/v_high.mp4` },
    { kind: 'audio', bw: 64000, url: `${CDN}/a_64.mp4` },
    { kind: 'audio', bw: 128000, url: `${CDN}/a_128.mp4` },
  ]);
  assert.deepEqual(plain(bestParts(l)), { video: `${CDN}/v_high.mp4`, audio: `${CDN}/a_128.mp4`, width: 1080, height: 1920 });
});

test('best parts: byte-range parameters are removed, so the whole file is fetched; other parameters are kept exactly', () => {
  const l = repsList([
    { kind: 'video', w: 1440, h: 2560, url: `${CDN}/v.mp4?_nc_cat=1&bytestart=0&byteend=81231&oh=x%2Cy&oe=2` },
    { kind: 'audio', bw: 96000, url: `${CDN}/a.mp4?bytestart=900&byteend=2000&oh=z` },
  ]);
  assert.deepEqual(plain(bestParts(l)), { video: `${CDN}/v.mp4?_nc_cat=1&oh=x%2Cy&oe=2`, audio: `${CDN}/a.mp4?oh=z`, width: 1440, height: 2560 });
});

test('best parts: with no audio file in the list, the largest single file (which has sound) wins over a silent one', () => {
  const l = repsList([{ kind: 'video', w: 1080, h: 1920, url: `${CDN}/silent.mp4` }],
    [{ url: `${CDN}/s480.mp4?oe=1`, w: 480, h: 854 }, { url: `${CDN}/s720.mp4?bytestart=0&oe=1`, w: 720, h: 1280 }]);
  assert.deepEqual(plain(bestParts(l)), { video: `${CDN}/s720.mp4?oe=1`, audio: null, width: 720, height: 1280 });
});

test('best parts: a list with only a video file (a silent post) gives that file alone', () => {
  const l = repsList([{ kind: 'video', w: 720, h: 900, url: `${CDN}/v.mp4?bytestart=0&byteend=9` }]);
  assert.deepEqual(plain(bestParts(l)), { video: `${CDN}/v.mp4`, audio: null, width: 720, height: 900 });
});

// TikTok-shaped page data (shapes and numbers from saved pages):
// file paths without an extension, the length in whole seconds only.
const TT = 'https://v16.cdn.test/video/tos/eu';
const PLAY = 'https://www.site.test/aweme/v1/play/?video_id=v1';
const ttFile = (name, w, h, size, codec = 'h264', format = 'mp4') => ({
  Format: format, CodecType: codec, Bitrate: size,
  PlayAddr: { Width: w, Height: h, DataSize: String(size), UrlList: [PLAY, `${TT}/${name}/?a=1&mime_type=video_mp4&tk=c`, `https://v19.cdn.test/${name}/`] },
});
const ttPost = (id, bitrateInfo, bitrateAudioInfo) => ({
  id, author: { id: '6800000000000000001', uniqueId: 'someone' }, music: { id: '7100000000000000001', duration: 60 },
  video: { id, duration: 62, playAddr: `${TT}/play/?a=1`, downloadAddr: `${TT}/watermarked/?a=1`, bitrateInfo, ...(bitrateAudioInfo && { bitrateAudioInfo }) },
});
const ttAudio = (name, bitrate) => ({ Bitrate: bitrate, FileId: name, Format: 'dash', UrlList: { MainUrl: `${TT}/${name}/media-audio-und-mp4a/?a=1`, BackupUrl: 'https://v19.cdn.test/b/' } });
const POST_ID = '7000000000000000011';
const OTHER_ID = '7000000000000000022';
const ttJson = (...posts) => JSON.stringify({ itemList: posts });

test('video data: a bitrateInfo list gives the files with sound, the silent files and the audio, tied to the post by id only', () => {
  const lists = listsFromText(ttJson(ttPost(POST_ID,
    [ttFile('s576', 576, 1024, 7000000), ttFile('d1080/media-video-hvc1', 1080, 1920, 3466228, 'h265_hvc1', 'dash')],
    [ttAudio('a', 48000)])));
  assert.equal(lists.length, 1);
  const [l] = lists;
  assert.deepEqual(plain(l.singles).map((f) => [f.url, f.w, f.h]), [[`${TT}/s576/?a=1&mime_type=video_mp4&tk=c`, 576, 1024]]);
  assert.deepEqual(plain(l.reps).map((r) => [r.kind, r.url, r.w, r.h]), [
    ['video', `${TT}/d1080/media-video-hvc1/?a=1&mime_type=video_mp4&tk=c`, 1080, 1920],
    ['audio', `${TT}/a/media-audio-und-mp4a/?a=1`, 0, 0],
  ]);
  assert.equal(l.post, POST_ID);
  // 62 is the length rounded down: another video of exactly 62 s would match it.
  assert.deepEqual(plain(l.durations), []);
});

test('match: a list without a length is matched by the post id the player carries, and by nothing else', () => {
  const lists = listsFromText(ttJson(ttPost(OTHER_ID, [ttFile('other', 576, 1024, 5000)]), ttPost(POST_ID, [ttFile('mine', 576, 1024, 5000)])));
  const urlOf = (l) => l && l.singles[0].url.split('/')[6];
  assert.equal(urlOf(matchVideo(lists, { duration: 62.94644, player: [POST_ID] })), 'mine');
  // The data of the clicked post wasn't seen: no answer, whatever the lengths and links say.
  assert.equal(matchVideo(lists, { duration: 62, player: ['7000000000000000033'], own: [OTHER_ID], page: [OTHER_ID] }), null);
  assert.equal(matchVideo(lists, { duration: 62, page: [OTHER_ID] }), null);
});

test('match: a post inside another post\'s data belongs to itself, not to the outer post', () => {
  const outer = { ...ttPost(POST_ID, [ttFile('outer', 576, 1024, 5000)]), related: [ttPost(OTHER_ID, [ttFile('inner', 576, 1024, 5000)])] };
  const lists = listsFromText(ttJson(outer));
  assert.match(matchVideo(lists, { duration: 62.9, player: [POST_ID] })?.singles[0].url ?? '', /outer/);
  assert.match(matchVideo(lists, { duration: 62.9, player: [OTHER_ID] })?.singles[0].url ?? '', /inner/);
});

test('match: a video found by its length is not given up for a list an id around it names', () => {
  // The clicked reel sits in a container named after something else in the data.
  const lists = [listOf('ReelAAA1', 15, 'a'), ...listsFromText(ttJson(ttPost(POST_ID, [ttFile('other', 576, 1024, 5000)])))];
  assert.equal(codeOf(matchVideo(lists, { duration: 15, player: [POST_ID] })), 'ReelAAA1');
});

test('match: a manifest without a length is never matched by an id around the player', () => {
  const [l] = listsFromText(JSON.stringify({ id: POST_ID, files: [{ base_url: `${CDN}/x.mp4`, width: 640, height: 360 }] }));
  assert.equal(matchVideo([l], { duration: 15, player: [POST_ID] }), null);
});

test('match: when a post\'s data came twice, the newest (whose links live longest) is used', () => {
  const [old] = listsFromText(ttJson(ttPost(POST_ID, [ttFile('old', 576, 1024, 5000)])));
  const [fresh] = listsFromText(ttJson(ttPost(POST_ID, [ttFile('fresh', 576, 1024, 5000)])));
  assert.match(matchVideo([old, fresh], { duration: 62.9, player: [POST_ID] })?.singles[0].url ?? '', /fresh/);
});

test('match: an id on the player that names a video of another length is not trusted', () => {
  const lists = [listOf('ReelAAA1', 15, 'a'), listOf('ReelBBB2', 21, 'b')];
  assert.equal(codeOf(matchVideo(lists, { duration: 21, player: ['ReelAAA1'] })), 'ReelBBB2');
});

test('best parts: a file with sound beats a smaller silent file and its audio, and loses to a larger one', () => {
  const pair = (w, h) => [{ kind: 'video', w, h, url: `${CDN}/v.mp4` }, { kind: 'audio', url: `${CDN}/a.mp4` }];
  const withSound = [{ url: `${CDN}/s1080.mp4`, w: 1080, h: 1920 }];
  assert.deepEqual(plain(bestParts(repsList(pair(720, 1280), withSound))), { video: `${CDN}/s1080.mp4`, audio: null, width: 1080, height: 1920 });
  assert.equal(bestParts(repsList(pair(1440, 2560), withSound)).audio, `${CDN}/a.mp4`);
});

test('best parts: of files with sound at one size, the higher bitrate wins', () => {
  const [l] = listsFromText(ttJson(ttPost(POST_ID, [ttFile('low', 576, 1024, 1000), ttFile('high', 576, 1024, 9000)])));
  assert.match(bestParts(l).video, /\/high\//);
});

test('video data: a quality in a codec Chrome cannot play (bytevc2) is left out', () => {
  const [l] = listsFromText(ttJson(ttPost(POST_ID, [ttFile('h266', 1080, 1920, 9000, 'bytevc2'), ttFile('h264', 576, 1024, 5000)])));
  assert.match(bestParts(l).video, /\/h264\//);
});

test('video data: damaged bitrateInfo entries are skipped without losing the good ones', () => {
  const [l] = listsFromText(ttJson(ttPost(POST_ID, [null, {}, { PlayAddr: { UrlList: [PLAY] } }, ttFile('good', 576, 1024, 5000)], [null, {}])));
  assert.match(bestParts(l).video, /\/good\//);
  assert.equal(l.reps.length, 0);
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
  const dir = {
    files,
    /** Writables neither closed nor aborted: Chrome would leave their swap file behind. */
    open: 0,
    async getFileHandle(name, { create = false } = {}) {
      if (!files.has(name)) {
        if (!create) throw new DOMException('not found', 'NotFoundError');
        files.set(name, new Uint8Array());
      }
      return {
        async createWritable() {
          dir.open++;
          let content = new Uint8Array();
          let at = 0;
          let written = 0;
          const w = new WritableStream({
            // Like FileSystemWritableFileStream: bytes, a Blob, or {type: 'write', data, position}.
            async write(chunk) {
              const positioned = chunk && !(chunk instanceof Blob) && !ArrayBuffer.isView(chunk) && chunk.type === 'write';
              const raw = positioned ? chunk.data : chunk;
              const b = raw instanceof Blob ? new Uint8Array(await raw.arrayBuffer()) : new Uint8Array(raw.buffer ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) : raw);
              written += b.length;
              if (written > failAfterBytes) throw new DOMException('disk full', 'QuotaExceededError');
              if (positioned && typeof chunk.position === 'number') at = chunk.position;
              if (at + b.length > content.length) content = concat([content, new Uint8Array(at + b.length - content.length)]);
              content.set(b, at);
              at += b.length;
            },
            close() { dir.open--; files.set(name, content); },
            abort() { dir.open--; },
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
  return dir;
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
  await writeFile(dir, 'a.mp4', new Response(chunked(bytesOf(50), 20), { headers: { 'content-length': '30', 'content-encoding': 'gzip' } }),
    { onProgress: (...a) => { last = a; } });
  assert.deepEqual(last, [50, 0]);
  await writeFile(dir, 'b.mp4', new Response(chunked(bytesOf(50), 20)), { onProgress: (...a) => { last = a; } });
  assert.deepEqual(last, [50, 0]);
  await writeFile(dir, 'c.mp4', chunked(bytesOf(50), 20), { total: 50, onProgress: (...a) => { last = a; } });
  assert.deepEqual(last, [50, 50]);
  assert.deepEqual(dir.files.get('c.mp4'), bytesOf(50));
});

test('writeFile: refuses file names outside the allowlisted media extensions', async () => {
  const dir = fakeDir();
  for (const bad of ['House_01.html', 'House_01.HTML', 'House_01.exe', 'House_01.bin', 'House_01', 'House_01.jpg.html']) {
    await assert.rejects(writeFile(dir, bad, new Blob([bytesOf(10)])), /unsupported file type/i);
    assert.equal(dir.files.has(bad), false);
  }
  const src = chunked(bytesOf(100), 20);
  await assert.rejects(writeFile(dir, 'evil.html', src), /unsupported file type/i);
  assert.equal(src.state.cancelled, true);
  assert.equal(dir.files.size, 0);
});

test('writeFile: a download that breaks off leaves no new file and keeps an old one', async () => {
  const dir = fakeDir({ 'old.mp4': bytesOf(5, 9) });
  await assert.rejects(writeFile(dir, 'new.mp4', chunked(bytesOf(5000), 1000, { failAt: 3 })), /network error/);
  assert.equal(dir.files.has('new.mp4'), false);
  await assert.rejects(writeFile(dir, 'old.mp4', chunked(bytesOf(5000), 1000, { failAt: 3 })), /network error/);
  assert.deepEqual(dir.files.get('old.mp4'), bytesOf(5, 9));
});

/** A writer function, as the video join gives: writes `parts` into the stream it is handed. */
const writerOf = (parts, { failAt = -1, close = true } = {}) => async (writable) => {
  const w = writable.getWriter();
  for (let i = 0; i < parts.length; i++) {
    if (i === failAt) throw new TypeError('join failed');
    await w.write(parts[i]);
  }
  if (close) await w.close();
  else w.releaseLock();
};

test('writeFile: a writer function writes the file, with progress against the given total', async () => {
  const dir = fakeDir();
  const seen = [];
  await writeFile(dir, 'j.mp4', writerOf([bytesOf(100), bytesOf(50, 3)]), { total: 150, onProgress: (...a) => seen.push(a) });
  assert.deepEqual(dir.files.get('j.mp4'), concat([bytesOf(100), bytesOf(50, 3)]));
  assert.deepEqual(seen, [[100, 150], [150, 150]]);
});

test('writeFile: a writer that fails leaves no new file and keeps an old one', async () => {
  const dir = fakeDir({ 'old.mp4': bytesOf(5, 9) });
  await assert.rejects(writeFile(dir, 'new.mp4', writerOf([bytesOf(10), bytesOf(10)], { failAt: 1 })), /join failed/);
  assert.equal(dir.files.has('new.mp4'), false);
  await assert.rejects(writeFile(dir, 'old.mp4', writerOf([bytesOf(10), bytesOf(10)], { failAt: 1 })), /join failed/);
  assert.deepEqual(dir.files.get('old.mp4'), bytesOf(5, 9));
  assert.equal(dir.open, 0, 'every writable is closed or aborted');
});

test('writeFile: a writer may write by position, as the video join does, and may leave closing to writeFile', async () => {
  const dir = fakeDir();
  const seen = [];
  await writeFile(dir, 'p.mp4', async (writable) => {
    const w = writable.getWriter();
    await w.write({ type: 'write', data: bytesOf(8), position: 0 });
    await w.write({ type: 'write', data: bytesOf(4, 7), position: 8 });
    await w.write({ type: 'write', data: Uint8Array.of(9, 9), position: 2 }); // a header patched at the end
    w.releaseLock();
  }, { onProgress: (...a) => seen.push(a) });
  const want = concat([bytesOf(8), bytesOf(4, 7)]);
  want.set([9, 9], 2);
  assert.deepEqual(dir.files.get('p.mp4'), want);
  assert.deepEqual(seen.map(([n]) => n), [8, 12, 14]);
  assert.equal(dir.open, 0);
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
import { loadTabImage, loadImageUrl } from '../extension/lib/loader.js';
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
  assert.equal(sniffVideoType(box(0x14, 'ftypM4V ', [0, 0, 0, 0], 'M4V ')), 'video/x-m4v');
  assert.equal(sniffVideoType(box(0x14, 'ftyp3gp4', [0, 0, 0, 0], '3gp4')), 'video/3gpp');
  assert.equal(sniffVideoType(ebml('webm')), 'video/webm');
  assert.equal(sniffVideoType(ebml('matroska')), 'video/x-matroska');
  assert.equal(sniffVideoType(enc('RIFF\0\0\0\0AVI LIST')), 'video/x-msvideo');
  assert.equal(sniffVideoType(new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, ...new Uint8Array(22), 0x80, ...enc('theora')])), 'video/ogg');
  assert.equal(sniffVideoType(new Uint8Array([0x00, 0x00, 0x01, 0xba, 0x44, 0x00, 0x04, 0x00, 0x04, 0x01, 0x01, 0x89])), 'video/mpeg');
  const mpegTs = new Uint8Array(188 * 2 + 1);
  mpegTs[0] = 0x47;
  mpegTs[188] = 0x47;
  mpegTs[376] = 0x47;
  assert.equal(sniffVideoType(mpegTs), 'video/mp2t');
  // Not videos: audio-only MP4/Ogg, HEIC/AVIF images, a web page.
  assert.equal(sniffVideoType(box(0x14, 'ftypM4A ', [0, 0, 0, 0], 'M4A ')), null);
  assert.equal(sniffVideoType(new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, ...new Uint8Array(22), ...enc('OpusHead')])), null);
  assert.equal(sniffVideoType(box(0x18, 'ftypheic', [0, 0, 0, 0], 'mif1heic')), null);
  assert.equal(sniffVideoType(box(0x1c, 'ftypavif', [0, 0, 0, 0], 'avifmif1miaf')), null);
  assert.equal(sniffVideoType(enc('<!doctype html>')), null);
});

test('resolveType tells images and videos apart; the bytes win over the header', () => {
  const mp4 = box(0x18, 'ftypisom', [0, 0, 2, 0], 'isommp41');
  assert.deepEqual(resolveType(mp4, 'image/jpeg'), { mime: 'video/mp4', kind: 'video', isImage: false, sniffed: true });
  assert.deepEqual(resolveType(enc('????'), 'video/webm'), { mime: 'video/webm', kind: null, isImage: false, sniffed: false });
  assert.deepEqual(resolveType(enc('<!doctype html><p>INERT_CANARY</p>'), 'video/html'), { mime: 'video/html', kind: null, isImage: false, sniffed: false });
  assert.deepEqual(resolveType(enc('<!doctype html><p>INERT_CANARY</p>'), 'image/png'), { mime: 'image/png', kind: null, isImage: false, sniffed: false });
  assert.equal(resolveType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'video/mp4').kind, 'image');
  assert.equal(resolveType(enc('<html>'), 'text/html').kind, null);
  assert.equal(resolveType(box(0x14, 'ftypM4A ', [0, 0, 0, 0], 'M4A '), 'audio/mp4').kind, null);
});

test('video extensions come from the container', () => {
  assert.equal(extensionFor('video/mp4'), 'mp4');
  assert.equal(extensionFor('video/x-m4v'), 'm4v');
  assert.equal(extensionFor('video/quicktime'), 'mov');
  assert.equal(extensionFor('video/webm'), 'webm');
  assert.equal(extensionFor('video/x-matroska'), 'mkv');
  assert.equal(extensionFor('video/3gpp'), '3gp');
  assert.equal(extensionFor('video/x-msvideo'), 'avi');
  assert.equal(extensionFor('video/mpeg'), 'mpg');
  assert.equal(extensionFor('video/mp2t'), 'ts');
  assert.equal(extensionFor('video/ogg'), 'ogv');
  assert.equal(extensionFor('video/x-flv'), null);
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

// ------------------------------------------------------------ sidepanel incremental DOM updates
test('sidepanel: incremental appends skip unchanged tiles, coalesce derived state, debounce prefix storage, and keep collect labels accurate', async () => {
  const savedGlobals = new Map();
  const setGlobal = (key, value) => {
    if (!savedGlobals.has(key)) savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };

  class MockClassList {
    constructor(el) { this.el = el; this.set = new Set(); }
    add(...cls) { for (const c of cls) { this.set.add(c); this.el._tileUpdates++; } }
    remove(...cls) { for (const c of cls) { this.set.delete(c); this.el._tileUpdates++; } }
    toggle(c, force) {
      const next = force === undefined ? !this.set.has(c) : !!force;
      if (next) this.set.add(c); else this.set.delete(c);
      this.el._tileUpdates++;
      return next;
    }
    contains(c) { return this.set.has(c); }
  }

  class MockEl {
    constructor(tag, id = '') {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.dataset = {};
      this.style = { setProperty() {} };
      this.classList = new MockClassList(this);
      this.attrs = new Map();
      this.listeners = new Map();
      this.children = [];
      this.parentNode = null;
      this._tileUpdates = 0;
      this._runtimeQs = 0;
      this._created = false;
      this._textContent = '';
      this._hidden = false;
      this._disabled = false;
      this._checked = false;
      this._draggable = false;
      this._title = '';
      this._value = '';
      this._loading = 'eager';
      this.offsetHeight = 80;
    }
    get textContent() { return this._textContent; }
    set textContent(v) { this._textContent = String(v ?? ''); if (this._tile && this._isInfo) this._tile._tileUpdates++; }
    get hidden() { return this._hidden; }
    set hidden(v) { this._hidden = !!v; }
    get disabled() { return this._disabled; }
    set disabled(v) { this._disabled = !!v; }
    get checked() { return this._checked; }
    set checked(v) { this._checked = !!v; }
    get draggable() { return this._draggable; }
    set draggable(v) { this._draggable = !!v; this._tileUpdates++; }
    get title() { return this._title; }
    set title(v) { this._title = String(v ?? ''); this._tileUpdates++; }
    get value() { return this._value; }
    set value(v) { this._value = String(v ?? ''); }
    get loading() { return this._loading; }
    set loading(v) { this._loading = String(v); }
    get src() { return this.attrs.get('src') || ''; }
    set src(v) { this.attrs.set('src', String(v)); if (this._tile) this._tile._tileUpdates++; }
    get firstElementChild() { return this.children[0] || null; }
    get nextElementSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return i >= 0 ? this.parentNode.children[i + 1] || null : null;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); this._tileUpdates++; }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); this._tileUpdates++; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(ev) {
      for (const fn of this.listeners.get(ev.type) || []) fn(ev);
    }
    click() { this.dispatchEvent({ type: 'click', target: this, stopPropagation() {}, preventDefault() {} }); }
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      if (!ref) this.children.push(child);
      else {
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
      }
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) c.remove();
      for (const n of nodes) this.insertBefore(n, null);
    }
    matches() { return false; }
    load() {}
    querySelector(sel) {
      if (this._created) this._runtimeQs++;
      return this._parts?.[sel] || null;
    }
    cloneNode() {
      const li = new MockEl('li');
      li._draggable = true;
      const img = new MockEl('img'); img._tile = li;
      const video = new MockEl('video'); video._tile = li;
      const checkbox = new MockEl('input'); checkbox._tile = li; checkbox._checked = true;
      const info = new MockEl('span'); info._tile = li; info._isInfo = true;
      const retry = new MockEl('button'); retry._tile = li; retry._hidden = true;
      const fname = new MockEl('span'); fname._tile = li;
      const num = new MockEl('span'); num._tile = li;
      li._parts = {
        img, video, 'input[type=checkbox]': checkbox, '.info': info, '.retry': retry, '.fname': fname, '.num': num,
      };
      return li;
    }
  }

  const byId = new Map();
  const makeEl = (tag, id) => { const el = new MockEl(tag, id); byId.set(id, el); return el; };
  for (const id of [
    'counts', 'source', 'use-all', 'use-all-label', 'grid-section', 'grid', 'empty',
    'toggle-all', 'reset-order', 'prefix', 'separator', 'name-preview', 'name-warning',
    'folder-name', 'folder-hint', 'choose-folder', 'numbering-button', 'numbering',
    'actions', 'download', 'progress', 'progress-fill', 'progress-text',
    'conflict-dialog', 'conflict-text', 'conflict-list', 'conflict-continue',
    'summary-dialog', 'summary-title', 'summary-text', 'summary-list',
    'vsco', 'vsco-title', 'vsco-hint', 'vsco-collect', 'vsco-cancel', 'vsco-exit',
    'vsco-status', 'vsco-note', 'picks', 'picks-clear',
  ]) makeEl('div', id);
  const tileTemplate = makeEl('template', 'tile-template');
  tileTemplate.content = { firstElementChild: new MockEl('li') };
  const startRadios = [0, 1].map((v) => Object.assign(new MockEl('input'), { name: 'start', value: String(v), checked: v === 1 }));
  const digitRadios = [1, 2, 3].map((v) => Object.assign(new MockEl('input'), { name: 'digits', value: String(v), checked: v === 2 }));

  const rafQueue = new Map();
  let rafSeq = 1;
  const flushRaf = () => {
    let runs = 0;
    while (rafQueue.size) {
      const batch = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of batch) { runs++; cb(performance.now()); }
    }
    return runs;
  };

  const windowListeners = new Map();
  const storageWrites = [];
  let currentTabs = [];
  let onHighlighted = null;
  let onConnect = null;
  let scriptingHandler = async () => [{ result: null }];
  const origSetTimeout = globalThis.setTimeout;
  const origFetch = globalThis.fetch;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

  try {
    setGlobal('document', {
      body: new MockEl('body'),
      documentElement: new MockEl('html'),
      getElementById: (id) => byId.get(id) || null,
      querySelector: (sel) => {
        const m1 = /^input\[name=(start|digits)\]\[value="(\d+)"\]$/.exec(sel);
        if (m1) return (m1[1] === 'start' ? startRadios : digitRadios).find((r) => r.value === m1[2]) || null;
        const m2 = /^input\[name=(start|digits)\]:checked$/.exec(sel);
        if (m2) return (m2[1] === 'start' ? startRadios : digitRadios).find((r) => r.checked) || null;
        return null;
      },
      querySelectorAll: (sel) => (sel.includes('input[name=start]') ? [...startRadios, ...digitRadios] : []),
      addEventListener: () => {},
      createElement: (tag) => new MockEl(tag),
    });
    setGlobal('Option', class Option extends MockEl {
      constructor(label, value) { super('option'); this.label = label; this.value = value; }
    });
    setGlobal('ResizeObserver', class { observe() {} });
    setGlobal('location', { search: '?windowId=1' });
    setGlobal('window', globalThis);
    setGlobal('addEventListener', (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    });
    setGlobal('requestAnimationFrame', (cb) => { const id = rafSeq++; rafQueue.set(id, cb); return id; });
    setGlobal('cancelAnimationFrame', (id) => { rafQueue.delete(id); });
    setGlobal('setTimeout', (fn, ms, ...args) => origSetTimeout(fn, ms === 400 ? 0 : ms, ...args));
    setGlobal('Image', class {
      constructor() { this.naturalWidth = 800; this.naturalHeight = 600; }
      async decode() {}
    });
    setGlobal('innerHeight', 700);
    setGlobal('getComputedStyle', () => ({ fontSize: '16px' }));
    setGlobal('indexedDB', {
      open: () => {
        const req = {};
        queueMicrotask(() => req.onerror?.());
        return req;
      },
    });
    setGlobal('fetch', async () => new Response(jpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:mock';
    URL.revokeObjectURL = () => {};

    setGlobal('chrome', {
      windows: { getCurrent: async () => ({ id: 1 }) },
      storage: {
        local: {
          get: async () => ({ settings: { prefix: 'House', separator: '_', start: 1, digits: 2 } }),
          set: async (data) => { storageWrites.push(structuredClone(data)); },
        },
      },
      tabs: {
        query: async () => currentTabs,
        get: async (id) => currentTabs.find((t) => t.id === id),
        onHighlighted: { addListener: (fn) => { onHighlighted = fn; } },
        onActivated: { addListener: () => {} },
        onCreated: { addListener: () => {} },
        onMoved: { addListener: () => {} },
        onAttached: { addListener: () => {} },
        onDetached: { addListener: () => {} },
        onRemoved: { addListener: () => {} },
        onUpdated: { addListener: () => {} },
      },
      scripting: {
        executeScript: (opts) => scriptingHandler(opts),
        unregisterContentScripts: async () => {},
        registerContentScripts: async () => {},
      },
      runtime: {
        lastError: null,
        onConnect: { addListener: (fn) => { onConnect = fn; } },
      },
    });

    await import('../extension/sidepanel/sidepanel.js');
    await sleepMs(30);
    flushRaf();

    // 1. VSCO incremental appends do not re-update unchanged tiles or call querySelector after creation.
    currentTabs = [{ id: 1, index: 0, highlighted: true, active: true, url: 'https://vsco.co/testuser/gallery', title: 'VSCO' }];
    onHighlighted({ windowId: 1 });
    await sleepMs(150);
    flushRaf();

    const makeBatch = (start, count) => Array.from({ length: count }, (_, i) => {
      const n = start + i;
      const id = `m${String(n).padStart(3, '0')}`;
      return { id, responsiveUrl: `im.vsco.co/1/2/${id}/vsco_${n}.jpg`, isVideo: false, width: 1080, height: 1350 };
    });
    const pages = [makeBatch(0, 14), makeBatch(14, 14), makeBatch(28, 14)];
    let pageIdx = 0;
    let firstBatchTiles = [];
    let firstBatchUpdatesBeforePage2 = [];
    scriptingHandler = async ({ args }) => {
      if (args.length === 1) {
        const first = pages[0];
        const st = {
          entities: { images: Object.fromEntries(first.map((x) => [x.id, x])), videos: {} },
          medias: { byId: {}, bySiteId: { 123: { medias: first.map((x) => ({ type: 'image', image: x.id })), nextCursor: 'c1' } } },
          sites: { siteByUsername: { testuser: { error: '', site: { id: 123, name: 'testuser' } } } },
        };
        pageIdx = 1;
        return [{ result: { text: `window.__PRELOADED_STATE__ = ${JSON.stringify(st)};`, source: 'fetch', httpStatus: 200 } }];
      }
      if (pageIdx === 1) {
        // Snapshot first-page tiles right before page 2 arrives.
        firstBatchTiles = [...byId.get('grid').children];
        for (const t of firstBatchTiles) t._created = true;
        firstBatchUpdatesBeforePage2 = firstBatchTiles.map((t) => t._tileUpdates);
      }
      const batch = pages[pageIdx++] || [];
      const media = batch.map((x) => ({
        type: 'image',
        image: { _id: x.id, responsive_url: x.responsiveUrl, is_video: false, width: x.width, height: x.height },
      }));
      return [{ result: { httpStatus: 200, json: { media, next_cursor: pageIdx < pages.length ? `c${pageIdx}` : '' } } }];
    };

    byId.get('vsco-collect').click();
    for (let i = 0; i < 60 && byId.get('grid').children.length < 42; i++) {
      await sleepMs(10);
      flushRaf();
    }
    flushRaf();

    const grid = byId.get('grid');
    assert.equal(grid.children.length, 42);
    assert.equal(firstBatchTiles.length, 14);
    assert.deepEqual(
      firstBatchTiles.map((t) => t._tileUpdates),
      firstBatchUpdatesBeforePage2,
      'appending pages 2 and 3 must not re-update unchanged tiles from page 1',
    );
    assert.equal(
      firstBatchTiles.reduce((sum, t) => sum + t._runtimeQs, 0),
      0,
      'updateTile and updateDerived must perform zero querySelector calls after tile creation',
    );
    assert.equal(grid.children[0]._parts['.fname'].textContent, 'testuser_01.jpg');
    assert.equal(grid.children[41]._parts['.fname'].textContent, 'testuser_42.jpg');

    // 2. Typing a 10-character prefix coalesces updateDerived to 1 rAF and debounces storage writes to 1 call.
    byId.get('vsco-exit').click();
    await sleepMs(30);
    flushRaf();
    storageWrites.length = 0;

    const prefixEl = byId.get('prefix');
    for (let i = 1; i <= 10; i++) {
      prefixEl.value = 'MyVacation'.slice(0, i);
      prefixEl.dispatchEvent({ type: 'input', target: prefixEl });
    }
    assert.equal(flushRaf(), 1, '10 rapid prefix keystrokes should coalesce into one rAF updateDerived pass');
    assert.equal(storageWrites.length, 0, 'storage write should be debounced during rapid typing');
    await sleepMs(300);
    assert.equal(storageWrites.length, 1, 'typing 10 characters should trigger one debounced storage write');
    assert.equal(storageWrites[0].settings.prefix, 'MyVacation');

    // Immediate flush on pagehide when a debounced write is pending.
    storageWrites.length = 0;
    prefixEl.value = 'FlushMe';
    prefixEl.dispatchEvent({ type: 'input', target: prefixEl });
    assert.equal(storageWrites.length, 0);
    for (const fn of windowListeners.get('pagehide') || []) fn();
    assert.equal(storageWrites.length, 1, 'pagehide must flush pending debounced settings write');
    assert.equal(storageWrites[0].settings.prefix, 'FlushMe');

    // 3. Collect mode sends accurate badge labels via sendLabels after addPick, checkbox toggle, and removePick.
    const posted = [];
    let onPortMessage = null;
    onConnect({
      name: 'tid-collect',
      sender: { tab: { id: 1, windowId: 1 } },
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { onPortMessage = fn; } },
      postMessage: (msg) => posted.push(msg),
    });
    const urlA = 'https://img.test/a.jpg';
    const urlB = 'https://img.test/b.jpg';
    onPortMessage({ type: 'pick', url: urlA, pageUrl: 'https://site.test/1', pageTitle: 'A' });
    onPortMessage({ type: 'pick', url: urlB, pageUrl: 'https://site.test/1', pageTitle: 'B' });
    await sleepMs(40);
    flushRaf();
    assert.deepEqual(posted.at(-1), { type: 'labels', labels: { [urlA]: '1', [urlB]: '2' } });

    // Untick first tile -> '–' and second renumbers to '1'.
    const firstBox = grid.children[0]._parts['input[type=checkbox]'];
    firstBox.checked = false;
    firstBox.dispatchEvent({ type: 'change', target: firstBox });
    assert.deepEqual(posted.at(-1), { type: 'labels', labels: { [urlA]: '–', [urlB]: '1' } });

    // Remove first pick -> only second remains as '1'.
    onPortMessage({ type: 'unpick', url: urlA });
    flushRaf();
    assert.deepEqual(posted.at(-1), { type: 'labels', labels: { [urlB]: '1' } });

    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  } finally {
    globalThis.fetch = origFetch;
    for (const [key, desc] of savedGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
});

test('spoofed video/html and image/png responses with HTML bytes are rejected', async () => {
  const server = http.createServer((req, res) => {
    const ct = req.url === '/img' ? 'image/png' : 'video/html';
    res.writeHead(200, { 'content-type': ct });
    res.end('<!doctype html><p>INERT_CANARY</p>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const tabResult = await loadTabImage({ id: 1, url: `${base}/vid` });
    assert.notEqual(tabResult.status, 'ready');
    assert.equal(tabResult.status, 'not-image');

    const collectVideo = await loadImageUrl(`${base}/vid`, { id: 1, url: `${base}/vid` }, 'video');
    assert.notEqual(collectVideo.status, 'ready');

    const tabImg = await loadTabImage({ id: 1, url: `${base}/img` });
    assert.notEqual(tabImg.status, 'ready');
    assert.equal(tabImg.status, 'not-image');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

// ------------------------------------------------------------ collect mode badge batching & gating
function createCollectHarness() {
  const stats = {
    layoutDirty: false,
    forcedFlushes: 0,
    rectReads: 0,
    hitTests: 0,
    videoQueries: 0,
    writes: 0,
    rafScheduled: 0,
    rafCancelled: 0,
    ops: [],
    reset() {
      this.layoutDirty = false;
      this.forcedFlushes = 0;
      this.rectReads = 0;
      this.hitTests = 0;
      this.videoQueries = 0;
      this.writes = 0;
      this.rafScheduled = 0;
      this.rafCancelled = 0;
      this.ops = [];
    },
  };
  const markWrite = (kind) => {
    stats.writes++;
    stats.layoutDirty = true;
    stats.ops.push(`W:${kind}`);
  };
  const markRead = (kind) => {
    if (stats.layoutDirty) {
      stats.forcedFlushes++;
      stats.layoutDirty = false;
    }
    stats.ops.push(`R:${kind}`);
  };

  class MockClassList {
    constructor(initial = []) {
      this._set = new Set(initial);
    }
    contains(c) { return this._set.has(c); }
    toggle(c, force) {
      markWrite(`class:${c}`);
      const want = force === undefined ? !this._set.has(c) : Boolean(force);
      if (want) this._set.add(c);
      else this._set.delete(c);
      return want;
    }
  }

  class MockElement {
    constructor(tag = 'div', { id = '', rect = null, attrs = {} } = {}) {
      this.tagName = tag.toUpperCase();
      this.attrs = { ...attrs };
      if (id) this.attrs.id = id;
      this.parentElement = null;
      this.children = [];
      this.isConnected = true;
      this._rect = rect || { left: 20, top: 20, width: 200, height: 150, right: 220, bottom: 170 };
      this._textContent = '';
      this._hidden = false;
      this._className = '';
      this.classList = new MockClassList();
      this._style = { left: '', top: '', width: '', height: '', opacity: '', cssText: '' };
      this.style = new Proxy(this._style, {
        set: (t, k, v) => {
          markWrite(`style.${String(k)}`);
          t[k] = String(v);
          return true;
        },
      });
    }
    get textContent() { return this._textContent; }
    set textContent(v) { markWrite('textContent'); this._textContent = String(v); }
    get hidden() { return this._hidden; }
    set hidden(v) { markWrite('hidden'); this._hidden = Boolean(v); }
    get className() { return this._className; }
    set className(v) {
      this._className = String(v);
      this.classList = new MockClassList(this._className.split(/\s+/).filter(Boolean));
    }
    getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
    setAttribute(name, val) { this.attrs[name] = String(val); }
    append(...nodes) {
      for (const n of nodes) {
        if (n.parentElement) n.parentElement.children = n.parentElement.children.filter((c) => c !== n);
        n.parentElement = this;
        this.children.push(n);
      }
      markWrite('append');
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
      this.isConnected = false;
      markWrite('remove');
    }
    contains(node) {
      for (let cur = node; cur; cur = cur.parentElement) if (cur === this) return true;
      return false;
    }
    closest() { return null; }
    querySelectorAll(sel) {
      if (sel === 'video') stats.videoQueries++;
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (sel === 'video' && c.tagName === 'VIDEO') out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    getBoundingClientRect() {
      stats.rectReads++;
      markRead('rect');
      const r = this._rect;
      return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height };
    }
    attachShadow() {
      const sr = new MockElement('shadow-root');
      this._shadow = sr;
      return sr;
    }
  }
  class MockImageElement extends MockElement {
    constructor(src, rect) {
      super('img', { rect, attrs: { src } });
      this.currentSrc = src;
    }
  }
  class MockVideoElement extends MockElement {
    constructor(src, rect) {
      super('video', { rect, attrs: { src } });
      this.currentSrc = src;
      this.duration = 10;
      this.videoWidth = 0;
      this.videoHeight = 0;
      this.srcObject = null;
    }
  }
  class MockSVGImageElement extends MockElement {}
  class MockAnchorElement extends MockElement {}

  const winListeners = new Map();
  const docListeners = new Map();
  const addL = (map, type, fn) => {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  };
  const remL = (map, type, fn) => {
    map.get(type)?.delete(fn);
  };
  const emitL = (map, type, evt = {}) => {
    for (const fn of [...(map.get(type) || [])]) fn(evt);
  };

  let nextTimerId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  let nextRafId = 1;
  const rafs = new Map();

  let hitTarget = null;
  let elementsAtPoint = (x, y) => (hitTarget ? [hitTarget] : []);
  let hostEl = null;

  const doc = {
    hidden: false,
    title: 'Test Page',
    baseURI: 'https://site.test/',
    documentElement: new MockElement('html'),
    createElement(tag) {
      const el = new MockElement(tag);
      if (!hostEl && tag === 'div') hostEl = el;
      return el;
    },
    elementsFromPoint(x, y) {
      stats.hitTests++;
      markRead('hit');
      return elementsAtPoint(x, y);
    },
    addEventListener(t, fn) { addL(docListeners, t, fn); },
    removeEventListener(t, fn) { remL(docListeners, t, fn); },
  };

  const msgListeners = new Set();
  const discListeners = new Set();
  const posted = [];
  const port = {
    onMessage: { addListener: (fn) => msgListeners.add(fn) },
    onDisconnect: { addListener: (fn) => discListeners.add(fn) },
    postMessage: (m) => posted.push(m),
  };

  class MockImage {
    set src(u) {
      this._src = u;
      this.naturalWidth = 800;
      this.naturalHeight = 600;
      queueMicrotask(() => this.onload?.());
    }
  }

  const ctx = {
    URL,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    HTMLImageElement: MockImageElement,
    HTMLVideoElement: MockVideoElement,
    SVGImageElement: MockSVGImageElement,
    HTMLAnchorElement: MockAnchorElement,
    Image: MockImage,
    innerWidth: 1200,
    innerHeight: 800,
    location: { href: 'https://site.test/feed' },
    document: doc,
    chrome: { runtime: { id: 'test-ext', lastError: null, connect: () => port } },
    getComputedStyle: () => ({ backgroundImage: 'none' }),
    addEventListener: (t, fn) => addL(winListeners, t, fn),
    removeEventListener: (t, fn) => remL(winListeners, t, fn),
    dispatchEvent: () => {},
    setInterval: (fn, ms) => {
      const id = nextTimerId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => { intervals.delete(id); },
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => { timeouts.delete(id); },
    requestAnimationFrame: (fn) => {
      stats.rafScheduled++;
      const id = nextRafId++;
      rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id) => {
      if (rafs.delete(id)) stats.rafCancelled++;
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  runCollectorInContext(ctx);

  const flushRafs = () => {
    const fns = [...rafs.values()];
    rafs.clear();
    for (const fn of fns) fn(0);
  };
  const pollIntervals = () => [...intervals.values()].filter((t) => t.ms === 500);
  const shadowRoot = () => hostEl?._shadow || null;
  const badges = () => (shadowRoot()?.children || []).filter((c) => c.classList.contains('b'));

  async function pickElement(el, { detail = 1 } = {}) {
    hitTarget = el;
    const prev = posted.length;
    emitL(winListeners, 'click', {
      isTrusted: true, altKey: true, button: 0, clientX: 50, clientY: 50, detail,
      preventDefault() {}, stopImmediatePropagation() {},
    });
    for (let i = 0; i < 10 && posted.length === prev; i++) await Promise.resolve();
    hitTarget = null;
    return posted.at(-1);
  }

  return {
    ctx, doc, stats, winListeners, docListeners, intervals, rafs, posted,
    MockElement, MockImageElement, MockVideoElement,
    setElementsAtPoint: (fn) => { elementsAtPoint = fn; },
    sendLabels: (labels) => { for (const fn of msgListeners) fn({ type: 'labels', labels }); },
    sendMessage: (msg) => { for (const fn of msgListeners) fn(msg); },
    disconnect: () => { for (const fn of discListeners) fn(); },
    emitWin: (t, e) => emitL(winListeners, t, e),
    emitDoc: (t, e) => emitL(docListeners, t, e),
    flushRafs, pollIntervals, shadowRoot, badges, pickElement,
  };
}

test('collect: a double Alt+click adds an image once, also when the panel answers between the clicks', async () => {
  const h = createCollectHarness();
  const url = 'https://cdn.test/double.jpg';
  const img = new h.MockImageElement(url, { left: 10, top: 10, width: 180, height: 120 });
  assert.equal((await h.pickElement(img, { detail: 1 })).type, 'pick');
  h.sendLabels({ [url]: '1' });

  const before = h.posted.length;
  await h.pickElement(img, { detail: 2 });
  assert.equal(h.posted.length, before, 'the second click of a double-click must do nothing');

  assert.equal((await h.pickElement(img, { detail: 1 })).type, 'unpick', 'a later Alt+click still removes the image');
});

test('collect badges: 100 visible images batch all reads before writes with <= 1 forced flush and skip unchanged writes', async () => {
  const h = createCollectHarness();
  const imgs = [];
  const labels = {};
  for (let i = 0; i < 100; i++) {
    const img = new h.MockImageElement(`https://cdn.test/img_${i}.jpg`, { left: 10 + (i % 5) * 200, top: 10 + Math.floor(i / 5) * 30, width: 180, height: 120 });
    imgs.push(img);
    await h.pickElement(img);
    labels[`https://cdn.test/img_${i}.jpg`] = String(i + 1);
  }
  h.setElementsAtPoint((x, y) => imgs);
  h.sendLabels(labels);
  h.flushRafs();

  // Simulate a scroll frame where page dirtied layout beforehand and images moved by 12px.
  for (const img of imgs) img._rect.top += 12;
  h.stats.reset();
  h.stats.layoutDirty = true;
  h.emitWin('scroll');
  h.flushRafs();

  assert.ok(h.stats.forcedFlushes <= 1, `expected <= 1 forced flush, got ${h.stats.forcedFlushes}`);
  assert.equal(h.stats.rectReads, 100);
  assert.equal(h.stats.hitTests, 100);
  const firstWrite = h.stats.ops.findIndex((o) => o.startsWith('W:'));
  const lastRead = h.stats.ops.findLastIndex((o) => o.startsWith('R:'));
  assert.ok(firstWrite === -1 || lastRead < firstWrite, 'all DOM reads must precede all DOM writes');
  assert.equal(h.badges().length, 100);
  assert.equal(h.badges()[0].style.left, '18px');
  assert.equal(h.badges()[0].style.top, '30px');

  // Unchanged scroll frame performs 0 DOM writes.
  h.stats.reset();
  h.emitWin('scroll');
  h.flushRafs();
  assert.equal(h.stats.forcedFlushes, 0);
  assert.equal(h.stats.writes, 0);
});

test('collect badges: 50 off-screen images cull before elementsFromPoint with 0 hit-tests and 0 forced flushes', async () => {
  const h = createCollectHarness();
  const imgs = [];
  const labels = {};
  for (let i = 0; i < 50; i++) {
    const img = new h.MockImageElement(`https://cdn.test/off_${i}.jpg`, { left: 20, top: 5100 + i * 200, width: 180, height: 120 });
    imgs.push(img);
    await h.pickElement(img);
    labels[`https://cdn.test/off_${i}.jpg`] = String(i + 1);
  }
  h.setElementsAtPoint(() => imgs);
  h.sendLabels(labels);
  h.flushRafs();

  h.stats.reset();
  h.emitWin('scroll');
  h.flushRafs();

  assert.equal(h.stats.hitTests, 0);
  assert.equal(h.stats.forcedFlushes, 0);
  assert.equal(h.badges().length, 50);
  assert.ok(h.badges().every((b) => b.hidden === true));

  // Edge viewport bounds: zero-size, left-of-viewport, right-of-viewport, above-viewport.
  imgs[0]._rect = { left: 10, top: 10, width: 0, height: 100 };
  imgs[1]._rect = { left: 10, top: 10, width: 100, height: 0 };
  imgs[2]._rect = { left: -200, top: 10, width: 200, height: 100 };
  imgs[3]._rect = { left: 1200, top: 10, width: 200, height: 100 };
  imgs[4]._rect = { left: 10, top: -100, width: 200, height: 100 };
  h.stats.reset();
  h.emitWin('scroll');
  h.flushRafs();
  assert.equal(h.stats.hitTests, 0);
});

test('collect badges: 50 depth-10 videos cache player containers, detect SPA id swaps, and re-scan on disconnect', async () => {
  const h = createCollectHarness();
  const videos = [];
  const containers = [];
  const labels = {};
  for (let i = 0; i < 50; i++) {
    const postId = `100000${String(i).padStart(2, '0')}`;
    const container = new h.MockElement('div', { id: `post-${postId}` });
    let cur = container;
    for (let d = 0; d < 10; d++) {
      const child = new h.MockElement('div');
      cur.append(child);
      cur = child;
    }
    const video = new h.MockVideoElement(`https://cdn.test/v_${i}.mp4`, { left: 20, top: 20 + i * 10, width: 300, height: 200 });
    cur.append(video);
    containers.push(container);
    videos.push(video);
    await h.pickElement(video);
    labels[`https://cdn.test/v_${i}.mp4`] = String(i + 1);
  }
  h.setElementsAtPoint(() => videos);
  h.sendLabels(labels);
  h.flushRafs();

  // Subsequent scroll frame performs 0 querySelectorAll('video') calls.
  h.stats.reset();
  h.emitWin('scroll');
  h.flushRafs();
  assert.equal(h.stats.videoQueries, 0);
  assert.ok(h.badges().every((b) => b.hidden === false));

  // SPA swap: container id changes -> badge hides without re-scanning ancestors.
  containers[0].setAttribute('id', 'post-99999999');
  h.stats.reset();
  h.emitWin('scroll');
  h.flushRafs();
  assert.equal(h.stats.videoQueries, 0);
  assert.equal(h.badges()[0].hidden, true);

  // Cache invalidation: cached container disconnects -> re-scans once, then caches again.
  containers[1].isConnected = false;
  const newContainer = new h.MockElement('div', { id: 'post-88888888' });
  newContainer.append(videos[1]);
  h.stats.reset();
  h.emitWin('scroll');
  h.flushRafs();
  assert.ok(h.stats.videoQueries > 0);
  assert.equal(h.badges()[1].hidden, true);

  h.stats.reset();
  h.emitWin('scroll');
  h.flushRafs();
  assert.equal(h.stats.videoQueries, 0);
});

test('collect badges: a player that gets its post id later is seen as the next post', async () => {
  const h = createCollectHarness();
  const box = new h.MockElement('div');
  const video = new h.MockVideoElement('https://cdn.test/v.mp4', { left: 20, top: 20, width: 300, height: 200 });
  box.append(video);
  h.setElementsAtPoint(() => [video]);
  await h.pickElement(video);
  h.sendLabels({ 'https://cdn.test/v.mp4': '1' });
  h.flushRafs();
  assert.equal(h.badges()[0].hidden, false);

  box.setAttribute('id', 'post-7234567890123');
  h.pollIntervals()[0].fn();
  h.flushRafs();
  assert.equal(h.badges()[0].hidden, true);
});

test('collect badges: the panel\'s labels reach a hidden tab at once', async () => {
  const h = createCollectHarness();
  const img = new h.MockImageElement('https://cdn.test/a.jpg', { left: 20, top: 20, width: 200, height: 150 });
  h.setElementsAtPoint(() => [img]);
  await h.pickElement(img);
  h.sendLabels({ 'https://cdn.test/a.jpg': '1' });
  h.flushRafs();
  assert.equal(h.badges().length, 1);

  h.doc.hidden = true;
  h.emitDoc('visibilitychange');
  h.sendLabels({});
  assert.equal(h.badges().length, 0);
});

test('collect badges: timer and listeners are gated by picked.size and document.hidden and cleaned up on disconnect', async () => {
  const h = createCollectHarness();

  // Idle startup: no 500ms timer, scroll/resize schedule no frames.
  assert.equal(h.pollIntervals().length, 0);
  h.stats.reset();
  h.emitWin('scroll');
  h.emitWin('resize');
  assert.equal(h.stats.rafScheduled, 0);

  // Pick one item: 500ms timer starts.
  const img = new h.MockImageElement('https://cdn.test/a.jpg', { left: 20, top: 20, width: 200, height: 150 });
  h.setElementsAtPoint(() => [img]);
  await h.pickElement(img);
  h.sendLabels({ 'https://cdn.test/a.jpg': '1' });
  h.flushRafs();
  assert.equal(h.pollIntervals().length, 1);

  // Hide tab: timer stops, scroll/resize and forced ticks do 0 layout reads and 0 rAFs.
  const tickFn = h.pollIntervals()[0].fn;
  h.doc.hidden = true;
  h.emitDoc('visibilitychange');
  assert.equal(h.pollIntervals().length, 0);
  h.stats.reset();
  tickFn();
  h.emitWin('scroll');
  h.emitWin('resize');
  assert.equal(h.stats.rafScheduled, 0);
  assert.equal(h.stats.rectReads, 0);
  assert.equal(h.stats.hitTests, 0);

  // Return to tab: triggers 1 rAF redraw and restarts 500ms timer.
  h.doc.hidden = false;
  h.emitDoc('visibilitychange');
  assert.equal(h.stats.rafScheduled, 1);
  assert.equal(h.pollIntervals().length, 1);
  h.flushRafs();

  // Clear picked items: 500ms timer stops.
  h.sendLabels({});
  h.flushRafs();
  assert.equal(h.pollIntervals().length, 0);

  // Disconnect cleans up visibilitychange listener, timer, and pending rAF.
  await h.pickElement(img);
  h.sendLabels({ 'https://cdn.test/a.jpg': '1' });
  assert.equal(h.pollIntervals().length, 1);
  assert.equal(h.rafs.size, 1);
  assert.equal(h.docListeners.get('visibilitychange')?.size, 1);
  h.disconnect();
  assert.equal(h.pollIntervals().length, 0);
  assert.equal(h.rafs.size, 0);
  assert.equal(h.docListeners.get('visibilitychange')?.size, 0);
  assert.equal(h.winListeners.get('scroll')?.size, 0);
  assert.equal(h.winListeners.get('resize')?.size, 0);
});

// ------------------------------------------------------------ collect URL validation
import { isAllowedCollectUrl, isScriptablePageUrl } from '../extension/lib/collect-url.js';
import { loadVideoParts } from '../extension/lib/loader.js';

test('collect URL policy: allows public HTTP(S) and blocks non-HTTP(S) schemes', () => {
  const pub = 'https://untrusted.example/gallery';
  const local = 'http://localhost:8080/page';
  assert.equal(isAllowedCollectUrl('https://cdn.example/img/photo.jpg', pub), true);
  assert.equal(isAllowedCollectUrl('http://cdn.example/img/photo.jpg', pub), true);
  for (const bad of [
    'file:///tmp/canary.png',
    'file:///etc/passwd',
    'chrome-extension://abcdefghijklmnop/icon.png',
    'chrome://settings/',
    'ftp://files.example/photo.jpg',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'blob:https://untrusted.example/1234',
    '',
    null,
    'not a url',
  ]) {
    assert.equal(isAllowedCollectUrl(bad, pub), false, `expected blocked from public page: ${bad}`);
    assert.equal(isAllowedCollectUrl(bad, local), false, `expected blocked from local page: ${bad}`);
    assert.equal(collectCtx.TidCollectTest.isAllowedCollectUrl(bad, pub), false, `collect.js parity: ${bad}`);
  }
});

test('collect URL policy: blocks loopback, link-local, and private-network hosts from public pages', () => {
  const pub = 'https://untrusted.example/gallery';
  const blocked = [
    'http://127.0.0.1:8080/canary-internal',
    'http://127.255.255.254/a.png',
    'http://127.1/a.png',
    'http://0x7f000001/a.png',
    'http://2130706433/a.png',
    'http://0.0.0.0/a.png',
    'http://localhost:3000/a.png',
    'http://localhost./a.png',
    'http://sub.localhost/a.png',
    'http://printer.local/a.png',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/secret.jpg',
    'http://172.16.0.1/secret.jpg',
    'http://172.31.255.254/secret.jpg',
    'http://192.168.1.1/secret.jpg',
    'http://[::1]:8080/secret.png',
    'http://[::]/secret.png',
    'http://[fe80::1]/secret.png',
    'http://[fc00::1]/secret.png',
    'http://[fd12:3456::1]/secret.png',
    'http://[::ffff:127.0.0.1]/secret.png',
    'http://[::ffff:169.254.169.254]/secret.png',
    'http://[::ffff:10.0.0.1]/secret.png',
    'http://[::ffff:192.168.1.10]/secret.png',
  ];
  for (const url of blocked) {
    assert.equal(isAllowedCollectUrl(url, pub), false, `expected blocked: ${url}`);
    assert.equal(isAllowedCollectUrl(url, undefined), false, `expected fail-closed without pageUrl: ${url}`);
    assert.equal(collectCtx.TidCollectTest.isAllowedCollectUrl(url, pub), false, `collect.js parity: ${url}`);
  }

  // Public IP literals and public domains remain allowed.
  for (const ok of [
    'https://scontent.cdninstagram.com/v/photo.jpg',
    'http://172.32.0.1/photo.jpg',
    'http://192.169.1.1/photo.jpg',
    'https://[2606:4700:4700::1111]/photo.jpg',
    'http://[::ffff:8.8.8.8]/photo.jpg',
  ]) {
    assert.equal(isAllowedCollectUrl(ok, pub), true, `expected allowed: ${ok}`);
    assert.equal(collectCtx.TidCollectTest.isAllowedCollectUrl(ok, pub), true, `collect.js parity: ${ok}`);
  }

  // Local development / offline test pages may still collect local media.
  assert.equal(isAllowedCollectUrl('http://127.0.0.1:8080/img/big.jpg', 'http://localhost:8080/page'), true);
  assert.equal(isAllowedCollectUrl('http://cdn.tt.localhost:8080/v.mp4', 'http://www.tt.localhost:8080/'), true);
});

test('collect URL policy: blocks single-label hosts, internal DNS suffixes, and RFC 2765/8215/6666/6to4 IPv6 from public pages', () => {
  const pub = 'https://public.example/gallery';
  const blocked = [
    // 7 verified bypass URLs
    'http://intranet/inert.png',
    'http://router/inert.png',
    'http://metadata.google.internal/inert.png',
    'http://host.docker.internal:8080/inert.png',
    'http://nas.home.arpa/inert.png',
    'http://[::ffff:0:127.0.0.1]/inert.png',
    'http://[64:ff9b:1::127.0.0.1]/inert.png',
    // Additional single-label, trailing-dot, and internal DNS suffix cases
    'http://intranet./inert.png',
    'http://internal/inert.png',
    'http://home.arpa/inert.png',
    'http://home.arpa./inert.png',
    'http://localdomain/inert.png',
    'http://box.localdomain/inert.png',
    // Additional IPv6 ranges: RFC 2765, RFC 8215, RFC 6666, 6to4 private
    'http://[::ffff:0:10.0.0.1]/inert.png',
    'http://[::ffff:0:169.254.169.254]/inert.png',
    'http://[64:ff9b:1::8.8.8.8]/inert.png',
    'http://[100::1]/inert.png',
    'http://[2002:7f00:1::1]/inert.png',
    'http://[2002:c0a8:101::1]/inert.png',
    'http://[2002:a9fe:a9fe::1]/inert.png',
  ];
  for (const url of blocked) {
    assert.equal(isAllowedCollectUrl(url, pub), false, `expected blocked from public page: ${url}`);
    assert.equal(isAllowedCollectUrl(url, undefined), false, `expected fail-closed without pageUrl: ${url}`);
    assert.equal(isAllowedCollectUrl(url, 'not-a-url'), false, `expected fail-closed on malformed pageUrl: ${url}`);
    assert.equal(isAllowedCollectUrl(url, 'file:///tmp/page.html'), false, `expected fail-closed on non-HTTP(S) pageUrl: ${url}`);
    assert.equal(collectCtx.TidCollectTest.isAllowedCollectUrl(url, pub), false, `collect.js parity: ${url}`);
    assert.equal(collectCtx.TidCollectTest.isAllowedCollectUrl(url, undefined), false, `collect.js fail-closed parity: ${url}`);
  }

  // Public FQDNs, public IPv4, and public IPv6 (including public embedded IPv4) remain allowed.
  for (const ok of [
    'https://scontent.cdninstagram.com/v/photo.jpg',
    'http://[::ffff:0:8.8.8.8]/photo.jpg',
    'http://[2002:0808:0808::1]/photo.jpg',
    'http://[100:0:0:1::1]/photo.jpg',
    'https://myinternal.example/photo.jpg',
  ]) {
    assert.equal(isAllowedCollectUrl(ok, pub), true, `expected allowed: ${ok}`);
    assert.equal(collectCtx.TidCollectTest.isAllowedCollectUrl(ok, pub), true, `collect.js parity: ${ok}`);
  }

  // Internal/local pages may still collect internal/local media.
  for (const [target, page] of [
    ['http://intranet/inert.png', 'http://intranet/gallery'],
    ['http://nas.home.arpa/inert.png', 'http://localhost:8080/page'],
    ['http://[::ffff:0:127.0.0.1]/inert.png', 'http://intranet/gallery'],
  ]) {
    assert.equal(isAllowedCollectUrl(target, page), true, `expected allowed from local page ${page}: ${target}`);
    assert.equal(collectCtx.TidCollectTest.isAllowedCollectUrl(target, page), true, `collect.js local parity: ${target}`);
  }
});

test('collect URL validator: collect-url-core.js is idempotent and collect.js fails closed without it', () => {
  const idempotentCtx = { URL };
  vm.createContext(idempotentCtx);
  vm.runInContext(COLLECT_URL_CORE_SRC, idempotentCtx);
  const firstRef = idempotentCtx.__tidCollectUrl;
  assert.ok(firstRef && typeof firstRef.isAllowedCollectUrl === 'function');
  assert.equal(typeof firstRef.isPrivateOrLocalHost, 'function');
  vm.runInContext(COLLECT_URL_CORE_SRC, idempotentCtx);
  assert.equal(idempotentCtx.__tidCollectUrl, firstRef, 're-evaluating collect-url-core.js must be idempotent');

  const noCoreCtx = { URL, setTimeout, clearTimeout };
  runCollectorInContext(noCoreCtx, { includeUrlCore: false });
  assert.equal(
    noCoreCtx.TidCollectTest.isAllowedCollectUrl('https://cdn.example/photo.jpg', 'https://public.example/gallery'),
    false,
    'collect.js must fail closed when collect-url-core.js is not loaded',
  );
});

test('loader: loadImageUrl blocks single-label, internal DNS, and RFC 2765/8215 IPv6 URLs with zero fetch calls', async () => {
  const bypassUrls = [
    'http://intranet/inert.png',
    'http://router/inert.png',
    'http://metadata.google.internal/inert.png',
    'http://host.docker.internal:8080/inert.png',
    'http://nas.home.arpa/inert.png',
    'http://[::ffff:0:127.0.0.1]/inert.png',
    'http://[64:ff9b:1::127.0.0.1]/inert.png',
  ];
  const origFetch = globalThis.fetch;
  const fetchCalls = [];
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), credentials: init?.credentials });
    return new Response('should not be fetched', { status: 200 });
  };
  try {
    const publicPage = { id: 42, url: 'https://public.example/gallery' };
    for (const url of bypassUrls) {
      const result = await loadImageUrl(url, publicPage, 'image');
      assert.equal(result.status, 'error', `expected error for ${url}`);
    }
    assert.equal(fetchCalls.length, 0, `expected zero fetch calls, got ${fetchCalls.length}`);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('loader: redirect guard blocks redirects to internal DNS and single-label hosts', async () => {
  for (const internalTarget of ['http://metadata.google.internal/inert.png', 'http://intranet/inert.png']) {
    await withNetwork({ enforces: false, redirects: { [LINK]: internalTarget } }, async () => {
      const result = await loadImageUrl(LINK, PUBLIC_PAGE, 'video');
      assert.equal(result.status, 'error');
      assert.match(result.reason, /private network/);
    });
  }
});

test('collect: videoFile and validateVideoParts reject disallowed schemes and private hosts from public pages', () => {
  const pub = 'https://untrusted.example/gallery';
  const { validateVideoParts } = collectCtx.TidCollectTest;
  assert.equal(videoFile({ currentSrc: 'file:///etc/passwd', sources: [] }, pub), null);
  assert.equal(videoFile({ currentSrc: 'http://127.0.0.1:8080/v.mp4', sources: [] }, pub), null);
  assert.equal(videoFile({ currentSrc: '', sources: ['http://169.254.169.254/v.mp4'] }, pub), null);
  // Spoofed <base href="http://127.0.0.1:8080/"> cannot bypass pageUrl check.
  assert.equal(videoFile({ currentSrc: '/secret.mp4', sources: [] }, 'http://127.0.0.1:8080/', pub), null);

  assert.equal(validateVideoParts({ video: 'http://127.0.0.1:8080/v.mp4', audio: null }, pub), null);
  assert.equal(validateVideoParts({ video: 'file:///tmp/v.mp4', audio: null }, pub), null);
  assert.equal(validateVideoParts({ video: 'https://cdn.example/v.mp4', audio: 'http://127.0.0.1:8080/a.mp4' }, pub), null);
  assert.equal(validateVideoParts({ video: 'https://cdn.example/v.mp4', audio: 'file:///tmp/a.mp4' }, pub), null);
  assert.deepEqual(
    plain(validateVideoParts({ video: 'https://cdn.example/v.mp4', audio: 'https://cdn.example/a.mp4' }, pub)),
    { video: 'https://cdn.example/v.mp4', audio: 'https://cdn.example/a.mp4' },
  );
});

test('loader: loadImageUrl and loadVideoParts block loopback, link-local, and file:// without invoking fetch', async () => {
  const serverHits = [];
  const server = http.createServer((req, res) => {
    serverHits.push(req.url);
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const origFetch = globalThis.fetch;
  const fetchCalls = [];
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), credentials: init?.credentials });
    return origFetch(url, init);
  };

  try {
    const untrustedPage = { id: 42, url: 'https://untrusted.example/gallery' };
    const r1 = await loadImageUrl(`http://127.0.0.1:${port}/canary-internal`, untrustedPage, 'image');
    const r2 = await loadImageUrl('http://169.254.169.254/latest/meta-data/', untrustedPage, 'image');
    const r3 = await loadVideoParts(`http://127.0.0.1:${port}/canary-video.mp4`, `http://127.0.0.1:${port}/canary-audio`, untrustedPage);
    const r4 = await loadVideoParts('https://cdn.example/ok.mp4', `http://127.0.0.1:${port}/canary-audio`, untrustedPage);
    const r5 = await loadImageUrl('file:///tmp/canary.png', untrustedPage, 'image');
    for (const r of [r1, r2, r3, r4, r5]) assert.equal(r.status, 'error');
    assert.equal(serverHits.length, 0);
    assert.equal(fetchCalls.length, 0);
  } finally {
    globalThis.fetch = origFetch;
    server.closeAllConnections();
    server.close();
  }
});

test('loader: a file on another host that needs cookies is fetched with them', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(init?.credentials);
    return init?.credentials === 'include'
      ? new Response(png, { headers: { 'content-type': 'image/png' } })
      : new Response('no', { status: 403 });
  };
  try {
    const r = await loadImageUrl('https://cdn.example/photo.png', { id: 42, url: 'https://site.example/post' }, 'image');
    assert.equal(r.status, 'ready');
    assert.deepEqual(calls, ['omit', 'include']);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('loader: a redirect from a public page to a private address is blocked, when loading and when saving', async () => {
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const origFetch = globalThis.fetch;
  const calls = [];
  let landsOn = 'http://192.168.1.1/router.mp4';
  globalThis.fetch = async (url, init) => {
    calls.push(init?.credentials);
    return Object.defineProperty(new Response(mp4, { headers: { 'content-type': 'video/mp4' } }), 'url', { value: landsOn });
  };
  const page = { id: 42, url: 'https://site.example/post' };
  try {
    const blocked = await loadImageUrl('https://cdn.example/v.mp4', page, 'video');
    assert.equal(blocked.status, 'error');
    assert.match(blocked.reason, /private network/);
    assert.deepEqual(calls, ['omit']); // not tried again with cookies

    landsOn = 'https://cdn2.example/v.mp4';
    const ok = await loadImageUrl('https://cdn.example/v.mp4', page, 'video');
    assert.equal(ok.status, 'ready');
    landsOn = 'http://127.0.0.1/v.mp4';
    await assert.rejects(ok.fetchFile('https://cdn.example/v.mp4', {}), /private network/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

/** Stands in for Chrome: `enforces` the address space option, and `proxied` makes every connection count as private. */
function fakeNetwork({ redirects = {}, enforces = true, proxied = false }) {
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const asked = [];
  const isPrivate = (url) => proxied || new URL(url).hostname === '127.0.0.1';
  const fetch = async (url, init) => {
    const publicOnly = enforces && init.targetAddressSpace === 'public';
    for (let at = url; ; at = redirects[at]) {
      if (publicOnly && isPrivate(at)) throw new TypeError('Failed to fetch');
      asked.push(`${init.credentials} ${at}`);
      if (!redirects[at]) return Object.defineProperty(new Response(mp4, { headers: { 'content-type': 'video/mp4' } }), 'url', { value: at });
      if (init.redirect === 'manual') return { type: 'opaqueredirect', ok: false, status: 0 };
    }
  };
  return { asked, fetch };
}

async function withNetwork(options, run) {
  const origFetch = globalThis.fetch;
  const net = fakeNetwork(options);
  globalThis.fetch = net.fetch;
  try { return await run(net); } finally { globalThis.fetch = origFetch; }
}

const LINK = 'https://cdn.example/v.mp4';
const PUBLIC_PAGE = { id: 42, url: 'https://site.example/post' };

test('loader: a redirect to a private address is never asked for, with or without cookies', async () => {
  await withNetwork({ redirects: { [LINK]: 'http://127.0.0.1/v.mp4' } }, async ({ asked }) => {
    for (const kind of ['video', 'image']) {
      const result = await loadImageUrl(LINK, PUBLIC_PAGE, kind);
      assert.equal(result.status, 'error');
      assert.match(result.reason, /Local proxy fallback in Settings/);
    }
    assert.ok(asked.length > 0 && asked.every((a) => a.endsWith(LINK)), asked.join(', '));
    // Rejected public-only fetch skips withCookies.
    assert.ok(asked.every((a) => a.startsWith('omit ')), asked.join(', '));
  });
  await withNetwork({ redirects: { [LINK]: 'http://127.0.0.1/v.mp4' } }, async ({ asked }) => {
    for (const kind of ['video', 'image']) {
      const result = await loadImageUrl(LINK, PUBLIC_PAGE, kind, { allowLocalProxyFallback: true });
      assert.equal(result.status, 'error');
      assert.match(result.reason, /leads to another address/);
    }
    assert.ok(asked.length > 0 && asked.every((a) => a.endsWith(LINK)), asked.join(', '));
  });
});

test('loader: a redirect to another public address is followed, when loading and when saving', async () => {
  await withNetwork({ redirects: { [LINK]: 'https://cdn2.example/v.mp4' } }, async ({ asked }) => {
    const result = await loadImageUrl(LINK, PUBLIC_PAGE, 'video');
    assert.equal(result.status, 'ready');
    assert.equal(result.finalUrl, 'https://cdn2.example/v.mp4');
    assert.equal((await result.fetchFile(LINK, {})).url, 'https://cdn2.example/v.mp4');
    assert.equal(asked.length, 4);
  });
});

test('loader: behind a local proxy fails closed by default, and loads cookieless when opt-in fallback is enabled', async () => {
  await withNetwork({ proxied: true }, async ({ asked }) => {
    const blocked = await loadImageUrl(LINK, PUBLIC_PAGE, 'video');
    assert.equal(blocked.status, 'error');
    assert.match(blocked.reason, /Network error, or behind a local proxy/);
    assert.match(blocked.reason, /Local proxy fallback in Settings/);
    assert.equal(asked.length, 0);
  });
  await withNetwork({ proxied: true }, async ({ asked }) => {
    const ok = await loadImageUrl(LINK, PUBLIC_PAGE, 'video', { allowLocalProxyFallback: true });
    assert.equal(ok.status, 'ready');
    assert.deepEqual(asked, [`omit ${LINK}`]);
  });
  await withNetwork({ proxied: true, redirects: { [LINK]: 'https://cdn2.example/v.mp4' } }, async () => {
    const redirected = await loadImageUrl(LINK, PUBLIC_PAGE, 'video', { allowLocalProxyFallback: true });
    assert.equal(redirected.status, 'error');
    assert.match(redirected.reason, /tab of its own/);
  });
});

test('loader: rejected public-only fetch skips withCookies and tries in-tab fallback with redirect: manual only', async () => {
  const prevChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const pngDataUrl = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');

  try {
    const extCalls = [];
    let extMode = 'drop'; // 'drop' | '403'
    globalThis.fetch = async (url, init = {}) => {
      if (String(url).startsWith('data:')) return origFetch(url, init);
      extCalls.push({ url: String(url), credentials: init.credentials, targetAddressSpace: init.targetAddressSpace });
      if (extMode === 'drop') throw new TypeError('Failed to fetch');
      return new Response('forbidden', { status: 403, statusText: 'Forbidden' });
    };

    // 1. Image in-tab fallback: dropped connection skips withCookies and uses redirect: 'manual';
    //    403 page-only file does NOT set redirect: 'manual' so redirects keep working.
    const imageInTabInits = [];
    let imageInTabRedirects = false;
    globalThis.chrome = {
      tabs: { get: async () => ({ id: 50, url: 'https://site.example/post', discarded: false, frozen: false }) },
      scripting: {
        executeScript: async ({ func, args }) => {
          const sandbox = {
            location: new URL('https://site.example/post'),
            FileReader: class {
              readAsDataURL() {
                this.result = pngDataUrl;
                queueMicrotask(() => this.onload?.());
              }
            },
            fetch: async (_u, init = {}) => {
              imageInTabInits.push({ ...init });
              if (imageInTabRedirects && init.redirect === 'manual') {
                return { type: 'opaqueredirect', ok: false, status: 0, headers: new Headers() };
              }
              return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
            },
          };
          const fn = vm.runInNewContext(`(${func.toString()})`, sandbox);
          return [{ result: await fn(...args) }];
        },
      },
    };
    const page = { id: 50, url: 'https://site.example/post' };

    // 1a. Dropped connection, non-redirecting cached/in-tab image loads through page.
    extMode = 'drop';
    imageInTabRedirects = false;
    const imgDroppedOk = await loadImageUrl('https://cdn.example/pic.png', page, 'image');
    assert.equal(imgDroppedOk.status, 'ready');
    assert.equal(imgDroppedOk.source, 'tab');
    assert.equal(extCalls.length, 1);
    assert.equal(extCalls[0].credentials, 'omit');
    assert.equal(imageInTabInits.at(-1).redirect, 'manual');

    // 1b. Dropped connection, redirecting in-tab image is blocked by redirect: 'manual'.
    extCalls.length = 0;
    imageInTabRedirects = true;
    const imgDroppedRedirect = await loadImageUrl('https://cdn.example/pic.png', page, 'image');
    assert.equal(imgDroppedRedirect.status, 'error');
    assert.match(imgDroppedRedirect.reason, /leads to another address/);
    assert.equal(extCalls.length, 1);
    assert.equal(imageInTabInits.at(-1).redirect, 'manual');

    // 1c. Page-only image (extension gets 403) whose link redirects keeps working (no redirect: 'manual').
    extCalls.length = 0;
    extMode = '403';
    imageInTabRedirects = true;
    const img403Redirect = await loadImageUrl('https://cdn.example/pic.png', page, 'image');
    assert.equal(img403Redirect.status, 'ready');
    assert.equal(img403Redirect.source, 'tab');
    assert.equal(extCalls.length, 2);
    assert.equal(imageInTabInits.at(-1).redirect, undefined);

    // 2. Video in-tab fallback via tabFetch:
    const videoInTabInits = [];
    let videoInTabRedirects = false;
    const harness = createTabFetchHarness({
      tabs: [{ id: 1060, url: 'https://site.example/watch', discarded: false, frozen: false }],
      pageFetch: async (_u, init = {}) => {
        videoInTabInits.push({ ...init });
        if (videoInTabRedirects && init.redirect === 'manual') {
          return { type: 'opaqueredirect', ok: false, status: 0, headers: new Headers() };
        }
        return new Response(mp4, { status: 200, headers: { 'content-type': 'video/mp4' } });
      },
    });
    globalThis.chrome = harness.chrome;
    const vPage = { id: 1060, url: 'https://site.example/watch' };
    try {
      // 2a. Dropped connection, non-redirecting video loads through tabFetch with redirect: 'manual'.
      extCalls.length = 0;
      extMode = 'drop';
      videoInTabRedirects = false;
      const vidDroppedOk = await loadImageUrl('https://cdn.example/clip.mp4', vPage, 'video');
      assert.equal(vidDroppedOk.status, 'ready');
      assert.equal(vidDroppedOk.source, 'tab');
      assert.equal(extCalls.length, 1);
      assert.equal(extCalls[0].credentials, 'omit');
      assert.equal(videoInTabInits.at(-1).redirect, 'manual');

      // 2b. Dropped connection, redirecting video is blocked by redirect: 'manual'.
      extCalls.length = 0;
      videoInTabRedirects = true;
      const vidDroppedRedirect = await loadImageUrl('https://cdn.example/clip.mp4', vPage, 'video');
      assert.equal(vidDroppedRedirect.status, 'error');
      assert.match(vidDroppedRedirect.reason, /leads to another address/);
      assert.equal(extCalls.length, 1);
      assert.equal(videoInTabInits.at(-1).redirect, 'manual');

      // 2c. Page-only video (extension gets 403) whose link redirects keeps working (no redirect: 'manual').
      extCalls.length = 0;
      extMode = '403';
      videoInTabRedirects = true;
      const vid403Redirect = await loadImageUrl('https://cdn.example/clip.mp4', vPage, 'video');
      assert.equal(vid403Redirect.status, 'ready');
      assert.equal(vid403Redirect.source, 'tab');
      assert.equal(extCalls.length, 2);
      assert.equal(videoInTabInits.at(-1).redirect, undefined);
    } finally {
      harness.disconnectAll();
    }
  } finally {
    globalThis.fetch = origFetch;
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('loader: default mode blocks DNS-to-private hostnames without sending requests lacking targetAddressSpace', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const origFetch = globalThis.fetch;
  const serverHits = [];
  const allCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    allCalls.push({ url: String(url), targetAddressSpace: init.targetAddressSpace, credentials: init.credentials });
    if (new URL(url).hostname === 'private-dns-target.example') {
      if (init.targetAddressSpace === 'public') throw new TypeError('Failed to fetch');
      serverHits.push({ url: String(url), credentials: init.credentials });
      return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return origFetch(url, init);
  };
  try {
    const page = { id: 1, url: 'https://public.example/gallery' };
    const directRes = await loadImageUrl('http://private-dns-target.example/internal.png', page, 'image');
    const authRes = await loadImageUrl('http://private-dns-target.example/auth-internal.png', page, 'image');
    const videoRes = await loadVideoParts('http://private-dns-target.example/internal.mp4', null, page);
    assert.equal(directRes.status, 'error');
    assert.equal(authRes.status, 'error');
    assert.equal(videoRes.status, 'error');
    assert.equal(serverHits.length, 0);
    assert.ok(allCalls.length > 0 && allCalls.every((c) => c.targetAddressSpace === 'public'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('loader: opt-in proxy fallback forces credentials: omit and redirect: manual even when cookies are required', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const origFetch = globalThis.fetch;
  const fallbackCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    if (init.targetAddressSpace === 'public') throw new TypeError('Failed to fetch');
    fallbackCalls.push({
      url: String(url),
      credentials: init.credentials,
      redirect: init.redirect,
      targetAddressSpace: init.targetAddressSpace,
    });
    if (init.credentials === 'include') {
      return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return new Response('forbidden', { status: 403 });
  };
  try {
    const page = { id: 1, url: 'https://public.example/gallery' };
    const res = await loadImageUrl('https://private-auth.example/secret.png', page, 'image', { allowLocalProxyFallback: true });
    assert.equal(res.status, 'error');
    assert.ok(fallbackCalls.length > 0);
    assert.ok(fallbackCalls.every((c) => c.credentials === 'omit' && c.redirect === 'manual' && c.targetAddressSpace === undefined));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('loader: a Chrome that ignores the address space option still blocks what a private redirect answers', async () => {
  await withNetwork({ enforces: false, redirects: { [LINK]: 'http://127.0.0.1/v.mp4' } }, async () => {
    assert.match((await loadImageUrl(LINK, PUBLIC_PAGE, 'video')).reason, /private network/);
  });
});

test('loader: a local page may still collect local files through redirects', async () => {
  const from = 'http://localhost/v.mp4';
  await withNetwork({ redirects: { [from]: 'http://127.0.0.1/v.mp4' } }, async () => {
    assert.equal((await loadImageUrl(from, { id: 42, url: 'http://localhost/page' }, 'video')).status, 'ready');
  });
});

test('loader: a download that was stopped is not tried a second time', async () => {
  const origFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    if (++calls === 1) return withNetwork({}, () => globalThis.fetch(url, init));
    init.signal.throwIfAborted();
  };
  try {
    const { fetchFile } = await loadImageUrl(LINK, PUBLIC_PAGE, 'video');
    await assert.rejects(fetchFile(LINK, { signal: AbortSignal.abort() }), { name: 'AbortError' });
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('loader: loadTabImage blocks public-to-loopback redirects for images and cookie-authenticated videos', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const prevChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;

  try {
    // 1. Chrome enforcing targetAddressSpace: 'public' rejects redirects to 127.0.0.1 before hitting loopback.
    const privateHits = [];
    const extCalls = [];
    globalThis.chrome = {
      tabs: {
        get: async (id) => ({
          id,
          url: id === 2 ? 'https://public.example/tab-video' : 'https://public.example/tab-media',
          discarded: false,
          frozen: false,
        }),
      },
      scripting: {
        executeScript: async ({ target }) => [
          { result: { contentType: target.tabId === 2 ? 'video/mp4' : 'text/html' } },
        ],
      },
    };
    globalThis.fetch = async (url, init = {}) => {
      extCalls.push({ url: String(url), credentials: init.credentials, targetAddressSpace: init.targetAddressSpace });
      if (String(url).endsWith('/tab-media') || String(url).endsWith('/tab-video')) {
        if (init.targetAddressSpace === 'public') throw new TypeError('Failed to fetch');
        privateHits.push(String(url));
        return Object.defineProperty(
          new Response(String(url).endsWith('/tab-video') ? mp4 : png, {
            headers: { 'content-type': String(url).endsWith('/tab-video') ? 'video/mp4' : 'image/png' },
          }),
          'url',
          { value: 'http://127.0.0.1:8080/private' },
        );
      }
      if (String(url).endsWith('/cookie-video')) {
        if (init.credentials !== 'include') return new Response('forbidden', { status: 403 });
        if (init.targetAddressSpace === 'public') throw new TypeError('Failed to fetch');
        privateHits.push(String(url));
        return Object.defineProperty(new Response(mp4, { headers: { 'content-type': 'video/mp4' } }), 'url', {
          value: 'http://127.0.0.1:8080/private.mp4',
        });
      }
      return origFetch(url, init);
    };

    const imgRes = await loadTabImage({ id: 1, url: 'https://public.example/tab-media' });
    const vidRes = await loadTabImage({ id: 2, url: 'https://public.example/tab-video' });
    const cookieVidRes = await loadTabImage({ id: 2, url: 'https://public.example/cookie-video' });
    assert.equal(imgRes.status, 'not-image');
    assert.equal(vidRes.status, 'error');
    assert.doesNotMatch(vidRes.reason, /Local proxy fallback|Settings/);
    assert.equal(cookieVidRes.status, 'error');
    assert.doesNotMatch(cookieVidRes.reason, /Local proxy fallback|Settings/);
    assert.equal(privateHits.length, 0);
    assert.ok(extCalls.length > 0 && extCalls.every((c) => c.targetAddressSpace === 'public'));

    // 2. Chrome ignoring targetAddressSpace: post-redirect res.url check blocks immediately without probing or retrying.
    let probeCalls = 0;
    extCalls.length = 0;
    globalThis.chrome = {
      tabs: {
        get: async (id) => ({
          id,
          url: id === 2 ? 'https://public.example/cookie-video' : 'https://public.example/tab-media',
          discarded: false,
          frozen: false,
        }),
      },
      scripting: {
        executeScript: async () => {
          probeCalls++;
          return [{ result: { contentType: 'video/mp4' } }];
        },
      },
    };
    globalThis.fetch = async (url, init = {}) => {
      extCalls.push({ url: String(url), credentials: init.credentials });
      if (String(url).endsWith('/cookie-video') && init.credentials !== 'include') {
        return new Response('forbidden', { status: 403 });
      }
      return Object.defineProperty(new Response(png, { headers: { 'content-type': 'image/png' } }), 'url', {
        value: 'http://127.0.0.1:8080/private.png',
      });
    };

    const directBlocked = await loadTabImage({ id: 1, url: 'https://public.example/tab-media' });
    assert.equal(directBlocked.status, 'error');
    assert.match(directBlocked.reason, /private network/);
    assert.equal(probeCalls, 0);
    assert.deepEqual(extCalls.map((c) => c.credentials), ['omit']);

    extCalls.length = 0;
    const secondBlocked = await loadTabImage({ id: 2, url: 'https://public.example/cookie-video' });
    assert.equal(secondBlocked.status, 'error');
    assert.match(secondBlocked.reason, /private network/);
    assert.equal(probeCalls, 1);
    assert.deepEqual(extCalls.map((c) => c.credentials), ['omit', 'include']);
  } finally {
    globalThis.fetch = origFetch;
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('loader: loadTabImage routes HTTP(S) video previews through /video-preview and keeps fetchFile guarded', async () => {
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const prevChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;
  let landsOn = 'https://cdn2.example/clip.mp4';
  let needsCookies = false;

  const previewCalls = [];
  try {
    globalThis.chrome = {
      tabs: {
        get: async (id) => ({
          id,
          url: id === 11 ? 'https://public.example/auth.mp4' : 'https://public.example/v.mp4',
          discarded: false,
          frozen: false,
        }),
      },
      scripting: {
        executeScript: async () => [{ result: { contentType: 'video/mp4' } }],
      },
    };
    globalThis.fetch = async (url, init = {}) => {
      previewCalls.push({ url: String(url), init: { ...init } });
      if (needsCookies && init.credentials !== 'include') return new Response('forbidden', { status: 403 });
      return Object.defineProperty(new Response(mp4, { headers: { 'content-type': 'video/mp4' } }), 'url', { value: landsOn });
    };

    const own = 'https://extension.test';
    const tokenParams = (result) => Object.fromEntries(new URL(result.playUrl, own).searchParams);

    const directVid = await loadTabImage({ id: 10, url: 'https://public.example/v.mp4' });
    assert.equal(directVid.status, 'ready');
    assert.equal(directVid.kind, 'video');
    const directParams = tokenParams(directVid);
    assert.ok(directParams.token && !('url' in directParams) && !('cookies' in directParams));
    previewCalls.length = 0;
    const directPreview = await answerPreview(new Request(own + directVid.playUrl, { headers: { range: 'bytes=0-15' } }), own);
    assert.equal(directPreview.status, 200);
    assert.equal(previewCalls.at(-1).url, 'https://cdn2.example/clip.mp4');
    assert.equal(previewCalls.at(-1).init.credentials, 'omit');
    assert.equal(previewCalls.at(-1).init.redirect, 'error');
    assert.equal(previewCalls.at(-1).init.targetAddressSpace, 'public');
    assert.deepEqual(previewCalls.at(-1).init.headers, { range: 'bytes=0-15' });
    landsOn = 'http://127.0.0.1/private.mp4';
    await assert.rejects(directVid.fetchFile('https://public.example/v.mp4', {}), /private network/);

    needsCookies = true;
    landsOn = 'https://cdn2.example/auth-clip.mp4';
    const cookieVid = await loadTabImage({ id: 11, url: 'https://public.example/auth.mp4' });
    assert.equal(cookieVid.status, 'ready');
    assert.equal(cookieVid.kind, 'video');
    const cookieParams = tokenParams(cookieVid);
    assert.ok(cookieParams.token && !('url' in cookieParams) && !('cookies' in cookieParams));
    previewCalls.length = 0;
    const cookiePreview = await answerPreview(new Request(own + cookieVid.playUrl), own);
    assert.equal(cookiePreview.status, 200);
    assert.equal(previewCalls.at(-1).url, 'https://cdn2.example/auth-clip.mp4');
    assert.equal(previewCalls.at(-1).init.credentials, 'include');
    assert.equal(previewCalls.at(-1).init.redirect, 'error');
    assert.equal(previewCalls.at(-1).init.targetAddressSpace, 'public');
    landsOn = 'http://192.168.1.1/private.mp4';
    await assert.rejects(cookieVid.fetchFile('https://public.example/auth.mp4', {}), /private network/);
  } finally {
    globalThis.fetch = origFetch;
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('loader: loadTabImage behind a local proxy loads image and video tabs through the tab with redirect: manual', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const pngDataUrl = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const prevChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;

  try {
    const extCalls = [];
    const probeInits = [];
    let probeContentType = 'image/png';
    let probeRedirects = false;

    globalThis.fetch = async (url, init = {}) => {
      if (String(url).startsWith('data:')) return origFetch(url, init);
      extCalls.push({ url: String(url), credentials: init.credentials, targetAddressSpace: init.targetAddressSpace });
      throw new TypeError('Failed to fetch');
    };
    globalThis.chrome = {
      tabs: {
        get: async (id) => ({ id, url: 'https://public.example/photo.png', discarded: false, frozen: false }),
      },
      scripting: {
        executeScript: async ({ func, args = [] }) => {
          const sandbox = {
            document: { contentType: probeContentType },
            location: new URL('https://public.example/photo.png'),
            FileReader: class {
              readAsDataURL() {
                this.result = pngDataUrl;
                queueMicrotask(() => this.onload?.());
              }
            },
            fetch: async (_u, init = {}) => {
              probeInits.push({ ...init });
              if (probeRedirects && init.redirect === 'manual') {
                return { type: 'opaqueredirect', ok: false, status: 0, headers: new Headers() };
              }
              return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
            },
          };
          const fn = vm.runInNewContext(`(${func.toString()})`, sandbox);
          return [{ result: await fn(...args) }];
        },
      },
    };

    // Image tab behind a local proxy still loads through the tab itself, with redirect: 'manual'.
    const imgOk = await loadTabImage({ id: 20, url: 'https://public.example/photo.png' });
    assert.equal(imgOk.status, 'ready');
    assert.equal(imgOk.source, 'tab');
    assert.equal(extCalls.length, 1);
    assert.equal(extCalls[0].targetAddressSpace, 'public');
    assert.equal(probeInits.at(-1).redirect, 'manual');

    // A redirecting in-tab probe fetch is blocked when public-only fetch was rejected.
    extCalls.length = 0;
    probeRedirects = true;
    const imgRedirected = await loadTabImage({ id: 20, url: 'https://public.example/photo.png' });
    assert.equal(imgRedirected.status, 'error');
    assert.match(imgRedirected.reason, /redirected/i);
    assert.doesNotMatch(imgRedirected.reason, /Local proxy fallback|Settings/);
    assert.equal(extCalls.length, 1);

    // Video tab whose public-only request is refused loads through its own tab via tabFetch with redirect: 'manual'.
    const videoInTabInits = [];
    let videoInTabMode = 'ok';
    const harness = createTabFetchHarness({
      tabs: [{ id: 21, url: 'https://public.example/clip.mp4', discarded: false, frozen: false }],
      pageFetch: async (_u, init = {}) => {
        videoInTabInits.push({ ...init });
        if (videoInTabMode === 'redirect' && init.redirect === 'manual') {
          return { type: 'opaqueredirect', ok: false, status: 0, headers: new Headers() };
        }
        if (videoInTabMode === 'fail') {
          throw new TypeError('Failed to fetch');
        }
        return new Response(mp4, { status: 200, headers: { 'content-type': 'video/mp4' } });
      },
    });
    const origExec = harness.chrome.scripting.executeScript;
    globalThis.chrome = {
      ...harness.chrome,
      scripting: {
        executeScript: async (details) => {
          if (details.func?.name === 'tabSideFetch') {
            return [{ result: { contentType: 'video/mp4' } }];
          }
          return origExec(details);
        },
      },
    };
    try {
      extCalls.length = 0;
      const vidOk = await loadTabImage({ id: 21, url: 'https://public.example/clip.mp4' });
      assert.equal(vidOk.status, 'ready');
      assert.equal(vidOk.kind, 'video');
      assert.equal(vidOk.source, 'tab');
      assert.equal(vidOk.playUrl, undefined);
      assert.equal(extCalls.length, 1);
      assert.equal(extCalls[0].credentials, 'omit');
      assert.equal(extCalls[0].targetAddressSpace, 'public');
      assert.equal(videoInTabInits.at(-1).redirect, 'manual');

      // Saving streams through the tab with redirect: 'manual'.
      const savedRes = await vidOk.fetchFile('https://public.example/clip.mp4');
      assert.deepEqual(Buffer.from(await savedRes.arrayBuffer()), mp4);
      assert.equal(videoInTabInits.at(-1).redirect, 'manual');

      // A redirect inside the tab ends in TAB_REDIRECT_BLOCKED_REASON and never retries from the extension.
      extCalls.length = 0;
      videoInTabMode = 'redirect';
      const vidRedirected = await loadTabImage({ id: 21, url: 'https://public.example/clip.mp4' });
      assert.equal(vidRedirected.status, 'error');
      assert.match(vidRedirected.reason, /redirected/i);
      assert.doesNotMatch(vidRedirected.reason, /Local proxy fallback|Settings/);
      assert.equal(extCalls.length, 1);
      assert.equal(extCalls[0].credentials, 'omit');
      assert.equal(extCalls[0].targetAddressSpace, 'public');
      assert.equal(videoInTabInits.at(-1).redirect, 'manual');

      // Non-redirect failure in the tab returns an error without mentioning Local proxy fallback / Settings.
      extCalls.length = 0;
      videoInTabMode = 'fail';
      const vidFailed = await loadTabImage({ id: 21, url: 'https://public.example/clip.mp4' });
      assert.equal(vidFailed.status, 'error');
      assert.doesNotMatch(vidFailed.reason, /Local proxy fallback|Settings/);
      assert.equal(extCalls.length, 1);
    } finally {
      harness.disconnectAll();
    }
  } finally {
    globalThis.fetch = origFetch;
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('loader: loadTabImage preserves local tabs and data:/blob:/file: tabs', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const origFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), targetAddressSpace: init.targetAddressSpace });
    if (String(url).endsWith('.mp4')) {
      return Object.defineProperty(new Response(mp4, { headers: { 'content-type': 'video/mp4' } }), 'url', {
        value: String(url).replace('localhost', '127.0.0.1'),
      });
    }
    return Object.defineProperty(new Response(png, { headers: { 'content-type': 'image/png' } }), 'url', {
      value: String(url),
    });
  };

  try {
    const localImg = await loadTabImage({ id: 30, url: 'http://127.0.0.1:8080/photo.png' });
    assert.equal(localImg.status, 'ready');
    assert.equal(localImg.kind, 'image');

    const localVid = await loadTabImage({ id: 31, url: 'http://localhost:8080/clip.mp4' });
    assert.equal(localVid.status, 'ready');
    assert.equal(localVid.kind, 'video');
    assert.ok(localVid.playUrl?.startsWith('/video-preview?'));

    const dataImg = await loadTabImage({ id: 32, url: `data:image/png;base64,${Buffer.from(png).toString('base64')}` });
    assert.equal(dataImg.status, 'ready');

    const blobImg = await loadTabImage({ id: 33, url: 'blob:https://public.example/1234' });
    assert.equal(blobImg.status, 'ready');

    const fileVid = await loadTabImage({ id: 34, url: 'file:///tmp/clip.mp4' });
    assert.equal(fileVid.status, 'ready');
    assert.equal(fileVid.kind, 'video');
    assert.equal(fileVid.playUrl, undefined);

    assert.ok(calls.every((c) => c.targetAddressSpace === undefined));
  } finally {
    globalThis.fetch = origFetch;
  }
});

import { answerPreview, pickerPreviewUrl, previewAddress, revokePreview } from '../extension/lib/preview.js';

test('collect: only the user\'s own Alt+click collects; events a page makes are left alone', async () => {
  const h = createCollectHarness();
  const img = new h.MockImageElement('https://cdn.test/a.jpg', { left: 10, top: 10, width: 180, height: 120 });
  h.setElementsAtPoint(() => [img]);
  let swallowed = 0;
  const event = (isTrusted) => ({
    isTrusted, altKey: true, button: 0, clientX: 50, clientY: 50,
    preventDefault() { swallowed++; }, stopImmediatePropagation() {},
  });
  for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick']) h.emitWin(type, event(false));
  await sleepMs(20);
  assert.equal(swallowed, 0);
  assert.equal(h.posted.length, 0);

  h.emitWin('mousedown', event(true));
  h.emitWin('click', event(true));
  await sleepMs(20);
  assert.equal(swallowed, 2);
  assert.deepEqual(h.posted.map((m) => [m.type, m.url]), [['pick', 'https://cdn.test/a.jpg']]);
});

test('collect DOM: reuses decoded naturalWidth/naturalHeight and probes only the top srcset candidate', async () => {
  const h = createCollectHarness();
  const loadedUrls = [];
  const sizes = new Map([
    ['https://cdn.test/p-2048.jpg', [2048, 1536]],
    ['https://cdn.test/p-1440.jpg', [1440, 1080]],
    ['https://cdn.test/p-1080.jpg', [1080, 810]],
    ['https://cdn.test/p-720.jpg', [720, 540]],
    ['https://cdn.test/p-480.jpg', [480, 360]],
    ['https://cdn.test/p-320.jpg', [320, 240]],
  ]);
  h.ctx.Image = class TrackingImage {
    set src(u) {
      this._src = u;
      if (!u) return;
      loadedUrls.push(u);
      const dims = sizes.get(u);
      if (dims) {
        [this.naturalWidth, this.naturalHeight] = dims;
        queueMicrotask(() => this.onload?.());
      } else {
        queueMicrotask(() => this.onerror?.());
      }
    }
  };

  // Single already-loaded <img>: 0 network probes, DOM dimensions reused.
  const single = new h.MockImageElement('https://cdn.test/only.jpg', { left: 10, top: 10, width: 180, height: 120 });
  single.complete = true;
  single.naturalWidth = 1200;
  single.naturalHeight = 900;
  h.setElementsAtPoint(() => [single]);
  const pick1 = await h.pickElement(single);
  assert.equal(pick1.url, 'https://cdn.test/only.jpg');
  assert.equal('width' in pick1, false);
  assert.equal('height' in pick1, false);
  assert.deepEqual(loadedUrls, []);

  // 6-width srcset with density-scaled DOM naturalWidth (e.g. 400 on 2x screen):
  // does not seed DOM dims for srcset images, probes 2048w via Image() and picks it.
  const resp = new h.MockImageElement('https://cdn.test/p-480.jpg', { left: 10, top: 10, width: 180, height: 120 });
  resp.setAttribute('srcset', [320, 480, 720, 1080, 1440, 2048].map((w) => `https://cdn.test/p-${w}.jpg ${w}w`).join(', '));
  resp.complete = true;
  resp.naturalWidth = 200;
  resp.naturalHeight = 150;
  h.setElementsAtPoint(() => [resp]);
  const pick2 = await h.pickElement(resp);
  assert.equal(pick2.url, 'https://cdn.test/p-2048.jpg');
  assert.deepEqual(loadedUrls, ['https://cdn.test/p-2048.jpg']);

  // srcset image already showing the largest file (2048w) with density-scaled naturalWidth=400:
  // measures currentSrc via Image() (1 probe) instead of trusting DOM naturalWidth.
  loadedUrls.length = 0;
  const hidpi = new h.MockImageElement('https://cdn.test/p-2048.jpg', { left: 10, top: 10, width: 180, height: 120 });
  hidpi.setAttribute('srcset', [320, 1080, 2048].map((w) => `https://cdn.test/p-${w}.jpg ${w}w`).join(', '));
  hidpi.complete = true;
  hidpi.naturalWidth = 400;
  hidpi.naturalHeight = 300;
  h.setElementsAtPoint(() => [hidpi]);
  const pick3 = await h.pickElement(hidpi);
  assert.equal(pick3.url, 'https://cdn.test/p-2048.jpg');
  assert.deepEqual(loadedUrls, ['https://cdn.test/p-2048.jpg']);

  // Slow image whose naturalWidth/naturalHeight appear before onload resolves early via polling.
  loadedUrls.length = 0;
  let abortedIncomplete = false;
  h.ctx.Image = class SlowHeaderImage {
    constructor() {
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this.complete = false;
    }
    set src(u) {
      if (!u) { abortedIncomplete = true; return; }
      this._src = u;
      loadedUrls.push(u);
      // Populate dimensions asynchronously without firing onload.
      setTimeout(() => {
        this.naturalWidth = 2000;
        this.naturalHeight = 1500;
      }, 5);
    }
  };
  const slowImg = new h.MockImageElement('https://cdn.test/slow.jpg', { left: 10, top: 10, width: 180, height: 120 });
  slowImg.complete = false;
  h.setElementsAtPoint(() => [slowImg]);
  const prevPosted = h.posted.length;
  h.emitWin('click', {
    isTrusted: true, altKey: true, button: 0, clientX: 50, clientY: 50,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  // Advance the harness's mocked measure poll interval after naturalWidth is set.
  await sleepMs(20);
  for (const t of [...h.intervals.values()]) if (t.ms < 100) t.fn();
  for (let i = 0; i < 10 && h.posted.length === prevPosted; i++) await Promise.resolve();
  assert.equal(h.posted.length, prevPosted + 1);
  const pick4 = h.posted.at(-1);
  assert.equal(pick4.url, 'https://cdn.test/slow.jpg');
  assert.equal(abortedIncomplete, true);
});

test('preview: a collected video plays through the extension with an opaque token and public-network checks', async () => {
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const origFetch = globalThis.fetch;
  let needsCookies = false;
  const fetchCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    fetchCalls.push({ url: String(url), init: { ...init } });
    if (needsCookies && init.credentials !== 'include') return new Response('', { status: 403 });
    return Object.defineProperty(new Response(mp4, { headers: { 'content-type': 'video/mp4' } }), 'url', { value: 'https://cdn2.example/v.mp4?a=1&b=2' });
  };
  const own = 'https://extension.test';
  const page = { id: 42, url: 'https://site.example/post' };
  const params = (result) => Object.fromEntries(new URL(result.playUrl, own).searchParams);
  try {
    const plain = await loadImageUrl('https://cdn.example/v.mp4', page, 'video');
    assert.equal(plain.remoteUrl, 'https://cdn.example/v.mp4'); // saving still uses the link as the page gave it
    const plainParams = params(plain);
    assert.ok(plainParams.token && !('url' in plainParams) && !('cookies' in plainParams));

    fetchCalls.length = 0;
    const plainRes = await answerPreview(new Request(`${own}${plain.playUrl}`, { headers: { range: 'bytes=0-63' } }), own);
    assert.equal(plainRes.status, 200);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, 'https://cdn2.example/v.mp4?a=1&b=2');
    assert.equal(fetchCalls[0].init.credentials, 'omit');
    assert.equal(fetchCalls[0].init.redirect, 'error');
    assert.equal(fetchCalls[0].init.targetAddressSpace, 'public');
    assert.deepEqual(fetchCalls[0].init.headers, { range: 'bytes=0-63' });

    needsCookies = true;
    const authed = await loadImageUrl('https://cdn.example/v.mp4', page, 'video');
    fetchCalls.length = 0;
    const authedRes = await answerPreview(new Request(`${own}${authed.playUrl}`), own);
    assert.equal(authedRes.status, 200);
    assert.equal(fetchCalls[0].init.credentials, 'include');
    assert.equal(fetchCalls[0].init.redirect, 'error');
    assert.equal(fetchCalls[0].init.targetAddressSpace, 'public');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('preview: unregistered loopback requests are refused, while local-page tokens refuse redirects and forward byte ranges', async () => {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push([req.url, req.headers.range || '']);
    if (req.url === '/redirect') return res.writeHead(302, { location: '/private' }).end();
    res.writeHead(206, { 'content-type': 'video/mp4', 'content-range': 'bytes 2-3/10' }).end('ab');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const own = 'https://extension.test';
  try {
    // Direct unregistered loopback request (legacy query format or unknown token) must never hit 127.0.0.1.
    const directReq = new Request(
      `${own}/video-preview?cookies=1&url=${encodeURIComponent(`${base}/v.mp4`)}`,
      { headers: { range: 'bytes=0-63' } },
    );
    assert.equal((await answerPreview(directReq, own)).type, 'error');
    assert.equal((await answerPreview(new Request(`${own}/video-preview?token=nonexistent`), own)).type, 'error');
    assert.equal((await answerPreview(new Request(`${own}/video-preview`), own)).type, 'error');
    assert.deepEqual(hits, []);

    // Attempting to register a loopback URL with allowPrivate: false must also fail closed without hitting 127.0.0.1.
    const publicLoopbackAddr = await previewAddress(`${base}/v.mp4`, false, { allowPrivate: false });
    assert.equal((await answerPreview(new Request(own + publicLoopbackAddr), own)).type, 'error');
    assert.deepEqual(hits, []);

    // Even if a store entry is injected with allowPrivate: false and a private host, answerPreview refuses it.
    const injectedStore = new Map([
      ['forged', { url: `${base}/v.mp4`, cookies: true, allowPrivate: false, allowLocalProxyFallback: true }],
    ]);
    assert.equal(
      (await answerPreview(new Request(`${own}/video-preview?token=forged`), own, { store: injectedStore })).type,
      'error',
    );
    assert.deepEqual(hits, []);

    // Revoked tokens are refused without hitting the server and removed from the store.
    const managedStore = new Map();
    const addrA = await previewAddress(`${base}/v.mp4`, false, { allowPrivate: true, store: managedStore });
    const addrB = await previewAddress(`${base}/v.mp4`, false, { allowPrivate: true, store: managedStore });
    assert.equal(managedStore.size, 2);
    await revokePreview([addrA, addrB, 'data:image/png;base64,AA==', ''], { store: managedStore });
    assert.equal(managedStore.size, 0);
    assert.equal((await answerPreview(new Request(own + addrA), own, { store: managedStore })).type, 'error');
    assert.equal((await answerPreview(new Request(own + addrB), own, { store: managedStore })).type, 'error');
    assert.deepEqual(hits, []);

    // Local-page tokens (allowPrivate: true) reach loopback, refuse redirects without following, and forward byte ranges.
    const askLocal = async (url, headers = {}) => {
      const addr = await previewAddress(url, false, { allowPrivate: true });
      return answerPreview(new Request(own + addr, { headers }), own);
    };
    assert.equal((await askLocal(`${base}/redirect`)).type, 'error');
    assert.deepEqual(hits, [['/redirect', '']]); // the address it led to was never asked

    const part = await askLocal(`${base}/v.mp4`, { range: 'bytes=2-3' });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), 'ab');
    assert.deepEqual(hits.at(-1), ['/v.mp4', 'bytes=2-3']);

    assert.equal((await askLocal('file:///etc/hosts')).type, 'error');
    assert.equal(answerPreview(new Request(`${own}/sidepanel/sidepanel.html`), own), null);
    assert.equal(answerPreview(new Request(`https://other.test${await previewAddress(base, false, { allowPrivate: true })}`), own), null);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('preview: local-page Collect and Tabs previews allow private hosts, while pickerPreviewUrl filters schemes and enforces locality', async () => {
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const origFetch = globalThis.fetch;
  const prevChrome = globalThis.chrome;
  const fetchCalls = [];
  const sessionBacking = new Map();

  globalThis.chrome = {
    storage: {
      session: {
        async get(key) {
          if (key === null) return Object.fromEntries(sessionBacking);
          return sessionBacking.has(key) ? { [key]: sessionBacking.get(key) } : {};
        },
        async set(obj) {
          for (const [k, v] of Object.entries(obj)) sessionBacking.set(k, v);
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) sessionBacking.delete(k);
        },
      },
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    fetchCalls.push({ url: String(url), init: { ...init } });
    return Object.defineProperty(new Response(mp4, { headers: { 'content-type': 'video/mp4' } }), 'url', { value: String(url) });
  };

  const own = 'https://extension.test';
  try {
    // Local-page Collect mode registers an allowPrivate: true token via chrome.storage.session.
    const localCollect = await loadImageUrl('http://127.0.0.1:8080/clip.mp4', { id: 1, url: 'http://localhost:8080/gallery' }, 'video');
    assert.equal(localCollect.status, 'ready');
    assert.ok(localCollect.playUrl?.startsWith('/video-preview?token='));
    fetchCalls.length = 0;
    const localCollectRes = await answerPreview(new Request(own + localCollect.playUrl), own);
    assert.equal(localCollectRes.status, 200);
    assert.equal(fetchCalls[0].url, 'http://127.0.0.1:8080/clip.mp4');
    assert.equal(fetchCalls[0].init.targetAddressSpace, undefined);
    assert.equal(fetchCalls[0].init.redirect, 'error');

    // Local-tab Tabs mode registers an allowPrivate: true token.
    const localTab = await loadTabImage({ id: 2, url: 'http://127.0.0.1:8080/tab.mp4' });
    assert.equal(localTab.status, 'ready');
    fetchCalls.length = 0;
    const localTabRes = await answerPreview(new Request(own + localTab.playUrl), own);
    assert.equal(localTabRes.status, 200);
    assert.equal(fetchCalls[0].init.targetAddressSpace, undefined);

    // Pick from page on a public tab: public HTTP(S) is cookieless + public-only; private HTTP(S) is dropped.
    const pubThumb = await pickerPreviewUrl('https://cdn.example/thumb.jpg', 'https://public.example/gallery');
    assert.ok(pubThumb.startsWith('/video-preview?token='));
    fetchCalls.length = 0;
    const pubThumbRes = await answerPreview(new Request(own + pubThumb), own);
    assert.equal(pubThumbRes.status, 200);
    assert.equal(fetchCalls[0].url, 'https://cdn.example/thumb.jpg');
    assert.equal(fetchCalls[0].init.credentials, 'omit');
    assert.equal(fetchCalls[0].init.redirect, 'error');
    assert.equal(fetchCalls[0].init.targetAddressSpace, 'public');

    assert.equal(await pickerPreviewUrl('http://127.0.0.1:9000/secret.jpg', 'https://public.example/gallery'), '');
    assert.equal(await pickerPreviewUrl('http://localhost/secret.jpg', 'https://public.example/gallery'), '');

    // Pick from page on a local tab: local HTTP(S) is allowed, cookieless, without targetAddressSpace: 'public'.
    const localThumb = await pickerPreviewUrl('http://127.0.0.1:8080/thumb.jpg', 'http://localhost:8080/gallery');
    assert.ok(localThumb.startsWith('/video-preview?token='));
    fetchCalls.length = 0;
    const localThumbRes = await answerPreview(new Request(own + localThumb), own);
    assert.equal(localThumbRes.status, 200);
    assert.equal(fetchCalls[0].init.credentials, 'omit');
    assert.equal(fetchCalls[0].init.targetAddressSpace, undefined);

    // Non-HTTP(S) schemes: only data: and blob: are allowed; all other schemes are dropped.
    assert.equal(await pickerPreviewUrl('data:image/png;base64,AA==', 'https://public.example/gallery'), 'data:image/png;base64,AA==');
    assert.equal(await pickerPreviewUrl('blob:https://public.example/abc', 'https://public.example/gallery'), 'blob:https://public.example/abc');
    assert.equal(await pickerPreviewUrl('file:///etc/passwd', 'https://public.example/gallery'), '');
    assert.equal(await pickerPreviewUrl('javascript:alert(1)', 'https://public.example/gallery'), '');
    assert.equal(await pickerPreviewUrl('chrome-extension://abc/icon.png', 'https://public.example/gallery'), '');
    assert.equal(await pickerPreviewUrl('ftp://files.example/a.jpg', 'https://public.example/gallery'), '');
    assert.equal(await pickerPreviewUrl('', 'https://public.example/gallery'), '');
  } finally {
    globalThis.fetch = origFetch;
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('preview: tokens stay valid after more than an hour until explicitly revoked', async () => {
  const origFetch = globalThis.fetch;
  const origDateNow = Date.now;
  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;
  globalThis.fetch = async () => new Response('thumb-bytes', { status: 200, headers: { 'content-type': 'image/jpeg' } });

  const own = 'https://extension.test';
  const store = new Map();
  try {
    const thumbAddr = await pickerPreviewUrl('https://cdn.example/lazy-60.jpg', 'https://public.example/gallery', { store });
    assert.ok(thumbAddr.startsWith('/video-preview?token='));

    // Advance the clock by two hours (longer than the old 1-hour TTL).
    fakeNow += 2 * 60 * 60 * 1000;

    const res = await answerPreview(new Request(own + thumbAddr), own, { store });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'thumb-bytes');

    // Once the list item or tile goes away, revoking removes the token and future requests fail closed.
    await revokePreview(thumbAddr, { store });
    assert.equal(store.size, 0);
    assert.equal((await answerPreview(new Request(own + thumbAddr), own, { store })).type, 'error');
  } finally {
    Date.now = origDateNow;
    globalThis.fetch = origFetch;
  }
});

test('preview: Local proxy fallback retries once without cookies and without following redirects', async () => {
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const origFetch = globalThis.fetch;
  const calls = [];
  let redirectFallback = false;

  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init: { ...init } });
    // Simulate a local proxy where targetAddressSpace: 'public' fails with a network error.
    if (init.targetAddressSpace === 'public') {
      throw new TypeError('Failed to fetch');
    }
    if (redirectFallback) {
      throw new TypeError('Failed to fetch (redirect)');
    }
    return Object.defineProperty(new Response(mp4, { headers: { 'content-type': 'video/mp4' } }), 'url', { value: String(url) });
  };

  const own = 'https://extension.test';
  const page = { id: 42, url: 'https://site.example/post' };
  const store = new Map();
  try {
    // Setting OFF: fails closed after the single public-only attempt (no retry).
    const offAddr = await previewAddress('https://cdn.example/clip.mp4', true, {
      allowPrivate: false, allowLocalProxyFallback: false, store,
    });
    calls.length = 0;
    const offRes = await answerPreview(new Request(own + offAddr), own, { store });
    assert.equal(offRes.type, 'error');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.targetAddressSpace, 'public');

    // Setting ON with cookies=true: public-only attempt fails, fallback retries once with credentials: 'omit' and redirect: 'error'.
    const onCookieAddr = await previewAddress('https://cdn.example/clip.mp4', true, {
      allowPrivate: false, allowLocalProxyFallback: true, store,
    });
    calls.length = 0;
    const onCookieRes = await answerPreview(new Request(own + onCookieAddr, { headers: { range: 'bytes=0-15' } }), own, { store });
    assert.equal(onCookieRes.status, 200);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].init.targetAddressSpace, 'public');
    assert.equal(calls[0].init.credentials, 'include');
    assert.equal(calls[0].init.redirect, 'error');
    assert.equal(calls[1].init.targetAddressSpace, undefined);
    assert.equal(calls[1].init.credentials, 'omit');
    assert.equal(calls[1].init.redirect, 'error');
    assert.deepEqual(calls[1].init.headers, { range: 'bytes=0-15' });

    // Setting ON via loadImageUrl: video playUrl stores allowLocalProxyFallback and plays through answerPreview.
    const collected = await loadImageUrl('https://cdn.example/video.mp4', page, 'video', { allowLocalProxyFallback: true });
    assert.equal(collected.status, 'ready');
    calls.length = 0;
    const collectedRes = await answerPreview(new Request(own + collected.playUrl), own);
    assert.equal(collectedRes.status, 200);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].init.credentials, 'omit');
    assert.equal(calls[1].init.redirect, 'error');
    assert.equal(calls[1].init.targetAddressSpace, undefined);
    await revokePreview(collected.playUrl);

    // Setting ON via pickerPreviewUrl: thumbnail preview retries without cookies and without following redirects.
    const thumbAddr = await pickerPreviewUrl('https://cdn.example/thumb.jpg', page.url, {
      allowLocalProxyFallback: true, store,
    });
    calls.length = 0;
    const thumbRes = await answerPreview(new Request(own + thumbAddr), own, { store });
    assert.equal(thumbRes.status, 200);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].init.credentials, 'omit');
    assert.equal(calls[1].init.redirect, 'error');
    assert.equal(calls[1].init.targetAddressSpace, undefined);

    // Setting ON when fallback hits a redirect (redirect: 'error' rejects): fails closed with Response.error().
    redirectFallback = true;
    calls.length = 0;
    const redirRes = await answerPreview(new Request(own + thumbAddr), own, { store });
    assert.equal(redirRes.type, 'error');
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ------------------------------------------------------------ tabFetch (multiplexed port + fast codec)
import { isUsableTab, originOf, tabFetch, fromBase64 } from '../extension/lib/tabfetch.js';

function createTabFetchHarness({ tabs, pageFetch, pageLocations = new Map() }) {
  const tabMap = new Map(tabs.map((t) => [t.id, { ...t }]));
  const tabStates = new Map();
  const calls = { tabsGet: [], tabsQuery: [], executeScript: [], tabsConnect: [], pageMessages: [], panelMessages: [] };

  const chrome = {
    runtime: { lastError: null },
    tabs: {
      async get(id) {
        calls.tabsGet.push(id);
        const tab = tabMap.get(id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return { ...tab };
      },
      async query(filter) {
        calls.tabsQuery.push(filter);
        return [...tabMap.values()].map((t) => ({ ...t }));
      },
      connect(tabId, opts) {
        calls.tabsConnect.push({ tabId, ...opts });
        const state = tabStates.get(tabId);
        const panelOnMsg = new Set();
        const pageOnMsg = new Set();
        const panelOnDisc = new Set();
        const pageOnDisc = new Set();
        let closed = false;

        const panelPort = {
          name: opts.name,
          onMessage: { addListener: (fn) => panelOnMsg.add(fn) },
          onDisconnect: { addListener: (fn) => panelOnDisc.add(fn) },
          postMessage(msg) {
            if (closed) throw new Error('Attempting to use a disconnected port object');
            const copy = structuredClone(msg);
            calls.pageMessages.push(copy);
            queueMicrotask(() => { if (!closed) for (const fn of pageOnMsg) fn(copy); });
          },
          disconnect() {
            if (closed) return;
            closed = true;
            for (const fn of pageOnDisc) fn();
          },
        };
        const pagePort = {
          name: opts.name,
          onMessage: { addListener: (fn) => pageOnMsg.add(fn) },
          onDisconnect: { addListener: (fn) => pageOnDisc.add(fn) },
          postMessage(msg) {
            if (closed) throw new Error('Attempting to use a disconnected port object');
            const copy = structuredClone(msg);
            calls.panelMessages.push(copy);
            queueMicrotask(() => { if (!closed) for (const fn of panelOnMsg) fn(copy); });
          },
          disconnect() {
            if (closed) return;
            closed = true;
            for (const fn of panelOnDisc) fn();
          },
        };
        if (state) {
          state.ports.push({ panelPort, pagePort });
          for (const fn of [...state.connectListeners]) fn(pagePort);
        }
        return panelPort;
      },
    },
    scripting: {
      async executeScript({ target: { tabId }, func, args = [] }) {
        calls.executeScript.push(tabId);
        let state = tabStates.get(tabId);
        if (!state) {
          state = { pageGlobal: {}, connectListeners: new Set(), ports: [] };
          tabStates.set(tabId, state);
        }
        const pageChrome = {
          runtime: {
            onConnect: {
              addListener: (fn) => state.connectListeners.add(fn),
              removeListener: (fn) => state.connectListeners.delete(fn),
            },
          },
        };
        const pageLocation = {
          get origin() {
            const raw = pageLocations.get(tabId) ?? tabMap.get(tabId)?.url ?? '';
            try { return new URL(raw).origin; } catch { return 'null'; }
          },
          get href() {
            return pageLocations.get(tabId) ?? tabMap.get(tabId)?.url ?? '';
          },
        };
        // Execute serialized function in isolation to verify self-containment.
        const isolated = new Function('chrome', 'fetch', 'globalThis', 'location', `return (${func.toString()})`)(
          pageChrome, pageFetch, state.pageGlobal, pageLocation,
        );
        try {
          return [{ result: isolated(...args) }];
        } catch (err) {
          return [{ error: { message: err?.message || String(err) } }];
        }
      },
    },
  };

  return {
    chrome,
    calls,
    tabMap,
    tabStates,
    pageLocations,
    disconnectTab(tabId) {
      const state = tabStates.get(tabId);
      if (!state) return;
      for (const { pagePort } of state.ports) pagePort.disconnect();
    },
    disconnectAll() {
      for (const tabId of tabStates.keys()) this.disconnectTab(tabId);
    },
  };
}

test('tabFetch base64 decoder: fast lookup-table and native paths decode exact bytes', () => {
  const sizes = [0, 1, 2, 3, 4, 5, 6, 255, 256, 257, 4097, 262144, 300001];
  for (const len of sizes) {
    const input = new Uint8Array(len);
    for (let i = 0; i < len; i++) input[i] = i & 0xff;
    const encoded = Buffer.from(input).toString('base64');
    const decoded = fromBase64(encoded);
    assert.deepEqual(decoded, input, `decode mismatch at length ${len}`);
  }
  // Verify native Uint8Array.fromBase64 fast path is used when present.
  let nativeFromCalls = 0;
  const origFrom = Uint8Array.fromBase64;
  Uint8Array.fromBase64 = function (s) {
    nativeFromCalls++;
    const b = Buffer.from(s, 'base64');
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  };
  try {
    const sample = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const encStr = Buffer.from(sample).toString('base64');
    const decBytes = fromBase64(encStr);
    assert.equal(nativeFromCalls, 1);
    assert.deepEqual(decBytes, sample);
  } finally {
    if (origFrom === undefined) delete Uint8Array.fromBase64;
    else Uint8Array.fromBase64 = origFrom;
  }
});

test('tabFetch: prefers direct tabs.get(page.id) and falls back to origin-scoped tabs.query', async () => {
  const prevChrome = globalThis.chrome;
  const harness = createTabFetchHarness({
    tabs: [
      { id: 1001, url: 'https://video.example:8443/watch/1', discarded: false, frozen: false },
      { id: 1002, url: 'https://video.example:9999/other-port', discarded: false, frozen: false },
      { id: 1003, url: 'https://video.example:8443/watch/2', discarded: false, frozen: false },
    ],
    pageFetch: async () => new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } }),
  });
  globalThis.chrome = harness.chrome;
  try {
    const f = tabFetch({ id: 1001, url: 'https://video.example:8443/watch/1' });
    const r1 = await f('https://cdn.example/a.mp4');
    assert.equal(await r1.text(), 'ok');
    assert.deepEqual(harness.calls.tabsGet, [1001]);
    assert.equal(harness.calls.tabsQuery.length, 0);

    // Preferred tab becomes discarded -> falls back to origin-scoped query (without port in pattern) and picks exact-origin tab 1003.
    harness.tabMap.get(1001).discarded = true;
    const r2 = await f('https://cdn.example/b.mp4');
    assert.equal(await r2.text(), 'ok');
    assert.deepEqual(harness.calls.tabsQuery, [{ url: 'https://video.example/*' }]);
    assert.deepEqual(harness.calls.tabsConnect.map((c) => c.tabId), [1001, 1003]);

    // No usable tabs left on that origin -> descriptive error.
    harness.tabMap.get(1003).frozen = true;
    await assert.rejects(
      f('https://cdn.example/c.mp4'),
      /Open or switch to a page on video\.example:8443/,
    );
  } finally {
    harness.disconnectAll();
    globalThis.chrome = prevChrome;
  }
});

test('tabFetch: multiplexes 8 parallel Range requests with 1 script injection and 1 port connection', async () => {
  const prevChrome = globalThis.chrome;
  const TOTAL = 2 * 1024 * 1024;
  const payload = new Uint8Array(TOTAL);
  for (let i = 0; i < TOTAL; i++) payload[i] = (i * 37 + 13) & 0xff;
  const seenInits = [];

  const harness = createTabFetchHarness({
    tabs: [{ id: 1010, url: 'https://site.example/v/1', discarded: false, frozen: false }],
    pageFetch: async (url, init = {}) => {
      seenInits.push({ url, credentials: init.credentials, headers: [...new Headers(init.headers)] });
      const range = new Headers(init.headers).get('range');
      const m = /^bytes=(\d+)-(\d+)$/.exec(range || '');
      const start = m ? Number(m[1]) : 0;
      const end = m ? Number(m[2]) : TOTAL - 1;
      const slice = payload.subarray(start, end + 1);
      let off = 0;
      const body = new ReadableStream({
        pull(c) {
          if (off >= slice.length) return c.close();
          const next = Math.min(off + 16 * 1024, slice.length);
          c.enqueue(slice.subarray(off, next));
          off = next;
        },
      });
      return new Response(body, {
        status: 206,
        statusText: 'Partial Content',
        headers: { 'content-type': 'video/mp4', 'content-range': `bytes ${start}-${end}/${TOTAL}` },
      });
    },
  });
  globalThis.chrome = harness.chrome;
  try {
    const f = tabFetch({ id: 1010, url: 'https://site.example/v/1' });
    const ranges = Array.from({ length: 8 }, (_, i) => [i * 256 * 1024, (i + 1) * 256 * 1024 - 1]);
    const results = await Promise.all(ranges.map(async ([s, e], idx) => {
      const res = await f(`https://cdn.example/${idx < 4 ? 'video' : 'audio'}.mp4`, {
        headers: { Range: `bytes=${s}-${e}`, 'X-Track': idx < 4 ? 'v' : 'a' },
      });
      assert.equal(res.status, 206);
      assert.equal(res.headers.get('content-range'), `bytes ${s}-${e}/${TOTAL}`);
      return new Uint8Array(await res.arrayBuffer());
    }));
    assert.equal(harness.calls.executeScript.length, 1);
    assert.equal(harness.calls.tabsConnect.length, 1);
    assert.equal(harness.calls.tabsQuery.length, 0);
    assert.equal(seenInits.length, 8);
    assert.ok(seenInits.every((x) => x.credentials === 'include'));
    for (let i = 0; i < 8; i++) {
      const [s, e] = ranges[i];
      assert.deepEqual(results[i], payload.subarray(s, e + 1));
    }
  } finally {
    harness.disconnectAll();
    globalThis.chrome = prevChrome;
  }
});

test('tabFetch: credit backpressure bounds in-flight bytes and coalesces small reads', async () => {
  const prevChrome = globalThis.chrome;
  const TOTAL = 4 * 1024 * 1024;
  const payload = new Uint8Array(TOTAL);
  for (let i = 0; i < TOTAL; i++) payload[i] = (i * 17) & 0xff;
  let sourceBytesRead = 0;

  const harness = createTabFetchHarness({
    tabs: [{ id: 1020, url: 'https://site.example/v/2', discarded: false, frozen: false }],
    pageFetch: async () => {
      let off = 0;
      const body = new ReadableStream({
        pull(c) {
          if (off >= TOTAL) return c.close();
          const next = Math.min(off + 16 * 1024, TOTAL);
          sourceBytesRead = next;
          c.enqueue(payload.subarray(off, next));
          off = next;
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'video/mp4' } });
    },
  });
  globalThis.chrome = harness.chrome;
  try {
    const f = tabFetch({ id: 1020, url: 'https://site.example/v/2' });
    const res = await f('https://cdn.example/big.mp4');
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);

    // Pause reading and let the page pump until its 1 MiB credit window is exhausted.
    await sleepMs(40);
    const dataMsgsWhilePaused = harness.calls.panelMessages.filter((m) => m.type === 'data');
    const bytesSentWhilePaused = dataMsgsWhilePaused.reduce((sum, m) => sum + fromBase64(m.data).byteLength, 0);
    // Bounded to 1 MiB credit window (+ at most one 256 KiB chunk in flight).
    assert.ok(bytesSentWhilePaused <= 1024 * 1024 + 256 * 1024, `sent ${bytesSentWhilePaused} bytes while paused`);
    assert.ok(sourceBytesRead < TOTAL, `source read all ${sourceBytesRead} bytes despite backpressure`);

    // Drain the rest and verify exact byte-for-byte output and chunk coalescing.
    const received = new Uint8Array(TOTAL);
    received.set(first.value, 0);
    let pos = first.value.byteLength;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received.set(value, pos);
      pos += value.byteLength;
    }
    assert.equal(pos, TOTAL);
    assert.deepEqual(received, payload);
    const totalDataMsgs = harness.calls.panelMessages.filter((m) => m.type === 'data').length;
    // 4 MiB in 16 KiB reads is 256 reads; coalescing to 256 KiB should produce ~17 messages.
    assert.ok(totalDataMsgs <= 36, `expected coalesced IPC messages, got ${totalDataMsgs}`);
  } finally {
    harness.disconnectAll();
    globalThis.chrome = prevChrome;
  }
});

test('tabFetch: cancelling ReadableStream or AbortSignal aborts only that requestId', async () => {
  const prevChrome = globalThis.chrome;
  const abortedUrls = [];
  const harness = createTabFetchHarness({
    tabs: [{ id: 1030, url: 'https://site.example/v/3', discarded: false, frozen: false }],
    pageFetch: async (url, init = {}) => {
      init.signal?.addEventListener('abort', () => abortedUrls.push(url));
      if (url.includes('hang')) {
        const body = new ReadableStream({
          start(c) { c.enqueue(new Uint8Array([1, 2, 3, 4])); },
        });
        return new Response(body, { status: 200 });
      }
      await sleepMs(30);
      return new Response(new Uint8Array([9, 8, 7, 6]), { status: 200 });
    },
  });
  globalThis.chrome = harness.chrome;
  try {
    const f = tabFetch({ id: 1030, url: 'https://site.example/v/3' });
    // 1. Cancel via ReadableStream.cancel() while a sibling request is active.
    const hangRes = await f('https://cdn.example/hang-cancel.mp4');
    const siblingP = f('https://cdn.example/sibling-1.mp4').then((r) => r.arrayBuffer());
    await hangRes.body.cancel();
    const sib1 = new Uint8Array(await siblingP);
    assert.deepEqual(sib1, new Uint8Array([9, 8, 7, 6]));
    await sleepMs(10);
    assert.ok(abortedUrls.includes('https://cdn.example/hang-cancel.mp4'));

    // 2. Abort via AbortSignal mid-stream while another sibling request runs on the same port.
    const ac = new AbortController();
    const hangRes2 = await f('https://cdn.example/hang-abort.mp4', { signal: ac.signal });
    const sibling2P = f('https://cdn.example/sibling-2.mp4').then((r) => r.arrayBuffer());
    const reader2 = hangRes2.body.getReader();
    await reader2.read();
    ac.abort(new Error('user cancelled'));
    await assert.rejects(reader2.read(), /user cancelled/);
    const sib2 = new Uint8Array(await sibling2P);
    assert.deepEqual(sib2, new Uint8Array([9, 8, 7, 6]));
    await sleepMs(10);
    assert.ok(abortedUrls.includes('https://cdn.example/hang-abort.mp4'));
    assert.equal(harness.calls.tabsConnect.length, 1);
  } finally {
    harness.disconnectAll();
    globalThis.chrome = prevChrome;
  }
});

test('tabFetch: tab disconnect rejects in-flight requests, evicts bridge, and recovers on another tab', async () => {
  const prevChrome = globalThis.chrome;
  const harness = createTabFetchHarness({
    tabs: [
      { id: 1040, url: 'https://site.example/v/4', discarded: false, frozen: false },
      { id: 1041, url: 'https://site.example/v/5', discarded: false, frozen: false },
    ],
    pageFetch: async (url) => {
      if (url.includes('stall')) {
        const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2])); } });
        return new Response(body, { status: 200 });
      }
      return new Response('recovered', { status: 200 });
    },
  });
  globalThis.chrome = harness.chrome;
  try {
    const f = tabFetch({ id: 1040, url: 'https://site.example/v/4' });
    const r1 = await f('https://cdn.example/stall-1.mp4');
    const r2 = await f('https://cdn.example/stall-2.mp4');
    const rd1 = r1.body.getReader();
    const rd2 = r2.body.getReader();
    await rd1.read();
    await rd2.read();

    // Simulate tab 1040 closing.
    harness.tabMap.delete(1040);
    harness.disconnectTab(1040);

    await assert.rejects(rd1.read(), /The page it is downloaded through was closed or left/);
    await assert.rejects(rd2.read(), /The page it is downloaded through was closed or left/);

    // Next request resolves tab 1041 and succeeds.
    const r3 = await f('https://cdn.example/after-close.mp4');
    assert.equal(await r3.text(), 'recovered');
    assert.deepEqual(harness.calls.tabsConnect.map((c) => c.tabId), [1040, 1041]);

    // If tab 1041's port disconnects while the page stays open, reconnecting hits the page sentinel without duplicating listeners.
    harness.disconnectTab(1041);
    const r4 = await f('https://cdn.example/reconnect-same-tab.mp4');
    assert.equal(await r4.text(), 'recovered');
    assert.equal(harness.tabStates.get(1041).connectListeners.size, 1);
  } finally {
    harness.disconnectAll();
    globalThis.chrome = prevChrome;
  }
});

test('loader: loadImageUrl / fetchInTab enforces pre-injection and in-tab origin guards', async () => {
  const prevChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const pngDataUrl = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;

  try {
    // Direct extension fetches fail with 403 so loadImageUrl falls back to fetchInTab.
    // data: URL fetches still decode the in-tab dataUrl into a Blob.
    globalThis.fetch = async (url) => {
      if (String(url).startsWith('data:')) return origFetch(url);
      return new Response('forbidden', { status: 403, statusText: 'Forbidden' });
    };

    let executeCalls = 0;
    let inTabFetchCalls = 0;
    let mockTab = { id: 7, url: 'https://target.example/account', discarded: false, frozen: false };
    let injectedLocation = new URL('https://target.example/account');

    globalThis.chrome = {
      tabs: { get: async () => ({ ...mockTab }) },
      scripting: {
        executeScript: async ({ func, args }) => {
          executeCalls++;
          const sandbox = {
            location: injectedLocation,
            FileReader: class {
              readAsDataURL() {
                this.result = pngDataUrl;
                queueMicrotask(() => this.onload?.());
              }
            },
            fetch: async () => {
              inTabFetchCalls++;
              return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
            },
          };
          const fn = vm.runInNewContext(`(${func.toString()})`, sandbox);
          return [{ result: await fn(...args) }];
        },
      },
    };

    const page = { id: 7, url: 'https://source.example/gallery' };

    // 1. Tab navigated to another origin -> refused before executeScript.
    const rNav = await loadImageUrl('https://target.example/inert.png', page, 'image');
    assert.equal(rNav.status, 'error');
    assert.equal(executeCalls, 0);
    assert.equal(inTabFetchCalls, 0);

    // 2. Tab has cross-origin pendingUrl -> refused before executeScript.
    mockTab = { id: 7, url: 'https://source.example/gallery', pendingUrl: 'https://target.example/account', discarded: false, frozen: false };
    const rPending = await loadImageUrl('https://target.example/inert.png', page, 'image');
    assert.equal(rPending.status, 'error');
    assert.equal(executeCalls, 0);
    assert.equal(inTabFetchCalls, 0);

    // 3. Discarded or frozen tab -> refused before executeScript.
    mockTab = { id: 7, url: 'https://source.example/gallery', discarded: true, frozen: false };
    assert.equal((await loadImageUrl('https://target.example/inert.png', page, 'image')).status, 'error');
    mockTab = { id: 7, url: 'https://source.example/gallery', discarded: false, frozen: true };
    assert.equal((await loadImageUrl('https://target.example/inert.png', page, 'image')).status, 'error');
    assert.equal(executeCalls, 0);

    // 4. Invalid or opaque page.url -> refused before executeScript.
    mockTab = { id: 7, url: 'https://source.example/gallery', discarded: false, frozen: false };
    for (const badUrl of ['file:///tmp/gallery.html', 'data:text/html,hi', 'about:blank', 'not-a-url', '']) {
      const rBad = await loadImageUrl('https://target.example/inert.png', { id: 7, url: badUrl }, 'image');
      assert.equal(rBad.status, 'error');
    }
    assert.equal(executeCalls, 0);
    assert.equal(inTabFetchCalls, 0);

    // 5. TOCTOU: tab.url matches during pre-check, but live document is on target.example.
    injectedLocation = new URL('https://target.example/account');
    const rToctou = await loadImageUrl('https://target.example/inert.png', page, 'image');
    assert.equal(rToctou.status, 'error');
    assert.match(rToctou.reason, /Origin mismatch/);
    assert.equal(executeCalls, 1);
    assert.equal(inTabFetchCalls, 0);

    // 6. Same-origin path navigation and same-origin pendingUrl continue to work.
    mockTab = { id: 7, url: 'https://source.example/other-gallery', pendingUrl: 'https://source.example/next', discarded: false, frozen: false };
    injectedLocation = new URL('https://source.example/other-gallery');
    const rOk = await loadImageUrl('https://cdn.example/ok.png', page, 'image');
    assert.equal(rOk.status, 'ready');
    assert.equal(rOk.kind, 'image');
    assert.equal(rOk.source, 'tab');
    assert.equal(inTabFetchCalls, 1);
  } finally {
    globalThis.fetch = origFetch;
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('loader: loadTabImage / probeInTab enforces pre-injection and in-tab origin guards', async () => {
  const prevChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const pngDataUrl = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;

  try {
    let directMode = '403';
    // Direct extension fetches fail so loadTabImage falls back to probeInTab.
    // data: URL fetches still decode the in-tab dataUrl into a Blob when allowed.
    globalThis.fetch = async (url, init = {}) => {
      if (String(url).startsWith('data:') && directMode !== 'fail-data') return origFetch(url, init);
      if (directMode === 'network-error') throw new TypeError('Failed to fetch');
      return new Response('forbidden', { status: 403, statusText: 'Forbidden' });
    };

    let executeCalls = 0;
    let inTabFetchCalls = 0;
    let mockTab = { id: 7, url: 'http://127.0.0.1:8080/marker.png', discarded: false, frozen: false };
    let injectedLocation = new URL('http://127.0.0.1:8080/marker.png');

    globalThis.chrome = {
      tabs: { get: async () => ({ ...mockTab }) },
      scripting: {
        executeScript: async ({ func, args = [] }) => {
          executeCalls++;
          const sandbox = {
            document: { contentType: 'image/png' },
            location: injectedLocation,
            FileReader: class {
              readAsDataURL() {
                this.result = pngDataUrl;
                queueMicrotask(() => this.onload?.());
              }
            },
            fetch: async () => {
              inTabFetchCalls++;
              return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
            },
          };
          const fn = vm.runInNewContext(`(${func.toString()})`, sandbox);
          return [{ result: await fn(...args) }];
        },
      },
    };

    // 1. Pre-injection navigation: tab navigated to another origin -> refused before executeScript.
    const preNav = await loadTabImage({ id: 7, url: 'https://public.example/photo.png' });
    assert.equal(preNav.status, 'error');
    assert.equal(executeCalls, 0);
    assert.equal(inTabFetchCalls, 0);

    // 2. Cross-origin pendingUrl -> refused before executeScript.
    mockTab = {
      id: 7,
      url: 'https://public.example/photo.png',
      pendingUrl: 'http://127.0.0.1:8080/marker.png',
      discarded: false,
      frozen: false,
    };
    const rPending = await loadTabImage({ id: 7, url: 'https://public.example/photo.png' });
    assert.equal(rPending.status, 'error');
    assert.equal(executeCalls, 0);
    assert.equal(inTabFetchCalls, 0);

    // 3. Discarded or frozen tab -> refused before executeScript.
    mockTab = { id: 7, url: 'https://public.example/photo.png', discarded: true, frozen: false };
    assert.equal((await loadTabImage({ id: 7, url: 'https://public.example/photo.png' })).status, 'error');
    mockTab = { id: 7, url: 'https://public.example/photo.png', discarded: false, frozen: true };
    assert.equal((await loadTabImage({ id: 7, url: 'https://public.example/photo.png' })).status, 'error');
    assert.equal(executeCalls, 0);

    // 4. Malformed HTTP(S) URL with empty origin -> refused before executeScript.
    mockTab = { id: 7, url: 'https://[::1', discarded: false, frozen: false };
    const rMalformed = await loadTabImage({ id: 7, url: 'https://[::1' });
    assert.equal(rMalformed.status, 'error');
    assert.equal(executeCalls, 0);

    // 5. In-tab TOCTOU navigation: chrome.tabs.get matches, but live location is private.
    mockTab = { id: 7, url: 'https://public.example/photo.png', discarded: false, frozen: false };
    injectedLocation = new URL('http://127.0.0.1:8080/marker.png');
    const toctouNav = await loadTabImage({ id: 7, url: 'https://public.example/photo.png' });
    assert.equal(toctouNav.status, 'error');
    assert.match(toctouNav.reason, /Origin mismatch/);
    assert.equal(executeCalls, 1);
    assert.equal(inTabFetchCalls, 0);

    // Same TOCTOU check when direct fetch failed with a network error (httpStatus === 0).
    directMode = 'network-error';
    const toctouNet = await loadTabImage({ id: 7, url: 'https://public.example/photo.png' });
    assert.equal(toctouNet.status, 'error');
    assert.match(toctouNet.reason, /Origin mismatch/);
    assert.equal(executeCalls, 2);
    assert.equal(inTabFetchCalls, 0);
    directMode = '403';

    // 6. Valid same-origin tab (including same-origin pendingUrl) continues to work.
    mockTab = {
      id: 7,
      url: 'https://public.example/other.png',
      pendingUrl: 'https://public.example/next.png',
      discarded: false,
      frozen: false,
    };
    injectedLocation = new URL('https://public.example/other.png');
    const sameOriginOk = await loadTabImage({ id: 7, url: 'https://public.example/photo.png' });
    assert.equal(sameOriginOk.status, 'ready');
    assert.equal(sameOriginOk.kind, 'image');
    assert.equal(sameOriginOk.source, 'tab');
    assert.equal(inTabFetchCalls, 1);

    // 7. Valid user-opened local tab continues to work when origin matches.
    mockTab = { id: 8, url: 'http://127.0.0.1:8080/photo.png', discarded: false, frozen: false };
    injectedLocation = new URL('http://127.0.0.1:8080/photo.png');
    const localOk = await loadTabImage({ id: 8, url: 'http://127.0.0.1:8080/photo.png' });
    assert.equal(localOk.status, 'ready');
    assert.equal(localOk.source, 'tab');
    assert.equal(inTabFetchCalls, 2);

    // 8. Opaque-origin tabs (file:) match exact expectedUrl and reject mismatched url/pendingUrl/location.
    const fileUrl = 'file:///tmp/photo.png';
    const otherFileUrl = 'file:///tmp/secret.png';
    const callsBeforeFile = executeCalls;
    mockTab = { id: 9, url: otherFileUrl, discarded: false, frozen: false };
    assert.equal((await loadTabImage({ id: 9, url: fileUrl })).status, 'error');
    mockTab = { id: 9, url: fileUrl, pendingUrl: otherFileUrl, discarded: false, frozen: false };
    assert.equal((await loadTabImage({ id: 9, url: fileUrl })).status, 'error');
    mockTab = { id: 9, url: fileUrl, discarded: true, frozen: false };
    assert.equal((await loadTabImage({ id: 9, url: fileUrl })).status, 'error');
    mockTab = { id: 9, url: fileUrl, discarded: false, frozen: true };
    assert.equal((await loadTabImage({ id: 9, url: fileUrl })).status, 'error');
    assert.equal(executeCalls, callsBeforeFile);

    mockTab = { id: 9, url: fileUrl, discarded: false, frozen: false };
    injectedLocation = new URL(otherFileUrl);
    const fileToctou = await loadTabImage({ id: 9, url: fileUrl });
    assert.equal(fileToctou.status, 'error');
    assert.match(fileToctou.reason, /Origin mismatch/);
    assert.equal(inTabFetchCalls, 2);

    injectedLocation = new URL(fileUrl);
    const fileOk = await loadTabImage({ id: 9, url: fileUrl });
    assert.equal(fileOk.status, 'ready');
    assert.equal(fileOk.source, 'tab');
    assert.equal(inTabFetchCalls, 3);
  } finally {
    globalThis.fetch = origFetch;
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('loader: consolidated in-tab helper covers probe mode, URL fetch mode, non-image data-URL fallbacks, and self-contained serialization', async () => {
  const prevChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const htmlBytes = new TextEncoder().encode('<!doctype html><html><body>login</body></html>');
  const toDataUrl = (bytes, mime) => `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;

  try {
    globalThis.fetch = async (url) => {
      if (String(url).startsWith('data:')) return origFetch(url);
      return new Response('forbidden', { status: 403, statusText: 'Forbidden' });
    };

    const injectedCalls = [];
    let docContentType = 'image/png';
    let tabLocation = new URL('https://source.example/photo.png');
    let responseBytes = png;
    let responseMime = 'image/png';
    let fetchCalls = 0;

    globalThis.chrome = {
      tabs: {
        get: async (id) => ({ id, url: tabLocation.href, discarded: false, frozen: false }),
      },
      scripting: {
        executeScript: async ({ target, func, args = [] }) => {
          injectedCalls.push({ tabId: target.tabId, funcName: func.name, args });
          // Run serialized function in an isolated VM context with only browser globals.
          const sandbox = {
            document: { contentType: docContentType },
            location: tabLocation,
            FileReader: class {
              readAsDataURL(blob) {
                blob.arrayBuffer().then((buf) => {
                  this.result = toDataUrl(new Uint8Array(buf), blob.type || responseMime);
                  this.onload?.();
                }, (err) => {
                  this.error = err;
                  this.onerror?.();
                });
              }
            },
            fetch: async (u, init = {}) => {
              fetchCalls++;
              return new Response(responseBytes, { status: 200, headers: { 'content-type': responseMime } });
            },
          };
          const serialized = vm.runInNewContext(`(${func.toString()})`, sandbox);
          return [{ result: await serialized(...args) }];
        },
      },
    };

    // 1. Probe mode (image document): loads via location.href and decodes to ready.
    const probeImg = await loadTabImage({ id: 50, url: 'https://source.example/photo.png' });
    assert.equal(probeImg.status, 'ready');
    assert.equal(probeImg.kind, 'image');
    assert.equal(probeImg.source, 'tab');
    assert.equal(probeImg.mime, 'image/png');
    assert.equal(fetchCalls, 1);
    assert.equal(injectedCalls.at(-1).funcName, 'tabSideFetch');
    assert.equal(injectedCalls.at(-1).args[0], null);

    // 2. Probe mode (non-image document): returns early without invoking in-tab fetch.
    docContentType = 'text/html';
    const probeHtml = await loadTabImage({ id: 50, url: 'https://source.example/page' });
    assert.equal(probeHtml.status, 'error'); // direct HTTP 403 triggers describeFailure
    assert.equal(fetchCalls, 1);

    // 3. URL fetch mode: fetches explicit URL with origin check and decodes to ready.
    tabLocation = new URL('https://source.example/gallery');
    const urlImg = await loadImageUrl('https://cdn.example/pic.png', { id: 50, url: 'https://source.example/gallery' }, 'image');
    assert.equal(urlImg.status, 'ready');
    assert.equal(urlImg.kind, 'image');
    assert.equal(urlImg.source, 'tab');
    assert.equal(fetchCalls, 2);
    assert.equal(injectedCalls.at(-1).args[0], 'https://cdn.example/pic.png');
    assert.equal(injectedCalls.at(-1).args[1], 'https://source.example');

    // 4. Non-image data-URL fallback differences:
    // HTML bytes returned inside a data URL fail sniffing.
    // - loadTabImage must fall through to describeFailure -> status: 'error'
    // - loadImageUrl must return notImage(type.mime) -> status: 'not-image'
    docContentType = 'image/png';
    responseBytes = htmlBytes;
    responseMime = 'text/html';

    const tabBadData = await loadTabImage({ id: 50, url: 'https://source.example/photo.png' });
    assert.equal(tabBadData.status, 'error');
    assert.match(tabBadData.reason, /HTTP 403/);

    const urlBadData = await loadImageUrl('https://cdn.example/not-an-image', { id: 50, url: 'https://source.example/gallery' }, 'image');
    assert.equal(urlBadData.status, 'not-image');
    assert.equal(urlBadData.mime, 'text/html');
  } finally {
    globalThis.fetch = origFetch;
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('tabFetch: enforces pendingUrl, opaque origin, and TOCTOU location.origin guards', async () => {
  const prevChrome = globalThis.chrome;
  let targetFetches = 0;
  const harness = createTabFetchHarness({
    tabs: [
      { id: 1050, url: 'https://source.example/watch', pendingUrl: 'https://target.example/account', discarded: false, frozen: false },
    ],
    pageFetch: async (url) => {
      targetFetches++;
      return new Response(`fetched:${url}`, { status: 200, headers: { 'content-type': 'video/mp4' } });
    },
  });
  globalThis.chrome = harness.chrome;
  try {
    const f = tabFetch({ id: 1050, url: 'https://source.example/watch' });

    // 1. Cross-origin pendingUrl with no other usable tab rejects with zero injections and zero fetches.
    await assert.rejects(f('https://target.example/inert.mp4'), /Open or switch to a page on source\.example/);
    assert.equal(harness.calls.executeScript.length, 0);
    assert.equal(targetFetches, 0);

    // 2. Cross-origin pendingUrl on preferred tab falls back to another usable tab on the same origin.
    harness.tabMap.set(1051, { id: 1051, url: 'https://source.example/watch/2', discarded: false, frozen: false });
    const rFallback = await f('https://cdn.example/video.mp4');
    assert.equal(await rFallback.text(), 'fetched:https://cdn.example/video.mp4');
    assert.deepEqual(harness.calls.tabsConnect.map((c) => c.tabId), [1051]);
    assert.equal(targetFetches, 1);

    // 3. Same-origin pendingUrl on preferred tab is allowed.
    harness.tabMap.get(1050).pendingUrl = 'https://source.example/watch/next';
    const rSamePending = await f('https://cdn.example/video2.mp4');
    assert.equal(await rSamePending.text(), 'fetched:https://cdn.example/video2.mp4');
    assert.deepEqual(harness.calls.tabsConnect.map((c) => c.tabId), [1051, 1050]);
    assert.equal(targetFetches, 2);

    // 4. Invalid or opaque page.url is rejected immediately.
    const execBeforeBad = harness.calls.executeScript.length;
    for (const badUrl of ['file:///tmp/watch.html', 'data:text/html,hi', 'about:blank', 'not-a-url', '']) {
      await assert.rejects(tabFetch({ id: 1050, url: badUrl })('https://target.example/inert.mp4'), /invalid or opaque origin/);
    }
    assert.equal(harness.calls.executeScript.length, execBeforeBad);
    assert.equal(targetFetches, 2);

    // 5. TOCTOU before serveInPage runs: tab 1052 passes isUsableTab, but live document is on target.example.
    harness.tabMap.set(1052, { id: 1052, url: 'https://source.example/watch', discarded: false, frozen: false });
    harness.pageLocations.set(1052, 'https://target.example/account');
    const fToctou = tabFetch({ id: 1052, url: 'https://source.example/watch' });
    await assert.rejects(fToctou('https://target.example/inert.mp4'), /Origin mismatch/);
    assert.equal(targetFetches, 2);

    // 6. TOCTOU after bridge is established (before runRequest calls fetch): live document moves to target.example.
    harness.pageLocations.set(1050, 'https://target.example/account');
    await assert.rejects(f('https://target.example/inert.mp4'), /Origin mismatch/);
    assert.equal(targetFetches, 2);
  } finally {
    harness.disconnectAll();
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('tabFetch guards: originOf and isUsableTab enforce opaque origin, pendingUrl, and tab-state checks', () => {
  assert.equal(originOf('https://source.example/gallery/1?a=b#top'), 'https://source.example');
  assert.equal(originOf('https://source.example:8443/watch'), 'https://source.example:8443');
  assert.equal(originOf('http://localhost:8080/page'), 'http://localhost:8080');

  for (const badUrl of [
    'file:///tmp/gallery.html',
    'data:text/html,hi',
    'about:blank',
    'blob:null/1234',
    'not-a-url',
    '',
    null,
    undefined,
  ]) {
    assert.equal(originOf(badUrl), '');
  }

  const origin = 'https://source.example';
  assert.equal(isUsableTab({ url: 'https://source.example/gallery', discarded: false, frozen: false }, origin), true);
  assert.equal(isUsableTab({ url: 'https://source.example/gallery', pendingUrl: '', discarded: false, frozen: false }, origin), true);
  assert.equal(
    isUsableTab({ url: 'https://source.example/gallery', pendingUrl: 'https://source.example/next', discarded: false, frozen: false }, origin),
    true,
  );

  // Missing tab or empty/opaque origin.
  assert.equal(isUsableTab(null, origin), false);
  assert.equal(isUsableTab(undefined, origin), false);
  assert.equal(isUsableTab({ url: 'https://source.example/gallery', discarded: false, frozen: false }, ''), false);
  assert.equal(isUsableTab({ url: 'file:///tmp/gallery.html', discarded: false, frozen: false }, 'null'), false);

  // Cross-origin tab.url or pendingUrl (including opaque/invalid pendingUrl).
  assert.equal(isUsableTab({ url: 'https://target.example/account', discarded: false, frozen: false }, origin), false);
  assert.equal(
    isUsableTab({ url: 'https://source.example/gallery', pendingUrl: 'https://target.example/account', discarded: false, frozen: false }, origin),
    false,
  );
  assert.equal(
    isUsableTab({ url: 'https://source.example/gallery', pendingUrl: 'about:blank', discarded: false, frozen: false }, origin),
    false,
  );

  // Discarded or frozen tabs.
  assert.equal(isUsableTab({ url: 'https://source.example/gallery', discarded: true, frozen: false }, origin), false);
  assert.equal(isUsableTab({ url: 'https://source.example/gallery', discarded: false, frozen: true }, origin), false);
});

// ------------------------------------------------------------ repository guardrails (tools/check-guardrails.mjs)
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  checkChangelogSites,
  checkPersonalPaths,
  checkSecrets,
  formatViolation,
  isExcludedPath,
  runGuardrails,
} from '../tools/check-guardrails.mjs';

test('guardrails: excludes extension/vendor/ and binary image files', () => {
  assert.equal(isExcludedPath('extension/vendor/mediabunny/mediabunny.min.mjs'), true);
  assert.equal(isExcludedPath('extension/icons/icon-128.png'), true);
  assert.equal(isExcludedPath('docs/panel-dark.webp'), true);
  assert.equal(isExcludedPath('CHANGELOG.md'), false);
  assert.equal(isExcludedPath('tools/check-guardrails.mjs'), false);
});

test('guardrails: flags personal OS paths, secret tokens, and disallowed CHANGELOG site names with file and line numbers', () => {
  const macPath = ['', 'Users', 'alice', 'Bulkfetch'].join('/');
  const linuxPath = ['', 'home', 'bob', 'code'].join('/');
  const winPath = ['C:', 'Users', 'carol', 'Downloads'].join('\\');
  const ghToken = ['ghp', '_', 'A1b2C3d4E5f6'.repeat(3)].join('');
  const awsKey = ['AKIA', '0123456789ABCDEF'].join('');
  const siteName = ['Insta', 'gram'].join('');

  const pathHits = checkPersonalPaths('notes.md', `ok line\npath = ${macPath}\n${linuxPath}\n${winPath}\n`);
  assert.equal(pathHits.length, 3);
  assert.deepEqual(pathHits.map((v) => v.line), [2, 3, 4]);
  assert.match(formatViolation(pathHits[0]), /^notes\.md:2:/);

  const secretHits = checkSecrets('fixture.txt', `safe\ntoken=${ghToken}\naws=${awsKey}\n`);
  assert.equal(secretHits.length, 2);
  assert.deepEqual(secretHits.map((v) => v.line), [2, 3]);
  assert.match(formatViolation(secretHits[0]), /^fixture\.txt:2:/);

  const changelogHits = checkChangelogSites('CHANGELOG.md', `# Changelog\n\n## Unreleased\n- VSCO gallery fix\n- Collect mode tweak for ${siteName}\n`);
  assert.equal(changelogHits.length, 1);
  assert.equal(changelogHits[0].line, 5);
  assert.match(formatViolation(changelogHits[0]), /^CHANGELOG\.md:5:/);
});

test('guardrails: runGuardrails scans synthetic directory, skips vendor/binaries, and passes on this repository', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const repoResult = runGuardrails(repoRoot);
  assert.equal(repoResult.violations.length, 0, repoResult.violations.map(formatViolation).join('\n'));
  assert.ok(repoResult.scannedCount > 10);

  const dir = mkdtempSync(path.join(tmpdir(), 'bulkfetch-guardrails-'));
  try {
    mkdirSync(path.join(dir, 'extension', 'vendor', 'mediabunny'), { recursive: true });
    const macPath = ['', 'Users', 'alice', 'file.txt'].join('/');
    const ghToken = ['ghp', '_', 'Z9y8X7w6V5u4'.repeat(3)].join('');
    const siteName = ['Tik', 'Tok'].join('');

    // Excluded vendor file should not trigger.
    writeFileSync(path.join(dir, 'extension', 'vendor', 'mediabunny', 'ignored.js'), `// ${macPath}\n${ghToken}\n`);
    // Excluded binary PNG should not trigger.
    writeFileSync(path.join(dir, 'sample.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, ...Buffer.from(macPath)]));
    // Clean file passes.
    writeFileSync(path.join(dir, 'clean.txt'), 'synthetic test data\n');
    // Violations in non-vendor text files fail with file and line.
    writeFileSync(path.join(dir, 'bad.txt'), `line 1\n${macPath}\n${ghToken}\n`);
    writeFileSync(path.join(dir, 'CHANGELOG.md'), `# Changelog\n\n## Unreleased\n- Collect mode for ${siteName}\n`);

    const res = runGuardrails(dir);
    assert.equal(res.violations.length, 3);
    assert.ok(res.violations.some((v) => v.file === 'bad.txt' && v.line === 2));
    assert.ok(res.violations.some((v) => v.file === 'bad.txt' && v.line === 3));
    assert.ok(res.violations.some((v) => v.file === 'CHANGELOG.md' && v.line === 4));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ sidepanel media picker helpers & collect.js protocol

test('collect-url: isScriptablePageUrl allows regular http/https pages and rejects chrome:// and Web Store', () => {
  assert.equal(isScriptablePageUrl('https://example.com/gallery'), true);
  assert.equal(isScriptablePageUrl('http://localhost:8080/page'), true);
  assert.equal(isScriptablePageUrl('chrome://extensions/'), false);
  assert.equal(isScriptablePageUrl('chrome://settings/'), false);
  assert.equal(isScriptablePageUrl('chrome-extension://abcdefghijklmnop/sidepanel.html'), false);
  assert.equal(isScriptablePageUrl('about:blank'), false);
  assert.equal(isScriptablePageUrl('https://chromewebstore.google.com/detail/test/123'), false);
  assert.equal(isScriptablePageUrl('https://chrome.google.com/webstore/detail/test/123'), false);
  assert.equal(isScriptablePageUrl('https://chrome.google.com/other'), true);
  assert.equal(isScriptablePageUrl(''), false);
  assert.equal(isScriptablePageUrl(null), false);
});

test('collect: filenameFromUrl and buildMediaLabel build readable names and accessible fallbacks', () => {
  const { filenameFromUrl, buildMediaLabel } = collectCtx.TidCollectTest;
  assert.equal(filenameFromUrl('https://cdn.example/photos/sunset%20beach.jpg?w=480'), 'sunset beach.jpg');
  assert.equal(filenameFromUrl('https://cdn.example/'), '');
  assert.equal(filenameFromUrl('not a url'), '');

  const withAlt = buildMediaLabel({
    alt: 'Red barn at dusk', url: 'https://cdn.example/a.jpg', kind: 'image', index: 2, total: 5, width: 1080, height: 1350,
  });
  assert.equal(withAlt.name, 'Red barn at dusk');
  assert.equal(withAlt.accessibleLabel, 'Red barn at dusk, Image 2 of 5, 1080 by 1350');

  const withAria = buildMediaLabel({
    alt: '', ariaLabel: 'Promo clip', kind: 'video', index: 1, total: 3, width: 1920, height: 1080,
  });
  assert.equal(withAria.name, 'Promo clip');
  assert.equal(withAria.accessibleLabel, 'Promo clip, Video 1 of 3, 1920 by 1080');

  const fallback = buildMediaLabel({
    alt: '', ariaLabel: '', title: '', url: '', kind: 'image', index: 3, total: 12, width: 1080, height: 1350,
  });
  assert.equal(fallback.name, 'Image 3 of 12');
  assert.equal(fallback.accessibleLabel, 'Image 3 of 12, 1080 by 1350');
});

test('collect protocol: scan-page, highlight-item, and toggle-item support images, backgrounds, and videos without eager srcset probing', async () => {
  const posted = [];
  const msgListeners = [];
  const discListeners = [];
  let imageProbeCount = 0;

  class MockClassList {
    constructor() { this.set = new Set(); }
    add(...c) { for (const x of c) this.set.add(x); }
    remove(...c) { for (const x of c) this.set.delete(x); }
    toggle(c, force) {
      const next = force === undefined ? !this.set.has(c) : !!force;
      if (next) this.set.add(c); else this.set.delete(c);
      return next;
    }
    contains(c) { return this.set.has(c); }
  }

  class MockEl {
    constructor(tag = 'DIV', rect = { left: 10, top: 10, width: 200, height: 150 }, style = {}) {
      this.tagName = tag;
      this.isConnected = true;
      this.hidden = false;
      this.style = { ...style };
      this.classList = new MockClassList();
      this._attrs = new Map();
      this._rect = rect;
      this.children = [];
      this.scrolledIntoView = 0;
    }
    set className(v) { this.classList = new MockClassList(); for (const c of String(v).split(/\s+/).filter(Boolean)) this.classList.add(c); }
    get className() { return [...this.classList.set].join(' '); }
    getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
    setAttribute(k, v) { this._attrs.set(k, String(v)); }
    getBoundingClientRect() { return { ...this._rect, right: this._rect.left + this._rect.width, bottom: this._rect.top + this._rect.height }; }
    scrollIntoView() { this.scrolledIntoView++; this._rect.top = 20; }
    querySelectorAll() { return []; }
    closest() { return null; }
    contains(other) { return other === this || this.children.includes(other); }
    append(...nodes) { this.children.push(...nodes); }
    remove() { this.isConnected = false; }
    attachShadow() { this._shadow = new MockEl('SHADOW'); return this._shadow; }
    compareDocumentPosition(other) {
      const a = allDom.indexOf(this);
      const b = allDom.indexOf(other);
      if (a < 0 || b < 0 || a === b) return 0;
      return a < b ? 4 : 2;
    }
  }

  class MockImg extends MockEl {
    constructor({ src, srcset = '', alt = '', rect, w = 800, h = 600 }) {
      super('IMG', rect);
      this.currentSrc = src;
      this.complete = true;
      this.naturalWidth = w;
      this.naturalHeight = h;
      this.setAttribute('src', src);
      if (srcset) this.setAttribute('srcset', srcset);
      if (alt) this.setAttribute('alt', alt);
    }
  }

  class MockVideo extends MockEl {
    constructor({ currentSrc = '', srcObject = false, duration = NaN, rect }) {
      super('VIDEO', rect);
      this.currentSrc = currentSrc;
      this.srcObject = srcObject ? {} : null;
      this.duration = duration;
      this.videoWidth = 640;
      this.videoHeight = 360;
    }
  }

  const img1 = new MockImg({
    src: 'https://cdn.example/small.jpg',
    srcset: 'https://cdn.example/small.jpg 540w, https://cdn.example/big.jpg 1080w',
    alt: 'Mountain sunrise',
    rect: { left: 20, top: 20, width: 400, height: 300 },
    w: 540,
    h: 405,
  });
  const bgEl = new MockEl('DIV', { left: 20, top: 1400, width: 300, height: 200 }, {
    backgroundImage: 'url("https://cdn.example/hero-bg.png")',
    display: 'block',
    visibility: 'visible',
    opacity: '1',
  });
  const hiddenImg = new MockImg({
    src: 'https://cdn.example/hidden.jpg',
    rect: { left: 0, top: 0, width: 0, height: 0 },
  });
  const liveVideo = new MockVideo({
    srcObject: true,
    duration: Infinity,
    rect: { left: 20, top: 400, width: 320, height: 180 },
  });

  const allDom = [img1, bgEl, hiddenImg, liveVideo];
  let hostEl = null;

  class MockProbeImage {
    set src(url) {
      imageProbeCount++;
      queueMicrotask(() => {
        if (url.includes('big.jpg')) { this.naturalWidth = 1080; this.naturalHeight = 810; }
        else if (url.includes('hero-bg.png')) { this.naturalWidth = 800; this.naturalHeight = 600; }
        else { this.naturalWidth = 540; this.naturalHeight = 405; }
        this.complete = true;
        this.onload?.();
      });
    }
  }

  const doc = {
    title: 'Sample Gallery',
    baseURI: 'https://site.example/gallery',
    hidden: false,
    documentElement: { append(el) { hostEl = el; } },
    createElement(tag) { return new MockEl(tag.toUpperCase()); },
    elementsFromPoint() { return []; },
    querySelectorAll() { return allDom; },
    addEventListener() {},
    removeEventListener() {},
  };

  const ctx = {
    URL, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    innerWidth: 1000, innerHeight: 800,
    location: { href: 'https://site.example/gallery' },
    document: doc,
    HTMLImageElement: MockImg,
    HTMLVideoElement: MockVideo,
    HTMLAnchorElement: class {},
    Image: MockProbeImage,
    getComputedStyle(el) { return { display: 'block', visibility: 'visible', opacity: '1', backgroundImage: el.style.backgroundImage || 'none' }; },
    chrome: {
      runtime: {
        id: 'test-ext',
        connect: () => ({
          postMessage: (m) => posted.push(m),
          onMessage: { addListener: (fn) => msgListeners.push(fn) },
          onDisconnect: { addListener: (fn) => discListeners.push(fn) },
        }),
      },
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout(fn) { return 1; },
    clearTimeout() {},
    requestAnimationFrame(fn) { fn(0); return 1; },
    cancelAnimationFrame() {},
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  runCollectorInContext(ctx);
  const send = (msg) => { for (const fn of msgListeners) fn(msg); };

  // 1. scan-page returns visible items in document order without eagerly probing srcset URLs.
  send({ type: 'scan-page', requestId: 1 });
  const scanRes = posted.find((m) => m.type === 'scan-result' && m.requestId === 1);
  assert.ok(scanRes);
  assert.equal(imageProbeCount, 0, 'scan-page must not eagerly probe srcset candidates');
  assert.equal(scanRes.items.length, 3);
  assert.equal(scanRes.items[0].name, 'Mountain sunrise');
  assert.equal(scanRes.items[0].kind, 'image');
  assert.equal(scanRes.items[0].previewUrl, 'https://cdn.example/small.jpg');
  assert.equal(scanRes.items[1].name, 'hero-bg.png');
  assert.equal(scanRes.items[1].inViewport, false);
  assert.equal(scanRes.items[2].kind, 'streamed');

  // Rescanning the same document gives each element the same stable ID.
  send({ type: 'scan-page', requestId: 11 });
  const rescanRes = posted.find((m) => m.type === 'scan-result' && m.requestId === 11);
  assert.deepEqual(rescanRes.items.map((it) => it.id), scanRes.items.map((it) => it.id));

  // 2. highlight-item scrolls off-screen element into view, draws focus-ring, and clears on null.
  send({ type: 'highlight-item', id: scanRes.items[1].id });
  assert.equal(bgEl.scrolledIntoView, 1);
  const ring = hostEl._shadow.children.find((c) => c.classList.contains('focus-ring'));
  assert.ok(ring && ring.hidden === false);
  send({ type: 'highlight-item', id: null });
  assert.equal(ring.hidden, true);

  // 3. toggle-item picks the largest srcset candidate and then unpicks it once labels confirm.
  send({ type: 'toggle-item', id: scanRes.items[0].id, requestId: 2 });
  for (let i = 0; i < 10 && !posted.some((m) => m.type === 'pick'); i++) await Promise.resolve();
  const pickMsg = posted.find((m) => m.type === 'pick');
  assert.ok(pickMsg);
  assert.equal(pickMsg.url, 'https://cdn.example/big.jpg');
  assert.equal(pickMsg.itemId, scanRes.items[0].id);

  send({ type: 'labels', labels: { 'https://cdn.example/big.jpg': '1' } });
  send({ type: 'toggle-item', id: scanRes.items[0].id, requestId: 3 });
  const unpickMsg = posted.find((m) => m.type === 'unpick');
  assert.ok(unpickMsg);
  assert.equal(unpickMsg.url, 'https://cdn.example/big.jpg');

  // 4. toggle-item on a live stream posts picker-status error instead of crashing.
  send({ type: 'toggle-item', id: scanRes.items[2].id, requestId: 4 });
  const liveErr = posted.find((m) => m.type === 'picker-status' && m.requestId === 4);
  assert.ok(liveErr && /live stream/i.test(liveErr.text));

  // 5. toggle-item on a removed DOM node posts stale status.
  bgEl.remove();
  send({ type: 'toggle-item', id: scanRes.items[1].id, requestId: 5 });
  const staleErr = posted.find((m) => m.type === 'picker-status' && m.requestId === 5);
  assert.ok(staleErr && staleErr.status === 'stale');

  for (const fn of discListeners) fn();
});

test('collect protocol: scan-page filters tiny and checkVisibility-hidden items, scans past 3000 elements, and toggle-item answers busy and picker notes', async () => {
  const posted = [];
  const msgListeners = [];
  const discListeners = [];
  const pendingProbes = [];

  class MockClassList {
    constructor() { this.set = new Set(); }
    add(...c) { for (const x of c) this.set.add(x); }
    remove(...c) { for (const x of c) this.set.delete(x); }
    toggle(c, force) {
      const next = force === undefined ? !this.set.has(c) : !!force;
      if (next) this.set.add(c); else this.set.delete(c);
      return next;
    }
    contains(c) { return this.set.has(c); }
  }

  class MockEl {
    constructor(tag = 'DIV', rect = { left: 10, top: 10, width: 200, height: 150 }, style = {}, visible = true) {
      this.tagName = tag;
      this.isConnected = true;
      this.hidden = false;
      this.style = { ...style };
      this.classList = new MockClassList();
      this._attrs = new Map();
      this._rect = rect;
      this._visible = visible;
      this.children = [];
    }
    set className(v) { this.classList = new MockClassList(); for (const c of String(v).split(/\s+/).filter(Boolean)) this.classList.add(c); }
    get className() { return [...this.classList.set].join(' '); }
    getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
    setAttribute(k, v) { this._attrs.set(k, String(v)); }
    getBoundingClientRect() { return { ...this._rect, right: this._rect.left + this._rect.width, bottom: this._rect.top + this._rect.height }; }
    checkVisibility() { return this._visible; }
    querySelectorAll() { return []; }
    closest() { return null; }
    contains(other) { return other === this || this.children.includes(other); }
    append(...nodes) { this.children.push(...nodes); }
    remove() { this.isConnected = false; }
    attachShadow() { this._shadow = new MockEl('SHADOW'); return this._shadow; }
  }

  class MockImg extends MockEl {
    constructor({ src, srcset = '', alt = '', rect, w = 800, h = 600, visible = true }) {
      super('IMG', rect, {}, visible);
      this.currentSrc = src;
      this.complete = true;
      this.naturalWidth = w;
      this.naturalHeight = h;
      this.setAttribute('src', src);
      if (srcset) this.setAttribute('srcset', srcset);
      if (alt) this.setAttribute('alt', alt);
    }
  }

  class MockVideo extends MockEl {
    constructor({ currentSrc = '', srcObject = false, duration = NaN, rect }) {
      super('VIDEO', rect);
      this.currentSrc = currentSrc;
      this.srcObject = srcObject ? {} : null;
      this.duration = duration;
      this.videoWidth = 640;
      this.videoHeight = 360;
    }
  }

  const fillerDivs = Array.from({ length: 3050 }, () => new MockEl('DIV', { left: 0, top: 0, width: 100, height: 20 }));
  const tracker = new MockImg({ src: 'https://cdn.example/pixel.gif', alt: 'Tracker', rect: { left: 0, top: 0, width: 1, height: 1 }, w: 1, h: 1 });
  const tinyIcon = new MockImg({ src: 'https://cdn.example/icon.png', alt: 'Tiny', rect: { left: 0, top: 0, width: 12, height: 12 }, w: 12, h: 12 });
  const hiddenByParent = new MockImg({ src: 'https://cdn.example/fade.jpg', alt: 'Transparent parent', rect: { left: 0, top: 0, width: 200, height: 150 }, visible: false });
  const lateImg = new MockImg({
    src: 'https://cdn.example/small.jpg',
    srcset: 'https://cdn.example/small.jpg 540w, https://cdn.example/big.jpg 1080w',
    alt: 'Late photo',
    rect: { left: 20, top: 20, width: 300, height: 200 },
    w: 540,
    h: 360,
  });
  const unloadedVideo = new MockVideo({ srcObject: true, duration: NaN, rect: { left: 20, top: 240, width: 320, height: 180 } });

  const mediaDom = [tracker, tinyIcon, hiddenByParent, lateImg, unloadedVideo];
  const allDom = [...fillerDivs, ...mediaDom];

  class SlowProbeImage {
    set src(url) {
      pendingProbes.push(() => {
        this.naturalWidth = url.includes('big.jpg') ? 1080 : 540;
        this.naturalHeight = url.includes('big.jpg') ? 720 : 360;
        this.complete = true;
        this.onload?.();
      });
    }
  }

  const doc = {
    title: 'Long Page',
    baseURI: 'https://site.example/long',
    hidden: false,
    documentElement: { append() {} },
    createElement(tag) { return new MockEl(tag.toUpperCase()); },
    elementsFromPoint() { return []; },
    querySelectorAll(sel) { return sel === 'img, video, image' ? mediaDom : allDom; },
    addEventListener() {},
    removeEventListener() {},
  };

  const ctx = {
    URL, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    innerWidth: 1000, innerHeight: 800,
    location: { href: 'https://site.example/long' },
    document: doc,
    HTMLImageElement: MockImg,
    HTMLVideoElement: MockVideo,
    HTMLAnchorElement: class {},
    Image: SlowProbeImage,
    getComputedStyle(el) { return { display: 'block', visibility: 'visible', opacity: '1', backgroundImage: el.style.backgroundImage || 'none' }; },
    chrome: {
      runtime: {
        id: 'test-ext',
        connect: () => ({
          postMessage: (m) => posted.push(m),
          onMessage: { addListener: (fn) => msgListeners.push(fn) },
          onDisconnect: { addListener: (fn) => discListeners.push(fn) },
        }),
      },
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    requestAnimationFrame(fn) { fn(0); return 1; },
    cancelAnimationFrame() {},
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  runCollectorInContext(ctx);
  const send = (msg) => { for (const fn of msgListeners) fn(msg); };

  send({ type: 'scan-page', requestId: 1 });
  const scanRes = posted.find((m) => m.type === 'scan-result' && m.requestId === 1);
  assert.ok(scanRes);
  assert.equal(scanRes.scanLimitReached, true);
  assert.equal(scanRes.items.length, 2, 'only lateImg and unloadedVideo should pass size and checkVisibility filters');
  assert.equal(scanRes.items[0].name, 'Late photo');
  assert.equal(scanRes.items[1].kind, 'streamed');

  // Unloaded streamed video from picker gets a note without "Alt+click".
  send({ type: 'toggle-item', id: scanRes.items[1].id, requestId: 2 });
  const notLoaded = posted.find((m) => m.type === 'picker-status' && m.requestId === 2);
  assert.ok(notLoaded && /hasn’t loaded yet/i.test(notLoaded.text) && !/Alt\+click/i.test(notLoaded.text));

  // Start measuring lateImg, then send a second toggle-item while measuring -> busy status instead of silent return.
  send({ type: 'toggle-item', id: scanRes.items[0].id, requestId: 3 });
  send({ type: 'toggle-item', id: scanRes.items[0].id, requestId: 4 });
  const busyMeasuring = posted.find((m) => m.type === 'picker-status' && m.requestId === 4);
  assert.ok(busyMeasuring && busyMeasuring.status === 'busy');

  // Finish measuring so pick is posted (but panel has not sent labels yet), then toggle again -> busy status.
  while (pendingProbes.length) pendingProbes.shift()();
  for (let i = 0; i < 10 && !posted.some((m) => m.type === 'pick'); i++) await Promise.resolve();
  assert.ok(posted.some((m) => m.type === 'pick'));
  send({ type: 'toggle-item', id: scanRes.items[0].id, requestId: 5 });
  const busyPendingLabel = posted.find((m) => m.type === 'picker-status' && m.requestId === 5);
  assert.ok(busyPendingLabel && busyPendingLabel.status === 'busy');

  for (const fn of discListeners) fn();
});

import { createAnnouncer } from '../extension/lib/announce.js';

function createMockAnnouncerDom() {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.attrs = {};
      this.children = [];
      this.parentElement = null;
      this.className = '';
      this.style = { cssText: '' };
      this.hidden = false;
      this.writes = [];
      this._textContent = '';
    }
    get textContent() { return this._textContent; }
    set textContent(v) {
      this._textContent = String(v);
      this.writes.push(this._textContent);
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    append(...nodes) {
      for (const n of nodes) {
        if (n.parentElement) {
          n.parentElement.children = n.parentElement.children.filter((c) => c !== n);
        }
        n.parentElement = this;
        this.children.push(n);
      }
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    }
  }
  const body = new FakeEl('body');
  const document = {
    hidden: false,
    body,
    documentElement: body,
    createElement: (tag) => new FakeEl(tag),
  };
  return { document, body };
}

test('announce: mounts persistent polite (role=status) and assertive (role=alert) live regions', () => {
  const { document, body } = createMockAnnouncerDom();
  const announcer = createAnnouncer({ document, className: 'visually-hidden' });

  assert.equal(body.children.length, 1);
  const wrapper = body.children[0];
  assert.equal(wrapper.className, 'visually-hidden');
  assert.equal(wrapper.hidden, false);
  assert.match(wrapper.style.cssText, /pointer-events:none/);
  assert.doesNotMatch(wrapper.style.cssText, /display:\s*none/i);

  const { polite, assertive } = announcer.regions;
  assert.equal(polite.getAttribute('role'), 'status');
  assert.equal(polite.getAttribute('aria-live'), 'polite');
  assert.equal(polite.getAttribute('aria-atomic'), 'true');
  assert.equal(assertive.getAttribute('role'), 'alert');
  assert.equal(assertive.getAttribute('aria-live'), 'assertive');
  assert.equal(assertive.getAttribute('aria-atomic'), 'true');

  announcer.destroy();
  assert.equal(body.children.length, 0);
});

test('announce: priority routing, re-announcement timing, coalescing, deduplication, and destroy', () => {
  const { document, body } = createMockAnnouncerDom();
  let nextId = 1;
  const scheduled = new Map();
  const cancelled = [];
  const announcer = createAnnouncer({
    document,
    schedule: (fn) => {
      const id = nextId++;
      scheduled.set(id, fn);
      return id;
    },
    cancelSchedule: (id) => {
      cancelled.push(id);
      scheduled.delete(id);
    },
  });
  const flush = () => {
    const fns = [...scheduled.values()];
    scheduled.clear();
    for (const fn of fns) fn();
  };

  // Default priority routes to polite, clears synchronously, writes on next frame.
  assert.equal(announcer.announce('Moved to position 2 of 4, House_02.jpg.'), true);
  assert.equal(announcer.regions.polite.textContent, '');
  assert.equal(announcer.regions.assertive.textContent, '');
  flush();
  assert.equal(announcer.regions.polite.textContent, 'Moved to position 2 of 4, House_02.jpg.');

  // Assertive priority routes to alert region independently.
  assert.equal(announcer.announce('No image here.', 'assertive'), true);
  assert.equal(announcer.regions.assertive.textContent, '');
  flush();
  assert.equal(announcer.regions.assertive.textContent, 'No image here.');
  assert.equal(announcer.regions.polite.textContent, 'Moved to position 2 of 4, House_02.jpg.');

  // Identical consecutive message clears then re-writes so screen readers re-announce.
  announcer.regions.assertive.writes.length = 0;
  assert.equal(announcer.announce('No image here.', 'assertive'), true);
  assert.deepEqual(announcer.regions.assertive.writes, ['']);
  flush();
  assert.deepEqual(announcer.regions.assertive.writes, ['', 'No image here.']);

  // Rapid consecutive calls cancel the previous pending write and emit only the latest text.
  const prevCancelled = cancelled.length;
  announcer.announce('First warning', 'polite');
  announcer.announce('Second warning', 'polite');
  assert.equal(cancelled.length, prevCancelled + 1);
  flush();
  assert.equal(announcer.regions.polite.textContent, 'Second warning');

  // Deduplication suppresses identical consecutive messages when enabled, and resets after clear().
  assert.equal(announcer.announce('Second warning', 'polite', { dedupe: true }), false);
  assert.equal(scheduled.size, 0);
  assert.equal(announcer.announce('Third warning', 'polite', { dedupe: true }), true);
  flush();
  assert.equal(announcer.regions.polite.textContent, 'Third warning');
  assert.equal(announcer.announce('', 'polite'), false);
  assert.equal(announcer.regions.polite.textContent, '');
  assert.equal(announcer.announce('Third warning', 'polite', { dedupe: true }), true);
  flush();
  assert.equal(announcer.regions.polite.textContent, 'Third warning');

  // destroy() cancels pending writes, removes DOM nodes, and ignores subsequent calls.
  announcer.announce('Pending after destroy', 'polite');
  announcer.destroy();
  assert.equal(body.children.length, 0);
  flush();
  assert.equal(announcer.regions.polite.textContent, '');
  assert.equal(announcer.announce('Ignored', 'polite'), false);
});

test('collect DOM: mounts live regions inside closed shadow root, re-announces consecutive notices, and cleans up on disconnect', async () => {
  const h = createCollectHarness();
  assert.equal(h.doc.documentElement.children.length, 1, 'only the shadow host is mounted on documentElement');
  assert.equal(
    h.doc.documentElement.children.find((el) => el.getAttribute('data-tid-announcer') !== null),
    undefined,
    'announcer is not mounted in the page light DOM',
  );
  const announcerHost = h.shadowRoot().children.find((el) => el.getAttribute('data-tid-announcer') !== null);
  assert.ok(announcerHost, 'announcer wrapper is mounted inside the closed shadow root');
  assert.match(announcerHost.style.cssText, /pointer-events:none/);

  const polite = announcerHost.children.find((el) => el.getAttribute('role') === 'status');
  const assertive = announcerHost.children.find((el) => el.getAttribute('role') === 'alert');
  assert.ok(polite && assertive);
  assert.equal(polite.getAttribute('aria-live'), 'polite');
  assert.equal(polite.getAttribute('aria-atomic'), 'true');
  assert.equal(assertive.getAttribute('aria-live'), 'assertive');
  assert.equal(assertive.getAttribute('aria-atomic'), 'true');

  // Two consecutive Alt+clicks on empty space both announce "No image here." via assertive live region.
  h.setElementsAtPoint(() => []);
  const clickEvent = () => ({
    isTrusted: true, altKey: true, button: 0, clientX: 40, clientY: 40,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  h.emitWin('click', clickEvent());
  assert.equal(assertive.textContent, '');
  h.flushRafs();
  assert.equal(assertive.textContent, 'No image here.');

  h.emitWin('click', clickEvent());
  assert.equal(assertive.textContent, '');
  h.flushRafs();
  assert.equal(assertive.textContent, 'No image here.');

  // Panel refusal and busy note messages also announce through the assertive live region.
  h.sendMessage({ type: 'refused', url: 'https://cdn.test/a.jpg', text: 'Wait until the download has finished.' });
  assert.equal(assertive.textContent, '');
  h.flushRafs();
  assert.equal(assertive.textContent, 'Wait until the download has finished.');

  // Disconnect removes overlay host and cancels/removes live regions cleanly.
  h.disconnect();
  assert.equal(h.doc.documentElement.children.length, 0);
  assert.equal(h.shadowRoot().children.find((el) => el.getAttribute('data-tid-announcer') !== null), undefined);
});

test('announce-core: idempotent re-evaluation and shared identity with announce.js', () => {
  assert.equal(createAnnouncer, globalThis.__tidAnnounce.createAnnouncer);
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(ANNOUNCE_CORE_SRC, ctx);
  const firstRef = ctx.__tidAnnounce;
  assert.equal(typeof firstRef?.createAnnouncer, 'function');
  vm.runInContext(ANNOUNCE_CORE_SRC, ctx);
  assert.strictEqual(ctx.__tidAnnounce, firstRef, 're-injecting announce-core.js must be idempotent');
});

test('collect DOM: falls back to a safe no-op announcer when announce-core.js is not loaded', () => {
  const { document } = createMockAnnouncerDom();
  const shadow = { children: [], innerHTML: '', append(...nodes) { this.children.push(...nodes); } };
  const origCreate = document.createElement.bind(document);
  document.createElement = (tag) => {
    const el = origCreate(tag);
    el.attachShadow = () => shadow;
    el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 });
    return el;
  };
  document.elementsFromPoint = () => [];
  document.addEventListener = () => {};
  document.removeEventListener = () => {};
  const msgListeners = [];
  const discListeners = [];
  const ctx = {
    URL,
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    innerWidth: 1200,
    innerHeight: 800,
    location: { href: 'https://site.test/' },
    document,
    chrome: {
      runtime: {
        id: 'test-ext',
        lastError: null,
        connect: () => ({
          postMessage() {},
          onMessage: { addListener: (fn) => msgListeners.push(fn) },
          onDisconnect: { addListener: (fn) => discListeners.push(fn) },
        }),
      },
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    requestAnimationFrame() { return 1; },
    cancelAnimationFrame() {},
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  runCollectorInContext(ctx, { includeAnnouncer: false });
  assert.equal(ctx.__tidAnnounce, undefined);
  assert.equal(shadow.children.find((el) => el.getAttribute?.('data-tid-announcer') !== null), undefined);
  for (const fn of msgListeners) fn({ type: 'refused', url: 'https://cdn.test/a.jpg', text: 'Busy' });
  for (const fn of discListeners) fn();
});

test('collect protocol: scan-page prefers validated el.poster, defers posterless stills via toBlob without sync toDataURL, prioritizes viewport, and cancels stale batches', async () => {
  const posted = [];
  const msgListeners = [];
  const discListeners = [];
  let toDataURLCalls = 0;
  let toBlobCalls = 0;
  const drawnVideos = [];
  let nextTimerId = 1;
  const timers = new Map();

  class MockClassList {
    constructor() { this.set = new Set(); }
    add(...c) { for (const x of c) this.set.add(x); }
    remove(...c) { for (const x of c) this.set.delete(x); }
    toggle(c, force) {
      const next = force === undefined ? !this.set.has(c) : !!force;
      if (next) this.set.add(c); else this.set.delete(c);
      return next;
    }
    contains(c) { return this.set.has(c); }
  }

  class MockEl {
    constructor(tag = 'DIV', rect = { left: 10, top: 10, width: 320, height: 180 }) {
      this.tagName = tag;
      this.isConnected = true;
      this.hidden = false;
      this.style = {};
      this.classList = new MockClassList();
      this._attrs = new Map();
      this._rect = rect;
      this.children = [];
    }
    set className(v) { this.classList = new MockClassList(); for (const c of String(v).split(/\s+/).filter(Boolean)) this.classList.add(c); }
    get className() { return [...this.classList.set].join(' '); }
    getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
    setAttribute(k, v) { this._attrs.set(k, String(v)); }
    getBoundingClientRect() { return { ...this._rect, right: this._rect.left + this._rect.width, bottom: this._rect.top + this._rect.height }; }
    checkVisibility() { return true; }
    querySelectorAll() { return []; }
    closest() { return null; }
    contains(other) { return other === this || this.children.includes(other); }
    append(...nodes) { this.children.push(...nodes); }
    remove() { this.isConnected = false; }
    attachShadow() { this._shadow = new MockEl('SHADOW'); return this._shadow; }
  }

  class MockVideo extends MockEl {
    constructor({ name, src, poster = '', rect, w = 640, h = 360, throwOnBlob = false, nullBlob = false }) {
      super('VIDEO', rect);
      this.name = name;
      this.currentSrc = src;
      this.poster = poster;
      this.duration = 12;
      this.videoWidth = w;
      this.videoHeight = h;
      this.throwOnBlob = throwOnBlob;
      this.nullBlob = nullBlob;
      this.setAttribute('aria-label', name);
      if (poster) this.setAttribute('poster', poster);
    }
  }

  class MockCanvas extends MockEl {
    constructor() {
      super('CANVAS');
      this.width = 0;
      this.height = 0;
      this._video = null;
    }
    getContext() {
      return {
        drawImage: (video) => {
          this._video = video;
          drawnVideos.push(video.name);
        },
      };
    }
    toDataURL() {
      toDataURLCalls++;
      return `data:image/jpeg;base64,SYNC_${this._video?.name || 'unknown'}`;
    }
    toBlob(cb) {
      toBlobCalls++;
      const video = this._video;
      if (video?.throwOnBlob) throw new Error('SecurityError: tainted canvas');
      queueMicrotask(() => {
        if (video?.nullBlob) cb(null);
        else cb({ _dataUrl: `data:image/jpeg;base64,BLOB_${video?.name || 'unknown'}` });
      });
    }
  }

  class MockFileReader {
    readAsDataURL(blob) {
      queueMicrotask(() => {
        this.result = blob._dataUrl;
        this.onload?.();
      });
    }
  }

  const videoWithPoster = new MockVideo({
    name: 'poster-vid',
    src: 'https://cdn.example/v-poster.mp4',
    poster: '/img/poster.jpg',
    rect: { left: 10, top: 10, width: 320, height: 180 },
  });
  const videoDisallowedPoster = new MockVideo({
    name: 'bad-poster-vid',
    src: 'https://cdn.example/v-bad-poster.mp4',
    poster: 'http://127.0.0.1/internal.jpg',
    rect: { left: 10, top: 200, width: 320, height: 180 },
  });
  const offscreenFirst = new MockVideo({
    name: 'offscreen-0',
    src: 'https://cdn.example/v-off-0.mp4',
    rect: { left: 10, top: 1500, width: 320, height: 180 },
  });
  const viewportPosterless = new MockVideo({
    name: 'viewport-1',
    src: 'https://cdn.example/v-vp-1.mp4',
    rect: { left: 10, top: 400, width: 320, height: 180 },
  });
  const throwingVideo = new MockVideo({
    name: 'tainted-vid',
    src: 'https://cdn.example/v-tainted.mp4',
    rect: { left: 10, top: 500, width: 320, height: 180 },
    throwOnBlob: true,
  });
  const nullBlobVideo = new MockVideo({
    name: 'null-blob-vid',
    src: 'https://cdn.example/v-null.mp4',
    rect: { left: 10, top: 600, width: 320, height: 180 },
    nullBlob: true,
  });
  const extraOffscreen = Array.from({ length: 22 }, (_, i) => new MockVideo({
    name: `offscreen-${i + 1}`,
    src: `https://cdn.example/v-off-${i + 1}.mp4`,
    rect: { left: 10, top: 1800 + i * 200, width: 320, height: 180 },
  }));

  const mediaDom = [
    videoWithPoster,
    offscreenFirst,
    videoDisallowedPoster,
    viewportPosterless,
    throwingVideo,
    nullBlobVideo,
    ...extraOffscreen,
  ];

  const doc = {
    title: 'Videos Page',
    baseURI: 'https://site.example/feed',
    hidden: false,
    documentElement: { append() {} },
    createElement(tag) {
      return tag.toLowerCase() === 'canvas' ? new MockCanvas() : new MockEl(tag.toUpperCase());
    },
    elementsFromPoint() { return []; },
    querySelectorAll(sel) { return sel === 'img, video, image' ? mediaDom : mediaDom; },
    addEventListener() {},
    removeEventListener() {},
  };

  const ctx = {
    URL,
    FileReader: MockFileReader,
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    innerWidth: 1000,
    innerHeight: 800,
    location: { href: 'https://site.example/feed' },
    document: doc,
    HTMLImageElement: class extends MockEl {},
    HTMLVideoElement: MockVideo,
    HTMLAnchorElement: class {},
    Image: class {},
    getComputedStyle() { return { display: 'block', visibility: 'visible', opacity: '1', backgroundImage: 'none' }; },
    chrome: {
      runtime: {
        id: 'test-ext',
        connect: () => ({
          postMessage: (m) => posted.push(m),
          onMessage: { addListener: (fn) => msgListeners.push(fn) },
          onDisconnect: { addListener: (fn) => discListeners.push(fn) },
        }),
      },
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout(fn) {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { fn(0); return 1; },
    cancelAnimationFrame() {},
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  runCollectorInContext(ctx);
  const send = (msg) => { for (const fn of msgListeners) fn(msg); };
  const flushNextTimer = async () => {
    const first = timers.entries().next();
    if (first.done) return false;
    const [id, fn] = first.value;
    timers.delete(id);
    fn();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    return true;
  };
  const flushAllTimers = async () => {
    let steps = 0;
    while (steps < 100 && await flushNextTimer()) steps++;
  };

  // 1. Synchronous scan-page prefers validated poster, rejects disallowed poster, and skips synchronous canvas capture.
  send({ type: 'scan-page', requestId: 1 });
  const scan1 = posted.find((m) => m.type === 'scan-result' && m.requestId === 1);
  assert.ok(scan1);
  assert.equal(toDataURLCalls, 0, 'scan-page must never call synchronous toDataURL');
  assert.equal(toBlobCalls, 0, 'scan-page must defer toBlob off the synchronous scan path');
  const byName = new Map(scan1.items.map((it) => [it.name, it]));
  assert.equal(byName.get('poster-vid').previewUrl, 'https://site.example/img/poster.jpg');
  assert.equal(byName.get('bad-poster-vid').previewUrl, '');
  assert.equal(byName.get('viewport-1').previewUrl, '');
  assert.equal(byName.get('offscreen-0').previewUrl, '');

  // 2. Async deferred stills prioritize viewport posterless videos, also send fallback stills for poster videos, survive errors/null blobs, and do not stop at 20 (cap is 60).
  await flushAllTimers();
  assert.equal(toDataURLCalls, 0, 'deferred stills should use toBlob rather than synchronous toDataURL');
  assert.equal(toBlobCalls, 28, 'deferred still batch should process all 28 videos (up to 60) instead of stopping at 20');
  assert.ok(drawnVideos.includes('poster-vid'), 'video with valid poster still gets a deferred fallback still in case its poster fails to load');
  const previews1 = posted.filter((m) => m.type === 'scan-preview' && m.requestId === 1);
  // 28 attempted minus tainted-vid and null-blob-vid = 26 posted previews
  assert.equal(previews1.length, 26);
  assert.equal(previews1[0].previewUrl, 'data:image/jpeg;base64,BLOB_bad-poster-vid');
  assert.equal(previews1[1].previewUrl, 'data:image/jpeg;base64,BLOB_viewport-1');
  assert.equal(previews1[2].previewUrl, 'data:image/jpeg;base64,BLOB_poster-vid');
  assert.equal(previews1[3].previewUrl, 'data:image/jpeg;base64,BLOB_offscreen-0');

  // 3. Newer scan-page cancels in-flight deferred still batch so stale requestId updates stop immediately.
  posted.length = 0;
  send({ type: 'scan-page', requestId: 2 });
  await flushNextTimer();
  const beforeCancel = posted.filter((m) => m.type === 'scan-preview' && m.requestId === 2).length;
  assert.equal(beforeCancel, 1);
  send({ type: 'scan-page', requestId: 3 });
  await flushAllTimers();
  const afterCancelReq2 = posted.filter((m) => m.type === 'scan-preview' && m.requestId === 2).length;
  const req3Previews = posted.filter((m) => m.type === 'scan-preview' && m.requestId === 3).length;
  assert.equal(afterCancelReq2, 1, 'stale batch must not post any previews after a newer scan-page arrives');
  assert.equal(req3Previews, 26, 'newer scan-page batch completes normally');

  // 4. Disconnecting the port aborts any pending deferred still batch.
  posted.length = 0;
  send({ type: 'scan-page', requestId: 4 });
  for (const fn of discListeners) fn();
  await flushAllTimers();
  assert.equal(posted.filter((m) => m.type === 'scan-preview' && m.requestId === 4).length, 0);
});

async function withSidepanelPickerHarness(queryTag, fn) {
  const savedGlobals = new Map();
  const setGlobal = (key, value) => {
    if (!savedGlobals.has(key)) savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };

  class MockClassList {
    constructor() { this.set = new Set(); }
    add(...cls) { for (const c of cls) this.set.add(c); }
    remove(...cls) { for (const c of cls) this.set.delete(c); }
    toggle(c, force) {
      const next = force === undefined ? !this.set.has(c) : !!force;
      if (next) this.set.add(c); else this.set.delete(c);
      return next;
    }
    contains(c) { return this.set.has(c); }
  }

  class MockEl {
    constructor(tag, id = '') {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.dataset = {};
      this.style = { setProperty() {} };
      this.classList = new MockClassList();
      this.attrs = new Map();
      this.listeners = new Map();
      this.children = [];
      this.parentNode = null;
      this.isConnected = true;
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.textContent = '';
      this.value = '';
      this.offsetHeight = 80;
    }
    get src() { return this.attrs.get('src') || ''; }
    set src(v) { this.attrs.set('src', String(v)); }
    get firstElementChild() { return this.children[0] || null; }
    get nextElementSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return i >= 0 ? this.parentNode.children[i + 1] || null : null;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(ev) {
      for (const fn of this.listeners.get(ev.type) || []) fn(ev);
    }
    click() { this.dispatchEvent({ type: 'click', target: this, stopPropagation() {}, preventDefault() {} }); }
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      child.isConnected = true;
      if (!ref) this.children.push(child);
      else {
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
      }
      return child;
    }
    append(...nodes) {
      for (const n of nodes) this.insertBefore(n, null);
    }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
      this.isConnected = false;
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) c.remove();
      for (const n of nodes) this.append(n);
    }
    contains(el) {
      if (el === this) return true;
      return this.children.some((c) => c.contains?.(el));
    }
    closest() { return null; }
    matches() { return false; }
    load() {}
    querySelector(sel) { return this._parts?.[sel] || null; }
    cloneNode() {
      const li = new MockEl('li');
      const btn = new MockEl('button');
      const img = new MockEl('img');
      const video = new MockEl('video');
      const checkbox = new MockEl('input');
      const info = new MockEl('span');
      const retry = new MockEl('button');
      const fname = new MockEl('span');
      const num = new MockEl('span');
      const nameEl = new MockEl('span');
      const detailsEl = new MockEl('span');
      const badgeEl = new MockEl('span');
      li.append(btn);
      btn.append(img, nameEl, detailsEl, badgeEl);
      li._parts = {
        '.picker-item-btn': btn,
        img,
        video,
        'input[type=checkbox]': checkbox,
        '.info': info,
        '.retry': retry,
        '.fname': fname,
        '.num': num,
        '.picker-name': nameEl,
        '.picker-details': detailsEl,
        '.picker-badge': badgeEl,
      };
      return li;
    }
  }

  const byId = new Map();
  const makeEl = (tag, id) => { const el = new MockEl(tag, id); byId.set(id, el); return el; };
  for (const id of [
    'counts', 'source', 'use-all', 'use-all-label', 'grid-section', 'grid', 'empty',
    'toggle-all', 'reset-order', 'prefix', 'separator', 'name-preview', 'name-warning',
    'folder-name', 'folder-hint', 'choose-folder', 'numbering-button', 'numbering',
    'actions', 'download', 'progress', 'progress-bar', 'progress-fill', 'progress-text',
    'conflict-dialog', 'conflict-text', 'conflict-list', 'conflict-continue',
    'summary-dialog', 'summary-title', 'summary-text', 'summary-list',
    'vsco', 'vsco-title', 'vsco-hint', 'vsco-collect', 'vsco-cancel', 'vsco-exit',
    'vsco-status', 'vsco-note', 'picks', 'picks-clear',
    'page-picker', 'page-picker-toggle', 'page-picker-refresh', 'page-picker-unavailable',
    'page-picker-status', 'page-picker-panel', 'page-picker-list',
  ]) makeEl('div', id);
  const tileTemplate = makeEl('template', 'tile-template');
  tileTemplate.content = { firstElementChild: new MockEl('li') };
  const pickerItemTemplate = makeEl('template', 'picker-item-template');
  pickerItemTemplate.content = { firstElementChild: new MockEl('li') };
  const startRadios = [0, 1].map((v) => Object.assign(new MockEl('input'), { name: 'start', value: String(v), checked: v === 1 }));
  const digitRadios = [1, 2, 3].map((v) => Object.assign(new MockEl('input'), { name: 'digits', value: String(v), checked: v === 2 }));

  let currentTabs = [{ id: 10, windowId: 1, index: 0, highlighted: true, active: true, status: 'complete', url: 'https://site.example/feed', title: 'Feed' }];
  let onUpdated = null;
  let onActivated = null;
  let onHighlighted = null;
  let onConnect = null;

  const sessionStore = new Map();
  const removedSessionKeys = [];
  let sessionSetGate = null;

  try {
    setGlobal('document', {
      activeElement: null,
      body: new MockEl('body'),
      documentElement: new MockEl('html'),
      getElementById: (id) => byId.get(id) || null,
      querySelector: (sel) => {
        const m1 = /^input\[name=(start|digits)\]\[value="(\d+)"\]$/.exec(sel);
        if (m1) return (m1[1] === 'start' ? startRadios : digitRadios).find((r) => r.value === m1[2]) || null;
        const m2 = /^input\[name=(start|digits)\]:checked$/.exec(sel);
        if (m2) return (m2[1] === 'start' ? startRadios : digitRadios).find((r) => r.checked) || null;
        return null;
      },
      querySelectorAll: (sel) => (sel.includes('input[name=start]') ? [...startRadios, ...digitRadios] : []),
      addEventListener: () => {},
      createElement: (tag) => new MockEl(tag),
    });
    setGlobal('Option', class Option extends MockEl {
      constructor(label, value) { super('option'); this.label = label; this.value = value; }
    });
    setGlobal('ResizeObserver', class { observe() {} });
    setGlobal('location', { search: '?windowId=1' });
    setGlobal('window', globalThis);
    setGlobal('addEventListener', () => {});
    setGlobal('requestAnimationFrame', (cb) => { queueMicrotask(() => cb(0)); return 1; });
    setGlobal('cancelAnimationFrame', () => {});
    setGlobal('innerHeight', 700);
    setGlobal('getComputedStyle', () => ({ fontSize: '16px' }));
    setGlobal('indexedDB', {
      open: () => {
        const req = {};
        queueMicrotask(() => req.onerror?.());
        return req;
      },
    });
    setGlobal('chrome', {
      windows: { getCurrent: async () => ({ id: 1 }) },
      storage: {
        local: {
          get: async () => ({ settings: { prefix: 'House', separator: '_', start: 1, digits: 2 } }),
          set: async () => {},
        },
        session: {
          get: async (key) => ({ [key]: sessionStore.get(key) }),
          set: async (obj) => {
            if (sessionSetGate) await sessionSetGate;
            for (const [k, v] of Object.entries(obj)) sessionStore.set(k, v);
          },
          remove: async (keys) => {
            for (const k of Array.isArray(keys) ? keys : [keys]) {
              sessionStore.delete(k);
              removedSessionKeys.push(k);
            }
          },
        },
      },
      tabs: {
        query: async () => currentTabs,
        get: async (id) => currentTabs.find((t) => t.id === id),
        onHighlighted: { addListener: (fn) => { onHighlighted = fn; } },
        onActivated: { addListener: (fn) => { onActivated = fn; } },
        onCreated: { addListener: () => {} },
        onMoved: { addListener: () => {} },
        onAttached: { addListener: () => {} },
        onDetached: { addListener: () => {} },
        onRemoved: { addListener: () => {} },
        onUpdated: { addListener: (fn) => { onUpdated = fn; } },
      },
      scripting: {
        executeScript: async () => [{ result: null }],
        unregisterContentScripts: async () => {},
        registerContentScripts: async () => {},
      },
      runtime: {
        id: 'test-ext',
        lastError: null,
        getURL: (p) => `chrome-extension://test-ext/${p}`,
        onConnect: { addListener: (fn) => { onConnect = fn; } },
      },
    });

    await import(`../extension/sidepanel/sidepanel.js?${queryTag}`);
    await sleepMs(60);

    const portMessages = [];
    const portListeners = [];
    const discListeners = [];
    const port = {
      name: 'tid-collect',
      sender: { tab: { id: 10, windowId: 1, url: 'https://site.example/feed' } },
      postMessage: (m) => portMessages.push(m),
      onMessage: { addListener: (fn) => portListeners.push(fn) },
      onDisconnect: { addListener: (fn) => discListeners.push(fn) },
      disconnect() {},
    };
    const emitPort = (msg) => { for (const fn of portListeners) fn(msg); };
    onConnect(port);

    await fn({
      byId,
      portMessages,
      emitPort,
      discListeners,
      sessionStore,
      removedSessionKeys,
      setSessionSetGate: (promise) => { sessionSetGate = promise; },
      setCurrentTabs: (tabs) => { currentTabs = tabs; },
      onUpdated: (...args) => onUpdated(...args),
      onActivated: (...args) => onActivated(...args),
      onHighlighted: (...args) => onHighlighted(...args),
    });

    for (const fn of discListeners) fn();
  } finally {
    for (const [key, desc] of savedGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
}

test('sidepanel: scan-preview updates thumbnails in place, ignores stale/disconnected updates, and debounces same-document onUpdated rescans', async () => {
  await withSidepanelPickerHarness('picker-preview-debounce', async ({
    byId, portMessages, emitPort, removedSessionKeys, setCurrentTabs, onUpdated, onActivated, onHighlighted,
  }) => {
    const tokenKeyOf = (addr) => `preview-token:${new URL(addr, 'https://extension.invalid').searchParams.get('token')}`;

    // 1. Open picker -> sends scan-page.
    byId.get('page-picker-toggle').click();
    await sleepMs(10);
    const firstScan = portMessages.find((m) => m.type === 'scan-page');
    assert.ok(firstScan, 'opening picker sends scan-page');

    // Deliver scan-result with a posterless video and two poster videos (for fallback-before-error and fallback-after-error checks).
    emitPort({
      type: 'scan-result',
      requestId: firstScan.requestId,
      items: [
        { id: 'page-item-1', kind: 'video', previewUrl: '', name: 'Clip 1', accessibleLabel: 'Clip 1', width: 640, height: 360, inViewport: true, picked: false, badge: '', pickedUrl: '', candidateUrls: ['https://cdn.example/c1.mp4'] },
        { id: 'page-item-2', kind: 'video', previewUrl: 'https://cdn.example/poster-a.jpg', name: 'Clip 2', accessibleLabel: 'Clip 2', width: 640, height: 360, inViewport: true, picked: false, badge: '', pickedUrl: '', candidateUrls: ['https://cdn.example/c2.mp4'] },
        { id: 'page-item-3', kind: 'video', previewUrl: 'https://cdn.example/poster-b.jpg', name: 'Clip 3', accessibleLabel: 'Clip 3', width: 640, height: 360, inViewport: true, picked: false, badge: '', pickedUrl: '', candidateUrls: ['https://cdn.example/c3.mp4'] },
      ],
      total: 3,
      truncated: false,
      scanLimitReached: false,
    });
    await sleepMs(10);
    const listEl = byId.get('page-picker-list');
    assert.equal(listEl.children.length, 3);
    const liBefore = listEl.children[0];
    const imgEl = liBefore.querySelector('img');
    const posterImgA = listEl.children[1].querySelector('img');
    const posterImgB = listEl.children[2].querySelector('img');
    assert.equal(imgEl.hasAttribute('src'), false, 'posterless video starts without img src');
    const initialPosterSrcA = posterImgA.src;
    const initialPosterSrcB = posterImgB.src;
    assert.ok(initialPosterSrcA && !/^data:/i.test(initialPosterSrcA), 'poster video starts with poster src');

    // Stale requestId and non-data: URLs in scan-preview are ignored.
    emitPort({ type: 'scan-preview', requestId: firstScan.requestId + 99, id: 'page-item-1', previewUrl: 'data:image/jpeg;base64,STALE' });
    emitPort({ type: 'scan-preview', requestId: firstScan.requestId, id: 'page-item-1', previewUrl: 'https://cdn.example/not-allowed-in-scan-preview.jpg' });
    assert.equal(imgEl.hasAttribute('src'), false, 'stale requestId and http(s) scan-preview must be ignored');

    // Matching requestId updates img.src in place without re-rendering list.
    emitPort({ type: 'scan-preview', requestId: firstScan.requestId, id: 'page-item-1', previewUrl: 'data:image/jpeg;base64,FRESH' });
    assert.equal(listEl.children[0], liBefore, 'scan-preview updates img in place without replacing li');
    assert.equal(imgEl.src, 'data:image/jpeg;base64,FRESH');

    // Poster video Case A: poster fails BEFORE scan-preview arrives -> removes src, then applies fallback still and revokes replaced poster token.
    posterImgA.dispatchEvent({ type: 'error' });
    assert.equal(posterImgA.hasAttribute('src'), false, 'failed poster removes src before fallback arrives');
    emitPort({ type: 'scan-preview', requestId: firstScan.requestId, id: 'page-item-2', previewUrl: 'data:image/jpeg;base64,FALLBACK_A' });
    await sleepMs(10);
    assert.equal(posterImgA.src, 'data:image/jpeg;base64,FALLBACK_A', 'fallback still applies when poster already failed');
    assert.ok(removedSessionKeys.includes(tokenKeyOf(initialPosterSrcA)), 'replacing failed poster in handleScanPreview must revoke its preview token');

    // Poster video Case B: scan-preview arrives BEFORE poster fails -> keeps poster until error, then switches to fallback still and revokes replaced poster token.
    emitPort({ type: 'scan-preview', requestId: firstScan.requestId, id: 'page-item-3', previewUrl: 'data:image/jpeg;base64,FALLBACK_B' });
    assert.equal(posterImgB.src, initialPosterSrcB, 'scan-preview must not overwrite a loading/loaded poster');
    posterImgB.dispatchEvent({ type: 'error' });
    await sleepMs(10);
    assert.equal(posterImgB.src, 'data:image/jpeg;base64,FALLBACK_B', 'poster error switches to stored fallback still');
    assert.ok(removedSessionKeys.includes(tokenKeyOf(initialPosterSrcB)), 'replacing failed poster in error handler must revoke its preview token');

    // Disconnected img element is ignored.
    imgEl.isConnected = false;
    emitPort({ type: 'scan-preview', requestId: firstScan.requestId, id: 'page-item-1', previewUrl: 'data:image/jpeg;base64,DETACHED' });
    assert.equal(imgEl.src, 'data:image/jpeg;base64,FRESH', 'disconnected img must not be updated');
    imgEl.isConnected = true;

    // 2. Rapid same-document onUpdated events coalesce into a single debounced scan-page.
    portMessages.length = 0;
    for (let i = 1; i <= 5; i++) {
      onUpdated(10, { url: `https://site.example/feed#post-${i}` }, {
        id: 10, windowId: 1, active: true, status: 'complete', url: `https://site.example/feed#post-${i}`,
      });
    }
    assert.equal(portMessages.filter((m) => m.type === 'scan-page').length, 0, 'rapid same-document updates must be debounced');
    await sleepMs(320);
    const coalescedScans = portMessages.filter((m) => m.type === 'scan-page');
    assert.equal(coalescedScans.length, 1, 'rapid same-document updates must coalesce into a single scan-page');
    emitPort({
      type: 'scan-result',
      requestId: coalescedScans[0].requestId,
      items: [
        { id: 'page-item-1', kind: 'video', previewUrl: '', name: 'Clip 1', accessibleLabel: 'Clip 1', width: 640, height: 360, inViewport: true, picked: false, badge: '', pickedUrl: '', candidateUrls: ['https://cdn.example/c1.mp4'] },
      ],
      total: 1,
      truncated: false,
      scanLimitReached: false,
    });
    await sleepMs(10);

    // 3. Manual Refresh list clears pending debounce timer.
    portMessages.length = 0;
    onUpdated(10, { url: 'https://site.example/feed#refresh-cancel' }, {
      id: 10, windowId: 1, active: true, status: 'complete', url: 'https://site.example/feed#refresh-cancel',
    });
    byId.get('page-picker-refresh').click();
    await sleepMs(10);
    const refreshScansImmediate = portMessages.filter((m) => m.type === 'scan-page');
    assert.equal(refreshScansImmediate.length, 1, 'Refresh list scans immediately');
    emitPort({ type: 'scan-result', requestId: refreshScansImmediate[0].requestId, items: [], total: 0, truncated: false, scanLimitReached: false });
    await sleepMs(320);
    assert.equal(portMessages.filter((m) => m.type === 'scan-page').length, 1, 'pending debounce timer must not fire after Refresh list');

    // 4. Closing picker clears pending debounce timer.
    portMessages.length = 0;
    onUpdated(10, { url: 'https://site.example/feed#close-cancel' }, {
      id: 10, windowId: 1, active: true, status: 'complete', url: 'https://site.example/feed#close-cancel',
    });
    byId.get('page-picker-toggle').click(); // close
    await sleepMs(320);
    assert.equal(portMessages.filter((m) => m.type === 'scan-page').length, 0, 'closing picker must clear pending debounce timer');

    // Reopen picker for next check.
    byId.get('page-picker-toggle').click();
    await sleepMs(10);
    const reopenScan = portMessages.find((m) => m.type === 'scan-page');
    emitPort({ type: 'scan-result', requestId: reopenScan.requestId, items: [], total: 0, truncated: false, scanLimitReached: false });
    await sleepMs(10);

    // 5. Cross-document navigation (status: loading) clears pending debounce timer.
    portMessages.length = 0;
    onUpdated(10, { url: 'https://site.example/feed#pre-nav' }, {
      id: 10, windowId: 1, active: true, status: 'complete', url: 'https://site.example/feed#pre-nav',
    });
    onUpdated(10, { url: 'https://site.example/other', status: 'loading' }, {
      id: 10, windowId: 1, active: true, status: 'loading', url: 'https://site.example/other',
    });
    await sleepMs(320);
    assert.equal(portMessages.filter((m) => m.type === 'scan-page').length, 0, 'cross-document navigation must clear pending debounce timer');

    // 6. Active tab change clears pending debounce timer.
    portMessages.length = 0;
    onUpdated(10, { url: 'https://site.example/feed#pre-switch' }, {
      id: 10, windowId: 1, active: true, status: 'complete', url: 'https://site.example/feed#pre-switch',
    });
    setCurrentTabs([
      { id: 10, windowId: 1, index: 0, highlighted: false, active: false, status: 'complete', url: 'https://site.example/feed', title: 'Feed' },
      { id: 11, windowId: 1, index: 1, highlighted: true, active: true, status: 'complete', url: 'chrome://settings', title: 'Settings' },
    ]);
    onActivated({ tabId: 11, windowId: 1 });
    onHighlighted({ windowId: 1 });
    await sleepMs(320);
    assert.equal(portMessages.filter((m) => m.type === 'scan-page').length, 0, 'switching active tab must clear pending debounce timer');
  });
});

test('sidepanel: Pick from page starts disabled, so a click before the panel is ready is not lost', () => {
  const html = readFileSync(new URL('../extension/sidepanel/sidepanel.html', import.meta.url), 'utf8');
  const button = /<button[^>]*\bid="page-picker-toggle"[^>]*>/.exec(html)?.[0];
  assert.ok(button, 'the Pick from page button is in sidepanel.html');
  assert.match(button, /\sdisabled(?=[\s>])/);
});

test('sidepanel: expanded Pick from page toggle keeps primary hover contrast and forced-colors styling', () => {
  const css = readFileSync(new URL('../extension/sidepanel/sidepanel.css', import.meta.url), 'utf8');
  const hoverRule = /\.page-picker-toggle\[aria-expanded="true"\]:hover:not\(:disabled\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(hoverRule, 'expanded hover rule exists in sidepanel.css');
  assert.match(hoverRule[1], /background:\s*var\(--color-primary\)/);
  assert.match(hoverRule[1], /color:\s*var\(--color-on-primary\)/);
  assert.match(hoverRule[1], /opacity:\s*0\.9\b/);

  const forcedColorsIdx = css.indexOf('@media (forced-colors: active)');
  assert.ok(forcedColorsIdx >= 0, 'forced-colors media query exists');
  const forcedColorsBlock = css.slice(forcedColorsIdx);
  const forcedHoverRule = /\.page-picker-toggle\[aria-expanded="true"\]:hover:not\(:disabled\)\s*\{([^}]*)\}/.exec(forcedColorsBlock);
  assert.ok(forcedHoverRule, 'expanded hover rule is also covered under forced-colors: active');
  assert.match(forcedHoverRule[1], /background:\s*Highlight\b/);
  assert.match(forcedHoverRule[1], /color:\s*HighlightText\b/);
  assert.match(forcedHoverRule[1], /border-color:\s*Highlight\b/);
  assert.match(forcedHoverRule[1], /opacity:\s*1\b/);
});

test('sidepanel: scan-preview arriving before list renders is queued and applied after renderPagePickerList', async () => {
  await withSidepanelPickerHarness('picker-preview-before-list', async ({
    byId, portMessages, emitPort, removedSessionKeys, setSessionSetGate,
  }) => {
    const tokenKeyOf = (addr) => `preview-token:${new URL(addr, 'https://extension.invalid').searchParams.get('token')}`;

    // Open picker -> starts scan #1.
    byId.get('page-picker-toggle').click();
    await sleepMs(10);
    const scan1 = portMessages.find((m) => m.type === 'scan-page');
    assert.ok(scan1, 'opening picker sends scan-page');

    // Hold pickerPreviewUrl() in handleScanResult() so scan-preview messages arrive before the list renders.
    let releasePreviews;
    setSessionSetGate(new Promise((resolve) => { releasePreviews = resolve; }));

    emitPort({
      type: 'scan-result',
      requestId: scan1.requestId,
      items: [
        { id: 'page-item-1', kind: 'video', previewUrl: '', name: 'Clip 1', accessibleLabel: 'Clip 1', width: 640, height: 360, inViewport: true, picked: false, badge: '', pickedUrl: '', candidateUrls: ['https://cdn.example/c1.mp4'] },
        { id: 'page-item-2', kind: 'video', previewUrl: 'https://cdn.example/poster-early.jpg', name: 'Clip 2', accessibleLabel: 'Clip 2', width: 640, height: 360, inViewport: true, picked: false, badge: '', pickedUrl: '', candidateUrls: ['https://cdn.example/c2.mp4'] },
      ],
      total: 2,
      truncated: false,
      scanLimitReached: false,
    });

    const listEl = byId.get('page-picker-list');
    assert.equal(listEl.children.length, 0, 'list has not rendered yet while preview tokens are registering');

    // Both stills arrive while handleScanResult() is still awaiting pickerPreviewUrl().
    emitPort({ type: 'scan-preview', requestId: scan1.requestId, id: 'page-item-1', previewUrl: 'data:image/jpeg;base64,EARLY_1' });
    emitPort({ type: 'scan-preview', requestId: scan1.requestId, id: 'page-item-2', previewUrl: 'data:image/jpeg;base64,EARLY_2' });

    // Release preview token registration so handleScanResult() finishes and renders the list.
    setSessionSetGate(null);
    releasePreviews();
    await sleepMs(20);

    assert.equal(listEl.children.length, 2, 'list renders after preview addresses resolve');
    const img1 = listEl.children[0].querySelector('img');
    const img2 = listEl.children[1].querySelector('img');
    assert.equal(img1.src, 'data:image/jpeg;base64,EARLY_1', 'queued still for posterless video is applied right after renderPagePickerList');
    const posterSrc2 = img2.src;
    assert.ok(posterSrc2 && !/^data:/i.test(posterSrc2), 'queued still for poster video does not overwrite poster before error');

    // If the poster then fails, the queued fallback still is applied and the poster token is revoked.
    img2.dispatchEvent({ type: 'error' });
    await sleepMs(10);
    assert.equal(img2.src, 'data:image/jpeg;base64,EARLY_2', 'poster error uses queued fallback still');
    assert.ok(removedSessionKeys.includes(tokenKeyOf(posterSrc2)), 'poster error revokes replaced preview token');

    // Starting a new scan clears any unapplied queued stills from an interrupted scan.
    portMessages.length = 0;
    let releaseScan2;
    setSessionSetGate(new Promise((resolve) => { releaseScan2 = resolve; }));
    byId.get('page-picker-refresh').click();
    await sleepMs(10);
    const scan2 = portMessages.find((m) => m.type === 'scan-page');
    assert.ok(scan2, 'Refresh list sends a new scan-page');
    emitPort({ type: 'scan-preview', requestId: scan2.requestId, id: 'page-item-1', previewUrl: 'data:image/jpeg;base64,STALE_QUEUED' });

    // Close and reopen picker to start scan #3 before scan #2 completes.
    byId.get('page-picker-toggle').click();
    setSessionSetGate(null);
    releaseScan2();
    await sleepMs(10);
    portMessages.length = 0;
    byId.get('page-picker-toggle').click();
    await sleepMs(10);
    const scan3 = portMessages.find((m) => m.type === 'scan-page');
    emitPort({
      type: 'scan-result',
      requestId: scan3.requestId,
      items: [
        { id: 'page-item-1', kind: 'video', previewUrl: '', name: 'Clip 1', accessibleLabel: 'Clip 1', width: 640, height: 360, inViewport: true, picked: false, badge: '', pickedUrl: '', candidateUrls: ['https://cdn.example/c1.mp4'] },
      ],
      total: 1,
      truncated: false,
      scanLimitReached: false,
    });
    await sleepMs(20);
    assert.equal(listEl.children[0].querySelector('img').hasAttribute('src'), false, 'new scan must not apply queued stills from an earlier scan');
  });
});

// ------------------------------------------------------------ joining a streamed video's files

async function createMuxTestFixtures() {
  const {
    Output, Mp4OutputFormat, BufferTarget, EncodedVideoPacketSource, EncodedAudioPacketSource,
    EncodedPacket,
  } = await import('../extension/vendor/mediabunny/mediabunny.min.mjs');

  const makeVideoMp4 = async () => {
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
    const source = new EncodedVideoPacketSource('vp9');
    output.addVideoTrack(source);
    await output.start();
    await source.add(new EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x00, 0x01]), 'key', 0, 0.5), {
      decoderConfig: { codec: 'vp09.00.10.08', codedWidth: 64, codedHeight: 64 },
    });
    await source.add(new EncodedPacket(new Uint8Array([0x86, 0x00, 0x01, 0x02]), 'delta', 0.5, 0.5));
    await output.finalize();
    return new Uint8Array(target.buffer);
  };

  const makeAudioMp4 = async () => {
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
    const source = new EncodedAudioPacketSource('aac');
    output.addAudioTrack(source);
    await output.start();
    await source.add(new EncodedPacket(new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]), 'key', 0, 0.5), {
      decoderConfig: { codec: 'mp4a.40.2', numberOfChannels: 1, sampleRate: 44100, description: new Uint8Array([0x12, 0x08]) },
    });
    await source.add(new EncodedPacket(new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]), 'key', 0.5, 0.5));
    await output.finalize();
    return new Uint8Array(target.buffer);
  };

  const makeRangeFetch = (bytes) => async (_url, init = {}) => {
    if (init.signal?.aborted) throw init.signal.reason ?? new DOMException('Aborted', 'AbortError');
    const range = init.headers && (typeof init.headers.get === 'function' ? init.headers.get('Range') : init.headers.Range || init.headers.range);
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), bytes.length - 1) : bytes.length - 1;
      const slice = bytes.subarray(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          'content-range': `bytes ${start}-${end}/${bytes.length}`,
          'content-length': String(slice.length),
          'accept-ranges': 'bytes',
        },
      });
    }
    return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length), 'accept-ranges': 'bytes' } });
  };

  const makeMemoryWritable = () => {
    let buf = new Uint8Array(0);
    const writable = new WritableStream({
      write(chunk) {
        if (chunk instanceof Uint8Array) {
          const next = new Uint8Array(buf.length + chunk.length);
          next.set(buf, 0);
          next.set(chunk, buf.length);
          buf = next;
        } else if (chunk && chunk.type === 'write') {
          const data = chunk.data instanceof Uint8Array ? chunk.data : new Uint8Array(chunk.data);
          const pos = chunk.position ?? buf.length;
          const end = pos + data.length;
          if (end > buf.length) {
            const next = new Uint8Array(end);
            next.set(buf, 0);
            buf = next;
          }
          buf.set(data, pos);
        }
      },
    });
    return { writable, bytes: () => buf };
  };

  return {
    videoBytes: await makeVideoMp4(),
    audioBytes: await makeAudioMp4(),
    makeRangeFetch,
    makeMemoryWritable,
  };
}

async function withMuxWorkerUrl(fn) {
  const key = Symbol.for('mediabunny:workerUrl');
  const had = Object.prototype.hasOwnProperty.call(globalThis, key);
  const prev = globalThis[key];
  globalThis[key] = 'file:///dev/null';
  try {
    return await fn();
  } finally {
    if (had) globalThis[key] = prev;
    else delete globalThis[key];
  }
}

test('mux: joinTracks asks for both files at once, and the picture is the first track even when the sound answers first', async () => {
  await withMuxWorkerUrl(async () => {
    const { joinTracks } = await import('../extension/lib/mux.js');
    const { Input, BufferSource, ALL_FORMATS } = await import('../extension/vendor/mediabunny/mediabunny.min.mjs');
    const { videoBytes, audioBytes, makeRangeFetch, makeMemoryWritable } = await createMuxTestFixtures();
    const videoFetch = makeRangeFetch(videoBytes);
    const audioFetch = makeRangeFetch(audioBytes);
    const events = [];
    const { writable, bytes } = makeMemoryWritable();
    await joinTracks({
      video: 'https://cdn.example/video.mp4',
      audio: 'https://cdn.example/audio.mp4',
      fetchVideo: async (url, init) => {
        await new Promise((r) => setTimeout(r, 50));
        events.push('picture answered');
        return videoFetch(url, init);
      },
      fetchAudio: async (url, init) => {
        events.push('sound asked for');
        return audioFetch(url, init);
      },
    })(writable);
    assert.equal(events[0], 'sound asked for', 'the sound is asked for while the picture is on its way');
    const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(bytes()) });
    try {
      assert.deepEqual((await input.getTracks()).map((t) => t.type), ['video', 'audio']);
    } finally {
      input.dispose();
    }
  });
});

test('mux: joinTracks cancels both tracks without retrying when caller signal aborts before or during init', async () => {
  await withMuxWorkerUrl(async () => {
    const { joinTracks } = await import('../extension/lib/mux.js');
    const { makeMemoryWritable } = await createMuxTestFixtures();

    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      // Pre-aborted caller signal.
      const preAborted = new AbortController();
      preAborted.abort(new DOMException('Stalled', 'TimeoutError'));
      let preCalls = 0;
      const preFetch = async (_url, init) => {
        preCalls += 1;
        assert.equal(init.signal?.aborted, true, 'pre-aborted signal must propagate to fetch');
        throw init.signal.reason;
      };
      await assert.rejects(
        () => joinTracks({
          video: 'https://cdn.example/v-pre.mp4',
          audio: 'https://cdn.example/a-pre.mp4',
          fetchVideo: preFetch,
          fetchAudio: preFetch,
          signal: preAborted.signal,
        })(makeMemoryWritable().writable),
      );
      assert.equal(preCalls, 2, 'pre-aborted fetches must not retry');

      // Caller signal aborts mid-init while both fetches are pending.
      const midAbort = new AbortController();
      let started = 0;
      let midCalls = 0;
      const signals = [];
      const midFetch = async (_url, init) => {
        midCalls += 1;
        signals.push(init.signal);
        if (++started === 2) {
          queueMicrotask(() => midAbort.abort(new DOMException('Stalled', 'TimeoutError')));
        }
        return new Promise((_resolve, reject) => {
          const onAbort = () => reject(init.signal.reason ?? new DOMException('Aborted', 'AbortError'));
          if (init.signal.aborted) onAbort();
          else init.signal.addEventListener('abort', onAbort, { once: true });
        });
      };
      await assert.rejects(
        () => joinTracks({
          video: 'https://cdn.example/v-mid.mp4',
          audio: 'https://cdn.example/a-mid.mp4',
          fetchVideo: midFetch,
          fetchAudio: midFetch,
          signal: midAbort.signal,
        })(makeMemoryWritable().writable),
      );
      assert.equal(signals.length, 2, 'both tracks must have started before abort');
      assert.equal(signals.every((s) => s.aborted), true, 'both track signals must abort on caller abort');
      assert.equal(midCalls, 2, 'caller-aborted fetches must not retry');

      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(unhandled, [], 'must not leak unhandled promise rejections on caller abort');
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

test('mux: joinTracks preserves missing video/audio track validation errors', async () => {
  await withMuxWorkerUrl(async () => {
    const { joinTracks } = await import('../extension/lib/mux.js');
    const { videoBytes, audioBytes, makeRangeFetch, makeMemoryWritable } = await createMuxTestFixtures();

    await assert.rejects(
      () => joinTracks({
        video: 'https://cdn.example/audio-only.mp4',
        audio: 'https://cdn.example/audio.mp4',
        fetchVideo: makeRangeFetch(audioBytes),
        fetchAudio: makeRangeFetch(audioBytes),
      })(makeMemoryWritable().writable),
      /The video file has no picture/,
    );

    await assert.rejects(
      () => joinTracks({
        video: 'https://cdn.example/video.mp4',
        audio: 'https://cdn.example/video-only.mp4',
        fetchVideo: makeRangeFetch(videoBytes),
        fetchAudio: makeRangeFetch(videoBytes),
      })(makeMemoryWritable().writable),
      /The audio file has no sound/,
    );
  });
});

// ------------------------------------------------------------ streamed video: both files checked at once

test('loader: loadVideoParts checks the picture and sound files at the same time', async () => {
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const origFetch = globalThis.fetch;
  const started = [];
  let bothStarted;
  const gate = new Promise((resolve) => { bothStarted = resolve; });
  globalThis.fetch = async (url) => {
    started.push(String(url));
    if (started.length === 2) bothStarted();
    // Neither file answers until both were asked for.
    await withTimeout(gate, 2000);
    return new Response(mp4, { headers: { 'content-type': 'video/mp4', 'content-length': '500' } });
  };
  try {
    const page = { id: 2001, url: 'https://open-site.example/watch' };
    const res = await loadVideoParts('https://open-cdn.example/v1.mp4', 'https://open-cdn.example/a1.mp4', page);
    assert.equal(res.status, 'ready', res.reason);
    assert.equal(res.size, 1000);
    assert.equal(res.audioUrl, 'https://open-cdn.example/a1.mp4');
    assert.deepEqual(started, ['https://open-cdn.example/v1.mp4', 'https://open-cdn.example/a1.mp4']);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('loader: loadVideoParts keeps video error precedence over audio errors and revokes orphaned audio preview tokens', async () => {
  const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const origFetch = globalThis.fetch;
  const prevChrome = globalThis.chrome;
  const page = { id: 2020, url: 'https://err-site.example/watch' };
  const removedKeys = [];
  const storedKeys = [];
  const sessionStore = new Map();

  globalThis.chrome = {
    storage: {
      session: {
        async get(key) { return { [key]: sessionStore.get(key) }; },
        async set(obj) {
          for (const [k, v] of Object.entries(obj)) {
            sessionStore.set(k, v);
            storedKeys.push(k);
          }
        },
        async remove(keys) {
          for (const k of Array.isArray(keys) ? keys : [keys]) {
            sessionStore.delete(k);
            removedKeys.push(k);
          }
        },
      },
    },
  };

  try {
    // 1. Video fails (404), audio succeeds -> returns video error and revokes audio's preview token.
    globalThis.fetch = async (url) => {
      if (String(url).includes('audio')) {
        return Object.defineProperty(
          new Response(mp4, { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': '24' } }),
          'url',
          { value: String(url) },
        );
      }
      return new Response('missing', { status: 404, statusText: 'Not Found' });
    };
    const r1 = await loadVideoParts(
      'https://err-cdn.example/video-fail.mp4',
      'https://err-cdn.example/audio-ok.mp4',
      page,
    );
    assert.equal(r1.status, 'error');
    assert.match(r1.reason, /404/);
    assert.doesNotMatch(r1.reason, /^The audio file:/);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(storedKeys.length, 1, 'audio probe registered one preview token');
    assert.deepEqual(removedKeys, storedKeys, 'orphaned audio preview token must be revoked when video fails');

    // 2. Both video (404) and audio (500) fail -> video error wins.
    globalThis.fetch = async (url) => (
      String(url).includes('audio')
        ? new Response('boom', { status: 500, statusText: 'Server Error' })
        : new Response('missing', { status: 404, statusText: 'Not Found' })
    );
    const r2 = await loadVideoParts(
      'https://err-cdn.example/video-404.mp4',
      'https://err-cdn.example/audio-500.mp4',
      page,
    );
    assert.equal(r2.status, 'error');
    assert.match(r2.reason, /404/);
    assert.doesNotMatch(r2.reason, /^The audio file:/);
  } finally {
    globalThis.fetch = origFetch;
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('sidepanel: tile template, shared reorder popover, CSS target sizes, and ACCESSIBILITY.md meet SC 2.5.7 / 2.5.8', () => {
  const html = readFileSync(new URL('../extension/sidepanel/sidepanel.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../extension/sidepanel/sidepanel.css', import.meta.url), 'utf8');
  const a11y = readFileSync(new URL('../ACCESSIBILITY.md', import.meta.url), 'utf8');

  assert.match(html, /<button type="button" class="num-button" aria-haspopup="dialog"/);
  assert.match(html, /<div class="menu reorder-menu" id="tile-reorder-menu" popover[^>]*role="group" aria-labelledby="tile-reorder-title">/);
  for (const label of ['Move earlier', 'Move later', 'Move to first', 'Move to last', 'Position']) {
    assert.ok(html.includes(label), `reorder popover includes "${label}"`);
  }
  assert.match(html, /Click an item’s number button/);
  assert.match(css, /--icon-reorder:/);
  assert.match(css, /\.num-button\s*\{[^}]*min-width:\s*1\.5rem;[^}]*min-height:\s*1\.5rem;/s);
  assert.doesNotMatch(a11y, /Changing the order with a mouse needs dragging/);
});

test('sidepanel: shared reorder popover moves tiles, enforces boundaries, handles single-item grid, restores focus, and announces once', async () => {
  const savedGlobals = new Map();
  const setGlobal = (key, value) => {
    if (!savedGlobals.has(key)) savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };

  let activeEl = null;
  class MockClassList {
    constructor() { this.set = new Set(); }
    add(...cls) { for (const c of cls) this.set.add(c); }
    remove(...cls) { for (const c of cls) this.set.delete(c); }
    toggle(c, force) {
      const next = force === undefined ? !this.set.has(c) : !!force;
      if (next) this.set.add(c); else this.set.delete(c);
      return next;
    }
    contains(c) { return this.set.has(c); }
  }

  class MockEl {
    constructor(tag, id = '') {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.dataset = {};
      this.style = { setProperty() {} };
      this.classList = new MockClassList();
      this.attrs = new Map();
      this.listeners = new Map();
      this.children = [];
      this.parentNode = null;
      this.textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.draggable = false;
      this.title = '';
      this.value = '';
      this.offsetHeight = 80;
      this._popoverOpen = false;
    }
    get firstElementChild() { return this.children[0] || null; }
    get nextElementSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return i >= 0 ? this.parentNode.children[i + 1] || null : null;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(ev) {
      const target = ev.target || this;
      for (const fn of this.listeners.get(ev.type) || []) fn({ ...ev, target });
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this, stopPropagation() {}, preventDefault() {} });
    }
    focus() { if (!this.disabled) activeEl = this; }
    scrollIntoView() {}
    getBoundingClientRect() { return { left: 20, top: 80, right: 44, bottom: 104, width: 200, height: 150 }; }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel === '.num-button' && cur.classList.contains('num-button')) return cur;
        if (sel === '.tile' && cur.classList.contains('tile')) return cur;
        if (sel === 'button, input, label' && ['BUTTON', 'INPUT', 'LABEL'].includes(cur.tagName)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    showPopover() {
      this._popoverOpen = true;
      this.dispatchEvent({ type: 'toggle', newState: 'open', oldState: 'closed' });
    }
    hidePopover() {
      if (!this._popoverOpen) return;
      this._popoverOpen = false;
      this.dispatchEvent({ type: 'toggle', newState: 'closed', oldState: 'open' });
    }
    matches(sel) { return sel === ':popover-open' ? this._popoverOpen : false; }
    append(...nodes) { for (const n of nodes) this.insertBefore(n, null); }
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      if (!ref) this.children.push(child);
      else {
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
      }
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) c.remove();
      for (const n of nodes) this.insertBefore(n, null);
    }
    load() {}
    querySelector(sel) { return this._parts?.[sel] || null; }
    cloneNode() {
      const li = new MockEl('li');
      li.classList.add('tile');
      li.draggable = true;
      const img = new MockEl('img');
      const video = new MockEl('video');
      const checkbox = new MockEl('input'); checkbox.checked = true;
      const info = new MockEl('span');
      const retry = new MockEl('button'); retry.hidden = true;
      const fname = new MockEl('span');
      const numButton = new MockEl('button');
      numButton.classList.add('num-button');
      const num = new MockEl('span');
      numButton.append(num);
      li.append(img, video, numButton, retry, checkbox, fname, info);
      li._parts = {
        img, video, 'input[type=checkbox]': checkbox, '.info': info, '.retry': retry,
        '.fname': fname, '.num-button': numButton, '.num': num,
      };
      return li;
    }
  }

  const byId = new Map();
  const makeEl = (tag, id) => { const el = new MockEl(tag, id); byId.set(id, el); return el; };
  for (const id of [
    'counts', 'source', 'use-all', 'use-all-label', 'grid-section', 'grid', 'empty',
    'tile-reorder-menu', 'tile-reorder-item', 'reorder-earlier', 'reorder-later',
    'reorder-first', 'reorder-last', 'reorder-position',
    'toggle-all', 'reset-order', 'help-button', 'prefix', 'separator', 'name-preview', 'name-warning',
    'folder-name', 'folder-hint', 'choose-folder', 'numbering-button', 'numbering',
    'actions', 'download', 'progress', 'progress-bar', 'progress-fill', 'progress-text',
    'conflict-dialog', 'conflict-text', 'conflict-list', 'conflict-continue',
    'summary-dialog', 'summary-title', 'summary-text', 'summary-list',
    'vsco', 'vsco-title', 'vsco-hint', 'vsco-collect', 'vsco-cancel', 'vsco-exit',
    'vsco-status', 'vsco-note', 'picks', 'picks-clear',
    'page-picker', 'page-picker-toggle', 'page-picker-refresh', 'page-picker-unavailable',
    'page-picker-status', 'page-picker-panel', 'page-picker-list',
  ]) makeEl('div', id);

  const menu = byId.get('tile-reorder-menu');
  menu.append(
    byId.get('tile-reorder-item'),
    byId.get('reorder-earlier'),
    byId.get('reorder-later'),
    byId.get('reorder-first'),
    byId.get('reorder-last'),
    byId.get('reorder-position'),
  );
  const tileTemplate = makeEl('template', 'tile-template');
  tileTemplate.content = { firstElementChild: new MockEl('li') };
  const pickerItemTemplate = makeEl('template', 'picker-item-template');
  pickerItemTemplate.content = { firstElementChild: new MockEl('li') };
  const startRadios = [0, 1].map((v) => Object.assign(new MockEl('input'), { name: 'start', value: String(v), checked: v === 1 }));
  const digitRadios = [1, 2, 3].map((v) => Object.assign(new MockEl('input'), { name: 'digits', value: String(v), checked: v === 2 }));

  const bodyEl = new MockEl('body');
  const announcements = [];
  const docEl = {
    style: { setProperty() {} },
    classList: new MockClassList(),
  };

  let currentTabs = [
    { id: 1, windowId: 1, index: 0, highlighted: true, active: true, status: 'complete', url: 'https://cdn.example/a.png', title: 'Alpha' },
    { id: 2, windowId: 1, index: 1, highlighted: true, active: false, status: 'complete', url: 'https://cdn.example/b.png', title: 'Beta' },
    { id: 3, windowId: 1, index: 2, highlighted: true, active: false, status: 'complete', url: 'https://cdn.example/c.png', title: 'Gamma' },
  ];
  let onHighlighted = null;
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

  try {
    setGlobal('document', {
      documentElement: docEl,
      body: bodyEl,
      get activeElement() { return activeEl || bodyEl; },
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => {
        const el = new MockEl(tag);
        const origDesc = Object.getOwnPropertyDescriptor(el, 'textContent');
        Object.defineProperty(el, 'textContent', {
          get() { return this._txt || ''; },
          set(v) {
            this._txt = String(v ?? '');
            if (this.getAttribute('aria-live') === 'polite' && this._txt) announcements.push(this._txt);
          },
          configurable: true,
        });
        if (origDesc) el._txt = '';
        return el;
      },
      querySelector: (sel) => {
        let m = /^input\[name=start\]\[value="(\d+)"\]$/.exec(sel);
        if (m) return startRadios.find((r) => r.value === m[1]) || null;
        m = /^input\[name=digits\]\[value="(\d+)"\]$/.exec(sel);
        if (m) return digitRadios.find((r) => r.value === m[1]) || null;
        if (sel === 'input[name=start]:checked') return startRadios.find((r) => r.checked) || null;
        if (sel === 'input[name=digits]:checked') return digitRadios.find((r) => r.checked) || null;
        return null;
      },
      querySelectorAll: (sel) => (sel === 'input[name=start], input[name=digits]' ? [...startRadios, ...digitRadios] : []),
      addEventListener() {},
    });
    setGlobal('location', { search: '?windowId=1' });
    setGlobal('navigator', { platform: 'Linux', userAgent: 'Chrome', storage: { getDirectory: async () => ({}) } });
    setGlobal('innerWidth', 360);
    setGlobal('innerHeight', 700);
    setGlobal('getComputedStyle', () => ({ fontSize: '16px', overflowY: 'auto', getPropertyValue: () => '10' }));
    setGlobal('addEventListener', () => {});
    setGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    setGlobal('Option', class { constructor(label, value) { this.label = label; this.value = value; this.parentNode = null; } remove() {} });
    setGlobal('Image', class {
      constructor() { this.naturalWidth = 100; this.naturalHeight = 100; }
      async decode() {}
    });
    setGlobal('URL', Object.assign(URL, {
      createObjectURL: () => 'blob:mock',
      revokeObjectURL: () => {},
    }));
    setGlobal('requestAnimationFrame', (cb) => setTimeout(cb, 0));
    setGlobal('cancelAnimationFrame', (id) => clearTimeout(id));
    let fetchMode = 'png';
    setGlobal('fetch', async () => (fetchMode === 'png'
      ? new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      : new Response('<html>not an image</html>', { status: 200, headers: { 'content-type': 'text/html' } })));
    setGlobal('chrome', {
      windows: { getCurrent: async () => ({ id: 1 }) },
      storage: {
        local: {
          get: async () => ({ settings: { prefix: 'House', separator: '_', start: 1, digits: 2 } }),
          set: async () => {},
        },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      },
      tabs: {
        query: async () => currentTabs,
        onHighlighted: { addListener: (fn) => { onHighlighted = fn; } },
        onActivated: { addListener() {} },
        onCreated: { addListener() {} },
        onMoved: { addListener() {} },
        onAttached: { addListener() {} },
        onDetached: { addListener() {} },
        onRemoved: { addListener() {} },
        onUpdated: { addListener() {} },
      },
      scripting: {
        executeScript: async () => [],
        registerContentScripts: async () => {},
        unregisterContentScripts: async () => {},
      },
      runtime: {
        id: 'test-ext',
        onConnect: { addListener() {} },
        sendMessage: async () => ({}),
        getURL: (p) => `chrome-extension://test-ext/${p}`,
      },
    });

    await import(`../extension/sidepanel/sidepanel.js?reorder-unit=${Date.now()}`);
    await sleepMs(40);

    const grid = byId.get('grid');
    assert.equal(grid.children.length, 3, 'three tiles rendered');
    const firstTile = grid.children[0];
    const firstBtn = firstTile.querySelector('.num-button');
    assert.ok(firstBtn.classList.contains('numbered'), 'ticked ready tile has numbered class');
    assert.equal(firstTile.querySelector('.num').textContent, '1');
    assert.equal(firstBtn.getAttribute('aria-label'), '1, change save order, House_01.png, position 1 of 3.');

    // Start at 0 -> visible save number prefixes aria-label for every numbered tile (WCAG 2.5.3).
    startRadios[1].checked = false;
    startRadios[0].checked = true;
    startRadios[0].dispatchEvent({ type: 'input' });
    assert.deepEqual(
      grid.children.map((t) => [t.querySelector('.num').textContent, t.querySelector('.num-button').getAttribute('aria-label')]),
      [
        ['0', '0, change save order, House_00.png, position 1 of 3.'],
        ['1', '1, change save order, House_01.png, position 2 of 3.'],
        ['2', '2, change save order, House_02.png, position 3 of 3.'],
      ],
      'Start at 0 prefixes each numbered .num-button aria-label with its visible .num text',
    );
    startRadios[0].checked = false;
    startRadios[1].checked = true;
    startRadios[1].dispatchEvent({ type: 'input' });

    // Unticking tile 1 -> skipped tile omits number prefix, later tiles prefix with their shifted save number.
    const firstCheckbox = firstTile.querySelector('input[type=checkbox]');
    firstCheckbox.checked = false;
    firstCheckbox.dispatchEvent({ type: 'change', target: firstCheckbox });
    assert.equal(firstTile.querySelector('.num').textContent, '');
    assert.equal(firstBtn.classList.contains('numbered'), false);
    assert.equal(firstBtn.getAttribute('aria-label'), 'Change save order, Alpha, position 1 of 3.');
    assert.equal(grid.children[1].querySelector('.num').textContent, '1');
    assert.equal(
      grid.children[1].querySelector('.num-button').getAttribute('aria-label'),
      '1, change save order, House_01.png, position 2 of 3.',
    );
    assert.equal(grid.children[2].querySelector('.num').textContent, '2');
    assert.equal(
      grid.children[2].querySelector('.num-button').getAttribute('aria-label'),
      '2, change save order, House_02.png, position 3 of 3.',
    );
    firstCheckbox.checked = true;
    firstCheckbox.dispatchEvent({ type: 'change', target: firstCheckbox });

    // Open popover on slot 1 -> boundary buttons disabled, focus inside popover.
    grid.dispatchEvent({ type: 'click', target: firstBtn, preventDefault() {}, stopPropagation() {} });
    assert.equal(menu.matches(':popover-open'), true, 'clicking .num-button opens #tile-reorder-menu');
    assert.equal(byId.get('reorder-earlier').disabled, true, 'Move earlier disabled at slot 1');
    assert.equal(byId.get('reorder-first').disabled, true, 'Move to first disabled at slot 1');
    assert.equal(byId.get('reorder-later').disabled, false, 'Move later enabled at slot 1');
    assert.equal(byId.get('reorder-last').disabled, false, 'Move to last enabled at slot 1');
    assert.equal(activeEl, byId.get('reorder-later'), 'focus moves to first enabled control inside popover');

    // Move later -> slot 2, single announcement, derived names and Reset order update.
    announcements.length = 0;
    byId.get('reorder-later').click();
    await sleepMs(20);
    assert.deepEqual(grid.children.map((t) => t.dataset.key), ['tab:2', 'tab:1', 'tab:3']);
    assert.equal(byId.get('reset-order').hidden, false, 'Reset order shown after move');
    assert.equal(firstTile.querySelector('.num').textContent, '2');
    assert.equal(firstTile.querySelector('.fname').textContent, 'House_02.png');
    assert.equal(announcements.length, 1, 'announces move once');
    assert.equal(announcements[0], 'Moved to position 2 of 3, House_02.png.');

    // Move to last -> slot 3, boundary disables Move later/Move to last.
    announcements.length = 0;
    byId.get('reorder-last').click();
    await sleepMs(20);
    assert.deepEqual(grid.children.map((t) => t.dataset.key), ['tab:2', 'tab:3', 'tab:1']);
    assert.equal(byId.get('reorder-later').disabled, true, 'Move later disabled at last slot');
    assert.equal(byId.get('reorder-last').disabled, true, 'Move to last disabled at last slot');
    assert.equal(announcements.length, 1);
    assert.equal(announcements[0], 'Moved to position 3 of 3, House_03.png.');

    // Position select jump to 1.
    announcements.length = 0;
    byId.get('reorder-position').value = '1';
    byId.get('reorder-position').dispatchEvent({ type: 'change' });
    await sleepMs(20);
    assert.deepEqual(grid.children.map((t) => t.dataset.key), ['tab:1', 'tab:2', 'tab:3']);
    assert.equal(announcements.length, 1);
    assert.equal(announcements[0], 'Moved to position 1 of 3, House_01.png.');

    // Escape closes popover and restores focus to triggering .num-button.
    menu.dispatchEvent({ type: 'keydown', key: 'Escape' });
    menu.hidePopover();
    assert.equal(menu.matches(':popover-open'), false);
    assert.equal(activeEl, firstBtn, 'closing popover on Escape restores focus to triggering .num-button');

    // Activating Reset order while focused moves focus to #toggle-all and announces reset.
    grid.dispatchEvent({ type: 'keydown', target: firstBtn, altKey: true, key: 'ArrowRight', preventDefault() {} });
    assert.equal(byId.get('reset-order').hidden, false, 'Reset order visible after Alt+ArrowRight');
    announcements.length = 0;
    byId.get('reset-order').focus();
    byId.get('reset-order').click();
    await sleepMs(20);
    assert.equal(byId.get('reset-order').hidden, true, 'Reset order hides itself after activation');
    assert.equal(activeEl, byId.get('toggle-all'), 'Reset order moves focus to #toggle-all when visible');
    assert.deepEqual(announcements, ['Order reset.'], 'Reset order announces once');

    // Programmatic click on Reset order when another control has focus does not steal focus.
    grid.dispatchEvent({ type: 'keydown', target: firstBtn, altKey: true, key: 'ArrowRight', preventDefault() {} });
    assert.equal(byId.get('reset-order').hidden, false);
    byId.get('prefix').focus();
    byId.get('reset-order').click();
    assert.equal(byId.get('reset-order').hidden, true);
    assert.equal(activeEl, byId.get('prefix'), 'programmatic Reset order click preserves existing focus');

    // Single-item grid disables all popover controls.
    currentTabs = [currentTabs[0]];
    onHighlighted({ windowId: 1 });
    await sleepMs(180);
    assert.equal(grid.children.length, 1);
    grid.dispatchEvent({ type: 'click', target: firstBtn, preventDefault() {}, stopPropagation() {} });
    assert.equal(menu.matches(':popover-open'), true);
    for (const id of ['reorder-earlier', 'reorder-later', 'reorder-first', 'reorder-last', 'reorder-position']) {
      assert.equal(byId.get(id).disabled, true, `${id} disabled in single-item grid`);
    }
    menu.hidePopover();

    // When all tiles are non-toggleable (#toggle-all hidden), Reset order falls back to #help-button.
    fetchMode = 'html';
    currentTabs = [
      { id: 4, windowId: 1, index: 0, highlighted: true, active: true, status: 'complete', url: 'https://cdn.example/page-a', title: 'Page A' },
      { id: 5, windowId: 1, index: 1, highlighted: true, active: false, status: 'complete', url: 'https://cdn.example/page-b', title: 'Page B' },
    ];
    onHighlighted({ windowId: 1 });
    await sleepMs(180);
    assert.equal(grid.children.length, 2);
    assert.equal(byId.get('toggle-all').hidden, true, '#toggle-all hidden when no tiles are toggleable');
    const nonImgBtn = grid.children[0].querySelector('.num-button');
    grid.dispatchEvent({ type: 'keydown', target: nonImgBtn, altKey: true, key: 'ArrowRight', preventDefault() {} });
    assert.equal(byId.get('reset-order').hidden, false, 'Reset order visible after reordering non-image tiles');
    byId.get('reset-order').focus();
    byId.get('reset-order').click();
    assert.equal(byId.get('reset-order').hidden, true);
    assert.equal(activeEl, byId.get('help-button'), 'Reset order falls back to #help-button when #toggle-all is hidden');
  } finally {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
});

test('naming: resolvePlan honors firstNumber and returns assigned numbers across overwrite, skip, and continue', () => {
  const s = normalizeSettings({ prefix: 'Shot', separator: '_', start: 1, digits: 3 });
  const items = [{ ext: 'jpg' }, { ext: 'png' }, { ext: 'jpg' }];
  const existing = ['Shot_001.jpg', 'Shot_002.jpg', 'Shot_006.jpg'];

  assert.deepEqual(
    resolvePlan(items, s, existing, 'overwrite', { firstNumber: 6 }).map((p) => [p.name, p.number, p.action]),
    [['Shot_006.jpg', 6, 'write'], ['Shot_007.png', 7, 'write'], ['Shot_008.jpg', 8, 'write']],
  );
  assert.deepEqual(
    resolvePlan(items, s, existing, 'skip', { firstNumber: 6 }).map((p) => [p.name, p.number, p.action]),
    [['Shot_006.jpg', 6, 'skip'], ['Shot_007.png', 7, 'write'], ['Shot_008.jpg', 8, 'write']],
  );
  assert.deepEqual(
    resolvePlan(items, s, existing, 'continue', { firstNumber: 6 }).map((p) => [p.name, p.number, p.action]),
    [['Shot_007.jpg', 7, 'write'], ['Shot_008.png', 8, 'write'], ['Shot_009.jpg', 9, 'write']],
  );
  assert.deepEqual(
    resolvePlan(items, s, ['Shot_001.jpg'], 'continue', { firstNumber: 6 }).map((p) => [p.name, p.number, p.action]),
    [['Shot_006.jpg', 6, 'write'], ['Shot_007.png', 7, 'write'], ['Shot_008.jpg', 8, 'write']],
  );
});

test('sidepanel: saved tile CSS meets WCAG AA contrast in light and dark themes and defines forced-colors rules', () => {
  const css = readFileSync(new URL('../extension/sidepanel/sidepanel.css', import.meta.url), 'utf8');
  assert.match(css, /\.tile\.saved\s*\{[^}]*border-color:\s*var\(--color-success\)/s);
  assert.match(css, /\.tile\.saved\s+\.fname\s*\{[^}]*color:\s*var\(--color-success\)[^}]*text-decoration:\s*none/s);
  assert.match(css, /@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*\.tile\.saved\s*\{[^}]*border-color:\s*Highlight/s);
  assert.match(css, /@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*\.tile\.saved\s+\.fname\s*\{[^}]*color:\s*CanvasText[^}]*text-decoration:\s*none/s);

  const hexToLum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const l1 = Math.max(hexToLum(a), hexToLum(b));
    const l2 = Math.min(hexToLum(a), hexToLum(b));
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const lightSuccess = /--color-success:\s*(#[0-9a-f]{6})/i.exec(css)?.[1];
  const lightSurface = /--color-surface-container:\s*(#[0-9a-f]{6})/i.exec(css)?.[1];
  const darkBlock = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] || '';
  const darkSuccess = /--color-success:\s*(#[0-9a-f]{6})/i.exec(darkBlock)?.[1];
  const darkSurface = /--color-surface-container:\s*(#[0-9a-f]{6})/i.exec(darkBlock)?.[1];

  assert.ok(lightSuccess && lightSurface && darkSuccess && darkSurface);
  assert.ok(ratio(lightSuccess, lightSurface) >= 4.5, `light contrast ${ratio(lightSuccess, lightSurface)} < 4.5`);
  assert.ok(ratio(darkSuccess, darkSurface) >= 4.5, `dark contrast ${ratio(darkSuccess, darkSurface)} < 4.5`);
});

test('sidepanel: Collection auto-unticks written items, continues high-water numbering in round 2, preserves failed/skipped items, resets on triggers, and leaves tabs unchanged', async () => {
  const savedGlobals = new Map();
  const setGlobal = (key, value) => {
    if (!savedGlobals.has(key)) savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };

  let activeEl = null;
  class MockClassList {
    constructor() { this.set = new Set(); }
    add(...cls) { for (const c of cls) this.set.add(c); }
    remove(...cls) { for (const c of cls) this.set.delete(c); }
    toggle(c, force) {
      const next = force === undefined ? !this.set.has(c) : !!force;
      if (next) this.set.add(c); else this.set.delete(c);
      return next;
    }
    contains(c) { return this.set.has(c); }
  }

  class MockEl {
    constructor(tag, id = '') {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.dataset = {};
      this.style = { setProperty() {} };
      this.classList = new MockClassList();
      this.attrs = new Map();
      this.listeners = new Map();
      this.children = [];
      this.parentNode = null;
      this.textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.draggable = false;
      this.title = '';
      this.value = '';
      this.offsetHeight = 80;
      this._popoverOpen = false;
      this.open = false;
      this.returnValue = '';
    }
    get firstElementChild() { return this.children[0] || null; }
    get nextElementSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return i >= 0 ? this.parentNode.children[i + 1] || null : null;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push({ fn, once: Boolean(opts?.once) });
    }
    dispatchEvent(ev) {
      const target = ev.target || this;
      const list = [...(this.listeners.get(ev.type) || [])];
      for (const item of list) {
        if (item.once) {
          const cur = this.listeners.get(ev.type) || [];
          const idx = cur.indexOf(item);
          if (idx >= 0) cur.splice(idx, 1);
        }
        item.fn({ ...ev, target });
      }
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this, stopPropagation() {}, preventDefault() {} });
    }
    focus() { if (!this.disabled) activeEl = this; }
    scrollIntoView() {}
    getBoundingClientRect() { return { left: 20, top: 80, right: 44, bottom: 104, width: 200, height: 150 }; }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel === '.num-button' && cur.classList.contains('num-button')) return cur;
        if (sel === '.tile' && cur.classList.contains('tile')) return cur;
        if (sel === 'button, input, label' && ['BUTTON', 'INPUT', 'LABEL'].includes(cur.tagName)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    showPopover() {
      this._popoverOpen = true;
      this.dispatchEvent({ type: 'toggle', newState: 'open', oldState: 'closed' });
    }
    hidePopover() {
      if (!this._popoverOpen) return;
      this._popoverOpen = false;
      this.dispatchEvent({ type: 'toggle', newState: 'closed', oldState: 'open' });
    }
    showModal() {
      this.open = true;
      if (this._onShowModal) this._onShowModal(this);
    }
    close(val = '') {
      this.returnValue = val;
      this.open = false;
      this.dispatchEvent({ type: 'close', target: this });
    }
    matches(sel) { return sel === ':popover-open' ? this._popoverOpen : false; }
    append(...nodes) { for (const n of nodes) this.insertBefore(n, null); }
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      if (!ref) this.children.push(child);
      else {
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
      }
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) c.remove();
      for (const n of nodes) this.insertBefore(n, null);
    }
    load() {}
    cloneNode() {
      const tile = new MockEl('li');
      tile.classList.add('tile');
      const img = new MockEl('img');
      const video = new MockEl('video');
      const checkbox = new MockEl('input');
      checkbox.checked = true;
      const info = new MockEl('span');
      info.classList.add('info');
      const retry = new MockEl('button');
      retry.classList.add('retry');
      retry.hidden = true;
      const fname = new MockEl('span');
      fname.classList.add('fname');
      const numButton = new MockEl('button');
      numButton.classList.add('num-button');
      const num = new MockEl('span');
      num.classList.add('num');
      numButton.insertBefore(num, null);
      for (const child of [img, video, checkbox, info, retry, fname, numButton]) {
        tile.insertBefore(child, null);
      }
      tile._refs = { img, video, checkbox, info, retry, fname, numButton, num };
      tile.querySelector = (sel) => ({
        img, video, 'input[type=checkbox]': checkbox, '.info': info,
        '.retry': retry, '.fname': fname, '.num-button': numButton, '.num': num,
      }[sel] || null);
      return tile;
    }
  }

  function createMockDir(name, initialFiles = []) {
    const files = new Map(initialFiles.map((f) => [f, new Uint8Array([1, 2, 3])]));
    const failNames = new Set();
    return {
      name,
      files,
      failNames,
      async queryPermission() { return 'granted'; },
      async requestPermission() { return 'granted'; },
      async *entries() {
        for (const key of files.keys()) yield [key, { kind: 'file', name: key }];
      },
      async getFileHandle(fileName, opts = {}) {
        if (!files.has(fileName) && !opts.create) {
          const err = new Error('not found');
          err.name = 'NotFoundError';
          throw err;
        }
        return {
          async getFile() {
            const bytes = files.get(fileName) || new Uint8Array(0);
            return { size: bytes.byteLength };
          },
          async createWritable() {
            let buf = new Uint8Array(0);
            return {
              async write(data) {
                if (failNames.has(fileName)) {
                  const err = new Error('disk full');
                  err.name = 'QuotaExceededError';
                  throw err;
                }
                buf = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : new Uint8Array(data);
              },
              async close() { files.set(fileName, buf); },
              async abort() {},
            };
          },
        };
      },
      async removeEntry(fileName) { files.delete(fileName); },
    };
  }

  // Minimal in-memory IndexedDB stub for folder.js.
  const idbData = new Map();
  const mockIndexedDB = {
    open() {
      const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        req.result = {
          createObjectStore() {},
          close() {},
          transaction() {
            const tx = { oncomplete: null, onerror: null, onabort: null };
            tx.objectStore = () => ({
              get(k) {
                const r = { result: idbData.get(k) };
                queueMicrotask(() => tx.oncomplete?.());
                return r;
              },
              put(v, k) {
                idbData.set(k, v);
                queueMicrotask(() => tx.oncomplete?.());
                return {};
              },
            });
            return tx;
          },
        };
        req.onsuccess?.();
      });
      return req;
    },
  };

  const byId = new Map();
  const makeEl = (tag, id) => {
    const el = new MockEl(tag, id);
    byId.set(id, el);
    return el;
  };
  for (const id of [
    'counts', 'source', 'use-all', 'use-all-label', 'grid-section', 'grid', 'empty',
    'tile-reorder-menu', 'tile-reorder-item', 'reorder-earlier', 'reorder-later',
    'reorder-first', 'reorder-last', 'reorder-position', 'toggle-all', 'reset-order', 'help-button',
    'prefix', 'separator', 'name-preview', 'name-warning', 'folder-name', 'folder-hint',
    'choose-folder', 'numbering-button', 'numbering', 'allow-local-proxy-fallback',
    'actions', 'download', 'progress', 'progress-bar', 'progress-fill', 'progress-text',
    'conflict-dialog', 'conflict-text', 'conflict-list', 'conflict-continue',
    'summary-dialog', 'summary-title', 'summary-text', 'summary-list',
    'vsco', 'vsco-title', 'vsco-hint', 'vsco-collect', 'vsco-cancel', 'vsco-exit',
    'vsco-status', 'vsco-note', 'picks', 'picks-clear',
    'page-picker', 'page-picker-toggle', 'page-picker-refresh', 'page-picker-unavailable',
    'page-picker-status', 'page-picker-panel', 'page-picker-list',
  ]) makeEl('div', id);

  const tileTemplate = makeEl('template', 'tile-template');
  tileTemplate.content = { firstElementChild: new MockEl('li') };
  const pickerItemTemplate = makeEl('template', 'picker-item-template');
  pickerItemTemplate.content = { firstElementChild: new MockEl('li') };
  const startRadios = [0, 1].map((v) => Object.assign(new MockEl('input'), { name: 'start', value: String(v), checked: v === 1 }));
  const digitRadios = [1, 2, 3].map((v) => Object.assign(new MockEl('input'), { name: 'digits', value: String(v), checked: v === 3 }));

  const bodyEl = new MockEl('body');
  const announcements = [];
  const docEl = { style: { setProperty() {} }, classList: new MockClassList() };

  const folderA = createMockDir('FolderA');
  const folderB = createMockDir('FolderB');
  idbData.set('lastFolder', folderA);
  let nextPickedFolder = folderB;

  const currentTabs = [
    { id: 1, windowId: 1, index: 0, highlighted: true, active: true, status: 'complete', url: 'https://cdn.example/tab1.png', title: 'Tab 1' },
    { id: 2, windowId: 1, index: 1, highlighted: true, active: false, status: 'complete', url: 'https://cdn.example/tab2.png', title: 'Tab 2' },
  ];
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  let onConnectListener = null;
  const postedLabels = [];

  const conflictDialog = byId.get('conflict-dialog');
  let conflictOpens = 0;
  let nextConflictChoice = 'cancel';
  conflictDialog._onShowModal = (dlg) => {
    conflictOpens++;
    queueMicrotask(() => dlg.close(nextConflictChoice));
  };

  try {
    setGlobal('indexedDB', mockIndexedDB);
    setGlobal('window', {
      showDirectoryPicker: async () => nextPickedFolder,
    });
    setGlobal('document', {
      documentElement: docEl,
      body: bodyEl,
      get activeElement() { return activeEl || bodyEl; },
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => {
        const el = new MockEl(tag);
        Object.defineProperty(el, 'textContent', {
          get() { return this._txt || ''; },
          set(v) {
            this._txt = String(v ?? '');
            if (this.getAttribute('aria-live') === 'polite' && this._txt) announcements.push(this._txt);
          },
          configurable: true,
        });
        el._txt = '';
        return el;
      },
      querySelector: (sel) => {
        let m = /^input\[name=start\]\[value="(\d+)"\]$/.exec(sel);
        if (m) return startRadios.find((r) => r.value === m[1]) || null;
        m = /^input\[name=digits\]\[value="(\d+)"\]$/.exec(sel);
        if (m) return digitRadios.find((r) => r.value === m[1]) || null;
        if (sel === 'input[name=start]:checked') return startRadios.find((r) => r.checked) || null;
        if (sel === 'input[name=digits]:checked') return digitRadios.find((r) => r.checked) || null;
        return null;
      },
      querySelectorAll: (sel) => (sel === 'input[name=start], input[name=digits]' ? [...startRadios, ...digitRadios] : []),
      addEventListener() {},
    });
    setGlobal('location', { search: '?windowId=1' });
    setGlobal('navigator', { platform: 'Linux', userAgent: 'Chrome', storage: { getDirectory: async () => ({}) } });
    setGlobal('innerWidth', 360);
    setGlobal('innerHeight', 700);
    setGlobal('getComputedStyle', () => ({ fontSize: '16px', overflowY: 'auto', getPropertyValue: () => '10' }));
    setGlobal('addEventListener', () => {});
    setGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    setGlobal('Option', class { constructor(label, value) { this.label = label; this.value = value; this.parentNode = null; } remove() {} });
    setGlobal('Image', class {
      constructor() { this.naturalWidth = 100; this.naturalHeight = 100; }
      async decode() {}
    });
    setGlobal('URL', Object.assign(URL, {
      createObjectURL: () => 'blob:mock',
      revokeObjectURL: () => {},
    }));
    setGlobal('requestAnimationFrame', (cb) => setTimeout(cb, 0));
    setGlobal('cancelAnimationFrame', (id) => clearTimeout(id));
    setGlobal('fetch', async () => new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } }));
    setGlobal('chrome', {
      windows: { getCurrent: async () => ({ id: 1 }) },
      storage: {
        local: {
          get: async () => ({ settings: { prefix: 'Set', separator: '_', start: 1, digits: 3 } }),
          set: async () => {},
        },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      },
      tabs: {
        query: async () => currentTabs,
        onHighlighted: { addListener() {} },
        onActivated: { addListener() {} },
        onCreated: { addListener() {} },
        onMoved: { addListener() {} },
        onAttached: { addListener() {} },
        onDetached: { addListener() {} },
        onRemoved: { addListener() {} },
        onUpdated: { addListener() {} },
      },
      scripting: {
        executeScript: async () => [],
        registerContentScripts: async () => {},
        unregisterContentScripts: async () => {},
      },
      runtime: {
        id: 'test-ext',
        onConnect: { addListener: (fn) => { onConnectListener = fn; } },
        sendMessage: async () => ({}),
        getURL: (p) => `chrome-extension://test-ext/${p}`,
      },
    });

    await import(`../extension/sidepanel/sidepanel.js?autountick-unit=${Date.now()}`);
    const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleepMs(40);

    const grid = byId.get('grid');
    const summaryText = byId.get('summary-text');
    const summaryDialog = byId.get('summary-dialog');
    const downloadBtn = byId.get('download');
    const toggleAllBtn = byId.get('toggle-all');
    const prefixEl = byId.get('prefix');

    // 1. Selected tabs mode stays ticked after saving, with no unticked summary note.
    assert.equal(grid.children.length, 2);
    announcements.length = 0;
    downloadBtn.click();
    await sleepMs(50);
    assert.equal(summaryDialog.open, true);
    assert.equal(summaryText.textContent, '2 of 2 saved into “FolderA”.');
    assert.equal(announcements.length, 0, 'summary dialog does not duplicate live-region announcement');
    assert.equal(grid.children.every((t) => t.querySelector('input[type=checkbox]').checked), true, 'tabs stay ticked');
    assert.equal(grid.children.every((t) => !t.classList.contains('saved')), true, 'tabs are not marked saved');
    summaryDialog.close('close');
    folderA.files.clear();

    // Connect a mock collect port and collect 5 items (A-E).
    let onMsg = null;
    const port = {
      name: 'tid-collect',
      sender: { tab: { id: 1, windowId: 1, url: 'https://gallery.example/page' } },
      onDisconnect: { addListener() {} },
      onMessage: { addListener: (fn) => { onMsg = fn; } },
      postMessage(msg) { if (msg.type === 'labels') postedLabels.push(msg.labels); },
      disconnect() {},
    };
    onConnectListener(port);

    const pick = (name) => onMsg({
      type: 'pick',
      url: `https://cdn.example/${name}.png`,
      pageUrl: 'https://gallery.example/page',
      pageTitle: `Item ${name.toUpperCase()}`,
    });
    for (const ch of ['a', 'b', 'c', 'd', 'e']) pick(ch);
    await sleepMs(60);
    assert.equal(grid.children.length, 5);
    assert.deepEqual(
      grid.children.map((t) => t.querySelector('.fname').textContent),
      ['Set_001.png', 'Set_002.png', 'Set_003.png', 'Set_004.png', 'Set_005.png'],
    );

    // 2. Round 1 save in Collection mode: auto-unticks all 5, marks Saved, mutes badges, reports in #summary-text.
    announcements.length = 0;
    conflictOpens = 0;
    downloadBtn.click();
    await sleepMs(60);
    assert.equal(conflictOpens, 0);
    assert.deepEqual(
      [...folderA.files.keys()].sort(),
      ['Set_001.png', 'Set_002.png', 'Set_003.png', 'Set_004.png', 'Set_005.png'],
    );
    assert.equal(summaryText.textContent, '5 of 5 saved into “FolderA”. Saved items were unticked.');
    assert.equal(announcements.length, 0, 'no duplicate announcer call for summary');
    assert.equal(grid.children.every((t) => !t.querySelector('input[type=checkbox]').checked), true);
    assert.equal(grid.children.every((t) => t.classList.contains('saved') && t.classList.contains('excluded')), true);
    assert.equal(grid.children.every((t) => t.querySelector('.fname').textContent === 'Saved'), true);
    assert.equal(toggleAllBtn.textContent, 'Tick all', 'Tick all / Untick all stays unchanged');
    assert.equal(
      grid.children[0].querySelector('.num-button').getAttribute('aria-label'),
      'Change save order, Item A (gallery.example), position 1 of 5.',
      'numButton aria-label treats Saved as status rather than filename',
    );
    // Open reorder menu on saved tile -> uses title, not "Saved".
    grid.dispatchEvent({ type: 'click', target: grid.children[0].querySelector('.num-button'), preventDefault() {}, stopPropagation() {} });
    assert.equal(byId.get('tile-reorder-item').textContent, 'Item A (gallery.example) — position 1 of 5');
    byId.get('tile-reorder-menu').hidePopover();
    assert.deepEqual(postedLabels.at(-1), {
      'https://cdn.example/a.png': '–',
      'https://cdn.example/b.png': '–',
      'https://cdn.example/c.png': '–',
      'https://cdn.example/d.png': '–',
      'https://cdn.example/e.png': '–',
    });
    summaryDialog.close('close');

    // 3. Round 2: collect F-H -> preview 006-008, badges 6-8, save directly with zero conflict dialogs.
    for (const ch of ['f', 'g', 'h']) pick(ch);
    await sleepMs(60);
    assert.equal(grid.children.length, 8);
    assert.deepEqual(
      grid.children.slice(5).map((t) => t.querySelector('.fname').textContent),
      ['Set_006.png', 'Set_007.png', 'Set_008.png'],
    );
    assert.deepEqual(
      grid.children.slice(5).map((t) => t.querySelector('.num').textContent),
      ['6', '7', '8'],
    );
    assert.equal(postedLabels.at(-1)['https://cdn.example/f.png'], '6');
    assert.equal(postedLabels.at(-1)['https://cdn.example/g.png'], '7');
    assert.equal(postedLabels.at(-1)['https://cdn.example/h.png'], '8');
    assert.equal(toggleAllBtn.textContent, 'Untick all', 'Untick all stays unchanged when new items are ticked');

    downloadBtn.click();
    await sleepMs(60);
    assert.equal(conflictOpens, 0, 'round 2 saves without conflict dialog');
    assert.deepEqual(
      [...folderA.files.keys()].sort(),
      ['Set_001.png', 'Set_002.png', 'Set_003.png', 'Set_004.png', 'Set_005.png', 'Set_006.png', 'Set_007.png', 'Set_008.png'],
    );
    assert.equal(grid.children.every((t) => t.classList.contains('saved')), true);
    summaryDialog.close('close');

    // 4. Failed item stays ticked and gets next number (does not fill gap).
    pick('i');
    pick('j');
    await sleepMs(50);
    folderA.failNames.add('Set_009.png');
    downloadBtn.click();
    await sleepMs(60);
    folderA.failNames.delete('Set_009.png');
    assert.equal(summaryText.textContent, '1 of 2 saved into “FolderA”. The saved item was unticked. 1 failed.');
    const tileI = grid.children[8];
    const tileJ = grid.children[9];
    assert.equal(tileI.querySelector('input[type=checkbox]').checked, true, 'failed item stays ticked');
    assert.equal(tileI.classList.contains('saved'), false, 'failed item is not marked saved');
    assert.equal(tileI.querySelector('.fname').textContent, 'Set_011.png', 'failed item gets next number, not gap 009');
    assert.equal(tileJ.classList.contains('saved'), true, 'succeeded item unticked and saved');
    summaryDialog.close('close');

    // 5. External conflict in round 3 triggers conflict dialog; skipped item stays ticked & unsaved.
    folderA.files.set('Set_011.png', new Uint8Array([9, 9, 9]));
    nextConflictChoice = 'skip';
    conflictOpens = 0;
    downloadBtn.click();
    await sleepMs(60);
    assert.equal(conflictOpens, 1, 'external file triggers conflict dialog');
    assert.equal(tileI.querySelector('input[type=checkbox]').checked, true, 'conflict-skipped item stays ticked');
    assert.equal(tileI.classList.contains('saved'), false, 'conflict-skipped item is not marked saved');
    summaryDialog.close('close');

    // 6. Re-ticking a saved item clears saved state; manually unticking it again shows Skipped.
    const tileACheckbox = grid.children[0].querySelector('input[type=checkbox]');
    tileACheckbox.checked = true;
    tileACheckbox.dispatchEvent({ type: 'change', target: tileACheckbox });
    assert.equal(grid.children[0].classList.contains('saved'), false);
    assert.equal(grid.children[0].querySelector('.fname').textContent, 'Set_011.png');
    tileACheckbox.checked = false;
    tileACheckbox.dispatchEvent({ type: 'change', target: tileACheckbox });
    assert.equal(grid.children[0].classList.contains('saved'), false);
    assert.equal(grid.children[0].querySelector('.fname').textContent, 'Skipped');

    // 7. Reset triggers: prefix change, start change, folder change, and clearing collection.
    // Prefix change resets high-water to start (1).
    prefixEl.value = 'Other';
    prefixEl.dispatchEvent({ type: 'input', target: prefixEl });
    await sleepMs(30);
    assert.equal(tileI.querySelector('.fname').textContent, 'Other_001.png', 'changing prefix resets high-water');

    // Save tileI under Other -> high-water = 1, re-tick it -> previews Other_002.png, then change start -> resets to 0.
    downloadBtn.click();
    await sleepMs(50);
    summaryDialog.close('close');
    const tileICheckbox = tileI.querySelector('input[type=checkbox]');
    tileICheckbox.checked = true;
    tileICheckbox.dispatchEvent({ type: 'change', target: tileICheckbox });
    assert.equal(tileI.querySelector('.fname').textContent, 'Other_002.png');
    startRadios[0].checked = true;
    startRadios[1].checked = false;
    startRadios[0].dispatchEvent({ type: 'input', target: startRadios[0] });
    assert.equal(tileI.querySelector('.fname').textContent, 'Other_000.png', 'changing start resets high-water');

    // Save tileI -> high-water = 0, re-tick -> previews Other_001.png, then change folder -> resets to Other_000.png.
    downloadBtn.click();
    await sleepMs(50);
    summaryDialog.close('close');
    tileICheckbox.checked = true;
    tileICheckbox.dispatchEvent({ type: 'change', target: tileICheckbox });
    assert.equal(tileI.querySelector('.fname').textContent, 'Other_001.png');
    nextPickedFolder = folderB;
    byId.get('choose-folder').click();
    await sleepMs(40);
    assert.equal(tileI.querySelector('.fname').textContent, 'Other_000.png', 'changing folder resets high-water');

    // Save tileI in FolderB -> high-water = 0, clear collection, pick a new item -> resets to Other_000.png.
    downloadBtn.click();
    await sleepMs(50);
    summaryDialog.close('close');
    byId.get('picks-clear').click();
    await sleepMs(40);
    pick('z');
    await sleepMs(50);
    assert.equal(grid.children[0].querySelector('.fname').textContent, 'Other_000.png', 'clearing collection resets high-water');
  } finally {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
});

// ------------------------------------------------------------ e2e offline suite runner
import {
  E2E_DIR,
  EXPECTED_FIXTURES,
  MAX_CONCURRENCY,
  discoverSuites,
  extractErrorSnippet,
  filterSuites,
  findMissingFixtures,
  needsAac,
  needsFixtures,
  parseFailedChecks,
  runPool,
  summarizeResults,
} from './e2e/run.mjs';

test('e2e runner: discovers e2e.mjs and all *-offline.mjs suites, excluding vsco-live.mjs and helpers', () => {
  const realSuites = discoverSuites(E2E_DIR);
  assert.equal(realSuites[0], 'e2e.mjs');
  assert.ok(realSuites.includes('panel-offline.mjs'));
  assert.ok(realSuites.includes('collect-streamed-offline.mjs'));
  assert.ok(realSuites.includes('collect-tabfetch-offline.mjs'));
  assert.ok(!realSuites.includes('vsco-live.mjs'));
  assert.ok(!realSuites.includes('run.mjs'));
  assert.ok(!realSuites.includes('harness.mjs'));
  assert.ok(!realSuites.includes('chrome.mjs'));

  const dir = mkdtempSync(path.join(tmpdir(), 'bulkfetch-runner-discover-'));
  try {
    writeFileSync(path.join(dir, 'z-offline.mjs'), '');
    writeFileSync(path.join(dir, 'a-offline.mjs'), '');
    writeFileSync(path.join(dir, 'e2e.mjs'), '');
    writeFileSync(path.join(dir, 'vsco-live.mjs'), '');
    writeFileSync(path.join(dir, 'helper.mjs'), '');
    mkdirSync(path.join(dir, 'dir-offline.mjs'));
    assert.deepEqual(discoverSuites(dir), ['e2e.mjs', 'a-offline.mjs', 'z-offline.mjs']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('e2e runner: filters suites case-insensitively and returns empty array when nothing matches', () => {
  const suites = ['e2e.mjs', 'collect-offline.mjs', 'panel-offline.mjs', 'vsco-offline.mjs'];
  assert.deepEqual(filterSuites(suites, []), suites);
  assert.deepEqual(filterSuites(suites, ['PANEL', 'vsco']), ['panel-offline.mjs', 'vsco-offline.mjs']);
  assert.deepEqual(filterSuites(suites, ['collect']), ['collect-offline.mjs']);
  assert.deepEqual(filterSuites(suites, ['nonexistent']), []);
});

test('e2e runner: detects fixture and AAC requirements accurately across all offline suites', () => {
  const suites = discoverSuites(E2E_DIR);
  const withFixtures = suites.filter((s) => needsFixtures(readFileSync(path.join(E2E_DIR, s), 'utf8')));
  const withAac = suites.filter((s) => needsAac(readFileSync(path.join(E2E_DIR, s), 'utf8')));

  assert.ok(withFixtures.includes('e2e.mjs'));
  assert.ok(withFixtures.includes('vsco-offline.mjs'));
  assert.ok(!withFixtures.includes('collect-offline.mjs'), 'it mentions fixtures only in a comment');
  assert.equal(needsFixtures('// no fixtures are needed\nconst x = 1;'), false);
  assert.equal(needsFixtures('  // still a comment about fixtures\n'), false);
  assert.equal(needsFixtures("const FIX = path.join(E2E_DIR, 'fixtures');"), true);

  assert.ok(withAac.includes('collect-streamed-offline.mjs'));
  assert.ok(withAac.includes('collect-tabfetch-offline.mjs'));
  assert.ok(!withAac.includes('panel-offline.mjs'));
  assert.equal(needsAac("const t = 'audio/mp4;codecs=mp4a.40.2';"), true);
  assert.equal(needsAac("const t = 'video/webm;codecs=vp9';"), false);
});

test('e2e runner: findMissingFixtures detects missing folder, partial fixtures, and complete fixtures', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bulkfetch-runner-fixtures-'));
  try {
    const missingDir = path.join(dir, 'fixtures');
    assert.deepEqual(findMissingFixtures(missingDir), EXPECTED_FIXTURES);

    mkdirSync(missingDir);
    for (const name of EXPECTED_FIXTURES.slice(0, -2)) {
      writeFileSync(path.join(missingDir, name), 'x');
    }
    assert.deepEqual(findMissingFixtures(missingDir), EXPECTED_FIXTURES.slice(-2));

    for (const name of EXPECTED_FIXTURES.slice(-2)) {
      writeFileSync(path.join(missingDir, name), 'x');
    }
    assert.deepEqual(findMissingFixtures(missingDir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('e2e runner: parses FAIL lines and includes exit code and error output when a suite crashes without FAIL lines', () => {
  const stdout = [
    'Testing Chrome/140.0.0.0 (/usr/bin/google-chrome)',
    'PASS  loads gallery',
    'FAIL  saves full size  — expected 1080x1350, got 640x480',
    ' FAIL   checks badge color  — wrong fill',
    '',
    '2 check(s) failed',
  ].join('\n');
  assert.deepEqual(parseFailedChecks(stdout), [
    'saves full size  — expected 1080x1350, got 640x480',
    'checks badge color  — wrong fill',
  ]);

  assert.deepEqual(
    extractErrorSnippet('No Chrome found. Set CHROME_PATH to the Chrome executable.\n', ''),
    ['No Chrome found. Set CHROME_PATH to the Chrome executable.'],
  );

  // A crash prints the message first and then a stack trace longer than the snippet.
  const crash = extractErrorSnippet([
    'file:///tests/e2e/node_modules/puppeteer-core/QueryHandler.js:211',
    '    const waitForSelectorError = new (error instanceof TimeoutError ? TimeoutError : Error)(message);',
    '                                 ^',
    '',
    'TimeoutError: Waiting for selector `#conflict-dialog[open]` failed',
    ...Array.from({ length: 12 }, (_, i) => `    at step${i} (file:///tests/e2e/some-offline.mjs:${i + 1}:1)`),
    '',
    'Node.js v22.0.0',
  ].join('\n'));
  assert.equal(crash[0], 'TimeoutError: Waiting for selector `#conflict-dialog[open]` failed');
  assert.equal(crash.length, 8);

  const summary = summarizeResults([
    { suite: 'e2e.mjs', status: 'passed' },
    {
      suite: 'vsco-offline.mjs',
      status: 'failed',
      exitCode: 1,
      failedChecks: ['saves full size  — expected 1080x1350, got 640x480'],
      errorLines: [],
    },
    {
      suite: 'panel-offline.mjs',
      status: 'failed',
      exitCode: 2,
      failedChecks: [],
      errorLines: ['No Chrome found. Set CHROME_PATH to the Chrome executable.'],
    },
  ]);
  assert.equal(summary.passed, 1);
  assert.equal(summary.failed, 2);
  assert.equal(summary.notRun, 0);
  assert.equal(summary.exitCode, 1);
  assert.match(summary.text, /PASS\s+e2e\.mjs/);
  assert.match(summary.text, /FAIL\s+vsco-offline\.mjs \(exit code 1\)/);
  assert.match(summary.text, /saves full size/);
  assert.match(summary.text, /FAIL\s+panel-offline\.mjs \(exit code 2\)/);
  assert.match(summary.text, /No Chrome found/);
});

test('e2e runner: handles not-run suites for both 0-ran (exits non-zero) and partial-ran (exits 0)', () => {
  // Case (a): none of the selected suites ran -> exits non-zero.
  const noneRan = summarizeResults([
    { suite: 'collect-streamed-offline.mjs', status: 'not run', reason: 'Chrome cannot record AAC' },
    { suite: 'collect-tabfetch-offline.mjs', status: 'not run', reason: 'Chrome cannot record AAC' },
  ]);
  assert.equal(noneRan.passed, 0);
  assert.equal(noneRan.failed, 0);
  assert.equal(noneRan.notRun, 2);
  assert.equal(noneRan.ran, 0);
  assert.equal(noneRan.exitCode, 1);
  assert.match(noneRan.text, /NOT RUN\s+collect-streamed-offline\.mjs — Chrome cannot record AAC/);
  assert.match(noneRan.text, /NOT RUN\s+collect-tabfetch-offline\.mjs — Chrome cannot record AAC/);
  assert.match(noneRan.text, /0 passed, 0 failed, 2 not run/);
  assert.match(noneRan.text, /Not every suite ran/);

  // Case (b): some suites ran and passed while others were not run -> exits 0, does not count not-run as passed, states clearly not every suite ran.
  const partialRan = summarizeResults([
    { suite: 'panel-offline.mjs', status: 'passed' },
    { suite: 'collect-offline.mjs', status: 'passed' },
    { suite: 'collect-streamed-offline.mjs', status: 'not run', reason: 'Chrome cannot record AAC' },
  ]);
  assert.equal(partialRan.passed, 2);
  assert.equal(partialRan.failed, 0);
  assert.equal(partialRan.notRun, 1);
  assert.equal(partialRan.ran, 2);
  assert.equal(partialRan.exitCode, 0);
  assert.match(partialRan.text, /2 passed, 0 failed, 1 not run/);
  assert.match(partialRan.text, /Not every suite ran \(1 not run\)/);
});

test('e2e runner: runPool enforces concurrency cap of 3 and preserves input order', async () => {
  assert.equal(MAX_CONCURRENCY, 3);
  let active = 0;
  let peak = 0;
  const items = [1, 2, 3, 4, 5, 6, 7];
  const out = await runPool(items, MAX_CONCURRENCY, async (n) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, (8 - n) * 5));
    active -= 1;
    return n * 10;
  });
  assert.ok(peak <= 3, `expected peak concurrency <= 3, got ${peak}`);
  assert.equal(peak, 3);
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70]);
});

test('sidepanel: restores keyboard focus when controls hide or disable and guards held Enter', async () => {
  const savedGlobals = new Map();
  const setGlobal = (key, value) => {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  };

  class MockClassList {
    constructor() { this.set = new Set(); }
    add(...xs) { for (const x of xs) this.set.add(x); }
    remove(...xs) { for (const x of xs) this.set.delete(x); }
    toggle(x, force) {
      if (force === undefined) {
        if (this.set.has(x)) { this.set.delete(x); return false; }
        this.set.add(x); return true;
      }
      if (force) this.set.add(x); else this.set.delete(x);
      return Boolean(force);
    }
    contains(x) { return this.set.has(x); }
  }

  let activeEl = null;
  class MockEl {
    constructor(tag = 'div', id = '') {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.children = [];
      this.parentElement = null;
      this.parentNode = null;
      this.dataset = {};
      this.attrs = new Map();
      this.style = { setProperty() {}, removeProperty() {} };
      this.classList = new MockClassList();
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.textContent = '';
      this.open = false;
      this.returnValue = '';
      this.offsetHeight = 100;
      this.scrollHeight = 100;
      this.clientHeight = 100;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        this.children.push(n);
        n.parentNode = this;
        n.parentElement = this;
      }
    }
    insertBefore(node, ref) {
      if (!node) return node;
      const existingIdx = this.children.indexOf(node);
      if (existingIdx !== -1) this.children.splice(existingIdx, 1);
      node.parentNode = this;
      node.parentElement = this;
      if (!ref) {
        this.children.push(node);
      } else {
        const idx = this.children.indexOf(ref);
        if (idx === -1) this.children.push(node);
        else this.children.splice(idx, 0, node);
      }
      return node;
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    remove() {
      if (this.parentNode?.children) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      }
      this.parentNode = null;
      this.parentElement = null;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push({ fn, once: Boolean(opts?.once) });
    }
    dispatchEvent(event) {
      const list = [...(this.listeners.get(event.type) || [])];
      if (!event.target) event.target = this;
      for (const item of list) {
        if (item.once) {
          this.listeners.set(event.type, (this.listeners.get(event.type) || []).filter((x) => x !== item));
        }
        item.fn(event);
      }
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
    }
    focus() {
      if (this.disabled) return;
      for (let cur = this; cur; cur = cur.parentElement) {
        if (cur.hidden) return;
      }
      activeEl = this;
    }
    contains(el) {
      if (!el) return false;
      if (el === this) return true;
      return this.children.some((c) => c.contains?.(el));
    }
    matches() { return false; }
    showModal() {
      this.open = true;
      activeEl = this;
    }
    close(val = '') {
      this.open = false;
      this.returnValue = val;
      activeEl = bodyEl;
      this.dispatchEvent({ type: 'close', target: this });
    }
    cloneNode() {
      const tile = new MockEl('li');
      const thumb = new MockEl('div'); thumb.classList.add('thumb');
      const img = new MockEl('img');
      const video = new MockEl('video'); video.load = () => {};
      const numButton = new MockEl('button'); numButton.classList.add('num-button');
      const num = new MockEl('span'); num.classList.add('num');
      numButton.append(num);
      const retry = new MockEl('button'); retry.classList.add('retry'); retry.hidden = true;
      const checkbox = new MockEl('input'); checkbox.type = 'checkbox'; checkbox.checked = true;
      const fname = new MockEl('span'); fname.classList.add('fname');
      const info = new MockEl('span'); info.classList.add('info');
      tile.append(thumb, img, video, numButton, retry, checkbox, fname, info);
      tile.querySelector = (sel) => {
        if (sel === '.thumb') return thumb;
        if (sel === 'img') return img;
        if (sel === 'video') return video;
        if (sel === '.num-button') return numButton;
        if (sel === '.num') return num;
        if (sel === '.retry') return retry;
        if (sel === 'input[type=checkbox]') return checkbox;
        if (sel === '.fname') return fname;
        if (sel === '.info') return info;
        return null;
      };
      return tile;
    }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }

  function createMockDir(name) {
    const files = new Map();
    return {
      name,
      files,
      async queryPermission() { return 'granted'; },
      async requestPermission() { return 'granted'; },
      async *entries() { for (const k of files.keys()) yield [k, { kind: 'file', name: k }]; },
      async getFileHandle(fileName, opts = {}) {
        if (!files.has(fileName) && !opts.create) {
          const err = new Error('not found');
          err.name = 'NotFoundError';
          throw err;
        }
        return {
          async getFile() { return { size: (files.get(fileName) || new Uint8Array(0)).byteLength }; },
          async createWritable() {
            let buf = new Uint8Array(0);
            return {
              async write(data) { buf = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : new Uint8Array(data); },
              async close() { files.set(fileName, buf); },
              async abort() {},
            };
          },
        };
      },
      async removeEntry(fileName) { files.delete(fileName); },
    };
  }

  const idbData = new Map();
  const mockIndexedDB = {
    open() {
      const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        req.result = {
          createObjectStore() {},
          close() {},
          transaction() {
            const tx = { oncomplete: null, onerror: null, onabort: null };
            tx.objectStore = () => ({
              get(k) {
                const r = { result: idbData.get(k) };
                queueMicrotask(() => tx.oncomplete?.());
                return r;
              },
              put(v, k) {
                idbData.set(k, v);
                queueMicrotask(() => tx.oncomplete?.());
                return {};
              },
            });
            return tx;
          },
        };
        req.onsuccess?.();
      });
      return req;
    },
  };

  const byId = new Map();
  const makeEl = (tag, id) => {
    const el = new MockEl(tag, id);
    byId.set(id, el);
    return el;
  };
  for (const id of [
    'counts', 'source', 'use-all', 'use-all-label', 'grid-section', 'grid', 'empty',
    'tile-reorder-menu', 'tile-reorder-item', 'reorder-earlier', 'reorder-later',
    'reorder-first', 'reorder-last', 'reorder-position', 'toggle-all', 'reset-order', 'help-button',
    'prefix', 'separator', 'name-preview', 'name-warning', 'folder-name', 'folder-hint',
    'choose-folder', 'numbering-button', 'numbering', 'allow-local-proxy-fallback',
    'actions', 'download', 'progress', 'progress-bar', 'progress-fill', 'progress-text',
    'conflict-dialog', 'conflict-text', 'conflict-list', 'conflict-continue',
    'summary-dialog', 'summary-title', 'summary-text', 'summary-list',
    'vsco', 'vsco-title', 'vsco-hint', 'vsco-collect', 'vsco-cancel', 'vsco-exit',
    'vsco-status', 'vsco-note', 'picks', 'picks-clear',
    'page-picker', 'page-picker-toggle', 'page-picker-refresh', 'page-picker-unavailable',
    'page-picker-status', 'page-picker-panel', 'page-picker-list',
  ]) makeEl('div', id);

  // Wire section parentage so ancestor-hidden checks match real DOM.
  byId.get('source').append(byId.get('use-all'));
  byId.get('picks').append(byId.get('picks-clear'));
  byId.get('page-picker').append(byId.get('page-picker-toggle'), byId.get('page-picker-refresh'), byId.get('page-picker-panel'));
  byId.get('vsco').append(byId.get('vsco-collect'), byId.get('vsco-cancel'), byId.get('vsco-exit'));

  const tileTemplate = makeEl('template', 'tile-template');
  tileTemplate.content = { firstElementChild: new MockEl('li') };
  const pickerItemTemplate = makeEl('template', 'picker-item-template');
  pickerItemTemplate.content = { firstElementChild: new MockEl('li') };
  const startRadios = [0, 1].map((v) => Object.assign(new MockEl('input'), { name: 'start', value: String(v), checked: v === 1 }));
  const digitRadios = [1, 2, 3].map((v) => Object.assign(new MockEl('input'), { name: 'digits', value: String(v), checked: v === 2 }));

  const bodyEl = new MockEl('body');
  const announcements = [];
  const docEl = { style: { setProperty() {} }, classList: new MockClassList() };
  const savedFolder = createMockDir('FocusFolder');
  idbData.set('lastFolder', savedFolder);

  let currentTabs = [
    { id: 1, windowId: 1, index: 0, highlighted: true, active: true, status: 'complete', url: 'https://gallery.example/page', title: 'Gallery' },
    { id: 2, windowId: 1, index: 1, highlighted: false, active: false, status: 'complete', url: 'https://cdn.example/img1.png', title: 'Img 1' },
  ];
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  let onHighlighted = null;
  let onConnectListener = null;
  let releaseVscoScript = null;

  try {
    setGlobal('indexedDB', mockIndexedDB);
    setGlobal('window', { showDirectoryPicker: async () => savedFolder });
    setGlobal('document', {
      documentElement: docEl,
      body: bodyEl,
      get activeElement() { return activeEl || bodyEl; },
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => {
        const el = new MockEl(tag);
        Object.defineProperty(el, 'textContent', {
          get() { return this._txt || ''; },
          set(v) {
            this._txt = String(v ?? '');
            if (this.getAttribute('aria-live') === 'polite' && this._txt) announcements.push(this._txt);
          },
          configurable: true,
        });
        el._txt = '';
        return el;
      },
      querySelector: (sel) => {
        let m = /^input\[name=start\]\[value="(\d+)"\]$/.exec(sel);
        if (m) return startRadios.find((r) => r.value === m[1]) || null;
        m = /^input\[name=digits\]\[value="(\d+)"\]$/.exec(sel);
        if (m) return digitRadios.find((r) => r.value === m[1]) || null;
        if (sel === 'input[name=start]:checked') return startRadios.find((r) => r.checked) || null;
        if (sel === 'input[name=digits]:checked') return digitRadios.find((r) => r.checked) || null;
        return null;
      },
      querySelectorAll: (sel) => (sel === 'input[name=start], input[name=digits]' ? [...startRadios, ...digitRadios] : []),
      addEventListener() {},
    });
    setGlobal('location', { search: '?windowId=1' });
    setGlobal('navigator', { platform: 'Linux', userAgent: 'Chrome', storage: { getDirectory: async () => ({}) } });
    setGlobal('innerWidth', 360);
    setGlobal('innerHeight', 700);
    setGlobal('getComputedStyle', () => ({ fontSize: '16px', overflowY: 'auto', getPropertyValue: () => '10' }));
    setGlobal('addEventListener', () => {});
    setGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    setGlobal('Option', class { constructor(label, value) { this.label = label; this.value = value; this.parentNode = null; } remove() {} });
    setGlobal('Image', class {
      constructor() { this.naturalWidth = 100; this.naturalHeight = 100; }
      async decode() {}
    });
    setGlobal('URL', Object.assign(URL, {
      createObjectURL: () => 'blob:mock',
      revokeObjectURL: () => {},
    }));
    setGlobal('requestAnimationFrame', (cb) => setTimeout(cb, 0));
    setGlobal('cancelAnimationFrame', (id) => clearTimeout(id));
    setGlobal('fetch', async () => new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } }));
    setGlobal('chrome', {
      windows: { getCurrent: async () => ({ id: 1 }) },
      storage: {
        local: {
          get: async () => ({ settings: { prefix: 'Focus', separator: '_', start: 1, digits: 2 } }),
          set: async () => {},
        },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      },
      tabs: {
        query: async () => currentTabs,
        get: async (id) => currentTabs.find((t) => t.id === id) || currentTabs[0],
        onHighlighted: { addListener: (fn) => { onHighlighted = fn; } },
        onActivated: { addListener() {} },
        onCreated: { addListener() {} },
        onMoved: { addListener() {} },
        onAttached: { addListener() {} },
        onDetached: { addListener() {} },
        onRemoved: { addListener() {} },
        onUpdated: { addListener() {} },
      },
      scripting: {
        executeScript: async (opts) => {
          if (opts?.func) {
            return await new Promise((resolve) => { releaseVscoScript = resolve; });
          }
          return [];
        },
        registerContentScripts: async () => {},
        unregisterContentScripts: async () => {},
      },
      runtime: {
        id: 'test-ext',
        onConnect: { addListener: (fn) => { onConnectListener = fn; } },
        sendMessage: async () => ({}),
        getURL: (p) => `chrome-extension://test-ext/${p}`,
      },
    });

    await import(`../extension/sidepanel/sidepanel.js?focus-restore-unit=${Date.now()}`);
    const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleepMs(40);

    // Connect a mock collect port so we can enter Collection mode.
    let onMsg = null;
    onConnectListener({
      name: 'tid-collect',
      sender: { tab: { id: 1, windowId: 1, url: 'https://gallery.example/page' } },
      onDisconnect: { addListener() {} },
      onMessage: { addListener: (fn) => { onMsg = fn; } },
      postMessage() {},
      disconnect() {},
    });
    const pick = (name) => onMsg({
      type: 'pick',
      url: `https://cdn.example/${name}.png`,
      pageUrl: 'https://gallery.example/page',
      pageTitle: 'Gallery',
      kind: 'image',
    });

    // 1. #picks-clear moves focus to #page-picker-toggle and announces politely.
    pick('one');
    await sleepMs(30);
    assert.equal(byId.get('picks').hidden, false);
    announcements.length = 0;
    byId.get('picks-clear').focus();
    byId.get('picks-clear').click();
    await sleepMs(30);
    assert.equal(byId.get('picks').hidden, true);
    assert.equal(activeEl, byId.get('page-picker-toggle'), '#picks-clear moves focus to #page-picker-toggle');
    assert.ok(announcements.includes('Collection cleared. Back to tabs.'), 'announces collection cleared');

    // When active tab is not scriptable (#page-picker-toggle disabled), #picks-clear falls back to #use-all.
    currentTabs = [
      { id: 1, windowId: 1, index: 0, highlighted: true, active: true, status: 'complete', url: 'chrome://extensions', title: 'Extensions' },
      { id: 2, windowId: 1, index: 1, highlighted: false, active: false, status: 'complete', url: 'https://cdn.example/img1.png', title: 'Img 1' },
    ];
    pick('two');
    await sleepMs(30);
    byId.get('picks-clear').focus();
    byId.get('picks-clear').click();
    await sleepMs(30);
    assert.equal(byId.get('page-picker-toggle').disabled, true);
    assert.equal(activeEl, byId.get('use-all'), '#picks-clear falls back to #use-all when #page-picker-toggle is disabled');

    // Programmatic click on #picks-clear when focus is elsewhere does not steal focus.
    pick('three');
    await sleepMs(30);
    byId.get('prefix').focus();
    byId.get('picks-clear').click();
    await sleepMs(30);
    assert.equal(activeEl, byId.get('prefix'), 'programmatic #picks-clear preserves focus elsewhere');

    // 2. Closing #summary-dialog when #download is disabled (Collection auto-untick) focuses #choose-folder.
    pick('save-me');
    await sleepMs(40);
    assert.equal(byId.get('download').disabled, false);
    byId.get('download').focus();
    byId.get('download').click();
    await sleepMs(50);
    assert.equal(byId.get('summary-dialog').open, true);
    assert.equal(byId.get('download').disabled, true, 'Collection auto-untick disables #download');
    byId.get('summary-dialog').close('close');
    assert.equal(activeEl, byId.get('choose-folder'), 'closing #summary-dialog with disabled #download focuses #choose-folder');

    // Return to tabs and verify closing #summary-dialog with enabled #download restores focus to #download.
    savedFolder.files.clear();
    byId.get('picks-clear').click();
    await sleepMs(30);
    currentTabs = [
      { id: 2, windowId: 1, index: 0, highlighted: true, active: true, status: 'complete', url: 'https://cdn.example/img1.png', title: 'Img 1' },
    ];
    onHighlighted({ windowId: 1 });
    await sleepMs(160);
    byId.get('download').focus();
    byId.get('download').click();
    await sleepMs(50);
    assert.equal(byId.get('summary-dialog').open, true);
    assert.equal(activeEl, byId.get('summary-dialog'), 'onDownload finally does not steal focus from open #summary-dialog');
    assert.equal(byId.get('download').disabled, false);
    byId.get('summary-dialog').close('close');
    assert.equal(activeEl, byId.get('download'), 'closing #summary-dialog with enabled #download restores focus to #download');

    // 2b. Cancelling #conflict-dialog (Escape/empty or explicit cancel) restores focus to #download after setBusy(false).
    byId.get('download').click();
    await sleepMs(30);
    assert.equal(byId.get('conflict-dialog').open, true);
    assert.equal(byId.get('download').disabled, true, '#download is disabled while #conflict-dialog is open');
    byId.get('conflict-dialog').close('');
    await sleepMs(30);
    assert.equal(byId.get('conflict-dialog').open, false);
    assert.equal(byId.get('summary-dialog').open, false);
    assert.equal(byId.get('download').disabled, false);
    assert.equal(activeEl, byId.get('download'), 'cancelling #conflict-dialog with default returnValue restores focus to #download');

    byId.get('download').click();
    await sleepMs(30);
    assert.equal(byId.get('conflict-dialog').open, true);
    byId.get('conflict-dialog').close('cancel');
    await sleepMs(30);
    assert.equal(byId.get('conflict-dialog').open, false);
    assert.equal(byId.get('download').disabled, false);
    assert.equal(activeEl, byId.get('download'), 'cancelling #conflict-dialog with cancel returnValue restores focus to #download');

    // When all items are unticked while #conflict-dialog is open so #download stays disabled, focus falls back to #choose-folder.
    byId.get('download').click();
    await sleepMs(30);
    assert.equal(byId.get('conflict-dialog').open, true);
    const tileCheckbox = byId.get('grid').children.find((c) => c.dataset.key === 'tab:2').querySelector('input[type=checkbox]');
    tileCheckbox.checked = false;
    tileCheckbox.dispatchEvent({ type: 'change', target: tileCheckbox });
    byId.get('conflict-dialog').close('cancel');
    await sleepMs(30);
    assert.equal(byId.get('conflict-dialog').open, false);
    assert.equal(byId.get('download').disabled, true);
    assert.equal(activeEl, byId.get('choose-folder'), 'cancelling #conflict-dialog with disabled #download falls back to #choose-folder');

    // 3. renderVsco() transfers focus between #vsco-collect and #vsco-cancel, and does not steal background focus.
    currentTabs = [
      { id: 3, windowId: 1, index: 0, highlighted: true, active: true, status: 'complete', url: 'https://vsco.co/testartist/gallery', title: 'VSCO' },
    ];
    onHighlighted({ windowId: 1 });
    await sleepMs(160);
    assert.equal(byId.get('vsco').hidden, false);
    assert.equal(byId.get('vsco-collect').hidden, false);
    assert.equal(byId.get('vsco-collect').disabled, false);

    // Start collecting while focused on #vsco-collect -> focus transfers to #vsco-cancel.
    byId.get('vsco-collect').focus();
    byId.get('vsco-collect').click();
    await sleepMs(20);
    assert.equal(byId.get('vsco-collect').hidden, true);
    assert.equal(byId.get('vsco-cancel').hidden, false);
    assert.equal(activeEl, byId.get('vsco-cancel'), 'starting VSCO collect moves focus to #vsco-cancel');

    // Stop collecting while focused on #vsco-cancel -> focus returns to #vsco-collect.
    byId.get('vsco-cancel').click();
    releaseVscoScript([{ result: { text: '', source: 'document', httpStatus: 200 } }]);
    releaseVscoScript = null;
    await sleepMs(30);
    assert.equal(byId.get('vsco-cancel').hidden, true);
    assert.equal(byId.get('vsco-collect').hidden, false);
    assert.equal(activeEl, byId.get('vsco-collect'), 'stopping VSCO collect moves focus back to #vsco-collect');

    // Background completion does not steal focus when another control is focused.
    byId.get('prefix').focus();
    byId.get('vsco-collect').click();
    await sleepMs(20);
    assert.equal(activeEl, byId.get('prefix'), 'background collect start preserves focus on #prefix');
    byId.get('vsco-cancel').click();
    releaseVscoScript([{ result: { text: '', source: 'document', httpStatus: 200 } }]);
    releaseVscoScript = null;
    await sleepMs(30);
    assert.equal(activeEl, byId.get('prefix'), 'background collect end preserves focus on #prefix');

    // 4. #vsco-exit moves focus to #vsco-collect when #vsco stays visible, and falls back when #vsco hides.
    assert.equal(byId.get('vsco-exit').hidden, false);
    announcements.length = 0;
    byId.get('vsco-exit').focus();
    byId.get('vsco-exit').click();
    await sleepMs(30);
    assert.equal(byId.get('vsco-exit').hidden, true);
    assert.equal(byId.get('vsco').hidden, false);
    assert.equal(activeEl, byId.get('vsco-collect'), '#vsco-exit moves focus to #vsco-collect while #vsco stays visible');
    assert.ok(announcements.includes('Back to tabs.'), 'announces Back to tabs');

    // Re-enter VSCO, then replace tab with a non-VSCO page before clicking #vsco-exit so #vsco hides.
    byId.get('vsco-collect').click();
    await sleepMs(20);
    byId.get('vsco-cancel').click();
    releaseVscoScript([{ result: { text: '', source: 'document', httpStatus: 200 } }]);
    releaseVscoScript = null;
    await sleepMs(30);
    currentTabs = [
      { id: 3, windowId: 1, index: 0, highlighted: true, active: true, status: 'complete', url: 'https://gallery.example/other', title: 'Other' },
    ];
    byId.get('vsco-exit').focus();
    byId.get('vsco-exit').click();
    await sleepMs(30);
    assert.equal(byId.get('vsco').hidden, true);
    assert.equal(activeEl, byId.get('page-picker-toggle'), '#vsco-exit falls back to #page-picker-toggle when #vsco hides');

    // 5. Held-Enter repeat guard prevents repeated Enter on all focus-handoff target buttons.
    for (const id of ['toggle-all', 'help-button', 'page-picker-toggle', 'vsco-collect', 'vsco-cancel', 'vsco-exit', 'choose-folder', 'download']) {
      let preventedRepeat = false;
      byId.get(id).dispatchEvent({ type: 'keydown', key: 'Enter', repeat: true, preventDefault() { preventedRepeat = true; } });
      assert.equal(preventedRepeat, true, `repeated Enter is prevented on #${id}`);
      let preventedFresh = false;
      byId.get(id).dispatchEvent({ type: 'keydown', key: 'Enter', repeat: false, preventDefault() { preventedFresh = true; } });
      assert.equal(preventedFresh, false, `non-repeat Enter is allowed on #${id}`);
    }
  } finally {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
});




