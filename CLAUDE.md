## Changelog

- When you change `version` in `extension/manifest.json`, add an entry for that version at the top of `CHANGELOG.md` in the same commit, in the style of the existing entries: `## 1.6.0 — 2026-12-21`. A unit test fails without it.
- When a change users will notice doesn't bump the version, add it under `## Unreleased` at the top. The next version bump turns that section into its entry.
- Describe collect mode without naming specific sites.

Run the unit tests before committing: `node --test tests/unit.test.mjs`
