## Summary

<!-- Briefly describe what this pull request changes and why. Keep it to one topic. -->

## Changelog entry

<!-- What users will notice or what is safer now, written as it should appear in CHANGELOG.md, without naming specific collect-mode sites. For a security fix, use plain words and leave out how the old behavior could be exploited. Write "None" only if users won't notice anything and nothing is safer. Don't edit CHANGELOG.md itself: the entry is added at the next release. -->

## Tests run

<!-- List the commands you ran and their results (including the offline suites in tests/e2e/ if browser behavior changed, and any that could not run). -->

- [ ] `npm test` (`node --test tests/unit.test.mjs`)
- [ ] `node tools/check-guardrails.mjs`
- [ ] `npm test` in `tests/e2e`, which runs every offline suite (if browser behavior changed): `...`

## Checklist

- [ ] **Single-topic scope:** Changes are small, focused on one topic, and avoid unrelated edits.
- [ ] **Regression test:** If this is a bug fix, added a test and saw it fail with each part of the fix removed. Parts removed: `...`
- [ ] **Changelog:** Wrote the entry above (or "None"), and left `CHANGELOG.md` and the version in `extension/manifest.json` unchanged unless this is a release.
- [ ] **Privacy & security hygiene:** Uses only made-up accounts, IDs, and links; contains no personal OS paths, credentials, tokens, or unfixed exploit steps.
- [ ] **Permissions & vendor limits:** Adds no new permissions in `extension/manifest.json` without owner approval and leaves `extension/vendor/` unmodified.
- [ ] **Terminology & license:** Follows `GLOSSARY.md` for user-facing wording and keeps any dependencies GPL-3.0 compatible.
