# Bulkfetch

A Chrome extension (Manifest V3) that saves the image (or video file) from each selected tab into a folder you choose, named in sequence: `House_01.jpg`, `House_02.mp4`, … Or, without opening any tabs, Alt+click the images and videos you want on a page or pick them from the **Pick from page** list in the panel (collect mode).

Website: https://erikmelon.github.io/Bulkfetch/

## Install

Needs Chrome 116 or later on a computer.

1. [Download the ZIP](https://github.com/erikmelon/Bulkfetch/releases/latest/download/Bulkfetch.zip) and unzip it somewhere you'll keep it (or clone the repo). Chrome runs the extension from that folder. The ZIP is the latest version on the [Releases](https://github.com/erikmelon/Bulkfetch/releases) page.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `extension` folder inside the unzipped one.
5. Optional: pin the extension from the puzzle-piece menu so its icon stays in the toolbar.

No build step is needed, and there is nothing else to install: the one library it uses, [Mediabunny](extension/vendor/mediabunny/README.md), is included.

## Use

1. **Select tabs.** Ctrl-click (⌘-click on a Mac) the image tabs in the tab strip.
2. **Open the panel.** Click the extension icon. The side panel shows one tile per selected tab, in tab-strip order, with a thumbnail, the pixel size and the file type. If you change the selection while the panel is open, the grid updates.
3. **Untick and reorder.** Untick tiles to skip them. To change the order, click an item’s number and choose where it goes, drag the tiles, or focus a tile and press Alt (⌥) + arrow keys. The number under each image is the one it will get. **Reset order** goes back to tab-strip order.
4. **Set the names.** Enter a prefix. The button with the sliders opens **Settings**: the separator, the start number (0 or 1), the number of digits (1–3), and **Local proxy fallback** for browsing behind a local proxy. The line beside **Download** shows the first and last file name.
5. **Choose a folder and download.** Click the folder button to pick any folder, then press **Download** (with no folder chosen, **Download** asks for one first). The folder is remembered. After a Chrome restart, Chrome may ask you to allow access to it again.

If only one tab is selected, the panel offers **Use all tabs in this window**. The **?** button shows the shortcuts.

Tiles:

- **Video:** the tab shows a video file (MP4, MOV, WebM, MKV and other containers). The tile shows a frame from it, with its size, length and file size. It is numbered with the images and keeps its own extension (`House_02.mp4` between `House_01.jpg` and `House_03.jpg`). The video is only downloaded when you press **Download**, straight into the folder.
- **Grey, with a crossed circle:** the tab isn't an image or a video (for example a normal web page). It is skipped.
- **Red:** the image couldn't be loaded (for example an expired link). It is skipped, the reason is shown, and it is listed in the summary. **Retry** tries again.

If file names already exist in the folder, you're asked to **continue numbering** after the highest existing number (`House_11.jpg` …), **skip** those images, or **overwrite** them.

When it finishes, a summary shows how many images were saved, how many failed, and why each one failed.

## Collect mode

While the panel is open, **Alt+click** (⌥-click on a Mac) an image on a page to add it to the panel, or open **Pick from page** in the panel to browse and collect items with the keyboard. Do the same again to remove one. This skips opening each image in its own tab.

- **Pick from page:** opens a list of the visible images and videos on the active page inside the side panel. Moving focus through the list scrolls each item into view and draws a highlight ring around it on the page; pressing Space or Enter adds or removes it. The list updates when you switch tabs or follow a link, and **Refresh list** scans again after the page adds more items. Thumbnails load through the extension without cookies and without following redirects.

- **Which image:** the one under the pointer, even when the site covers it with an invisible layer, or when it is a CSS background.
- **Which size:** the largest the page offers. The collector checks the largest claimed size in `srcset` and `<picture>` first, and falls back to the other sizes only if it fails, stalls, or turns out smaller than claimed. Where an image host serves its original when the URL's size parameter is removed, it tries that too. The URL is otherwise kept exactly as the page gave it, so signed links keep working. `tools/collect-probe.js` shows every size a page offers, to check a site by hand.
- **Videos:** Alt+click a video to collect it. Its tile and name work as for a video tab (a streamed one whose picture and sound are joined is saved as `.mp4`), and nothing is downloaded until you press **Download**.
  - A video that plays a file (an MP4, WebM or other video file) is collected as that file.
  - Most players on large sites **stream** instead: they build the video from separate picture and sound files that the page's own data lists in several qualities. The panel finds the clicked video in that data (by its length, the post's link and the page address, or by the post id on the player when the data gives no exact length), takes the largest picture file and the sound file, and joins them into one MP4 while saving, copying them without re-encoding. When the data offers no separate sound file, or a single file with sound is larger, that single file is saved instead.
  - While the panel is open, a small script in each page reads that data as it arrives. It reads only what the page itself reads (XHR responses, and fetch responses the page reads as text or JSON), leaves the page's downloads and responses untouched, skips text over 16 MB, holds the result in memory and sends nothing anywhere. In a tab where collect mode isn't running (a background tab, or after the panel closes) it stops reading within 30 seconds. Data a page loaded before the panel was opened isn't seen, so if a video isn't found, the page says to reload it with the panel open. Live streams, and videos that haven't started loading, get a note of their own.
  - Some sites give their video files only to their own pages. The panel then downloads the file through the page, piece by piece: keep a tab open on that site (one Chrome hasn't put to sleep) until the download has finished (any page of it will do). The tile can't play such a file, so it shows a still of the video as you clicked it.
  - A video played from a streaming playlist (an HLS or DASH link) can't be saved yet; its tile says so. A link that gives something other than a video file (often a web page, when the site only gives the file to its own player) shows as an error.
- **The page doesn't see the click.** An Alt+click doesn't follow links or count as a double-click, so collecting a photo never likes it. Normal clicks work as usual.
- **Badges** on the page show each image's number in the save order, or – when it is unticked in the panel.
- **The grid** shows the collected images in the order you clicked them. Ticking, reordering, the name settings, the folder and the existing-file prompt work as for tabs. **Clear and go back to tabs** ends collect mode.
- **Saved items are unticked** and marked **Saved**, so you can collect more and press **Download** again. Items that failed or were skipped stay ticked. Numbering continues after the last saved number until you change the folder, the prefix or the start number, clear the collection or close the panel. Tick a saved item to save it again.
- Collecting works in the active tab of the panel's window. Switching tabs keeps the collection and moves the collector to the new tab. Closing the panel removes it from every page it ran in.
- The image is downloaded by the panel: directly, then with the browser's cookies, then from inside the page it came from. When the page is public, the panel refuses links and redirects to addresses on your own computer or private network.
- **Third-party code:** joining picture and sound uses [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.8 (MPL-2.0), unmodified in `extension/vendor/mediabunny` with its license and a note on where it came from.

## VSCO gallery mode

When the one selected tab is a VSCO profile gallery (`https://vsco.co/<username>/gallery`), the panel shows a **VSCO gallery** strip with **Collect all photos from @username**.

- **Collecting** reads every photo in the gallery, newest first, as the page shows them. Progress shows as "Collected 120 / ?". **Stop** ends early and keeps what was found.
- **The grid** then shows the whole gallery as tiles. Ticking, reordering, the name settings, the folder and the existing-file prompt work as for tabs. Tiles show VSCO's small 480 px versions. The full-size originals are downloaded only when you press **Download**, one at a time with a short pause.
- **Names** default to `<username>_01.jpg`, `<username>_02.jpg`, … You can change the prefix as usual. The username prefix is only a suggestion for this gallery: your own saved prefix comes back when you leave the VSCO gallery. The file extension comes from VSCO's file name.
- **Videos** are skipped and counted ("3 videos skipped").
- **Back to tabs**, selecting other tabs, or opening another account's gallery leaves the VSCO gallery.

How it works: the gallery page holds the first photos in a `__PRELOADED_STATE__` script. The page deletes the global itself after it loads, so the extension reads the script's text. Later pages come from VSCO's own `/api/3.0/medias/profile` endpoint, which needs the site's cookies, so it is called from inside the VSCO tab (400 ms between pages). The original file is the image URL without its `?w=` size parameter. Photos are told apart by media ID, because many share a file name such as `vsco_110625.jpg`.

If VSCO's page changes and the photo list can't be found, or the endpoint stops answering, the extension says so and falls back to scrolling the VSCO tab and reading the photo links on the page. An unknown account, a hidden gallery, an empty gallery and a refused request (for example HTTP 403) each get their own message.

## Permissions and privacy

Bulkfetch runs locally with no accounts, no analytics, and no remote servers. It only contacts the sites you save from: the sites of your selected tabs, the servers that hold the images and videos in your collection, and, in VSCO gallery mode, `vsco.co` and VSCO's image servers.

Why Bulkfetch asks for each permission:

- **`<all_urls>`** — fetch images and videos from any website you save from or collect on.
- **`tabs`** — read your selected tabs in the panel's window, keep the grid updated when tabs change, and connect to a tab for in-page downloads or VSCO gallery collection.
- **`sidePanel`** — open the UI in Chrome's side panel when you click the toolbar icon.
- **`scripting`** — run the collect-mode scripts while the side panel is open, fetch items from inside a tab when cookies or cache are needed, and read a VSCO gallery tab.
- **`storage`** — save your naming and proxy fallback settings locally in `chrome.storage.local`.

For full details on local storage, collect-mode scripts, and network traffic, see [PRIVACY.md](PRIVACY.md).

## Accessibility

Bulkfetch works with the keyboard alone, and is made to work with screen readers, large text and high-contrast themes. [ACCESSIBILITY.md](ACCESSIBILITY.md) lists the keys, the known limits and how to report a problem.

## How it works

- **Image and video detection.** A tab counts as an image or a video based on its real content, never its URL ending. The extension reads the file's first bytes; the `Content-Type` header alone is never enough, and a file whose type isn't recognised is not saved. The extension comes from the actual type, so a WebP served as `image/jpeg` is still saved as `.webp`, and a video gets its real container's extension. For a video, only the first bytes are read when the tab is shown; the download is then cancelled. If a video file needs the site's cookies, the extension sends them. Formats are never converted. The bytes are written exactly as downloaded.
- **URLs are used exactly as they are.** Signed links (Instagram's `oh`/`oe` parameters) are never changed.
- **Fetching.** The extension first fetches the image directly. If that fails, it runs a small script inside the tab and fetches the image there, where the page's cookies and Chrome's cache apply. This also recovers an image that a tab still shows after its link has expired, when Chrome has it cached.
- **Expired Instagram links** are recognised from the `oe` parameter, and the error tile shows when the link expired.
- **Saving** uses the File System Access API (`showDirectoryPicker`). The folder handle is kept in IndexedDB. Naming settings are kept in `chrome.storage.local`.
- **Files downloaded at save time** (such as VSCO originals) are streamed into the folder piece by piece instead of being held in memory whole. Before anything is written, the first bytes are checked. For a large file, the progress line shows the megabytes saved and asks you to keep the panel open: closing it stops the save. A download that breaks off, or stalls for 60 seconds, fails without leaving a partial file, and a file it would have replaced keeps its old content.
- The UI is in Chrome's side panel, because a popup would close when the folder dialog opens.

## Project layout

```
extension/               ← load this folder in chrome://extensions
  manifest.json
  background.js          opens the side panel when the icon is clicked, and answers the tiles' requests for video previews
  sidepanel/             the UI (HTML, CSS, JS)
  lib/announce.js        screen reader announcements (ARIA live regions)
  lib/announce-core.js   shared classic script for ARIA live regions
  lib/naming.js          file names, conflicts, "continue numbering"
  lib/imagetype.js       detects the real image and video type from the file's bytes
  lib/loader.js          fetches images and videos for tab mode and collect mode
  lib/collect-url.js     collect mode: validates URLs and blocks local or private-network hosts from public pages
  lib/collect-url-core.js  shared classic script for collect mode URL checks
  lib/preview.js         plays a collected video in its tile without following redirects
  lib/tabfetch.js        downloads a file through a page of its site, for files only given to that site's own pages
  lib/mux.js             joins a streamed video's picture and sound files into one MP4
  lib/folder.js          folder picker, IndexedDB handle storage, writing files
  lib/stream.js          helpers for streamed saves: type check on the first bytes, stall timeout
  lib/vsco.js            VSCO gallery: URL detection, reading the page state and API pages
  lib/vsco-tab.js        the small scripts that run inside the VSCO tab
  content/collect.js     collect mode: runs in the page while the panel is open (Alt+click, Pick from page, badges)
  content/videodata.js   collect mode: reads streamed videos' qualities from the page's data
  vendor/mediabunny/     Mediabunny (MPL-2.0), used by lib/mux.js
  icons/
tests/unit.test.mjs      node --test tests/unit.test.mjs
tests/e2e/               end-to-end tests in real Chrome (see below)
docs/                    the website, served by GitHub Pages
PRIVACY.md               privacy policy, permissions, local storage and network traffic
ACCESSIBILITY.md         keyboard use, screen readers, known limits and how to report a problem
tools/icons/             the icon drawings: one for 48 and 128 px, one each for 32 and 16 px
tools/make_icons.mjs     renders them to extension/icons (needs Chrome)
tools/release-notes.mjs  prints the changelog entry for the current version, for its release
tools/check-shared-files.mjs  names older open pull requests that change the same code files (needs gh)
tools/collect-probe.js   console script: lists every size a page offers for an Alt+clicked image
tools/video-probe.js     console script: inspects video elements, fetched media files, and page-data quality lists
tools/check-guardrails.mjs  checks privacy, secrets, and CHANGELOG.md rules
CHANGELOG.md             release history
GLOSSARY.md              terms used for what the side panel shows and saves
LICENSE                  GNU General Public License v3.0
package.json             marks the repo as ES modules for Node tests
.github/workflows/test.yml  CI workflow: runs the unit tests and the offline browser tests on pull requests and pushes to main
.github/workflows/release.yml  publishes a release when the version in manifest.json changes on main
.github/workflows/shared-files.yml  fails when an older open pull request changes the same code files
```

## Tests

- **Unit tests** (naming, conflict handling, image and video type detection, VSCO parsing, collect-mode helpers, reading streamed videos' page data and picking the clicked one, streamed saves): `node --test tests/unit.test.mjs`. GitHub Actions runs them, and every offline browser test below, on each pull request and on pushes to `main`. The browser tests run there in the Chrome that comes with GitHub's Linux runner, or its Windows runner for the two that record AAC sound, which Chrome on Linux can't do.
- **End-to-end:** needs Node 22.12 or later. In `tests/e2e`, run `npm install`, then `python3 make_fixtures.py` (needs Pillow), then `npm test` to run all offline suites (at most three at a time; more can make them fail on a busy computer).
  - To run only some suites, pass name filters: `npm test -- panel collect`. Subsets that don't use the test images (such as `npm test -- panel collect-offline`) work without `python3 make_fixtures.py`; if a chosen suite needs missing images, the runner stops up front and prints how to create them.
  - On computers where Chrome cannot record AAC sound (such as Linux), the runner lists the two AAC suites (`collect-streamed-offline.mjs` and `collect-tabfetch-offline.mjs`) as **not run** with the reason, still runs the others, and notes in the summary that not every suite ran.
  - Each suite starts a local server and launches Chrome headless, with the extension loaded and a new profile in the system temp folder. You can also run any single suite directly (for example `node e2e.mjs`).
  - **Which Chrome:** the first one installed among Google Chrome, Chrome Beta, Chrome Dev and Chrome Canary in `/Applications`. To test a different one, set `CHROME_PATH`, for example:

    ```bash
    CHROME_PATH="/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta" npm test
    ```

    Each suite prints the Chrome version it tested.
  - **Main suite (`node e2e.mjs`):** checks the main user flows. Most use the panel page opened in a normal window. Four open the real side panel from the toolbar icon. It uses Instagram-style signed URLs that return 403 if any parameter changes. The macOS folder dialog can't be automated, so an origin-private folder stands in for it. The drag test sends synthetic drag events.
- **VSCO, offline:** `node vsco-offline.mjs` in `tests/e2e` (needs `npm install`, `python3 make_fixtures.py` with Pillow, and `openssl`). It serves a fake vsco.co and im.vsco.co over local HTTPS, and Chrome is pointed at it with `--host-resolver-rules`, so nothing reaches VSCO. Checks cover a 3-page gallery with videos and a repeated photo, cookie-protected API pages, pauses between requests, originals rather than thumbnails, ticking and reordering, the prefix suggestion, leaving VSCO mode, the page-scroll fallback (structure changed, and API failing mid-way), unknown and empty accounts, and streamed saves (a slow 40 MB original with progress, a download cut off mid-way, an original that turns out to be a web page, and a WebP behind a `.jpg` link, saved twice).
- **VSCO, live:** `node vsco-live.mjs <smallGalleryUser> <largeGalleryUser>` in `tests/e2e` runs against the real vsco.co in a visible Chrome window. Choose two public galleries yourself: one that fits on its first page, and one with more than 14 photos. It saves the whole small gallery and checks that the files are full size. It collects all pages of the large one and saves 2 files. In a headless test run VSCO answered HTTP 403, so this one is run by hand.
  - **Last runs** (before the accounts became arguments): a small gallery passed in full, with all 5 photos at full size. On 2026-12-05 a live run on a large gallery collected all 66 photos across several pages, with no errors and no HTTP 403.
  - If `npm install` fails with `EACCES`, your npm cache contains files owned by root. Use `npm install --cache "$TMPDIR/npmcache"`.

- **Collect mode, offline:** `node collect-offline.mjs` in `tests/e2e` (needs only `npm install`; Chrome draws its own test images). Pages on localhost with images on 127.0.0.1, so the images are cross-site. Checks: a photo under an invisible layer with several `srcset` sizes, a CSS background, a photo inside a link, removing with a second Alt+click, a double Alt+click that must not "like", badges and their numbers, that a loading badge is drawn in another colour than an unticked one, the panel's source icon, normal clicks still reaching the page, switching tabs, saving the full-size bytes, an Alt+click to remove while the panel is busy (the photo and its badge stay, and the page says to wait), removing and collecting again on a page reloaded with the panel open, clearing, and the collector leaving the page when the panel closes.
- **Collect mode with the keyboard, offline:** `node collect-keyboard-offline.mjs` in `tests/e2e` (needs only `npm install`; Chrome draws its own test images). Pages on localhost with images on 127.0.0.1. Checks: opening **Pick from page** with the keyboard, moving through the list, highlighting the focused item on the page, adding and removing images and CSS backgrounds with Space and Enter, live-stream refusal, escaping the list with no keyboard trap, **Refresh list** after dynamic DOM additions (keeping focus on the button), filtering out tiny images and transparent parents, finding images after 3,000 other elements, rescanning after navigating in the same tab and preserving focus on `history.replaceState()` scroll updates, activating an item while an Alt+click is still measuring it, and disabling the picker on `chrome://` pages.
- **The panel, offline:** `node panel-offline.mjs` in `tests/e2e` (needs only `npm install`; the test makes its own images). Checks: that only the grid scrolls and **Download** stays in the window, the columns at three widths, the height of the bottom bar when idle and while saving, the numbering and help menus, a counts line that is never cut off, the digits warning, an empty prefix, ticking, moving and scrolling with the keyboard, high-contrast themes and reduced motion, text at 200% and a 320 px wide or very low panel, **Download** with no folder chosen, Enter when files already exist, refused folder access, a save that stops, and that the controls are locked while saving.
- **Video tabs, offline:** `node video-tabs-offline.mjs` in `tests/e2e` (needs `npm install` and `python3 make_fixtures.py`). Chrome records its own MP4 and WebM clips, and a local server serves them with Range support. Checks: video tiles with a frame, size, length and container next to an image and a normal page, that loading a video tab cancels the download after the first bytes, names in one sequence, counts and button text for images, videos and a mix, byte-for-byte saves (also a 20 MB file with progress, and a video that needs cookies), and a link that stops giving a video.
- **Collect mode on videos, offline:** `node collect-video-offline.mjs` in `tests/e2e` (needs `npm install` and `python3 make_fixtures.py`). Chrome records its own MP4 and WebM clips; the page is on localhost and the files on 127.0.0.1. Checks: a video under an invisible layer, a video with `<source>` children, one whose file Chrome can't play, a `blob:` stream with no page data over a poster image (not collected, with a note), a live `srcObject` stream and a streamed video that hasn't loaded yet (notes of their own), an image next to the videos, removing and a double Alt+click, badges, a file only the player may fetch (an error, never read inside the page), HLS and DASH playlists and a link that answers with a web page (errors that say why), that videos are never loaded as images to measure them, a tile that plays its video through the extension and doesn't follow a redirect, that clicks a page makes itself collect and remove nothing, byte-for-byte saves in click order, and closing the panel while it saves a large video on a slow line (the reopened panel leaves no empty file, and keeps every finished one).
- **Collect mode on streamed videos, offline:** `node collect-streamed-offline.mjs` in `tests/e2e` (needs only `npm install`). Chrome records video-only H.264 and VP9 files and an audio-only AAC file; the pages play them with Media Source, in the page (`blob:`) and in a worker (`srcObject`), and load their qualities as page data. A local CDN gives only a byte range when the URL asks for one. Checks: data loaded before the panel (the reload note), data in the page itself, data by XHR after a reload, by `fetch()` in a worker player and long after the page loaded, videos of one length told apart by the post link, the page URL and the files fetched, a post without a link of its own, one inside a link, and the only video on a page whose sidebar links elsewhere (at an address that names it, and one that doesn't), a double Alt+click, the best size and the combined file size on the tile, a WebM picture file saved as MP4, a best file that needs cookies, saving whole files without byte ranges into MP4s with picture and sound that play at full length, joins that can't work (no picture, no sound, a missing audio file) and one whose download stalls failing and leaving no file, pages that stream (a cancelled, an unread and an event stream download no more than without the extension) and still get responses that behave as without the extension (byte readers, clones, redirects, aborts), a second window's panel whose collector leaves when that panel closes, and closing the panel removing the script from new pages and stopping it in the pages it ran in, at once or (in a background tab) within 30 s.
- **Collect mode and private addresses, offline:** `node collect-private-offline.mjs` in `tests/e2e` (needs `npm install` and `python3 make_fixtures.py`). Made-up public sites and a private server run on this computer, and Chrome is told which one is public. Checks: links and redirects between public sites still load, redirects to a private address are never requested (directly, by way of another site, with cookies, by a video's preview, or by a **Pick from page** thumbnail), and behind a local proxy with **Local proxy fallback** both off (cross-origin fails and names the setting, same-origin still loads through the page, redirects stay blocked) and on (cross-origin loads without cookies, redirects still fail with instructions, private redirects are never requested). Run it on new Chrome versions: the protection relies on how Chrome handles `targetAddressSpace`.
- **Collect mode on files only their page may fetch, offline:** `node collect-tabfetch-offline.mjs` in `tests/e2e` (needs only `npm install`). The CDN answers 403 unless a request carries both the site's cookie and its address as Referer. Checks: videos named only by the id around their player, their qualities in the page itself and in fetched JSON, one whose data was never loaded, the still, size and length on the tile, that the extension's own requests are refused, joining separate picture and sound, a 6 MB file byte for byte, saving after the tab moved on within the site and through another tab of the site, no tab of the site left, a frozen tab, a player that shows the next post (its badge goes, and Alt+click adds that post), a player only an outer container's id surrounds, a file the page may not read either, leaving the page half way, a stall, that the page stops downloading what isn't wanted, and that failures leave no file.

- The end-to-end tests find Chrome in its usual place on Windows, macOS and Linux (`tests/e2e/chrome.mjs` lists the places). Set `CHROME_PATH` to use a Chrome installed somewhere else.

**Not covered by the automated tests:** collect mode on real sites (streamed videos in particular), the real folder dialog, the permission prompt after a restart, real Instagram links, dragging with a real mouse, and the real vsco.co (run `vsco-live.mjs`). Check these by hand once.

## Known limitations

- **Protected folders.** Chrome won't let websites or extensions write to some folders, such as your home folder itself, system folders and `~/Library`. If Chrome says a folder "contains system files", pick a subfolder (for example a folder inside Pictures or Downloads).
- **Permission after restart.** Chrome remembers the folder but may ask once per session before writing to it again. You'll see this prompt when you press Download.
- **Expired links.** If a signed link has expired and Chrome doesn't have the image cached, it can't be downloaded. Reopen the image from the source site to get a fresh link.
- **Sleeping tabs.** Tabs Chrome has discarded to save memory can only be fetched directly. If such an image needs the site's cookies, click the tab once so it reloads, and the tile retries.
- **`file://` tabs** don't work unless **Allow access to file URLs** is turned on in the extension's details. Even then, local files may not load. They are out of scope.
- **No preview for some formats.** Chrome can't display HEIC or TIFF images. They are still saved, but without a preview or pixel size.
- **Closing the panel while it saves.** The file being written is left empty in the folder: Chrome creates it empty and fills it only when the write finishes, and a closing panel can't clean up. The next time the panel opens it removes that empty file (or, if Chrome asks for folder access again, at the next Download). A file with content is never removed.
- **Memory.** Loaded images are kept in memory while the panel is open, so they aren't downloaded twice. Selecting hundreds of very large images at once uses a lot of memory.
- **Number width.** If there are more images than the digits setting allows (for example 12 images with 1 digit), the larger numbers get extra digits and a warning is shown. Finder may then sort them out of order.
- **Videos in tabs** are saved only when the tab shows the video file itself. A video played inside a web page (a post, a reel, a player) isn't a video tab: that tab counts as a normal page. Streamed videos (HLS, DASH) aren't saved. Chrome can't show some formats (for example some MOV or MKV files): those are still saved, but without a frame.
- **Collect mode** saves the largest size a page *offers*. If a site only ever shows a smaller copy, that is what you get. A streamed video is collected only when the page's data lists its files (data a player fetches inside a worker isn't seen), and when its length (within 0.02 s), its post's link or the page address picks it out from the others; on a page that shows several videos of the same length without links, the page address may pick the wrong one. On a page with only one video, its own link can't be told from a sidebar's, so links are left out there: the page address, the length and the files the page fetched pick it out. If the clicked video's own data wasn't seen but another video's was, and the two lengths are within 0.02 s of each other, that other video is collected instead, with no note: the length is all there is to go on. Where the data gives no exact length, only the post id on the player counts: a page that doesn't put it there gets the reload note. Videos from streaming playlists, and images drawn in a `<canvas>`, can't be collected. A video file its server refuses to both the extension and the page shows as an error. The best quality may be HEVC (H.265), which not every PC can play. Pages extensions may not run on (`chrome://`, the Chrome Web Store) don't collect.
- **Behind a proxy** on your own computer or private network, Chrome counts every connection as private, so collect mode fails closed by default (only files the page itself can read without redirecting still load). Turn on **Local proxy fallback** in **Settings** to let collect mode fetch files without cookies; links that redirect still fail because Chrome can't confirm where they lead — open such a file in a tab of its own and save it from there.
- **VSCO videos** are not downloaded yet, only counted. **Private VSCO content** is not supported: Bulkfetch reads what the gallery shows to anyone.
- **VSCO rate limits.** Very large galleries take a while (14 photos per page, 400 ms apart). If VSCO starts refusing requests, the rest is collected by scrolling the page.
- Scraping whole sites, opening tabs automatically, and converting formats are out of scope.

## License

Copyright (C) 2026 erikmelon

Bulkfetch is free software under the [GNU General Public License, version 3](LICENSE). You may use, change and share it. If you distribute it, changed or not, you must make the source code available under the same license. It comes with no warranty.

The video library in `extension/vendor/mediabunny` is by its own authors and is licensed under the [Mozilla Public License 2.0](extension/vendor/mediabunny/LICENSE).
