# Bulkfetch Privacy Policy

Last updated: 2026-12-30

Bulkfetch runs entirely in your browser on your computer. It has no accounts, no analytics, no tracking, no remote code, and no developer-owned servers. Everything you save goes straight to the folder you choose.

## Permissions explained

Chrome shows permission warnings when you install Bulkfetch. Here is every permission declared in `extension/manifest.json` and why it is needed:

- **Access to all websites (`<all_urls>`):** Bulkfetch saves images and videos from the sites you open in **Selected tabs**, Alt+click on a page, or pick from the **Pick from page** list for your **Collection**. Because those items can be on any website, Chrome requires access to all URLs so the extension can fetch files and previews, read sizes offered by the page, and collect items in the active tab.
- **Tabs (`tabs`):** Bulkfetch reads the selected tabs in the panel's window and listens for tab selection, navigation, and tab-order changes so the grid stays up to date. It also connects to an open tab when downloading a file through its page or when loading a **VSCO gallery**.
- **Side panel (`sidePanel`):** Clicking the toolbar icon opens Bulkfetch in Chrome's side panel rather than a popup, because a popup closes as soon as the folder picker opens.
- **Scripting (`scripting`):** Bulkfetch injects small scripts into tabs only when needed:
  - When collecting items for your **Collection**, to handle Alt+clicks, list images and videos when you open **Pick from page**, draw numbered badges on the page, and read streamed video qualities while the side panel is open.
  - When a direct fetch fails, to fetch an item from inside its tab so the page's cookies and Chrome's cache apply, or to download a video file through an open tab of its site.
  - For a **VSCO gallery**, to read the gallery's photo list from the open VSCO tab (and scroll the tab if the fallback is needed).
- **Storage (`storage`):** Bulkfetch saves your naming and proxy fallback settings locally in `chrome.storage.local` so you do not have to re-enter them each time you open the panel, and stores short-lived preview tokens in `chrome.storage.session` while the side panel is open so video and **Pick from page** previews can be served without following redirects.

## Data stored on your computer

Bulkfetch stores only the small amount of local state needed for its features, and never sends it anywhere:

- **Panel settings (`chrome.storage.local`):** Your prefix (for example `House`), separator, start number, digit count, and the optional **Local proxy fallback** setting are stored locally in `chrome.storage.local`.
- **Preview tokens (`chrome.storage.session`):** While the side panel is open, Bulkfetch writes opaque session tokens (`preview-token:<hex>`) in `chrome.storage.session` (via `extension/lib/preview.js`), each mapping to a preview URL and its fetch/locality flags (whether cookies, private-network hosts, or local proxy fallback are allowed). The background service worker (`extension/background.js`) reads these tokens to serve video and **Pick from page** previews without following redirects. Chrome keeps `chrome.storage.session` in memory only (not written to disk), and Bulkfetch revokes tokens when an item is removed, the list or **Collection** is cleared, or the side panel closes.
- **Chosen folder (`IndexedDB`):** Your chosen destination folder handle is saved locally in IndexedDB (in the `tab-image-downloader` database, kept under the extension's original name so upgrades do not forget your folder). Before each save, Bulkfetch also writes an `unfinishedWrite` record to that database containing the destination folder handle and filename so an empty unfinished file can be cleaned up if the panel closes mid-save; that `unfinishedWrite` record stays in IndexedDB with the folder handle and last saved filename until the next save replaces it.
- **In memory only:** Loaded previews, collected items, and streamed video data are kept only in memory while the side panel is open and are cleared when it closes.

## Collection scripts

When you open the side panel, Bulkfetch uses two scripts to collect items in the active tab:

- `extension/content/collect.js` handles Alt+clicks, draws each collected item's badge on the page, and — when you open **Pick from page** — reads the page's visible images and videos to list them in the side panel and highlight the focused item on the page.
- `extension/content/videodata.js` reads streamed video qualities from the page's own data so Alt+clicking a streamed video can save its largest picture and sound files.

Both scripts run only while the side panel is open:

- `extension/content/videodata.js` is registered dynamically with `persistAcrossSessions: false` when the panel opens and unregistered when the panel closes.
- It reads only data the page itself already reads (inline scripts, XHR responses, and `fetch` responses the page reads as text or JSON), leaves the page's downloads and responses untouched, and skips text larger than 16 MB.
- Video data is kept only in memory and is never sent to external servers.
- In any tab where the collector is not active (such as a background tab, or after the side panel closes), `extension/content/videodata.js` stops reading within 30 seconds.

## Network traffic

Bulkfetch makes network requests only to the websites you are viewing, collecting from, or saving from:

- **Selected tabs and Collection previews:** While the side panel is open, Bulkfetch fetches previews for items in **Selected tabs** and your **Collection** (including image previews, video frames or initial bytes for type detection, and — when you open **Pick from page** — thumbnails for items listed on the active page, loaded without cookies and without following redirects).
- **Candidate image size probes:** When you collect an item (by Alt+clicking on a page or picking it from **Pick from page**), `extension/content/collect.js` probes candidate image URLs offered by the page inside the active tab to read their natural dimensions and choose the largest available version.
- **Saving items:** When you click **Download**, Bulkfetch fetches the full image or video files from the websites of your **Selected tabs** or the servers holding the items in your **Collection**.
- **VSCO gallery:** Bulkfetch contacts `vsco.co` and VSCO's image servers only when you load a **VSCO gallery** such as `https://vsco.co/exampleuser/gallery` (`@exampleuser`), to read the gallery's photo list, display grid thumbnails, and download full-size originals when you save.

Bulkfetch does not contact any developer-owned servers, analytics services, or third-party tracking endpoints. It loads no remote code; the only third-party library it uses ([Mediabunny](extension/vendor/mediabunny/README.md)) is bundled locally inside the extension.

## Deleting your data

All data Bulkfetch stores lives locally in Chrome on your computer:

- **In-memory and session data (`chrome.storage.session`):** Cleared automatically when you remove items, clear the **Collection**, close the side panel, or close Chrome.
- **Persistent settings and folder handle (`chrome.storage.local` and `IndexedDB`):** To remove all saved settings, the saved folder handle, and the `unfinishedWrite` record in `tab-image-downloader`, uninstall Bulkfetch from `chrome://extensions` (which deletes all extension storage in Chrome) or clear the extension's site/storage data in Chrome's DevTools (**Application** tab for the extension's side panel).

## Chrome Web Store User Data Policy

Bulkfetch's use of information received from Google APIs and browser data accessed by the extension adheres to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements. Bulkfetch accesses page content, tabs, and local storage solely to preview and save the items you choose, and never sells, transfers, or uses user data for advertising, profiling, or any unrelated purpose.

## Questions

If you have questions about this privacy policy or how Bulkfetch handles data, please open an issue on [GitHub](https://github.com/erikmelon/Bulkfetch/issues).
