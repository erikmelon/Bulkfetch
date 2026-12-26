// Renders the extension's icons from the drawings in tools/icons, with an installed Chrome.
// Run: node tools/make_icons.mjs (set CHROME_PATH to use another Chrome)
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome } from '../tests/e2e/chrome.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'extension', 'icons');
// The small sizes have drawings of their own: scaled down, the large one turns to mush.
const ICONS = { 16: 'icon-16.svg', 32: 'icon-32.svg', 48: 'icon.svg', 128: 'icon.svg' };

const chrome = await findChrome();
if (!chrome) throw new Error('Chrome not found. Set CHROME_PATH.');
const work = await mkdtemp(join(tmpdir(), 'icons-'));
try {
  for (const [size, file] of Object.entries(ICONS)) {
    const svg = await readFile(join(HERE, 'icons', file), 'utf8');
    const page = join(work, `${size}.html`);
    const shot = join(work, `${size}.png`);
    await writeFile(page, `<!doctype html><meta charset="utf-8"><style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    spawnSync(chrome, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
      '--default-background-color=00000000', `--user-data-dir=${join(work, 'profile')}`,
      `--window-size=${size},${size}`, `--screenshot=${shot}`, pathToFileURL(page).href,
    ], { stdio: 'ignore' });
    const png = await readFile(shot);
    // Width and height are at bytes 16 and 20 of a PNG.
    if (png.readUInt32BE(16) !== Number(size) || png.readUInt32BE(20) !== Number(size)) {
      throw new Error(`Chrome drew icon-${size}.png at the wrong size`);
    }
    await writeFile(join(OUT, `icon-${size}.png`), png);
    console.log(`wrote icon-${size}.png`);
  }
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
