# Contributor Rules (AI & Human)

Human and AI contributors follow the same rules. Below are the ones that do the most harm when missed. Read the others when they apply:

- Before you plan or write any change: [`CONTRIBUTING.md`](CONTRIBUTING.md), for what must never break, settled design choices, scope and releases.
- When you change what the user sees or does: **For contributors** in [`ACCESSIBILITY.md`](ACCESSIBILITY.md).
- When you write text that users read, including names only screen readers read: [`GLOSSARY.md`](GLOSSARY.md).
- When you change what Bulkfetch requests, reads or stores, or when it does so: [`PRIVACY.md`](PRIVACY.md), and correct it in the same pull request.
- When you touch fetching, redirects, previews or page access, or find a vulnerability: [`SECURITY.md`](SECURITY.md).

## Behavior to keep

- Keep the name `tab-image-downloader` for the database and the folder picker in `extension/lib/folder.js`, and for the database in `tests/e2e/harness.mjs`. A new name makes the extension forget each user's saved folder.
- By default, a public page must never be able to use the extension to reach the user's computer or private network. This covers every source, previews and redirects.
- Use signed links exactly as they are, and decide a file's type from its first bytes.

## Pull requests & scope

- One topic per pull request, kept small and focused.
- One open pull request at a time per code file. If another open one changes the same file, wait until it is merged. `tests/unit.test.mjs` doesn't count.
- Propose a new feature in an issue, and build it once the owner has agreed.
- Others push to this repository. Fetch before you review, comment or push, and read these rules from `origin/main`: your checkout may be behind.
- Do not add new permissions in `extension/manifest.json` without explicit owner approval.
- Keep `extension/vendor/mediabunny` unmodified.
- Plain HTML, CSS, and JavaScript (no build step); minimum Chrome version is 116.
- Licensed under `GPL-3.0-only`. Suggest a new dependency only with a compatible license and a clear reason.

## Changelog

- Change `version` in `extension/manifest.json` only when you are making a release: merging a new version publishes it.
- When you change `version`, add an entry for that version at the top of `CHANGELOG.md` in the same commit, in the style of the existing entries: `## 1.6.0 — 2026-12-21`. A unit test fails without it.
- When a change that users will notice, or that makes the extension safer, doesn't bump the version, leave `CHANGELOG.md` alone and write the entry under **Changelog entry** in the pull request description. Entries added in several open pull requests conflict.
- A version bump collects the entries from the pull requests merged since the last version, together with anything under `## Unreleased`.
- Describe collect mode without naming specific sites.

## Privacy & security

- The repository is public: use made-up accounts, IDs, and links in tests, fixtures, and docs.
- Never commit personal OS paths, credentials, tokens, or real user data.
- Never publish steps for exploiting an unfixed vulnerability; report security issues privately per `SECURITY.md` and describe the fix once resolved.

## Tests & guardrails

- Run unit tests and guardrails before committing:
  - `npm test` (`node --test tests/unit.test.mjs`)
  - `node tools/check-guardrails.mjs`
- Add a regression test for every bug fix. Remove each part of the fix in turn and see the test fail. For the browser suites, remove it in a copy of `extension/` and set `EXTENSION_DIR` to that copy.
- When a test fails only on a slow machine, check what a person acting at that speed would see. If they would hit the same failure, fix the extension and keep the test.
- When browser behavior changes, run `npm test` in `tests/e2e`, which runs every offline suite, and note the result. A suite you didn't edit can still rely on the old behavior.
- If a pull request changes behavior a suite uses and that suite could not run, name it under **Tests run** in the pull request description and read its code for steps that rely on the old behavior.
