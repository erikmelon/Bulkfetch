# Bulkfetch Privacy Policy

Last updated: 2027-01-01

Bulkfetch runs entirely in your browser on your computer. It has no accounts, no analytics, no tracking, no remote code, and no developer-owned servers. Everything you save goes straight to the folder you choose.

## Permissions explained

Chrome shows permission warnings when you install Bulkfetch. Here is every permission declared in `extension/manifest.json` and why it is needed:

- **Access to all websites (`<all_urls>`):** Bulkfetch saves images and videos from the sites you open in **Selected tabs**, Alt+click on a page, or pick from the **Pick from page** list for your **Collection**. Because those items can be on any website, Chrome requires access to all URLs so the extension can fetch files and previews, check selected tabs, read sizes offered by the page, collect items in the tabs you view in the panel's window, and register the streamed video script on pages that load while the side panel is open.
- **Tabs (`tabs`):** Bulkfetch reads the selected tabs in the panel's window (or all tabs in that window when you choose to use all tabs) and listens for tab selection, navigation, and tab-order changes so the grid stays up to date. It also connects to an open tab when fetching or downloading an item through its page.
- **Side panel (`sidePanel`):** Clicking the toolbar icon opens Bulkfetch in Chrome's side panel rather than a popup, because a popup closes as soon as the folder picker opens.
- **Scripting (`scripting`):** Bulkfetch injects scripts into tabs for three purposes:
  - In each tab you view in the panel's window while the side panel is open, to handle Alt+clicks, list images and videos when you open **Pick from page**, and draw numbered badges on the page.
  - On every page that loads in any window while the side panel is open, by registering `extension/content/videodata.js` for `<all_urls>` so it can read streamed video qualities from the page's own data (it stops reading after 30 seconds in tabs you haven't viewed in the panel's window).
  - When a direct fetch does not return an image or video (or fails), to check a selected tab's content type or fetch an item from inside its tab so the page's cookies and Chrome's cache apply, or to download a video file through an open tab of its site.
- **Storage (`storage`):** Bulkfetch saves your naming and proxy fallback settings locally in `chrome.storage.local` so you do not have to re-enter them each time you open the panel, and stores short-lived preview tokens in `chrome.storage.session` while the side panel is open so video and **Pick from page** previews can be served without following redirects.

## Data stored on your computer

Bulkfetch stores only the small amount of local state needed for its features, and never sends it anywhere:

- **Panel settings (`chrome.storage.local`):** Your prefix (for example `House`), separator, start number, digit count, and the optional **Local proxy fallback** setting are stored locally in `chrome.storage.local`.
- **Preview tokens (`chrome.storage.session`):** While the side panel is open, Bulkfetch writes opaque session tokens (`preview-token:<hex>`) in `chrome.storage.session` (via `extension/lib/preview.js`), each mapping to a preview URL and its fetch/locality flags (whether cookies, private-network hosts, or local proxy fallback are allowed). The background service worker (`extension/background.js`) reads these tokens to serve video and **Pick from page** previews without following redirects. Chrome keeps `chrome.storage.session` in memory only (not written to disk), and Bulkfetch revokes tokens when an item is removed, the list or **Collection** is cleared, or the last open side panel closes (see [After the side panel closes](#after-the-side-panel-closes)).
- **Chosen folder (`IndexedDB`):** Your chosen destination folder handle is saved locally in IndexedDB (in the `tab-image-downloader` database, kept under the extension's original name so upgrades do not forget your folder). Before each save, Bulkfetch also writes an `unfinishedWrite` record to that database containing the destination folder handle and filename so an empty unfinished file can be cleaned up if the panel closes mid-save; that `unfinishedWrite` record stays in IndexedDB with the folder handle and last saved filename until the next save replaces it.
- **In memory only:** Loaded images, previews, collected items, and streamed video data are kept only in memory while the side panel is open and are cleared when it closes.

## Collection scripts

While the side panel is open, Bulkfetch uses two scripts to collect items:

- `extension/content/collect.js` runs in the active tab, and in each tab you switch to in the panel's window, to handle Alt+clicks, draw each collected item's badge on the page, and — when you open **Pick from page** — read the page's visible images and videos to list them in the side panel and highlight the focused item on the page.
- `extension/content/videodata.js` is registered dynamically for `<all_urls>` with `persistAcrossSessions: false` when the side panel opens and unregistered when the last open panel closes, so it is added to every page that loads, in any window, while a panel is open (and is also added alongside `collect.js`). It reads streamed video qualities from the page's own data so Alt+clicking a streamed video can save its largest picture and sound files.

How `extension/content/videodata.js` behaves:

- It reads only data the page itself already reads (inline scripts, XHR responses, and `fetch` responses the page reads as text or JSON) and leaves the page's downloads and responses untouched.
- It skips inline scripts, XHR responses, and `fetch` text responses larger than 16 MB (this 16 MB limit does not apply to `fetch` responses the page reads as JSON).
- Video data is kept only in memory and is never sent to external servers.
- In a tab you haven't viewed in the panel's window while the side panel is open, it stops reading after 30 seconds. In a tab you have viewed there, both scripts stay until you close the side panel or leave the page, even when you switch to another tab.
- When the side panel closes, it stops reading within 30 seconds.

### After the side panel closes

When no side panel is open in any window, the background service worker (`extension/background.js`) unregisters `extension/content/videodata.js` and removes any preview tokens that are left.

- **Chrome 142 and later:** this normally happens as soon as the last panel closes.
- **Chrome 116 to 141:** Chrome doesn't tell extensions when the panel closes, so it happens when a page next starts loading.
- **When another side panel takes the place of Bulkfetch's:** Chrome can keep Bulkfetch's panel open but hidden until the other one closes, without telling Bulkfetch when that is. Then it also happens when a page next starts loading.

A page that starts loading before the script is removed may still get it, and the script then stops reading after 30 seconds. In every Chrome version, the service worker checks each time a page starts loading whether anything is left to remove. It doesn't read or store the page's address.

## Network traffic

Bulkfetch makes network requests only to the websites you are viewing, collecting from, or saving from:

- **Selected tabs:** While the side panel shows **Selected tabs**, Bulkfetch requests the address of every selected tab itself (or every tab in the window when you choose to use all tabs), first without cookies, to see whether it is an image or a video. Because the active tab is always selected, this includes ordinary web pages you open while the panel is open — they are requested a second time by the extension. If that request finds an image, Bulkfetch downloads the full image into memory right away. If it does not return an image or video, Bulkfetch checks the tab's content type inside the tab and, if needed, fetches an image from inside the tab (with the page's cookies and Chrome's cache) or retries a video with the browser's cookies for that site or through the tab.
- **Collection items and previews:** Images added to your **Collection** are downloaded in full into memory when they load in the panel. Videos (in **Selected tabs** or your **Collection**) are checked by reading their initial bytes for type detection and loaded for preview in the panel. These items are tried without cookies first, and then, if needed, with the browser's cookies for that site or from inside the page. When you open **Pick from page**, thumbnails for items listed on the active page are loaded without cookies and without following redirects.
- **Candidate image size probes:** When you collect an item (by Alt+clicking on a page or picking it from **Pick from page**), `extension/content/collect.js` probes candidate image URLs offered by the page inside the active tab to read their natural dimensions and choose the largest available version.
- **Saving items:** When you click **Download**, Bulkfetch writes already-loaded images from memory to your chosen folder without fetching them again. Only videos (including separate audio tracks for streamed videos) are fetched from their servers when you save.

Bulkfetch does not contact any developer-owned servers, analytics services, or third-party tracking endpoints. It loads no remote code; the only third-party library it uses ([Mediabunny](extension/vendor/mediabunny/README.md)) is bundled locally inside the extension.

## Deleting your data

All data Bulkfetch stores lives locally in Chrome on your computer:

- **In-memory and session data (`chrome.storage.session`):** Cleared automatically when you remove items, clear the **Collection**, close the last open side panel (see [After the side panel closes](#after-the-side-panel-closes)), or close Chrome.
- **Persistent settings and folder handle (`chrome.storage.local` and `IndexedDB`):** To remove everything stored by Bulkfetch — including saved settings, the saved folder handle, and the `unfinishedWrite` record in `tab-image-downloader` — uninstall Bulkfetch from `chrome://extensions`, which deletes all extension storage in Chrome.

## Chrome Web Store User Data Policy

Bulkfetch's use of information received from Google APIs and browser data accessed by the extension adheres to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use), including the Limited Use requirements. Bulkfetch accesses page content, tabs, and local storage solely to find, preview, and save the items you choose, and never sells, transfers, or uses user data for advertising, profiling, or any unrelated purpose.

## Questions

If you have questions about this privacy policy or how Bulkfetch handles data, please open an issue on [GitHub](https://github.com/erikmelon/Bulkfetch/issues).
