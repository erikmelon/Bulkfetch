# Bulkfetch Privacy Policy

Bulkfetch runs entirely in your browser on your computer. It has no accounts, no analytics, no tracking, no remote code, and no developer-owned servers. Everything you save goes straight to the folder you choose.

## Permissions explained

Chrome shows permission warnings when you install Bulkfetch. Here is every permission declared in `extension/manifest.json` and why it is needed:

- **Access to all websites (`<all_urls>`):** Bulkfetch saves images and videos from the sites you open in tabs, Alt+click on a page, or pick from the **Pick from page** list. Because those items can be on any website, Chrome requires access to all URLs so the extension can fetch the files, read sizes offered by the page, and collect items in the active tab.
- **Tabs (`tabs`):** Bulkfetch reads the selected tabs in the panel's window and listens for tab selection, navigation, and tab-order changes so the grid stays up to date. It also connects to an open tab when downloading a file through its page or when collecting a VSCO gallery.
- **Side panel (`sidePanel`):** Clicking the toolbar icon opens Bulkfetch in Chrome's side panel rather than a popup, because a popup closes as soon as the folder picker opens.
- **Scripting (`scripting`):** Bulkfetch injects small scripts into tabs only when needed:
  - In collect mode, to handle Alt+clicks, list images and videos when you open **Pick from page**, draw numbered badges on the page, and read streamed video qualities while the side panel is open.
  - When a direct fetch fails, to fetch an item from inside its tab so the page's cookies and Chrome's cache apply, or to download a video file through an open tab of its site.
  - In VSCO gallery mode, to read the gallery's photo list from the open VSCO tab (and scroll the tab if the fallback is needed).
- **Storage (`storage`):** Bulkfetch saves your naming and proxy fallback settings locally in Chrome so you do not have to re-enter them each time you open the panel.

## Data stored on your computer

Bulkfetch stores only the small amount of local state needed for its features, and never sends it anywhere:

- **Panel settings (`chrome.storage.local`):** Your prefix (for example `House`), separator, start number, digit count, and the optional **Local proxy fallback** setting are stored locally in `chrome.storage.local`.
- **Chosen folder (`IndexedDB`):** Your chosen destination folder handle is saved locally in IndexedDB (in the `tab-image-downloader` database, kept under the extension's original name so upgrades do not forget your folder). While a file is being written, Bulkfetch also keeps a temporary note of that file's name and folder handle so an empty unfinished file can be cleaned up if the panel closes mid-save.
- **In memory only:** Loaded previews, collected items, and streamed video data are kept only in memory while the side panel is open and are cleared when it closes.

## Collect-mode scripts

When you open the side panel, Bulkfetch uses two scripts for collect mode:

- `extension/content/collect.js` handles Alt+clicks, draws each collected item's badge on the page, and — when you open **Pick from page** — reads the page's visible images and videos to list them in the side panel and highlight the focused item on the page.
- `extension/content/videodata.js` reads streamed video qualities from the page's own data so Alt+clicking a streamed video can save its largest picture and sound files.

Both scripts run only while the side panel is open:

- `extension/content/videodata.js` is registered dynamically with `persistAcrossSessions: false` when the panel opens and unregistered when the panel closes.
- It reads only data the page itself already reads (inline scripts, XHR responses, and `fetch` responses the page reads as text or JSON), leaves the page's downloads and responses untouched, and skips text larger than 16 MB.
- Video data is kept only in memory and is never sent to external servers.
- In any tab where collect mode is not running (such as a background tab, or after the side panel closes), `extension/content/videodata.js` stops reading within 30 seconds.

## Network traffic

Bulkfetch makes network requests only to fetch the items you ask it to save:

- The websites of the selected tabs you save from.
- The servers that hold the images and videos in your collection, and — only when you open **Pick from page** — the thumbnails for the items listed on the active page (loaded without cookies and without following redirects).
- `vsco.co` and VSCO's image servers, only when you use VSCO gallery mode on a gallery such as `https://vsco.co/exampleuser/gallery` (`@exampleuser`).

Bulkfetch does not contact any developer-owned servers, analytics services, or third-party tracking endpoints. It loads no remote code; the only third-party library it uses ([Mediabunny](extension/vendor/mediabunny/README.md)) is bundled locally inside the extension.

## Questions

If you have questions about this privacy policy or how Bulkfetch handles data, please open an issue on [GitHub](https://github.com/erikmelon/Bulkfetch/issues).
