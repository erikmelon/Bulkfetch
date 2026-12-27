# Contributor Rules (AI & Human)

Follow [`CONTRIBUTING.md`](CONTRIBUTING.md), [`GLOSSARY.md`](GLOSSARY.md), and [`SECURITY.md`](SECURITY.md). Human and AI contributors follow the same rules.

## Pull requests & scope

- One topic per pull request, kept small and focused. Avoid overlapping edits across open PRs.
- Others push to this repository. Fetch before you review, comment or push, and read these rules from `origin/main`: your checkout may be behind.
- Do not add new permissions in `extension/manifest.json` without explicit owner approval.
- Keep `extension/vendor/mediabunny` unmodified.
- Plain HTML, CSS, and JavaScript (no build step); minimum Chrome version is 116.
- Licensed under `GPL-3.0-only`. Suggest a new dependency only with a compatible license and a clear reason.

## Changelog

- When you change `version` in `extension/manifest.json`, add an entry for that version at the top of `CHANGELOG.md` in the same commit, in the style of the existing entries: `## 1.6.0 — 2026-12-21`. A unit test fails without it.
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
- Add a regression test for every bug fix.
- When a test fails only on a slow machine, check what a person acting at that speed would see. If they would hit the same failure, fix the extension and keep the test.
- When browser behavior changes, run the matching offline test in `tests/e2e/` and note which tests were run.
