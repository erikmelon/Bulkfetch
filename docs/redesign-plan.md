# Build plan: side panel redesign

Written 2026-12-22 against `main` at `5ce700c` (version 1.6.0). Terms such as source, item and collection are used as `GLOSSARY.md` defines them.

**Goal:** a compact panel where the images get the space. Prefix and folder stay visible; separator, start number and digits go behind a menu.

**Design source:** the Stitch export in `C:\Users\erikm\Dropbox\Coding\stitch_side_panel_media_downloader_redesign\` (outside the repo). It shows the look. Its code is not reused: it depends on remote scripts and fonts, which extension pages block.

## Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Source menu | No menu. The top left shows the source; today's rules for changing source stay |
| 2 | Fonts and icons | System fonts, SVG icons drawn in the code. No new dependencies |
| 3 | Theme | Follows the system. No button |
| 4 | Page badges and messages | New look; messages stay beside the pointer |
| 5 | Number and tick box | In a row under the image, as in the design |
| 6 | Dragging | Tiles move live, as today |
| 7 | Folder access | Asked on Download. A message shows only when something went wrong |
| 8 | Delivery | Two pull requests: the panel, then the page badges |
| 9 | Help | A "?" button opens the shortcuts |
| 10 | Light theme | The Stitch colours, with only the warning text darkened |

**Out of scope:** keeping a collection while viewing tabs, a marker line for dragging, a theme setting, bundled fonts, and any change to loading, naming, folder access or saving.

## Rules for both pull requests

- Plain HTML, CSS and JavaScript, no build step. Minimum Chrome stays 116, so no `light-dark()` (123), `command`/`commandfor` (135) or CSS anchor positioning.
- Keep every id in `els` (`sidepanel.js`) and the classes `.tile`, `.fname`, `.info`, `.num`, `.check`, `.retry`, `.switch`. The end-to-end tests and the script use them.
- Keep the text the tests match: the counts line, tile info, `Download 5 files`, the whole progress line, VSCO status, summary and conflict texts. The design's "items" becomes today's "images", "videos" or "files".
- Keep native `<dialog>`, the `aria-live` regions, Alt+arrow reordering, and Space or Enter to tick.

## Pull request 1: the panel (version 1.7.0)

Files: `extension/sidepanel/sidepanel.html`, `sidepanel.css`, `sidepanel.js`, a new `tests/e2e/panel-offline.mjs`, and the manifest, changelog and README. No changes in `lib/`.

### Step 1. Tests first

Add `tests/e2e/panel-offline.mjs`, set up like `video-tabs-offline.mjs`. It needs no Python fixtures, and its Chrome profile lives in the system temp folder. Mark which checks fail before the redesign and which guard behaviour that already works.

New layout (fail today):

1. At 360×700 with 12 tiles, the Download button is inside the window and only the grid scrolls.
2. 2 columns at 380 px, 3 at 460 px, 4 at 700 px.
3. Separator, start and digits are hidden at first. The menu button shows them, a change updates the names, and Escape or a click outside closes the menu.
4. The bottom bar is at most 96 px high when idle, and at most 120 px while saving a large file, at 360 px wide.
5. The counts line is never cut off at 360 or 460 px with "Reset order" showing.
6. The help button shows the shortcuts.

Behaviour the design would have lost (pass today, must keep passing):

7. More files than the digits allow gives the warning.
8. An empty prefix gives `01.jpg`.
9. Download with no folder opens the picker and then saves, without a second click (replace `showDirectoryPicker` with one that returns an origin-private folder).
10. Space on a focused tile ticks and unticks it. Alt+arrow moves it and keeps focus.
11. Refused folder access shows a message, and nothing is saved.
12. Controls are locked while saving.

### Step 2. Colours and type

Replace the variables at the top of `sidepanel.css` with the roles from `design_tokens_tokens.css`, taking only those in use. Light values go on `:root` and dark ones in `@media (prefers-color-scheme: dark)`, as today. Add `<meta name="color-scheme" content="light dark">`.

- Light warning text: `#8A5000` instead of `#B26A00`. It has at least 5.0:1 on every light surface in the design; the original has 3.3–4.2:1.
- Success green is for icons only. As text it falls below 4.5:1 on the darker light surfaces.
- Tick boxes stay native with `accent-color`. Check that Chrome draws a dark tick on `#7DA6FF`; white would be 2.4:1. If it doesn't, draw the tick with `--color-on-primary`.
- Fonts: `system-ui` for text, `ui-monospace, Consolas, monospace` for file names.
- Icons: CSS masks with inline SVG data, coloured with `currentColor`. They add no text to buttons, so `#download` still reads exactly `Download 5 files`.
- Turn transitions off under `prefers-reduced-motion`.

### Step 3. Page structure

`body` becomes a column of `100dvh`: top bar, strips, grid (the only part that scrolls), bottom bar.

**Top bar, one row:** source icon, `#counts`, `#reset-order`, `#toggle-all`, help.

- The counts line already names the source ("6 tabs · …", "4 collected", "VSCO @name · …"), so it is the label. `sidepanel.js` sets `data-source` on `body` to pick the icon.
- The counts line wraps to a second line instead of being cut off, so the design's separate narrow layout isn't needed.
- The `h1` and `h2` headings stay for screen readers, visually hidden.
- Help is a `<div popover>` opened with `popovertarget`: drag to reorder, Alt+arrow, untick to skip, Alt+click on pages.

**Strips**, one compact row where it fits, shown only when they apply:

- `#source`: the "Use all N tabs in this window" switch.
- `#picks`: the Alt+click reminder and "Clear and go back to tabs".
- `#vsco`: title, collect, stop, back, status and note. The skipped-videos count, "stopped early" and the page-scroll notes stay, all from `renderVsco`.

**Empty state:** use wording that fits Windows and Mac ("Select image or video tabs in the tab strip") instead of "⌘-click". Keep "Alt+click images on any page", which `collect-offline.mjs` checks. Make the same change in `#source-hint` and the help.

### Step 4. Tiles

Move `.num`, `.check` and `.retry` from the thumbnail into a row under it, with a photo or video icon chosen by the tile's existing `video` class. File name and info follow as today.

- Columns: 2 below 420 px, 3 from 420 px, 4 from 640 px.
- Replace the 🚫 and ⚠️ symbols with SVG icons.
- The thumbnail background becomes flat, as in the design. The checkerboard behind transparent images goes, so a dark logo on a transparent background can be hard to see in the dark theme.
- Dragging and `commitDomOrder` don't change.

### Step 5. Bottom bar

- **Row 1:** `#prefix`, the folder button, the numbering button.
- **Row 2:** `#name-preview` (cut with "…", full text in its tooltip) and `#download`.
- **Above the rows, only when needed:** `#name-warning` and `#folder-hint`.
- **From 640 px:** Download moves up to row 1, with CSS only.

Script changes:

- `#choose-folder` becomes the whole folder button, with `#folder-name` inside. `renderFolder` must stop setting `chooseFolder.textContent`, which would remove the name. Set an `aria-label` instead, such as "Folder: Houses. Change".
- `renderFolder` shows `#folder-hint` only for errors. The three everyday hints go.
- The numbering menu is a `<div popover>` holding `#separator` and the `start` and `digits` radio buttons under their current names, so `saveSettings` and `setBusy` keep working. Set its distance from the bottom from the bar's current height when it opens. Add the numbering button to the controls `setBusy` locks.
- **While saving,** `#progress` takes the place of row 2, where Download is disabled anyway. In a mock-up at 360 px the bar was 95 px this way and 133 px with both rows showing. Keep the progress line as one text; the tests match it whole, including "Keep this panel open", which stays for large files only.
- When saving ends, hide `#progress`; the summary dialog already says how it went. Show "Stopped: …" errors in the message line, since no dialog follows them.

### Step 6. Dialogs

Restyle both. In the conflict dialog, put "Continue numbering" first and "Overwrite them" after "Skip those images". The first button gets the focus, so today a stray Enter overwrites files; after this it doesn't.

### Step 7. Finish

- Version 1.7.0 and its changelog entry in the same commit (`CLAUDE.md` rule).
- README: "Use", "Collect mode" and "VSCO gallery mode" where they describe controls, plus the new test.
- Run the unit tests and every offline end-to-end test.
- Compare screenshots with the design at 360, 460 and 720 px in both themes. Include all tile states, a long folder name, a long prefix, the VSCO strip and the saving state.
- By hand in the real side panel: drag with a mouse, choose a folder, the permission prompt after a restart, and one collection on a real page.

## Pull request 2: badges and messages on pages (version 1.7.1)

File: `extension/content/collect.js`, only the overlay's `<style>` block. Start from `main` once pull request 1 is merged.

| Part | Look |
|---|---|
| Number | `#111113` background, `#ECECEF` text |
| "–" (unticked) | `#111113` background, `#A8A8B2` text |
| "…" (loading) | `#243B6B` background, `#DCE6FF` text |
| "!" (failed) | `#FA746F` background, `#490006` text |
| All badges | 24 px high, 2 px white ring, soft shadow |
| Message | `#111113` background, `#ECECEF` text, white ring, beside the pointer |
| Flash on click | `#7DA6FF` border |

- "–" and "…" share the class `muted` today. Add one class for "…" so they can differ.
- The tests find a message by the exact class `note`, with the text directly inside, and a badge by a class starting with `b`. Any icon must come from CSS, not an extra element.
- Messages can be several lines long ("reload the page…"), so use a 12 px radius rather than the design's full pill.
- Check the badges by eye on a white page, a dark page and a busy photo.
- Version 1.7.1 with a changelog entry that names no specific sites. Run the four `collect-*` tests.

## Risks

- **Tests that click through the panel** rely on scrolling to a tile. The grid now scrolls instead of the page. Puppeteer handles this, but `fullPage` screenshots will only show what fits in the window.
- **Many tiles:** a VSCO gallery can hold hundreds. Try one of about 200 and check that scrolling and dragging near the edges still work inside the scrolling grid.

## Baseline before the build

Run 2026-12-22 on Chrome 159.0.8154.113 (Windows), version 1.6.0. Everything passes, so any failure after the redesign comes from the redesign.

| Test | Passed |
|---|---|
| Unit tests | 72 of 72 |
| `e2e.mjs` | 32 of 32 |
| `vsco-offline.mjs` | 41 of 41 |
| `video-tabs-offline.mjs` | 19 of 19 |
| `collect-offline.mjs` | 32 of 32 |
| `collect-video-offline.mjs` | 29 of 29 |
| `collect-streamed-offline.mjs` | 40 of 40 |
| `collect-tabfetch-offline.mjs` | 24 of 24 |

`vsco-live.mjs` was not run: it uses the real site and is run by hand.

On Windows, set `CHROME_PATH` to Chrome's `chrome.exe` first (see the README).
