#!/usr/bin/env node
/**
 * Zero-dependency repository guardrail checks for Bulkfetch.
 *
 * Verifies:
 *  1. Tracked non-vendor text files contain no personal OS paths.
 *  2. Tracked non-vendor text files contain no common secret/token patterns.
 *  3. CHANGELOG.md contains no disallowed collect-mode site names.
 *  4. "Last updated" in PRIVACY.md is no older than the latest change to that file.
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const EXCLUDED_PREFIXES = ['extension/vendor/'];

const BINARY_EXTENSIONS = new Set([
  '.avif', '.bmp', '.eot', '.gif', '.gz', '.ico', '.jpeg', '.jpg',
  '.mkv', '.mov', '.mp3', '.mp4', '.pdf', '.png', '.tar', '.ttf',
  '.wav', '.webm', '.webp', '.woff', '.woff2', '.zip',
]);

const PERSONAL_PATH_RULES = [
  {
    name: 'personal-path-macos',
    label: 'macOS personal path',
    pattern: /(?:^|[\s"'`(=:])(\/Users\/[A-Za-z0-9._-]+\/)/,
  },
  {
    name: 'personal-path-linux',
    label: 'Linux personal path',
    pattern: /(?:^|[\s"'`(=:])(\/home\/[A-Za-z0-9._-]+\/)/,
  },
  {
    name: 'personal-path-windows',
    label: 'Windows personal path',
    pattern: /(?:^|[\s"'`(=:])([A-Za-z]:[\\/]Users[\\/][A-Za-z0-9._-]+[\\/])/,
  },
];

const SECRET_RULES = [
  {
    name: 'secret-github-token',
    label: 'GitHub token',
    pattern: /\bgh[pousr]_[A-Za-z0-9]{36}\b/,
  },
  {
    name: 'secret-github-pat',
    label: 'GitHub fine-grained token',
    pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
  },
  {
    name: 'secret-aws-key',
    label: 'AWS access key ID',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    name: 'secret-api-key',
    label: 'API secret key',
    pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    name: 'secret-stripe-key',
    label: 'Stripe secret key',
    pattern: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  },
  {
    name: 'secret-slack-token',
    label: 'Slack token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  },
  {
    name: 'secret-google-api-key',
    label: 'Google API key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    name: 'secret-private-key',
    label: 'private key PEM header',
    pattern: new RegExp('-----BEGIN ' + '(?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----'),
  },
];

// Disallowed specific site names in CHANGELOG.md (collect mode must be described generically).
// VSCO is permitted because the changelog names the former VSCO gallery mode.
const DISALLOWED_CHANGELOG_SITE_PATTERNS = [
  'instagram',
  'tiktok',
  'twitter',
  'x\\.com',
  'reddit',
  'pinterest',
  'tumblr',
  'facebook',
  'youtube',
  'threads\\.net',
  'bluesky',
  'bsky\\.app',
  'flickr',
  'imgur',
  'weibo',
  'xiaohongshu',
  'douyin',
  'pixiv',
  'deviantart',
  'artstation',
  'behance',
  'dribbble',
  'vimeo',
  'twitch',
  'snapchat',
  'linkedin',
];

const DISALLOWED_CHANGELOG_SITE_RE = new RegExp(
  `\\b(${DISALLOWED_CHANGELOG_SITE_PATTERNS.join('|')})\\b`,
  'i',
);

export function normalizeRelPath(relPath) {
  return relPath.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isExcludedPath(relPath) {
  const normalized = normalizeRelPath(relPath);
  if (EXCLUDED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return true;
  }
  const ext = path.extname(normalized).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

export function isBinaryBuffer(buffer) {
  const sampleLen = Math.min(buffer.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

export function checkPersonalPaths(filePath, content) {
  const violations = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of PERSONAL_PATH_RULES) {
      const match = rule.pattern.exec(line);
      if (match) {
        violations.push({
          file: filePath,
          line: i + 1,
          rule: rule.name,
          message: `disallowed ${rule.label} (${match[1]})`,
        });
      }
    }
  }
  return violations;
}

export function checkSecrets(filePath, content) {
  const violations = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of SECRET_RULES) {
      if (rule.pattern.test(line)) {
        violations.push({
          file: filePath,
          line: i + 1,
          rule: rule.name,
          message: `potential ${rule.label} detected`,
        });
      }
    }
  }
  return violations;
}

export function checkChangelogSites(filePath, content) {
  const violations = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const match = DISALLOWED_CHANGELOG_SITE_RE.exec(lines[i]);
    if (match) {
      violations.push({
        file: filePath,
        line: i + 1,
        rule: 'changelog-collect-site-name',
        message: `disallowed collect-mode site name "${match[1]}" in CHANGELOG.md`,
      });
    }
  }
  return violations;
}

/** `changed` is the day the file last changed (YYYY-MM-DD), or null when that isn't known. */
export function checkPrivacyDate(filePath, content, changed) {
  const lines = content.split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith('Last updated:'));
  const date = /^Last updated: (\d{4}-\d{2}-\d{2})$/.exec(lines[index]?.trimEnd() ?? '')?.[1];
  if (date && (!changed || date >= changed)) return [];
  return [{
    file: filePath,
    line: Math.max(index, 0) + 1,
    rule: 'privacy-date',
    message: date
      ? `"Last updated" says ${date}, but the file changed on ${changed}`
      : 'missing a "Last updated: YYYY-MM-DD" line',
  }];
}

/** The day `relPath` last changed: today if it has uncommitted changes, null without Git or the full history. */
export function lastChanged(rootDir, relPath) {
  const git = (...args) => execFileSync('git', args, {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  try {
    if (git('status', '--porcelain', '--', relPath)) {
      const now = new Date();
      return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    }
    // In a shallow clone, the oldest commit seems to have changed every file.
    if (git('rev-parse', '--is-shallow-repository') === 'true') return null;
    // A merge commit has the date of the merge, not of the change.
    return git('log', '-1', '--no-merges', '--format=%as', '--', relPath) || null;
  } catch {
    return null;
  }
}

function walkDirectory(rootDir, currentDir = rootDir, acc = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const abs = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkDirectory(rootDir, abs, acc);
    } else if (entry.isFile()) {
      acc.push(normalizeRelPath(path.relative(rootDir, abs)));
    }
  }
  return acc;
}

export function getTrackedFiles(rootDir) {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out
      .split('\0')
      .filter(Boolean)
      .map(normalizeRelPath);
  } catch {
    return walkDirectory(rootDir);
  }
}

export function runGuardrails(rootDir) {
  const files = getTrackedFiles(rootDir);
  const violations = [];
  const notes = [];
  let scannedCount = 0;

  for (const relPath of files) {
    if (isExcludedPath(relPath)) continue;
    const absPath = path.join(rootDir, relPath);
    let stat;
    try {
      stat = statSync(absPath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    const buffer = readFileSync(absPath);
    if (isBinaryBuffer(buffer)) continue;

    const text = buffer.toString('utf8');
    scannedCount += 1;

    violations.push(...checkPersonalPaths(relPath, text));
    violations.push(...checkSecrets(relPath, text));

    if (relPath === 'CHANGELOG.md') {
      violations.push(...checkChangelogSites(relPath, text));
    }
    if (relPath === 'PRIVACY.md') {
      const changed = lastChanged(rootDir, relPath);
      if (!changed) notes.push('The date in PRIVACY.md was not compared: that needs the full Git history.');
      violations.push(...checkPrivacyDate(relPath, text, changed));
    }
  }

  return { scannedCount, violations, notes };
}

export function formatViolation(v) {
  return `${v.file}:${v.line}: [${v.rule}] ${v.message}`;
}

function main() {
  const args = process.argv.slice(2);
  let rootDir = path.resolve(import.meta.dirname, '..');
  const rootFlagIdx = args.indexOf('--root');
  if (rootFlagIdx !== -1 && args[rootFlagIdx + 1]) {
    rootDir = path.resolve(args[rootFlagIdx + 1]);
  }

  const { scannedCount, violations, notes } = runGuardrails(rootDir);
  for (const note of notes) console.log(note);
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(formatViolation(v));
    }
    console.error(`Guardrail check failed with ${violations.length} violation(s).`);
    process.exit(1);
  }

  console.log(`Guardrail checks passed (${scannedCount} files scanned).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main();
}
