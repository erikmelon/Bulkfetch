# Changelog

## 1.14.0 — 2027-01-01

- **Removed: VSCO gallery mode.** Bulkfetch no longer collects a whole VSCO gallery at once. You can still collect single photos there with Alt+click or **Pick from page**.
- **Fixed: the video script stayed on after the side panel closed.** Pages you opened afterwards still got the script that reads streamed videos' qualities, for up to 30 seconds each. The data never left the page. The script is now removed when the last side panel closes, or in Chrome 141 and earlier when the next page starts loading. Leftover preview data is removed at the same time.
- **Fixed: a prefix typed just before closing the browser window is no longer lost.** It is now saved as you type.
- **Keyboard:** when you cancel the question about existing files, the focus returns to **Download**, or to a control nearby, instead of being lost.
- **Privacy policy:** it now explains more exactly what Bulkfetch stores, when it contacts websites, how its scripts run and how to delete everything it has saved.
- No new permissions.
- **Tests:** a new offline suite, `side-panel-offline.mjs` (25 checks), tests the real side panel. The gallery's own tests are gone with it, and there are 170 unit tests.

## 1.13.0 — 2026-12-29

- **New: saved items are unticked for you.** After you save a collection, the saved items are unticked and labeled **Saved**, so you can keep collecting and save only what's new. Items that failed or were skipped stay ticked. New items continue the numbering from the last saved one, and Bulkfetch still asks before it replaces a file.
- **Keyboard:** when a button you just used goes away, the focus now moves to one nearby instead of being lost. This covers **Reset order**, clearing a collection, starting, stopping and leaving a VSCO gallery, and closing the summary after a save. Holding Enter doesn't press the next button as well.
- **Voice control:** saying the number shown under an item to open its save order menu now also works when the numbering starts at 0 or an earlier item is unticked.
- **Fixed: website errors listed under Bulkfetch.** When a website's own security rules block one of its requests, Chrome no longer lists the error under Bulkfetch, and the website is told about it as usual.
- No new permissions.
- **Tests:** `panel-offline.mjs` now has 74 checks, `collect-offline.mjs` 47 and `collect-streamed-offline.mjs` 42. A new command runs every offline browser suite, and there are 178 unit tests.

## 1.12.0 — 2026-12-27

- **New: change the order without dragging.** Click an item's number in the panel to open a menu. There you can move the item earlier, later, first or last, or choose its position. The menu also works with the keyboard.
- **Faster streamed videos:** a collected streamed video is ready sooner, because its picture and sound files are now checked at the same time. Saving it also starts a little sooner.
- **Fixed: text that was hard to read** on the **Pick from page** button when you pointed at it while its list was open.
- **Download:** the download button now gives the latest release instead of the newest code. All versions are on the [Releases](https://github.com/erikmelon/Bulkfetch/releases) page.
- No new permissions.
- **Tests:** `panel-offline.mjs` now has 68 checks and `collect-keyboard-offline.mjs` 28, and there are 167 unit tests.

## 1.11.1 — 2026-12-27

- **Fixed: a double Alt+click** now adds an image or video once. Before, it was usually added and then removed again.
- **Pick from page:**
  - The list appears sooner on pages with many videos. A video's own poster image is used as its thumbnail when it has one, and other video thumbnails are filled in after the list appears.
  - The button can no longer be clicked before the panel is ready. On a slow computer, a click just after opening the panel could do nothing.
  - Screen readers and voice control now use the same name for an item as the one shown in the list.
- **Safer loading:**
  - An image or video in a selected tab is only loaded through that tab while the tab is still on the same site.
  - By default, previews of videos and thumbnails from public pages can no longer load anything from your own computer or private network.
- **Accessibility page:** a new [accessibility page](ACCESSIBILITY.md) lists the keys, what works with screen readers and large text, the known limits, and how to report a problem.
- No new permissions.
- **Tests:** `collect-keyboard-offline.mjs` now has 25 checks and `collect-private-offline.mjs` 16, and there are 156 unit tests.

## 1.11.0 — 2026-12-26

- **New: Pick from page.** Collect images and videos with the keyboard, without Alt+click. **Pick from page** in the panel lists the images and videos on the active page. Moving through the list highlights each one on the page, and Space or Enter adds or removes it. The list follows you to other tabs and pages, and **Refresh list** scans again. Thumbnails load without cookies and without following redirects.
- **Screen readers:**
  - The panel now announces file name warnings, a tile's new place when you move it with Alt + arrow keys, **Reset order**, and when a VSCO gallery has to be read by scrolling. Messages from collect mode on the page are announced too. The page itself can't read them.
  - In the grid, the tick box and **Retry** button are now reached directly, and each one names its item. Focus stays on the same tile when it finishes loading, fails or is tried again.
  - The download progress bar now gives its progress to screen readers.
- **Faster collecting:** Alt+click checks the largest size a page offers first, instead of loading every size. If that size fails, stalls or is smaller than claimed, the others are checked, within the same 15 seconds as before.
- **Safer loading from selected tabs:**
  - A public link in a tab can no longer redirect the extension to an address on your own computer or private network. This also covers video previews.
  - Behind a proxy on your own computer or private network, images and videos in tabs load through the tab itself. Videos loaded this way have no preview in the panel.
- **Clearer wording:** if you Alt+click while a VSCO gallery is open in the panel, the message now says "VSCO gallery" instead of "VSCO mode".
- No new permissions.
- **Tests:** the new `collect-keyboard-offline.mjs` has 21 checks. `panel-offline.mjs` now has 60, `collect-offline.mjs` 41 and `collect-private-offline.mjs` 14, and there are 142 unit tests.

## 1.10.0 — 2026-12-26

- **New setting for people behind a local proxy: Local proxy fallback.** Behind a proxy on your own computer or private network, collect mode now only loads files the page itself can read, unless you turn this on. It's off by default, because it skips Chrome's check that a file comes from a public address. With it on, files load without cookies, and links that redirect still fail.
- **The Numbering menu is now called Settings.** The new setting is there too.
- **Safer collecting:**
  - By default, a public page can no longer use a public-looking name that leads to a private address to make the extension fetch files from your own computer or private network.
  - When the page is public, collect mode now also refuses names that only exist on private networks (such as `router`, or names ending in `.internal`, `.home.arpa` or `.localdomain`) and more IPv6 forms of private addresses.
  - A file is only fetched through a tab while that tab is still on the site the file was collected from. If the tab has moved to another site, or is on its way there, nothing is fetched through it.
- **Privacy policy:** a new [privacy policy](PRIVACY.md) explains the permissions, what is stored on your computer and which sites Bulkfetch contacts. The website links to it.
- **README:** **Use** now comes right after **Install**, and there is a new **Permissions and privacy** section.
- No new permissions.
- **Tests:** `collect-private-offline.mjs` now has 13 checks, and there are 121 unit tests.

## 1.9.1 — 2026-12-25

- **Safer collecting:**
  - Only your own Alt+click collects a file. A page can no longer add files to the panel by itself.
  - The panel's preview of a collected video no longer follows redirects, so it can't be led to an address on your own computer or private network. In current Chrome, downloads can't be redirected there either.
  - Behind a proxy on your own computer or network, a collected file whose link redirects now shows an error that says what to do.
- **License:** Bulkfetch is now licensed under the GNU General Public License, version 3.
- **Website:** Bulkfetch has a page of its own at https://erikmelon.github.io/Bulkfetch/, with a download button and install steps.
- No new permissions.
- **Tests:** the new `collect-private-offline.mjs` has 9 checks, `collect-video-offline.mjs` now has 32, and there are 110 unit tests.

## 1.9.0 — 2026-12-24

- **New name: Bulkfetch.** The extension was called Tab Image Downloader, but it saves videos too, and collect mode needs no extra tabs. Your folder and settings are kept.
- **New icon:** a dog with its paws up on the frame, bringing you a photo and a video. The extension saves both, and the old icon only showed a photo. The two smallest sizes are drawn separately, so the icon stays sharp in the toolbar.
- No new permissions.

## 1.8.0 — 2026-12-24

- **Better text scaling and narrow/short panel reflow:** the panel's typography and controls now scale with the browser's text size up to 200%, toolbars wrap cleanly instead of clipping, and short viewports unpin the top and bottom bars so the grid stays usable with vertical scrolling alone.
- **Higher-contrast controls and focus indicators.** Input fields, secondary buttons, dropdowns, segmented options, the download progress track, placeholder text, and checked focus rings now meet WCAG 2.2 AA contrast in both light and dark themes. In collect mode, the selection flash adds a dark outer ring so it stays visible on light pages as well as dark ones.
- **Reduced motion.** When the system asks for less motion, the panel and the flash on a collected image no longer animate. A loading tile shows a still, dashed ring.
- **Screen readers** can jump to the panel's main area, and the switch between one tab and all tabs has a section name.
- **Faster:** large collections and typing a prefix in the panel, badges on pages with many images, finding videos in a page's data, planning names in a folder with many files, and downloads that go through an open tab.
- **Safer collecting.** A public page can no longer make the extension fetch addresses on your own computer or private network, and only web addresses (http and https) are collected.
- **Only real images and videos are saved.** A file whose first bytes aren't a known image or video type is refused, whatever the server calls it.
- **VSCO:** a photo is saved with the extension of its real type, also when its link names another one. If the folder already has an image of that name with any extension, the panel asks first. Leaving VSCO in the tab ends VSCO mode at once.
- **Fixed:** videos in a page's data are now also found when code before them on the same line has a quote in a regular expression.
- No new permissions.
- **Tests:** `panel-offline.mjs` now has 45 checks and `vsco-offline.mjs` 45, and there are 101 unit tests.

## 1.7.1 — 2026-12-22

- **New look for the badges and messages on pages** in collect mode, to match the panel: dark with a white ring, so they show on light pages, dark pages and busy photos.
  - A loading item ("…") is now blue, so it no longer looks like an unticked one ("–"). A failed one ("!") is light red.
- No new permissions.
- **Tests:** `collect-offline.mjs` now has 34 checks.

## 1.7.0 — 2026-12-22

- **A more compact panel.** The images get the space: the top and bottom bars stay in place and only the grid scrolls, in 2, 3 or 4 columns depending on the panel's width. New colours, icons and light and dark themes that follow the system.
  - Each tile's number and tick box are in a row under the image, so they no longer cover it.
  - The prefix and the folder stay visible. Separator, start number and digits are behind the numbering button next to them.
  - While files are saved, the progress takes the place of the **Download** button. When it's done, only the summary shows.
  - A **?** button shows the shortcuts.
  - The panel says something about the folder only when something went wrong.
- **Safer Enter key:** when files already exist, **Continue numbering** is now the first choice. Before, pressing Enter overwrote them.
- Transparent images are shown on a plain background instead of a checkerboard.
- No new permissions.
- **Tests:** a new offline end-to-end test of the panel, `panel-offline.mjs` (38 checks). `collect-offline.mjs` now has 33 checks and `vsco-offline.mjs` 43. All offline tests pass on Chrome 159 (Windows).

## 1.6.0 — 2026-12-21

- **Videos a site only gives to its own pages.** Some servers refuse the extension's own requests. Collect mode then downloads the video through an open tab of that site, piece by piece, so a large file is never held in memory whole. Keep a tab of the site open until the download has finished; any page of it will do. The tile shows a still of the video as you clicked it.
  - A clicked video can now also be found by the post id on its player, when the page's data gives no exact length.
  - When a single file with sound is larger than the separate picture and sound files, the single file is saved.
- **Fixed:** when a feed plays its next post in the same player, Alt+click adds that post. Before, it removed the previous one.
- **Fixed:** after a page reload, a collected item can be removed and collected again. Before, the Alt+click to collect it again was ignored.
- **Fixed:** closing the panel while it saves no longer leaves an empty file behind for good. The panel removes it the next time it opens, or at the next **Download** if Chrome asks for folder access again. A file with content is never removed.
- **Fixed:** Alt+click to remove an item during a download keeps its badge, and the page says to wait until the download has finished. Before, the badge went but the item stayed.
- No new permissions.
- **Tests:** 11 new unit tests (71 in total) and a new offline end-to-end test, `collect-tabfetch-offline.mjs` (24 checks). `collect-offline.mjs` now has 32 checks and `collect-video-offline.mjs` 29. All offline tests pass on Chrome 159 (Windows). Also tried by hand on one real site.

## 1.5.0 — 2026-12-21

- **Streamed videos in collect mode.** Alt+click now also collects videos that a page streams from separate picture and sound files. The best picture file and the sound file are joined into one MP4 while saving, copied without re-encoding.
  - The files are found in the page's own data, which a small script reads while the panel is open. It reads only what the page itself reads, and sends nothing anywhere. In a tab without collect mode it stops within 30 seconds.
  - The clicked video is matched by its length, its post's link, the page address and the files the page fetched. If it isn't found, the page says to reload with the panel open. Live streams and videos that haven't loaded yet get notes of their own.
  - If joining fails or the download stalls for 60 seconds, the reason is shown and no file is left.
  - Known limits: data that a page reads inside a worker isn't seen. If the clicked video's data wasn't seen but that of another video of the same length (within 0.02 s) was, the other video is saved.
- **Fixed:** with panels open in two windows, closing one now also removes its collector from the page.
- No new permissions. Joining uses [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.8 (MPL-2.0), included unmodified in `extension/vendor/mediabunny`. It adds about 775 KB to the extension.
- **Tests:** 25 new unit tests (60 in total) and a new offline end-to-end test, `collect-streamed-offline.mjs` (40 checks). All offline tests pass on Chrome 159.0.8154.113 (Windows).

## 1.4.0 — 2026-12-21

- **Videos in collect mode.** Alt+click a video that plays a file (MP4, WebM and others) to collect it, also under an invisible layer. Its tile, badge, name and saving work as for images and video tabs.
  - Streamed videos can't be collected yet: the page shows a note, and the poster image behind the video is not taken by mistake.
  - A link that gives an HLS or DASH playlist, or a web page instead of a video, shows an error that says why.
- A quick second Alt+click, before the panel has answered, is ignored. A double Alt+click now adds an image or video once.
- No new permissions.
- **Tests:** 4 new unit tests (35 in total) and a new offline end-to-end test, `collect-video-offline.mjs` (25 checks). All offline tests pass on Chrome 159.0.8154.113 (Windows).

## 1.3.0 — 2026-12-20

- **Video tabs.** A tab that shows a video file (MP4, MOV, WebM, MKV, 3GP or AVI) is now saved too, instead of being skipped as "not an image". The tile shows a frame, with the video's size, length and file size. Formats Chrome can't play are saved without a preview.
  - The type comes from the file's first bytes, as for images. The rest is only downloaded when you press **Download**. A video that needs the site's cookies is fetched with them.
  - Videos share the name sequence with images and keep their own extension: `House_01.jpg`, `House_02.mp4`. Counts, the **Download** button and the summary say images, videos or files.
- **Streamed saves.** Videos and VSCO originals are written to the folder as they download, instead of being held in memory whole.
  - For large files the progress line shows the megabytes saved and asks you to keep the panel open.
  - A download now fails after 60 seconds without data, instead of after 60 seconds in total, so large files have time to finish.
  - A failed save leaves no partial file, and a file it was replacing keeps its old content.
- No new permissions.
- **Tests:** 15 new unit tests (31 in total) and a new offline end-to-end test, `video-tabs-offline.mjs` (19 checks). `vsco-offline.mjs` now has 41 checks. All offline tests pass on Chrome 159.0.8154.113 (Windows).

## 1.2.0 — 2026-12-16

- **Collect mode.** While the panel is open, Alt+click (⌥-click on a Mac) an image on any page to add it to the grid, and Alt+click it again to remove it. No need to open each image in its own tab first. Ticking, reordering, naming, the folder and the existing-file prompt work as for tabs. **Clear and go back to tabs** ends it.
  - The image is found even under an invisible layer that covers it, and inside CSS backgrounds.
  - The largest size the page offers (`srcset`, `<picture>`) is saved, measured by loading each one. Where an image host serves its original when the URL's size parameter is removed, that is tried too. Signed links are never changed.
  - The page never receives the Alt+click, so it can't follow a link or treat two Alt+clicks as a double-click (a like). Normal clicks work as usual.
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
- **Live check:** a small gallery collected and saved all 5 photos at full size. On 2026-12-05 a live run on a large gallery collected all 66 photos across several pages, with no errors and no HTTP 403. Not checked against real examples: VSCO video items and private accounts.

## 1.0.1 — 2026-11-04

Checked against Chrome 156–159. No extension API, manifest key or permission this extension uses changed in those releases.

- **Extension:** if the in-tab fallback doesn't answer within 30 seconds (the same limit as the direct fetch), it gives up. This can happen when Chrome has frozen a background tab. Before, the tile could stay on "loading"; now it shows an error with **Retry**.
- **Tests:** the end-to-end test now finds an installed Chrome (stable, Beta, Dev or Canary), or uses `CHROME_PATH`. It prints the Chrome version it tests.
- **Tests:** puppeteer-core 24 → 25.16.0 (needs Node 22.12 or later).
- **Tests:** new checks open the real side panel from the toolbar icon. They check that the panel shows the selected tabs, finds the remembered folder, and closes on a second click. 32 checks in total.
- Verified on Google Chrome Beta 158.0.8127.2: 7 unit tests and 32 end-to-end checks pass.
- `minimum_chrome_version` stays at 116.

## 1.0.0 — 2026-10-17

First release.
