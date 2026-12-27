#!/usr/bin/env node
/**
 * Prints the CHANGELOG.md entry for the version in extension/manifest.json,
 * for the text of its GitHub release. Used by .github/workflows/release.yml.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

const REPO_URL = 'https://github.com/erikmelon/Bulkfetch';

/** The entry's text without its heading. Links to files point at the version's own tag. */
export function releaseNotes(changelog, version) {
  const entry = changelog.replace(/\r\n/g, '\n').split(/^## /m).slice(1)
    .find((e) => e.startsWith(`${version} — `));
  const notes = entry?.slice(entry.indexOf('\n')).trim();
  if (!notes) throw new Error(`CHANGELOG.md has no entry for ${version}`);
  return notes.replace(/\]\((?![a-z]+:|#)/g, `](${REPO_URL}/blob/v${version}/`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const read = (file) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');
  console.log(releaseNotes(read('CHANGELOG.md'), JSON.parse(read('extension/manifest.json')).version));
}
