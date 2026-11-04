# Aligning Tab Image Downloader with Chrome 156–159

Research date: 2026-11-04. Baseline: the extension was last verified on Google Chrome 155.0.8059.80 stable. The only browser on this machine is now Google Chrome Beta 158.0.8127.2.

Scope: changes in Chrome/Chromium 156, 157, 158 (Beta) and 159 (Dev/Canary), plus anything announced for later releases, that affect this extension (`extension/`) or its e2e test (`tests/e2e/e2e.mjs`).

Labels used below:
- **Observed** is something read in a primary source or measured on this machine.
- **Inference** is a conclusion drawn from observed facts that no source states directly.
- **Recommendation** is a proposed action.

## TL;DR

- **The extension needs no code changes for 156–159.** No extension API, manifest key or permission it uses is deprecated, removed or changed in those releases. The unmodified extension passed all 28 e2e checks on branded Chrome Beta 158.0.8127.2.
- **The e2e does need one change.** It hard-codes `/Applications/Google Chrome.app`, which no longer exists here. With only the Chrome Beta path swapped in, it passes 28/28 on puppeteer-core 24.43.1.
- **Branded Chrome 158 still loads unpacked extensions over CDP.** Since Chrome 149 it no longer needs `--enable-unsafe-extension-debugging` or the pipe transport. I measured it working without the flag over both pipe and WebSocket.
- **Moving to puppeteer-core 25 breaks 5 e2e checks** because `clickCount` was removed. Changing it to `count` fixes all 5, and `count` already works on 24.x.
- **The e2e does not test the real side panel.** Since Chrome 143, Chromium auto-grants File System Access permission in extension side panels and popups that have no permission-prompt manager. The e2e opens `sidepanel.html` in a normal tab instead, which takes a different path. `page.triggerExtensionAction()` opens the real side panel headless on 158 (measured).

---

## 1. Release status on 2026-11-04

**Observed** (Chromium Dash, Mac, fetched 2026-11-04: `https://chromiumdash.appspot.com/fetch_releases?channel=<Channel>&platform=Mac&num=4` and `https://chromiumdash.appspot.com/fetch_milestone_schedule?mstone=<N>`):

| Channel | Latest Mac build | Date (UTC) |
|---|---|---|
| Extended stable | 156.0.8078.88 | 2026-11-03 |
| Stable | 157.0.8103.39 (stable date 2026-11-03), plus a 158.0.8127.18 entry | 2026-11-03 / 2026-11-04 |
| Beta | 158.0.8127.18 (this machine has 158.0.8127.2, released 2026-10-28) | 2026-11-04 |
| Dev | 159.0.8130.0 | 2026-10-30 |
| Canary | 159.0.8143.0 | 2026-11-04 |

Milestone schedule from the same API:

| Milestone | Beta | Stable | Branch |
|---|---|---|---|
| 153 | 2026-08-19 | 2026-09-08 | 8010 |
| 154 | 2026-09-02 | 2026-09-22 | 8037 |
| 155 | 2026-09-16 | 2026-10-06 | 8059 |
| 156 | 2026-09-30 | 2026-10-20 | 8078 |
| 157 | 2026-10-14 | 2026-11-03 | 8103 |
| 158 | 2026-10-28 | 2026-11-17 (early stable 2026-11-04) | 8127 |
| 159 | 2026-11-11 | 2026-12-08 | (branches 2026-11-09) |
| 160 | 2026-12-02 | 2027-01-05 | — |

Branch numbers come from `https://chromiumdash.appspot.com/fetch_milestones?only_branched=true`.

**Inferences:**
- Chrome now ships a new milestone about every two weeks. So 155 (the last verified version) is already three milestones behind stable 157.
- The 158.0.8127.18 entry in the Stable feed matches 158's scheduled `early_stable` date of 2026-11-04. It is the early-stable rollout, not full stable.

## 2. Sources checked and what they contain

| Source | Result |
|---|---|
| What's new in Chrome extensions, `https://developer.chrome.com/docs/extensions/whats-new` (fetched 2026-11-04) | Newest entry is dated **2026-08-25 (Chrome 153, `browser.publicSuffix`)**. **No entries for Chrome 154–159.** The 2026 entries relevant here are listed in §3. |
| Chrome release notes `https://developer.chrome.com/release-notes/155` … `/159` | All return **HTTP 404**. |
| Beta posts `https://developer.chrome.com/blog/chrome-156-beta`, `-157-beta`, `-158-beta` | Exist, but contain only a pointer to Chrome Status. The 158 post is dated 2026-10-28. `chrome-159-beta` returns 404, since 159 is not in beta yet. |
| Chrome Status per-milestone lists, `https://chromestatus.com/api/v0/features?milestone=155…160` | All features read. The ones relevant here are in §3–§6. **No extension-API features are listed for 156–160.** The only extension item near the window is the `chrome.debugger` host/screenshot restrictions in 155. |
| API reference pages (sidePanel, tabs, scripting, storage, windows), all "Last updated 2026-10-29" | Searched for every "Chrome N+" annotation. The highest is **Chrome 155+** (`tabs.createSplit`, `tabs.unsplit`, `tabs.create({splitWithTabId})`). **Nothing is annotated 156+.** |
| Manifest key list `https://developer.chrome.com/docs/extensions/reference/manifest` | **No new manifest keys** compared with what the extension uses. |
| Chromium Extensions Google Group | **No 2026 PSA found** about side panels, unpacked extensions, developer mode, or CORS for extension pages. I searched the web for these topics plus "Chrome 157/158/159", and the group itself does not render to fetch tools. The older PSAs that still apply are cited in §6. |
| Chrome Enterprise release notes | `support.google.com/chrome/a/answer/7679408` says the notes moved to chromeenterprise.google and lists versions up to 152. `https://chromeenterprise.google/release-notes/` returns 404. **Not found for 156–159.** |

## 3. Extension platform changes since the 155 baseline, and nearby releases

### 3.1 Side Panel API (relevant: the panel is the whole UI)

**Observed** (`https://developer.chrome.com/docs/extensions/reference/api/sidePanel`, last updated 2026-10-29):
- `setPanelBehavior({ openPanelOnActionClick })` is unchanged. It is documented as "Whether clicking the extension's icon will **toggle** showing the extension's entry in the side panel. Defaults to false."
- Additions, all **before** 155:
  - `getLayout()` (Chrome 140+)
  - `close()` (141+)
  - `onOpened` (141+)
  - `onClosed` (142+)
  - In Chrome 145, `close({tabId})` changed to reject when only the global panel is open.
- No 156+ changes are listed.

**Observed on Chrome Beta 158.0.8127.2 (headless, this machine):**
- `chrome.sidePanel.close`, `onOpened`, `onClosed` and `getLayout` all exist. `getLayout()` returned `{side: "right"}`.
- `getPanelBehavior()` returned `{openPanelOnActionClick: true}` after `background.js` ran.
- Triggering the action through CDP opened the real panel. `onOpened` fired with `{path: "/sidepanel/sidepanel.html", windowId}`.
- A further action trigger closed the panel again, which matches the documented toggle.
- Inside the real panel, `chrome.windows.getCurrent()` returned the window the action was triggered in.

**Inference:**
- Nothing in the side panel area forces a change.
- `onOpened`/`onClosed`/`close`/`getLayout` would not simplify this extension: the panel already finds its own window, and nothing needs closing programmatically. Adopting them is optional at best.

### 3.2 Tabs, windows, scripting, storage

**Observed** (reference pages, last updated 2026-10-29):
- No deprecations or behavior changes are annotated for 156+.
- The tabs page still marks only the old `selected` field as deprecated. The windows page marks only the `panel` and `app` window types as deprecated.
- `scripting.executeScript` with `func` is unchanged.
- No `storage.local` changes are listed after Chrome 130 (`getKeys`).

**Observed (pre-155 but relevant):** Split View, from Chrome 140 (`Tab.splitViewId`) and 155 (`tabs.createSplit`, `tabs.unsplit`).

**Observed on Chrome Beta 158** (probe in the scratchpad, not in the project):
- After `tabs.createSplit([tab0, tab1])`, both split tabs reported `highlighted: true`.
- `tabs.highlight({tabs:[0]})` re-highlighted both tabs of the split.
- `onHighlighted` fired with 2 tab IDs.

**Inference:** When the user's active tab is in a Split View, the panel's `refresh()` sees two highlighted tabs. It then shows both, and hides the "Use all N tabs" toggle because the selection is not "single". This is pre-existing behavior (since 140/155), not a 156–159 regression. It is arguably correct, since both tabs are visible, but it is a product decision.

**Observed** (What's new, 2024-11-19, Chrome 132): tabs have a `frozen` property, and "messages sent to frozen tabs will be queued".

**Inference:** `probeInTab` has no timeout. If `executeScript` into a frozen tab waits the same way messages do, a tile could stay "loading". **Not verified.** I found no source that says how `executeScript` behaves on frozen tabs.

### 3.3 New APIs nearby (not required)

**Observed** (What's new):
- **Chrome 148:** the `browser.*` namespace. Per `https://developer.chrome.com/docs/extensions/develop/concepts/browser-namespace`, `chrome` "is not going away", and the guide recommends `minimum_chrome_version: "148"` only if you adopt `browser` unconditionally.
- **Chrome 148:** structured-clone messaging opt-in.
- **Chrome 150:** a `"tab"` context in `chrome.contextMenus`, where items receive all selected tabs.
- **Chrome 153:** an experiment that pins action icons to the toolbar by default.

**Inference:**
- The `browser` namespace brings this Chrome-only extension no benefit.
- The tab-strip context menu is a possible feature (right-click the selected tabs, then "Save images…"), but it needs the `contextMenus` permission. It is out of scope for alignment.
- Default pinning helps discoverability, and no code change is involved.

### 3.4 Manifest V3, `<all_urls>`, `tabs`, `scripting`

**Observed:** No deprecation or removal of MV3 features, `<all_urls>`, `tabs` or `scripting` appears in What's new, the reference pages, or Chrome Status for 155–160.

**Contrary-evidence search:** I specifically searched Chrome Status for "extension" (172 features), "Manifest V2", "sidePanel", "chrome.tabs", "unpacked" and "load-extension". The only extension-API item in or near the window is "Host and screenshot restrictions for `chrome.debugger` API" (Chrome 155, enterprise policy, `https://chromestatus.com/feature/5072259281715200`). This extension does not use `chrome.debugger`.

### 3.5 `minimum_chrome_version` conventions

**Observed** (`https://developer.chrome.com/docs/extensions/reference/manifest/minimum-chrome-version`, last updated 2024-04-26; the `browser`-namespace guide repeats it in 2026):
- Raising the value makes the Web Store show "Not compatible" to older Chrome versions.
- Existing users below the new value "won't receive updates", silently.
- The guide advises treating a raise as "a deliberate decision" and using a staged rollout.

## 4. Fetching: extension-page CORS, cookies, cache

**Observed:**
- No Chrome Status entry for 155–160 changes CORS for extension origins.
- No What's new entry since 2021 mentions extension-page fetch or CORS.
- The 157 "CORS enforcement" item applies to the Background Fetch API only (`https://chromestatus.com/feature/6210300985606144`). This extension does not use Background Fetch.

**Observed on 158:** The e2e checks that depend on fetching all pass:
- The direct fetch from the extension page with `credentials: 'omit'` (Instagram-style signed URLs, WebP mislabeled as JPEG).
- The in-tab `executeScript` fetch with `credentials: 'include'` (the cookie-protected image).
- The expired-link detection.

**Local Network Access, observed:**
- Chrome Status `https://chromestatus.com/feature/5152728072060928` says a permission prompt has gated public-site requests to local or loopback addresses since Chrome 142.
- Chrome 145 split the permission into `local-network` and `loopback-network`.
- Chrome 147 extended the restrictions to WebSockets and WebTransport.
- Chrome 156 removes the `LocalNetworkAccessRestrictionsTemporaryOptOut` enterprise policy.

**Not found:** whether LNA treats `chrome-extension://` origins with host permissions as "public". I searched the LNA blog (`https://developer.chrome.com/blog/local-network-access`, 2025-06-09), the WICG explainer, and Chromium's extensions content-browser-client.

**Observed:** the e2e's loopback (127.0.0.1) server is reachable from the extension page on 158.

**Inference:** Low risk. It would only matter for images hosted on a LAN or NAS address.

## 5. File System Access

### 5.1 Web-platform changes in 156–159

**Observed:**
- Chrome Status lists no File System Access feature shipping in 155–160.
- The relevant FSA entries are older or not shipped:
  - `FileSystemObserver`, enabled by default since 133 (`https://chromestatus.com/feature/4622243656630272`).
  - A proposed `"write"` access mode, with no milestone (`https://chromestatus.com/feature/5324970347200512`).
  - "Change showDirectoryPicker behavior on macOS to allow packages to be selectable", proposed, no milestone (`https://chromestatus.com/feature/5143874943844352`).

**Recommendation:** none needed for 156–159. `FileSystemObserver` would only matter if the panel had to react live to files changing in the target folder. It does not, because it lists names just before writing.

### 5.2 Persistent permissions, and how extension contexts are treated (important)

**Observed** (`https://developer.chrome.com/blog/persistent-permissions-for-the-file-system-access-api`, last updated 2024-01-09, Chrome 122; an old source):
- For websites, storing a handle in IndexedDB and calling `requestPermission()` on a later visit triggers a three-way prompt that includes "Allow on every visit".
- The post does not mention extensions.

**Observed (Chromium source, primary):** `chrome/browser/file_system_access/chrome_file_system_access_permission_context.cc`.
- On **branch-heads/8127 (Chrome 158)** and on `main`, when `requestPermission()` comes from a frame with no `FileSystemAccessPermissionRequestManager`, the code checks for a `chrome-extension` origin. For such an origin it sets the grant to `GRANTED` with `kUpdatePersistedPermission` and reports `kUserGranted`. The in-code comment reads: "Extension contexts (popup, side panel) may not have a permission request manager attached… we can auto-grant the permission for extensions without showing an additional prompt."
- Each branch was checked for this code:

  | Present | Branches (Chrome version) |
  |---|---|
  | Yes | 7499 (143), 7559 (144), 7680 (146), 7727 (147), 7778 (148), 7827 (149), 7871 (150), 7922 (151), 7977 (152), 8059 (155), 8078 (156), 8103 (157), 8127 (158) |
  | No | 7444 (142), 7390 (141), 7339 (140), 7204 (138), 6998 (134), 6834 (132), 6261 (122) |

- On 142 and earlier, the same branch returned `kRequestAborted` when the manager was missing.
- The user-activation check still runs before this point, so `requestPermission()` still needs a click.

**Observed (Chromium source, `main`):**
- `chrome/browser/ui/tabs/tab_features.cc` creates a `FileSystemAccessPermissionRequestManager` for each tab (line ~557).
- `chrome/browser/extensions/extension_view_host.cc`, which hosts extension popups and side panels (`kExtensionSidePanel`), attaches only an Autofill client. Its comment says that "Extension tabs automatically get [helpers] attached in TabHelpers::AttachTabHelpers, but popups don't."

**Inferences:** these are strong, but not verified in the UI, because the macOS folder dialog cannot be automated.
1. In the **real side panel** on Chrome 143 and later, including 155–158, `handle.requestPermission({mode:'readwrite'})` resolves `granted` without a prompt and is stored as a persisted grant. So the README's "Chrome may ask once per session" is probably no longer what users see in the side panel.
2. In **Chrome 116–142**, the same call from the side panel was aborted, so it would not have returned `granted`. The README's "After a Chrome restart, Chrome may ask you to allow access to it again" may never have worked as a prompt in the side panel on those versions. This affects whether `minimum_chrome_version` should be raised to 143 (see Open questions).
3. **The e2e does not exercise this path.** It opens `sidepanel.html` in a normal window, a tab that has a request manager, and it seeds an OPFS handle that is always granted. So it cannot catch regressions in the side panel's FSA behavior.

### 5.3 Blocked folders

**Observed** (same file, branch 8127 and `main`):
- The blocklist still uses `kDontBlockChildren` for the home folder, Desktop, Documents and Downloads. Those folders cannot be picked themselves, but their subfolders can.
- It blocks `~/Library`, `/Applications` and `~/Applications` entirely, plus a list of dot-files and dot-folders.
- It carves out `~/Library/CloudStorage` and `~/Library/Mobile Documents`. Those lines exist in the file; I did not read which block type they use.

**Inference:** This matches the README's "Protected folders" note. Nothing changed for 156–159 that would require editing it.

### 5.4 IndexedDB storage of the folder handle

**Observed** (`https://chromestatus.com/feature/5161589557821440`, Chrome 156):
- IndexedDB moves to a SQLite backend "for new data stores", with "no change to the Web API".
- Existing LevelDB data is left alone in this step. A later "step 3" will migrate existing stores. That step has no milestone.

**Observed on 158:**
- A throwaway e2e profile still created a `.indexeddb.leveldb` store. This feature is rolled out by Finch, so it is off in an unseeded test profile.
- With `--enable-features=IdbSqliteBackingStore` (flag `idb-sqlite-backing-store`, `chrome/browser/about_flags.cc` on branch 8127), the profile created a non-LevelDB store. All 28 checks passed, including "after restarting Chrome the last folder is remembered", with the e2e run on puppeteer-core 25.16.0 with `count: 3`.

**Inference:** Storing a `FileSystemDirectoryHandle` in IndexedDB works on the new backend. The step-3 migration of existing user profiles is a future risk that cannot be tested yet.

### 5.5 Image decoding

**Observed:** JPEG XL decoding is enabled by default from Chrome 155 (`https://chromestatus.com/feature/5114042131808256`). `extension/lib/imagetype.js` already sniffs JXL (both signatures) and maps `image/jxl` to `.jxl`.

**Inference:** JXL tabs now get a thumbnail and pixel size on 155+, with no code change needed. The README's "No preview" list (HEIC, TIFF) is still correct.

## 6. Loading unpacked extensions; Puppeteer e2e

### 6.1 Chrome policy history (older sources, still in force)

**Observed:**
- **Chrome 137** removed `--load-extension` from branded Chrome. It still works in Chromium and Chrome for Testing. PSA by Richard Chen, 2025-04-04: `https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY/m/S0ET5wPjCAAJ`.
- **Chrome 139** also removed `--extensions-on-chrome-urls` and `--disable-extensions-except` from branded builds (What's new, 2025-06-30).
- **Chrome 133, moved to 134:** unpacked extensions loaded from chrome://extensions run only while Developer mode is on. PSA by Oliver Dunk, 2024-12-20, with a follow-up on 2025-02-04: `https://groups.google.com/a/chromium.org/g/chromium-extensions/c/cTdMVtxxooY`.
- The RFC that preceded the removal (Oliver Dunk, 2025-03-18) says "We have no plans to remove the "Load Unpacked" button": `https://groups.google.com/a/chromium.org/g/chromium-extensions/c/aEHdhDZ-V0E/m/UWP4-k32AgAJ`.
- **Not found:** any 2026 announcement that changes unpacked loading or Developer mode.

### 6.2 CDP `Extensions.loadUnpacked` on branded Chrome

**Observed (protocol):**
- `Extensions` is an **experimental** domain (`https://chromedevtools.github.io/devtools-protocol/tot/Extensions/`; protocol JSON rolled 2026-11-04).
- Its commands are `loadUnpacked`, `uninstall`, `getExtensions`, the `*StorageItems` commands, and `triggerAction`. `triggerAction` "Runs an extension default action" on a tab target.

**Observed (Chromium source):** `chrome/browser/devtools/chrome_devtools_session.cc`.
- **Branch 7778 (Chrome 148)** enabled `ExtensionsHandler` loading only when all three hold: `AllowUnsafeOperations()` (true for the pipe transport), the `kEnableUnsafeExtensionDebugging` switch, and a browser target.
- **Branch 7827 (Chrome 149), 7871 (150) and 8127 (158)** require only a browser target, on a trusted client.
- `chrome/browser/devtools/protocol/extensions_handler.cc` (`main`) returns "Method not available." only when that bit is false. It marks CDP installs with `set_installed_via_cdp(true)`.
- I found no branded-build (`GOOGLE_CHROME_BRANDING`) check in these files.

**Observed (Puppeteer):**
- npm `puppeteer-core` latest is **25.16.0** (2026-10-22). Its changelog says "roll to Chrome 156.0.8078.47". `main`'s `revisions.ts` pins 156.0.8078.80.
- The 25.x line requires Node >= 22.12.0. Node on this machine is v26.13.0.
- The last 24.x release is 24.43.1 (2026-05-11). Changelog: `https://github.com/puppeteer/puppeteer/blob/main/packages/puppeteer-core/CHANGELOG.md`.
- 24.41.0 (2026-04-15) added "API to list installed browser extensions and trigger extension actions", which is `browser.extensions()` and `page.triggerExtensionAction()`.
- 25.2.0 (2026-06-22) added "allow extensions to run over websockets".
- 25.0.0 (2026-05-12) breaking changes:
  - removes the deprecated `MouseOptions.clickCount`
  - ESM only
  - Node >= 22
  - `executablePath()` and `defaultArgs()` now return Promises
- `ChromeLauncher.ts` on `main` adds `--disable-extensions` only when `enableExtensions` is false, and does not add `--enable-unsafe-extension-debugging`. Install goes through `browser.installExtension(path)` (`BrowserLauncher.ts`).
- The guide (`docs/guides/chrome-extensions.md`) documents `enableExtensions: [path]`, `browser.extensions()` and `page.triggerExtensionAction(extension)`.

**Observed on this machine** (copies of `extension/` and `tests/e2e/` in the scratchpad; nothing written into the project):

| Run | Result |
|---|---|
| Original `e2e.mjs` with only `CHROME` pointed at `/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta`, puppeteer-core **24.43.1**, `pipe: true` | **28/28 pass**. `browser.version()` = `Chrome/158.0.8127.2`. |
| Same, puppeteer-core **25.16.0** | **5 checks fail**. `panel.click('#prefix', { clickCount: 3 })` no longer selects the text, so names became `HouseGarden_01.webp` and `HouseGardenHouse_01.jpg`. |
| puppeteer-core 25.16.0 with `{ count: 3 }` | **28/28 pass**. `count` is already in 24.43.1's `MouseClickOptions`, where `clickCount` is marked `@deprecated Use count`. |
| Probe, puppeteer-core 25.16.0, `pipe: true` **and** `pipe: false` (`--remote-debugging-port=0`), no `--enable-unsafe-extension-debugging` | The extension loads on branded Chrome Beta 158 both ways. `browser.extensions()` lists it as enabled. `page.triggerExtensionAction()` opens the real side panel, which shows up as a `page` target at `chrome-extension://<id>/sidepanel/sidepanel.html`. |

**Observed** (`https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json`, 2026-11-04): Chrome for Testing is at Stable 157.0.8103.38, Beta 158.0.8127.18, Dev 159.0.8130.0 and Canary 159.0.8142.0.

**Inferences:**
- Branded Chrome Beta 158 is a working e2e target as it stands. `pipe: true` is no longer required on 149+, but it is harmless and keeps working on 148 and older.
- Chrome for Testing is the officially recommended fallback if branded builds ever gate `Extensions.loadUnpacked`. Nothing announces that.
- The `Extensions` CDP domain is still marked experimental, so it could change without a PSA.

## 7. Contrary evidence and limits

- **What I looked for:** deprecations of MV3, `<all_urls>`, `tabs` or `scripting`; side panel behavior changes; CORS changes for extension pages; FSA removals; unpacked-loading changes. **None were found for 156–159** in What's new, the reference pages, Chrome Status, or the group/web searches.
- **Gaps in coverage:**
  - The official per-version release notes return 404.
  - What's new has no entries after 2026-08-25.
  - So a change could have shipped without being documented in those places.
- **What the measurements cover:** the 158 Beta run covers all the APIs the e2e uses. It cannot cover the real macOS folder dialog, the real side panel's permission UI, or 159-only changes. 159 is not on this machine. Chrome for Testing Dev or Canary would be needed to test it.
- **Unreadable history:**
  - Chromium git history pages (`+log`) need sign-in, so I dated changes by checking release-branch heads, not commits. Each "added in Chrome N" claim means "present on branch N, absent on branch N−1".
  - I could not identify the commit or bug behind the side-panel FSA auto-grant. Web search for the comment text found nothing.

---

## 8. Proposed changes

### 8.1 Extension (`extension/`)

| # | What | Why | Source | Risk | Required? |
|---|---|---|---|---|---|
| E1 | Change nothing in the extension code or manifest for 156–159. | No API, key or permission it uses changed; e2e 28/28 on 158. | §2, §3, §6.2 test runs | — | — |
| E2 | Manually check the real side panel on 158: pick a folder, restart Chrome, press Download. Then fix the README's "Permission after restart" and "folder is remembered … may ask" text to match what you see. | Since Chrome 143, side-panel `requestPermission()` is auto-granted and persisted with no prompt. The README describes a prompt. | §5.2 (fsapc.cc on branches 7444/7499/8127; extension_view_host.cc; tab_features.cc) | Doc-only. | Optional, recommended. |
| E3 | Decide whether to raise `minimum_chrome_version` from `"116"` to `"143"`. | On 116–142, `requestPermission()` from the side panel was aborted, so a remembered folder could probably not be re-granted after a restart. On 143+ it is auto-granted. | §5.2; policy in §3.5 | Users below 143 stop getting updates silently. Use a staged rollout. | Optional; see Open questions. |
| E4 | Put a timeout (for example 10–15 s) around `chrome.scripting.executeScript` in `probeInTab` (`lib/loader.js`). | Tabs can be `frozen` (Chrome 132+), and messages to frozen tabs are queued. An injection that never returns would leave a tile in "loading". | What's new 2024-11-19; §3.2 | Low. A timeout produces a "could not load" tile the user can retry. | Optional hardening. |
| E5 | Decide how a Split View selection should behave. Both split tabs report `highlighted: true`, so the panel shows two tiles and hides "Use all tabs". | Split View (Chrome 140/155) changes what "the selected tab" means. | tabs reference (`splitViewId` 140+, `createSplit` 155+); probe on 158 (§3.2) | Product decision; current behavior is defensible. | Optional. |
| E6 | Do not adopt `browser.*`, `sidePanel.onOpened/onClosed/close/getLayout`, or new manifest keys. | No benefit for this extension. `browser.*` would push the minimum to 148 or need a shim. | §3.1, §3.3 | — | Not recommended. |

### 8.2 e2e (`tests/e2e/`)

| # | What | Why | Source | Risk | Required? |
|---|---|---|---|---|---|
| T1 | Stop hard-coding `/Applications/Google Chrome.app/...`. Read `process.env.CHROME_PATH`, or fall back through a list (Chrome, Chrome Beta, Chrome Dev, Chrome Canary, Chrome for Testing). Log `await browser.version()` at start. | The current path does not exist on this machine, so the e2e cannot launch. With Chrome Beta's path it passes 28/28. | §6.2 test runs; `ls /Applications` | Very low. | **Required.** |
| T2 | Replace `{ clickCount: 3 }` with `{ count: 3 }` (2 places in `e2e.mjs`). | `clickCount` is deprecated in 24.x and removed in 25.0.0, where it causes 5 failures. `count` works on both. | Puppeteer CHANGELOG 25.0.0; 24.43.1 `types.d.ts`; runs in §6.2 | Very low. | **Required before T3**; harmless now. |
| T3 | Bump `puppeteer-core` to `^25.16.0` and note "Node >= 22.12" in the README. | ^24 is frozen at 24.43.1 (May 2026, Chrome 148 era). 25.x tracks Chrome 156, adds extension-install fixes (for example 25.16.0's service-worker re-install fix), and WebSocket extension support. | npm registry; CHANGELOG | Low with T2 applied (28/28 measured). ESM-only, but e2e is already ESM. | Optional, recommended. |
| T4 | Add a real-side-panel test. Get the extension with `(await browser.extensions()).get(extId)`, call `await page.triggerExtensionAction(ext)` on a tab in the test window, then `browser.waitForTarget(t => t.url().endsWith('/sidepanel/sidepanel.html'))` and drive that page. Keep the windowed `?windowId=` page for the heavy checks if needed. | Covers `setPanelBehavior`, toggling, `windows.getCurrent()` from the real panel, and the side-panel FSA path that differs from a tab (§5.2). Measured working headless on 158. | CDP `Extensions.triggerAction`; Puppeteer 24.41.0 changelog and guide; probe in §6.2 | Medium. A new test path; the real panel's width and focus differ, and the macOS picker still cannot be automated. | Optional, recommended. |
| T5 | Keep `pipe: true`. Optionally drop it later. Do not add `--enable-unsafe-extension-debugging`. | Since Chrome 149 the CDP extension domain needs neither, but pipe still works and covers older Chrome. | §6.2 (chrome_devtools_session.cc, branches 7778 vs 7827/8127); probe | None. | Optional. |
| T6 | Optionally add a run (or CI matrix leg) with `--enable-features=IdbSqliteBackingStore`. | Chrome 156 is rolling out the SQLite IndexedDB backend, which unseeded test profiles don't get. Folder-handle persistence passed with it forced on. | §5.4 | Low. | Optional. |
| T7 | Optionally add a Chrome for Testing leg (Dev/Canary 159) via `npx @puppeteer/browsers install chrome@dev`. | Earliest warning for 159+ changes, and the official fallback if branded loading is ever gated. | CfT JSON; `--load-extension` PSA | Low; extra download. | Optional. |
| T8 | Optionally add a Split View case and a `.jxl` fixture. | Covers the selection change in E5 and JXL previews (155+). | §3.2, §5.5 | Low. | Optional. |

## 9. Open questions that could change the recommendation

1. **Does the real side panel really skip every prompt on 158?** The code says requests are auto-granted when no request manager exists, and the side-panel host does not appear to attach one. But this was not seen in the UI. A one-time manual check settles E2/E3: pick a folder, restart Chrome, then download.
2. **Raise `minimum_chrome_version` to 143?** It depends on two things:
   - whether the remembered-folder flow really fails on 116–142 (cannot be tested here; would need an old Chromium or Chrome for Testing build);
   - how many users run Chrome older than 143. Chrome now ships every two weeks, and stable is 157.

   If old versions only fall back to re-picking the folder, keeping 116 is fine.
3. **Will branded Chrome keep `Extensions.loadUnpacked` open over CDP?** The domain is experimental, and the gating was relaxed in 149 with no PSA found. If it is gated again, T7 (Chrome for Testing) becomes required.
4. **Will the IndexedDB "step 3" migration move existing stores, including stored `FileSystemHandle`s, without loss?** It has no milestone yet (Chrome Status 5161589557821440). Watch for it, and re-run T6.
5. **Will 159 or later change anything?** What's new has no entries after Chrome 153 and the release-notes pages return 404, so 159+ changes can only be caught by testing on Dev/Canary (T7) or by watching the group.
6. **Should a Split View pair count as one selection?** This is a product question (E5).
