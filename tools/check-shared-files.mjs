#!/usr/bin/env node
/**
 * Fails when an older open pull request changes a file under extension/ that this one changes too,
 * and names it. Used by .github/workflows/shared-files.yml.
 *
 * Run by hand (needs the gh command): node tools/check-shared-files.mjs <pull request number>
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';

/** The older pull requests that share code files with this one, oldest first. `changed` maps each number to its files. */
export function sharedFiles(number, changed) {
  const own = new Set(changed.get(number).filter((file) => file.startsWith('extension/')));
  return [...changed]
    .filter(([other]) => other < number)
    .sort(([a], [b]) => a - b)
    .map(([other, files]) => ({ number: other, files: [...new Set(files)].filter((file) => own.has(file)) }))
    .filter(({ files }) => files.length > 0);
}

function main() {
  const number = Number(process.argv[2]);
  if (!Number.isInteger(number) || number < 1) throw new Error('Give the number of a pull request.');

  const repo = process.env.GITHUB_REPOSITORY || 'erikmelon/Bulkfetch';
  const list = (query, jq) => execFileSync('gh', ['api', '--paginate', `repos/${repo}/pulls${query}`, '--jq', jq], { encoding: 'utf8' })
    .split('\n').filter(Boolean);
  // A renamed file counts under both names.
  const filesOf = (n) => list(`/${n}/files?per_page=100`, '.[] | .filename, (.previous_filename // empty)');

  const older = list('?state=open&per_page=100', '.[].number').map(Number).filter((n) => n < number);
  const shared = sharedFiles(number, new Map([...older, number].map((n) => [n, filesOf(n)])));
  if (shared.length === 0) {
    console.log('No older open pull request changes the same code files.');
    return;
  }
  for (const other of shared) {
    console.error(`Pull request ${other.number} is older, still open, and also changes ${other.files.join(', ')}.`);
  }
  console.error('Nothing in the code needs fixing for this check. Wait until the older ones are merged or closed, update this pull request if it conflicts, then run this check again.');
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main();
}
