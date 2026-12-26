// Zero-dependency Chrome binary discovery shared by tests/e2e/harness.mjs and tools/make_icons.mjs.
import { access } from 'node:fs/promises';

export const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
  '/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
];

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function findChrome(candidates = CHROME_CANDIDATES) {
  const env = process.env.CHROME_PATH;
  if (env) return (await exists(env)) ? env : null;
  for (const path of candidates) {
    if (await exists(path)) return path;
  }
  return null;
}
