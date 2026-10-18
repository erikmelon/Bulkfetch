# Tab Image Downloader — Build Brief

Oct 17, 2026 · @Erik Melin

## Goal and scope

Build a Chrome extension that saves the image from each of several selected tabs into a folder the user picks, named in sequence (House\_01.jpg, House\_02.jpg …). This brief is handed as-is to more than one AI builder, so each builds its own version for comparison.

**In scope for v1**

- Tabs the user has opened manually, where each tab is a direct image, for example an Instagram CDN link like `https://scontent-arn2-1.cdninstagram.com/v/…/849891050_…_n.jpg?stp=…&oh=…&oe=6AD90C99`.
- Chrome on macOS.

**Out of scope for v1**

- Picking an image out of a normal web page (tabs that are pages, not images).
- Opening tabs automatically, or scraping a site.
- Converting image formats.
- Any server, account, analytics or network call other than fetching the images themselves.

## User flow

1. **Select tabs.** Cmd-click the image tabs in the tab strip.
2. **Open the panel.** Click the extension icon. A side panel shows a grid with one preview per selected tab, in tab-strip order.
3. **Untick and reorder.** Untick tabs to skip, and drag tiles to change the order. The order decides the numbering.
4. **Set the names.** Enter a prefix and pick the numbering pattern. A live preview shows the resulting names, e.g. House\_01.jpg … House\_12.jpg.
5. **Choose a folder and download.** Pick any folder in a normal macOS folder dialog (the last one is remembered), then press Download.

## Requirements

**Tab selection**

- Use the tabs highlighted in the current window.
- If only one tab is highlighted, offer a toggle to use all tabs in the window instead.
- The grid refreshes when the selection changes while the panel is open.

**Image detection**

- A tab counts as an image when its content type is `image/*`. Do not rely on the URL ending, because query strings hide it.
- A tab that is not an image shows as a greyed-out tile and is skipped.
- A tab whose image fails to load (for example an expired link) shows an error tile and is skipped.
- Each tile shows a thumbnail and the image's pixel dimensions.

**File naming**

- Settings: prefix (`House`), separator (`_`), start number (0 or 1), digits (1, 2 or 3).
- Show a live preview of the first and last file name.
- Take the file extension from the image's actual type, so a WebP is saved as `.webp`.

**Folder**

- Use the File System Access API (`showDirectoryPicker`) so the user can choose any folder, not just Downloads.
- Remember the chosen folder between sessions (store the handle in IndexedDB). Re-requesting permission after a restart is acceptable.

**Existing files**

- If a target name already exists, ask the user: overwrite, skip, or continue numbering after the highest existing number.

**Downloading**

- Use each tab's URL exactly as it is. Instagram URLs are signed (`oh`) and expire (`oe`), so changing any parameter breaks them.
- Fetch the image bytes and write them to the folder. If a plain fetch fails, fall back to fetching from inside the tab, where the page's cookies apply.
- Download in the grid order.

**Feedback**

- Show progress while saving.
- End with a summary: number saved, number failed, and the reason for each failure.

## Technical constraints

- Chrome extension, Manifest V3.
- UI in Chrome's **side panel**, opened by clicking the extension icon. A regular popup closes when the folder dialog takes focus, so it is not an option.
- Permissions: `tabs`, `sidePanel`, `scripting`, `storage`, plus host access to all URLs (needed to fetch images from any site).
- Plain HTML, CSS and JavaScript; no build step is required. Small libraries are fine if they are bundled locally.
- No remote code, no external servers.

## Acceptance tests and deliverable

The build is done when all of these pass:

- [ ] 10 Instagram image tabs selected, prefix `House`, start 1, two digits: the folder contains House\_01.jpg … House\_10.jpg, in grid order, and every file opens as a valid image.
- [ ] Dragging a tile to a new position changes which file gets which number.
- [ ] A selection that includes a normal web page: the page is greyed out and skipped, and the others are saved.
- [ ] An expired or broken image link: an error tile is shown, the others are saved, and the summary names the failure.
- [ ] Running again into the same folder triggers the existing-file prompt, and each of its three choices works.
- [ ] After restarting Chrome, the last folder is remembered (a permission re-prompt is fine).
- [ ] A WebP image is saved with a `.webp` extension.

**Deliverable:** a folder that loads through `chrome://extensions` → Developer mode → Load unpacked, plus a short README with the install steps and any known limitations.
