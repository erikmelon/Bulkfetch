# Changelog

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
