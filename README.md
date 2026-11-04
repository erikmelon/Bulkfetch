# Tab Image Downloader

A Chrome extension (Manifest V3) that saves the image from each selected tab into a folder you choose, named in sequence: `House_01.jpg`, `House_02.jpg`, …

## Install

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder in this project.
4. Optional: pin the extension from the puzzle-piece menu so its icon stays in the toolbar.

No build step is needed. The extension has no dependencies, makes no calls to any server, and does no analytics.

## Use

1. **Select tabs.** ⌘-click the image tabs in the tab strip.
2. **Open the panel.** Click the extension icon. The side panel shows one tile per selected tab, in tab-strip order, with a thumbnail, the pixel size and the file type. If you change the selection while the panel is open, the grid updates.
3. **Untick and reorder.** Untick tiles to skip them. Drag tiles to change the order, or focus a tile and press ⌥ + arrow keys. The blue badge shows the number each image will get. **Reset order** goes back to tab-strip order.
4. **Set the names.** Enter a prefix and choose a separator, a start number (0 or 1) and the number of digits (1–3). The preview shows the first and last file name.
5. **Choose a folder and download.** Click **Choose…** to pick any folder, then press **Download**. The folder is remembered. After a Chrome restart, Chrome may ask you to allow access to it again.

If only one tab is selected, the panel offers **Use all tabs in this window**.

Tiles:

- **Greyed out:** the tab isn't an image (for example a normal web page). It is skipped.
- **Red:** the image couldn't be loaded (for example an expired link). It is skipped, the reason is shown, and it is listed in the summary. **Retry** tries again.

If file names already exist in the folder, you're asked to **overwrite** them, **skip** those images, or **continue numbering** after the highest existing number (`House_11.jpg` …).

When it finishes, a summary shows how many images were saved, how many failed, and why each one failed.

## How it works

- **Image detection.** A tab counts as an image based on its real content, never its URL ending. The extension reads the file's first bytes and uses the `Content-Type` header only as a fallback. The extension comes from the actual type, so a WebP served as `image/jpeg` is still saved as `.webp`. Formats are never converted. The bytes are written exactly as downloaded.
- **URLs are used exactly as they are.** Signed links (Instagram's `oh`/`oe` parameters) are never changed.
- **Fetching.** The extension first fetches the image directly. If that fails, it runs a small script inside the tab and fetches the image there, where the page's cookies and Chrome's cache apply. This also recovers an image that a tab still shows after its link has expired, when Chrome has it cached.
- **Expired Instagram links** are recognised from the `oe` parameter, and the error tile shows when the link expired.
- **Saving** uses the File System Access API (`showDirectoryPicker`). The folder handle is kept in IndexedDB. Naming settings are kept in `chrome.storage.local`.
- The UI is in Chrome's side panel, because a popup would close when the folder dialog opens.

## Project layout

```
extension/               ← load this folder in chrome://extensions
  manifest.json
  background.js          opens the side panel when the icon is clicked
  sidepanel/             the UI (HTML, CSS, JS)
  lib/naming.js          file names, conflicts, "continue numbering"
  lib/imagetype.js       detects the real image type from the bytes
  lib/loader.js          fetches a tab's image (directly, then from inside the tab)
  lib/folder.js          folder picker, IndexedDB handle storage, writing files
  icons/
tests/unit.test.mjs      node --test tests/unit.test.mjs
tests/e2e/               end-to-end test in real Chrome (see below)
tools/make_icons.py      regenerates the icons (needs Pillow)
```

## Tests

- **Unit tests** (naming, conflict handling, type detection): `node --test tests/unit.test.mjs`
- **End-to-end:** needs Node 22.12 or later. In `tests/e2e`, run `npm install`, then `python3 make_fixtures.py`, then `node e2e.mjs`.
  - The test starts a local image server. It launches Chrome headless, with a throwaway profile and the extension loaded.
  - **Which Chrome:** the first one installed among Google Chrome, Chrome Beta, Chrome Dev and Chrome Canary in `/Applications`. To test a different one, set `CHROME_PATH`, for example:

    ```bash
    CHROME_PATH="/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta" node e2e.mjs
    ```

    The first line of output shows the version tested.
  - **What it checks:** every acceptance test in the brief, in 32 checks. Most use the panel page opened in a normal window. Four open the real side panel from the toolbar icon.
  - **How it tests:** it uses Instagram-style signed URLs that return 403 if any parameter changes. The macOS folder dialog can't be automated, so an origin-private folder stands in for it. The drag test sends synthetic drag events.
  - **Last run:** 2026-11-04 on Chrome Beta 158.0.8127.2. All 32 passed.
  - If `npm install` fails with `EACCES`, your npm cache contains files owned by root. Use `npm install --cache "$TMPDIR/npmcache"`.

**Not covered by the automated tests:** the real folder dialog, the permission prompt after a restart, real Instagram links, and dragging with a real mouse. Check these by hand once.

## Known limitations

- **Protected folders.** Chrome won't let websites or extensions write to some folders, such as your home folder itself, system folders and `~/Library`. If Chrome says a folder "contains system files", pick a subfolder (for example a folder inside Pictures or Downloads).
- **Permission after restart.** Chrome remembers the folder but may ask once per session before writing to it again. You'll see this prompt when you press Download.
- **Expired links.** If a signed link has expired and Chrome doesn't have the image cached, it can't be downloaded. Reopen the image from the source site to get a fresh link.
- **Sleeping tabs.** Tabs Chrome has discarded to save memory can only be fetched directly. If such an image needs the site's cookies, click the tab once so it reloads, and the tile retries.
- **`file://` tabs** don't work unless **Allow access to file URLs** is turned on in the extension's details. Even then, local files may not load. They are outside the brief's scope.
- **No preview for some formats.** Chrome can't display HEIC or TIFF images. They are still saved, but without a preview or pixel size.
- **Memory.** Loaded images are kept in memory while the panel is open, so they aren't downloaded twice. Selecting hundreds of very large images at once uses a lot of memory.
- **Number width.** If there are more images than the digits setting allows (for example 12 images with 1 digit), the larger numbers get extra digits and a warning is shown. Finder may then sort them out of order.
- Picking images out of normal web pages, opening tabs automatically, and converting formats are out of scope for v1, as the brief says.
