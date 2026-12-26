## Summary

<!-- Briefly describe what this pull request changes and why. Keep it to one topic. -->

## Tests run

<!-- List the commands you ran and their results (including any offline E2E tests in tests/e2e/ if browser behavior changed). -->

- [ ] `npm test` (`node --test tests/unit.test.mjs`)
- [ ] `node tools/check-guardrails.mjs`
- [ ] Matching offline E2E test(s) in `tests/e2e/` (if browser behavior changed): `...`

## Checklist

- [ ] **Single-topic scope:** Changes are small, focused on one topic, and avoid unrelated edits.
- [ ] **Regression test:** Added a regression test if this is a bug fix.
- [ ] **Changelog:** Added user-visible changes under `## Unreleased` in `CHANGELOG.md` without naming specific collect-mode sites (and without bumping `extension/manifest.json` version unless releasing).
- [ ] **Privacy & security hygiene:** Uses only made-up accounts, IDs, and links; contains no personal OS paths, credentials, tokens, or unfixed exploit steps.
- [ ] **Permissions & vendor limits:** Adds no new permissions in `extension/manifest.json` without owner approval and leaves `extension/vendor/` unmodified.
- [ ] **Terminology & license:** Follows `GLOSSARY.md` for user-facing wording and keeps any dependencies GPL-3.0 compatible.
