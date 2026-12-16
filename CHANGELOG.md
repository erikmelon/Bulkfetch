# Changelog

## 1.2.0 — 2026-12-16

- **Collect mode.** While the panel is open, Alt+click (⌥-click on a Mac) an image on any page to add it to the grid, and Alt+click it again to remove it. No need to open each image in its own tab first. Ticking, reordering, naming, the folder and the existing-file prompt work as for tabs. **Clear and go back to tabs** ends it.
  - The image is found even under an invisible layer that covers it (as on Instagram), and inside CSS backgrounds.
  - The largest size the page offers (`srcset`, `<picture>`) is saved, measured by loading each one. A one-off check on Instagram, Facebook and VSCO found the same sizes as the "Search by Image" extension. VSCO thumbnails get their original (the URL without `?w=`). Signed links are never changed.
  - The page never receives the Alt+click, so it can't follow a link or treat two Alt+clicks as a double-click (an Instagram like). Normal clicks work as usual.
  - Each collected image gets a numbered badge on the page, matching its number in the panel (– when unticked).
  - Collecting runs in the active tab of the panel's window and stops when the panel closes. Switching tabs keeps the collection.
- No new permissions. The in-page part is injected with the existing `scripting` permission and host access.
- **Tests:** 3 new unit tests (16 in total) and a new offline end-to-end test, `collect-offline.mjs` (26 checks). The end-to-end tests now also find Chrome on Windows. A root `package.json` marks the extension's files as ES modules, so the unit tests also run on Node 26, which no longer guesses. Verified on Chrome 159.0.8154.59 (Windows): 16 unit tests, 32 existing end-to-end checks, 33 offline VSCO checks and 26 collect-mode checks pass. The existing tests ran with stand-in images drawn by Chrome, because Pillow wasn't installed.
- `tools/collect-probe.js`: the console script used for the size check, for re-checking a site later.

## 1.1.0 — 2026-12-04

- **VSCO gallery mode.** When the one selected tab is `vsco.co/<username>/gallery`, the panel can collect every photo in the gallery at full size into the usual grid. Ticking, reordering, naming, the folder and the existing-file prompt all work as before. Names default to `<username>_NN` in gallery order. Videos are skipped and counted. If the page structure changes or VSCO's photo list stops answering, it falls back to scrolling the page, and says so.
- No new permissions. `scripting`, `tabs` and the existing host access already cover vsco.co and VSCO's image servers. Originals are fetched by the panel and written with the existing folder writer, so `downloads` isn't needed.
- Internally, grid entries are keyed by string (`tab:<id>`, `vsco:<mediaId>`) instead of tab id.
- **Tests:** 6 new unit tests (13 in total). A new offline end-to-end test against a local fake of vsco.co (33 checks). A live test against the real site, run by hand (`vsco-live.mjs`). Verified on Chrome Beta 160.0.8195.7: 13 unit tests, 32 existing end-to-end checks and 33 offline VSCO checks pass.
- **Live check:** testaccount88 collected and saved all 5 photos at full size. On 2026-12-05 a live run on a large gallery collected all 66 photos across several pages, with no errors and no HTTP 403. Not checked against real examples: VSCO video items and private accounts.

## 1.0.1 — 2026-11-04

Checked against Chrome 156–159. No extension API, manifest key or permission this extension uses changed in those releases. The research and sources are in [docs/research/chrome-alignment.md](docs/research/chrome-alignment.md).

- **Extension:** if the in-tab fallback doesn't answer within 30 seconds (the same limit as the direct fetch), it gives up. This can happen when Chrome has frozen a background tab. Before, the tile could stay on "loading"; now it shows an error with **Retry**.
- **Tests:** the end-to-end test now finds an installed Chrome (stable, Beta, Dev or Canary), or uses `CHROME_PATH`. It prints the Chrome version it tests.
- **Tests:** puppeteer-core 24 → 25.16.0 (needs Node 22.12 or later).
- **Tests:** new checks open the real side panel from the toolbar icon. They check that the panel shows the selected tabs, finds the remembered folder, and closes on a second click. 32 checks in total.
- Verified on Google Chrome Beta 158.0.8127.2: 7 unit tests and 32 end-to-end checks pass.
- `minimum_chrome_version` stays at 116.

## 1.0.0 — 2026-10-17

First release.
