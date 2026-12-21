# Mediabunny 1.66.8 (vendored)

Joins a video file and an audio file into one MP4 in the browser, copying packets without re-encoding.

- Upstream: https://github.com/Vanilagy/mediabunny, tag `v1.66.8` (2026-12-15). License: MPL-2.0 (`LICENSE`, unchanged from the tag).
- Files: `mediabunny.min.mjs` and `mediabunny.worker.js` from the GitHub release, unmodified. They are byte-identical to `dist/bundles/` in the npm package `mediabunny@1.66.8`, whose npm provenance says it was built from that tag by `.github/workflows/release.yml`.
- SHA-256:
  - `mediabunny.min.mjs` `e3792bdb58f6ea8de3d74a30b380057661a7621447a54df21090a0b3c8da8d8b`
  - `mediabunny.worker.js` `8ed77db23fe438d0f3ce6ba48f02303507adf4723e5f2841ffda39ca2713453d`
- `.gitattributes` keeps these files byte-exact (no line-ending conversion).
- The worker would otherwise be made from a `blob:` URL, which the extension's CSP blocks; `lib/mux.js` points `Symbol.for('mediabunny:workerUrl')` at the local file.

To update: download the new release's two files, check them against the npm package's `dist/bundles/` and its provenance, and replace them with the new `LICENSE`.
