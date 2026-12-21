# Saving videos from Instagram, Facebook, VSCO and TikTok

Research date: 2026-12-16; TikTok (§2.4) was added on 2026-12-21, from source code and saved data, then a live probe the same day. Baseline: Chrome 159 stable on Windows 11, MV3 extension on branch `collect-mode` (permissions `tabs`, `sidePanel`, `scripting`, `storage`, host `<all_urls>`; saves through a File System Access folder handle from the side panel).

Scope: how the extension could save videos in Tabs, VSCO gallery and Collect modes. That means what the three sites serve, which Chrome APIs help, whether two DASH tracks can be joined in the browser, and what handing off to yt-dlp or gallery-dl would take. This is research only. Nothing was installed, and no logged-in page was opened. Source code is pinned to these commits:

- yt-dlp `484e9d2` (2026-12-14)
- gallery-dl `ba971ee` (2026-12-04)
- Mediabunny `b984163` (2026-12-16)
- Chromium `main` at `c3c2b46` (2026-12-16)

Labels used below:
- **Observed** is something read in a primary source.
- **Inference** is a conclusion drawn from observed facts that no source states directly.
- **Recommendation** is a proposed action.

## TL;DR

- **VSCO videos are HLS, not mp4.** gallery-dl reads the URL from `video_url` (profile API), `videoUrl` (page state), `playback_url` (Spaces) or `playbackUrl` (video page). Its own tests expect `https://stream.mux.com/<id>.m3u8?token=<JWT>`, which it passes to yt-dlp as HLS. A token quoted in gallery-dl issue #7113 carries `"max_resolution":"720p"` and an expiry about 6 months out.
- **Instagram and Facebook expose progressive (audio+video) mp4 URLs in their data, next to DASH.** For Instagram that is `video_versions[].url`; for Facebook it is `playable_url`, `browser_native_hd_url` or `progressive_urls[].progressive_url`. yt-dlp ranks these below DASH. gallery-dl's default for Instagram is the DASH manifest, because the merged files can be lower resolution (gallery-dl issue #6379, "can't get a video resolution over 720").
- **`--cookies-from-browser chrome` does not work on Windows Chrome 127+.** yt-dlp's Windows decryptor handles only `v10` and DPAPI values. App-Bound Encryption cookies (`v20`) fail. The tracking issue yt-dlp#10927 is still **open** (labelled `external-issue`). The only workaround posted there turns a Chrome security feature off, and a maintainer warns it "will wipe all of your cookies". gallery-dl's cookie code has the same limit. Separately, Chrome holds a lock on the cookie DB while it runs (yt-dlp#7271, open).
- **Native messaging: extension→host messages can be up to 64 MiB, not 4 GB.** Host→extension is 1 MB. The host manifest goes in `HKCU\Software\Google\Chrome\NativeMessagingHosts\<name>`. There have been no Chrome changes to native messaging, downloads or webRequest in 2025–2026.
- **`chrome.downloads` cannot write into the chosen folder.** `filename` must be relative to the Downloads directory, and absolute paths or `..` are errors. A folder handle also never exposes its OS path (`FileSystemHandle` has only `kind` and `name`). So any handoff needs the user to type the folder path once.
- **Streaming to the folder works.** `response.body.pipeTo(writable)` is documented, and Chromium writes to a `.crswap` file that is moved into place on close. The spec says the buffer is expected not to be held in memory.
- **In-browser muxing is practical with Mediabunny** (MPL-2.0, v1.66.8 published 2026-12-15, zero dependencies, ~767 KB minified full bundle). It copies packets without re-encoding, joins two inputs with `composable` conversions, reads HLS (TS or fMP4 segments), and writes straight to a `FileSystemWritableFileStream`. Its only worker is a timer helper made from a `blob:` URL. Under MV3's CSP you ship `mediabunny.worker.js` and point a global symbol at it. ffmpeg.wasm is a poor fit: a 32 MB wasm file, GPL, a 2 GB input limit, and no release since 2025-01.
- **Live probe, Instagram (2026-12-16, §7):** all three videos played from separate DASH video and audio files (`blob:` MSE). The single files with sound in `video_versions` were at most **720 px wide**. The files actually played were 1080×1920 and 1440×2560. Removing `bytestart`/`byteend` returns the whole file.
- **Live probe, Facebook, and Instagram reels (run 4, §7–§8):**
  - Facebook plays every video from a worker (`MediaSourceHandle`), so the page sees none of its requests.
  - Both sites keep, per video, a DASH manifest with all qualities plus single files in their XHR data.
  - The clicked video is found by its **exact duration** (the nearest within 0.05 s), with the id in the URL to break ties.
  - The best DASH files download whole without cookies.
  - Facebook's HD single file matched the top quality for 1 of 4 videos.
- **TikTok (2026-12-21, §2.4, probed live):**
  - The page data lists every quality in `bitrateInfo[]`, but today's hook doesn't recognise it.
  - **Match by post id only.** The id is in the player wrapper around the `<video>` (`xgwrapper-<n>-<postId>`) on every page type tried. No length in the data is close enough to the element's.
  - The CDN needs the cookie **and** a TikTok `Referer`. A fetch inside the tab gets the whole file; without a `Referer` it gets 403, so the extension page can't download it.
- **Recommendation:** option **A**. Fetch the files and stream them into the folder. For Instagram, joining DASH video and audio with Mediabunny is the main path, because the single file is lower resolution. Mediabunny is needed for VSCO's HLS anyway. Keep **C** (a copied yt-dlp command) as a later fallback. Do not build **B** (native messaging) now.

---

## 1. Sources

| Source | Used for |
|---|---|
| `chrome.downloads` reference, https://developer.chrome.com/docs/extensions/reference/api/downloads | §3.1 |
| `chrome.webRequest` reference, https://developer.chrome.com/docs/extensions/reference/api/webRequest | §3.2 |
| Cross-origin network requests, https://developer.chrome.com/docs/extensions/develop/concepts/network-requests | §3.4 |
| `chrome.cookies` reference, https://developer.chrome.com/docs/extensions/reference/api/cookies | §3.4, §6 |
| Native messaging, https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging | §3.5 |
| Service worker lifecycle, https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle | §3.5 |
| MV3 CSP, https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy ; COEP key, https://developer.chrome.com/docs/extensions/reference/manifest/cross-origin-embedder-policy | §4 |
| What's new in extensions, https://developer.chrome.com/docs/extensions/whats-new (fetched 2026-12-16) | §3 (no 2025–26 entries for these APIs) |
| File System spec, https://fs.spec.whatwg.org/ ("Last Updated 19 October 2026") | §3.3 |
| Chrome FSA article, https://developer.chrome.com/docs/capabilities/web-apis/file-system-access (published 2024-08-19) | §3.3 |
| Chromium `content/browser/file_system_access/` and `storage/browser/blob/README.md` at `c3c2b46` | §3.3, §3.6 |
| yt-dlp source, README, issues (https://github.com/yt-dlp/yt-dlp, `484e9d2`; release 2026.12.12) | §2, §5 |
| gallery-dl source, docs, tests, CHANGELOG (https://github.com/mikf/gallery-dl, `ba971ee`; v1.32.22, 2026-12-04) | §2, §5 |
| TikTok: yt-dlp `5069ada`, gallery-dl `ba971ee` and its Codeberg successor `aaeac50`, saved page data and third-party notes (links at the end of §2.4) | §2.4 |
| Mediabunny README and docs (https://github.com/Vanilagy/mediabunny, `b984163`; npm 1.66.8) | §4 |
| npm registry: `@ffmpeg/core` 0.12.10, `@ffmpeg/ffmpeg` 0.12.15, `mp4box` 2.6.0 | §4 |
| Mux docs: signed playback https://www.mux.com/docs/guides/secure-video-playback ; static MP4 https://www.mux.com/docs/guides/enable-static-mp4-renditions | §2.3 |
| Google Security Blog, "Improving the security of Chrome cookies on Windows", 2024-07-30, https://security.googleblog.com/2024/07/improving-security-of-chrome-cookies-on.html | §5.4 |

## 2. What the sites serve, read from the extractors

The extractors are maintained against the live sites, so they are the best primary evidence of the data shapes short of the probe (§7). Issue titles are only a **secondary signal** of breakage.

### 2.1 Instagram

**Observed (yt-dlp, `yt_dlp/extractor/instagram.py` L150–168 at `484e9d2`, https://github.com/yt-dlp/yt-dlp/blob/484e9d210aa1133f5dd59c27276526089cdf71c2/yt_dlp/extractor/instagram.py#L150-L168):**
- `_extract_product_media` builds formats from `video_versions[]` (`url`, `id`/`type`, `width`, `height`). It marks them audio-less only when `has_audio` is `False`.
- It then appends DASH formats parsed from the inline XML string `video_dash_manifest`.
- So progressive and DASH are both present in one media object.

**Observed (yt-dlp, same file L420–536):** without login, the extractor:
1. reads an LSD token from the homepage;
2. calls `/api/v1/web/get_ruling_for_content/`;
3. then calls the GraphQL query `PolarisLoggedOutDesktopWWWPostRootContentQuery` with `impersonate=True`. That query runs only when impersonation is available.

The fallback is scraping `xig_polaris_media` from the post page. Errors name the limits: private posts need login, and a redirect to login means "You have exceeded the rate-limit for accessing posts anonymously". With an Instagram `sessionid` cookie it uses `/api/v1/media/{id}/info/` instead.

There is no username/password login path, only cookies. Recent commits:
- `8b8e3e3` (2026-07-01) "Add fallback for when impersonation is unavailable"
- `ac4c955` (2026-07-03) "Detect when cookies are invalidated"
- `1f1101d` (2026-07-21) "Fix logged-in extraction"

**Observed (gallery-dl, `gallery_dl/extractor/instagram.py` at `ba971ee`, https://github.com/mikf/gallery-dl/blob/ba971ee32512958dc577c859c48f58261ea07997/gallery_dl/extractor/instagram.py):**
- L281–335 picks the largest `video_versions` entry as `video_url`, and keeps `video_dash_manifest` as `_ytdl_manifest_data`.
- L122–128 then downloads the DASH manifest through yt-dlp by default.
- `docs/configuration.rst` `extractor.instagram.videos`: `true`/`"dash"`/`"ytdl"` = "Download videos from `video_dash_manifest` data using ytdl", and `"merged"` = "Download pre-merged video formats".
- Login with a username and password "is no longer supported. Use browser cookies instead" (L193–195). The supported-sites table lists Instagram auth as "Cookies".

**Secondary signals (issue titles, yt-dlp, since 2026-09):**
- Mostly stories with cookies: #17755 is open, labelled `account-needed`.
- #17959 (closed, `question`): "Reels: authenticated extraction receives HTML instead of JSON".
- #17791 (closed) mentions "only SDR VP9 … formats returned".

**Inference:** Instagram's DASH video may be VP9 as well as H.264. MP4 can hold VP9, so a packet-copy mux still works, but older players may not play it.

### 2.2 Facebook

**Observed (yt-dlp, `facebook.py` L636–674 at `484e9d2`, https://github.com/yt-dlp/yt-dlp/blob/484e9d210aa1133f5dd59c27276526089cdf71c2/yt_dlp/extractor/facebook.py#L636-L674):** two data shapes.
- **Legacy** `videoDeliveryLegacyFields` (or the video object itself): `playable_url` (sd), `playable_url_quality_hd` (hd), `playable_url_dash`, `browser_native_hd_url` (hd), `browser_native_sd_url` (sd). An `.mpd` value is parsed as DASH, and anything else is a progressive format. Then comes `dash_manifest` / `dash_manifest_xml_string` / `manifest_xml`.
- **New** `videoDeliveryResponseFragment.videoDeliveryResponseResult`: `dash_manifests[].manifest_xml`, `dash_manifest_urls[].manifest_url`, `progressive_urls[].progressive_url` (quality from `metadata.quality`), and `hls_playlist_urls[].hls_playlist_url`.
- Progressive formats get `quality: q(format_id) - 3` with the comment "sd, hd formats w/o resolution info should be deprioritized below DASH".

**Observed:**
- There is no `_NETRC_MACHINE`, so login is by cookies only. A login wall raises `raise_login_required()` (L775–782).
- Recent commits: `a27c7d4` (2026-12-02) "Support browser impersonation", `a38fc9a` (2026-11-22) "Improve error messages".
- **Secondary signals:** open issues #17906 "Breaking change with videos" (2026-10-24), #17849 "parser error", #17720 "'No video found' for reels when logged-in".

**Inference:**
- Facebook breaks yt-dlp often.
- The progressive URLs are the simplest target for a built-in approach: one file, audio included, no mux.

### 2.3 VSCO

**Observed (gallery-dl, `gallery_dl/extractor/vsco.py` at `ba971ee`, https://github.com/mikf/gallery-dl/blob/ba971ee32512958dc577c859c48f58261ea07997/gallery_dl/extractor/vsco.py):** the playable URL field depends on where the item came from.

| Data source | Raw field | Lines |
|---|---|---|
| `/api/3.0/medias/profile` (what `extension/lib/vsco.js` already calls) | `video_url` (snake case, alongside `is_video`, `responsive_url`) | L43–46 `url = text.ensure_http_scheme(img["video_url"])` |
| `__PRELOADED_STATE__` media objects | `videoUrl` → copied to `video_url` | L116–121 `_transform_media` |
| Spaces gRPC posts | `playback_url` (poster in `poster_url`) | L38–39, L125–129 `_transform_video` |
| `/<user>/video/<id>` page state | `playbackUrl` (poster `posterUrl`) | L320–333 |

- L71–74: `if data["extension"] == "m3u8": url = "ytdl:" + url; data["_ytdl_manifest"] = "hls"; data["extension"] = "mp4"`. So m3u8 is handed to yt-dlp's HLS downloader.
- The tests at `test/results/vsco.py` L35, L45 and L137 expect `^ytdl:https://stream\.mux\.com/<playbackId>\.m3u8\?token=ey.+`, in both gallery and `/video/` results.
- CHANGELOG 1.29.x (2025-03): "[vsco] fix extracting videos from `/gallery` results (#7113)" and "improve `m3u8` handling".
- The supported-sites table lists no auth requirement for VSCO.

**Observed (issue #7113 body, 2025-03-04, https://github.com/mikf/gallery-dl/issues/7113):** the quoted token's JWT payload decodes to `{"aud":"v","exp":1756956287,"kid":…,"max_resolution":"720p","sub":"<playbackId>"}`. The expiry is 2025-09-04, about six months later.

**Observed (Mux docs):**
- A signed playback ID needs `?token=<JWT>` on `stream.mux.com/{id}.m3u8`, and requests after `exp` "are denied" (secure-video-playback guide).
- Static MP4 renditions (`stream.mux.com/{id}/highest.mp4`) exist only if the asset owner enabled them, and they also need signing for signed IDs (static-MP4 guide).

**Observed (yt-dlp):** no VSCO extractor. `supportedsites.md` has no "vsco" entry. Its `Mux` extractor matches only `stream.new/v/…` and `player.mux.com/…` (`mux.py` L16). A bare `.m3u8` URL goes through the generic extractor's HLS handling.

**Inferences:**
- The extension already gets `video_url` from the same profile API, so VSCO mode can save videos without another data source.
- The output will be capped at 720p if VSCO still signs tokens that way.
- Whether Mux segments are TS or fMP4 is **not established**, because Mux's docs do not say. The probe can tell.

### 2.4 TikTok

Research date: 2026-12-21. The source reading came first, without any request to TikTok. A live probe followed the same day; its results are under "Live probe" below, and they win where the two differ. Sources:
- **yt-dlp** `5069ada` (master on 2026-12-21; last change to its TikTok file: `2c0bf96`, 2026-08-19): [`tiktok.py`][y]. Below, "yt-dlp L…" means this file.
- **gallery-dl, GitHub** `ba971ee` (v1.32.22): [`tiktok.py`][g]. Below, "gallery-dl L…" means this file. **Development has moved to Codeberg.** The TikTok file at [`aaeac50`][gc] (1.33.0-dev, 2026-12-21) has fixes the GitHub copy lacks.
- **Captures**: TikTok JSON that other people saved in public repos: a [2026 video page][cx], a [2026 feed response][ck], a [2026 video object][ct], another [2026 item][cm], and older ones ([2024][cg], [2025][ce]). They show real shapes, but we can't check how they were taken.
- **Third-party tests** (weaker, neither reproduced): [StreamAnywhere][sa] (measured 2026-10-08, probe scripts included) and [Brisk][br] (an extension, notes dated 2026-11-11).

**In short:** TikTok fits the page-data method, but the hook finds nothing there today. Three things need work: the data shape, matching (no length in the data is exact enough, so it must go by post id), and the download (the CDN requires a cookie **and** a TikTok `Referer`, which the extension page can't send).

#### Where the data sits

**Observed, used by the extractors:**
- Video page: `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">` → `__DEFAULT_SCOPE__` → `webapp.video-detail` → `itemInfo.itemStruct`, with `statusCode` beside `itemInfo` (yt-dlp [L115–119](https://github.com/yt-dlp/yt-dlp/blob/5069ada7332af7fa0f9ac3c770f402489621cbd7/yt_dlp/extractor/tiktok.py#L115-L119), [L327–328](https://github.com/yt-dlp/yt-dlp/blob/5069ada7332af7fa0f9ac3c770f402489621cbd7/yt_dlp/extractor/tiktok.py#L327-L328); gallery-dl L63–74).
- `SIGI_STATE` / `sigi-persisted-data` is now used only for livestreams (yt-dlp L110–113, L1644). Neither extractor reads `__NEXT_DATA__`.
- Lists are `https://www.tiktok.com/api/<endpoint>/` with posts in `itemList[]`:
  - yt-dlp uses `creator/item_list` and `collection/item_list` (L1057, L1333).
  - gallery-dl uses `creator/`, `post/`, `favorite/`, `repost/`, `user/collect/`, `story/` and `story/batch/item_list` ([L1347–1494](https://github.com/mikf/gallery-dl/blob/ba971ee32512958dc577c859c48f58261ea07997/gallery_dl/extractor/tiktok.py#L1347-L1494)). It fetches each post's page afterwards for the files.

**Observed, not used by either extractor:** the feed capture (`recommend_item_list`) has the same `itemList[].video` with the full `bitrateInfo[]`. A userscript, [tiktok-native-buffer][nb] (L59), listens for `recommend/`, `related/`, `following/`, `mix/item_list`, `item/detail` and `search/…`.

**Inference:** which endpoint each page calls, and whether through XHR or `fetch` + `json()`, was left to the live probe (below). A walker that looks for `bitrateInfo` anywhere doesn't depend on the endpoint.

#### The video object

**Observed** (web JSON; captures, plus the fields both extractors read):

```
itemStruct: { id, desc, author, music: {playUrl, duration, original, preciseDuration}, imagePost?, video: {
  id, width, height, duration, format, codecType, playAddr: "url", downloadAddr: "url" | "", size, videoID,
  bitrateInfo: [{ Bitrate, QualityType, GearName, CodecType, Format, BitrateFPS, VideoExtra: "<JSON string>",
    PlayAddr: { Uri, UrlList[], UrlKey, Width, Height, DataSize: "string", FileHash, FileCs } }],
  bitrateAudioInfo?: [{ Bitrate, AudioDataSize, FileId, Format, UrlList: { MainUrl, BackupUrl, FallbackUrl } }] } }
```

- `Format`, `VideoExtra` and `bitrateAudioInfo` appear only in the 2026 captures. The 2024 one also lacks `Width`/`Height`.
- `UrlKey` is `<Uri>_<codec>_<res>p_<bitrate>`, for example `…_bytevc1_1080p_1092601`. yt-dlp takes the size from it, which is sometimes wrong. `Width`/`Height` are correct ([#16532](https://github.com/yt-dlp/yt-dlp/issues/16532), open).
- `UrlList` normally has three entries: `v16-webapp-prime…`, `v19-webapp-prime…`, and `www.tiktok.com/aweme/v1/play/?…`.
- **File paths end in `/`, with no extension**: `/video/tos/<region>/<bucket>/<id>/?…&mime_type=video_mp4…`.
- The mobile app API is spelled differently: `play_addr.url_list`, `bit_rate[]`, `gear_name`, `data_size`, and `duration` in milliseconds (yt-dlp L422–492, L557–559). It isn't used by default (L997) and a page won't show it.

**Duration (decisive for our matcher):**
- `video.duration` is **whole seconds, rounded down**. yt-dlp reads it unscaled (L686). Captures: 148 for a video of 148.97 s, and 62 for 62.83 s.
- `music.preciseDuration.preciseDuration` has microseconds, but it is the **sound's** length: 25.025 on a 10 s video. Even for original sounds it was 0.003–0.028 s away from the length calculated below.
- **Inference (our arithmetic): `DataSize × 8 / Bitrate` gives the video's length to the millisecond** for every entry whose `Format` isn't `dash`. In the captures, entries of one video mostly agree within 0.001 s (22.4670 four times; 67.1060 / 67.1061). In three of 15 videos the 1080p entry was 0.026–0.050 s shorter than the rest. It does **not** work for `dash` entries (360 s for a 431 s video), but every capture with those also had an `mp4` entry.
- **The live probe ruled this out for matching:** the element's `duration` was up to 0.16 s longer than the calculated length.

#### One file, or separate video and audio?

**Observed: both, mixed within one video.**
- `Format: "mp4"` entries have picture and sound together. This includes HEVC 1080p in some videos ([#16950](https://github.com/yt-dlp/yt-dlp/issues/16950), its working example).
- `Format: "dash"` entries are **video only**, and their path ends in `/media-video-hvc1/`. A yt-dlp maintainer saw no file with sound on that path ([#16622](https://github.com/yt-dlp/yt-dlp/issues/16622#issuecomment-5326636498)). Codeberg gallery-dl skips them ([L338][gc]). Some return 404 ([#17372](https://github.com/yt-dlp/yt-dlp/issues/17372#issuecomment-5326659703)).
- `CodecType` is `h265_hvc1` for both kinds, so only `Format` or the path tells them apart.
- The matching sound is in `bitrateAudioInfo[]` (`/media-audio-und-mp4a/`). In all 7 `dash` entries in the 2026 captures, `VideoExtra.audio_file_id` names one of its `FileId`s.
- yt-dlp ignores `bitrateAudioInfo` and pairs video-only files with `music.playUrl` (L645–654). **Inference:** that is the music track, so it can be wrong for videos with speech over music. Use `bitrateAudioInfo`.
- No MPD manifest or HLS for ordinary videos in either extractor or the captures. HLS appears only for livestreams.

#### Watermarks
**Observed:**
- yt-dlp labels `downloadAddr` "watermarked" and ranks it last. `playAddr` and `bitrateInfo` get no such label (L623–641). gallery-dl never uses `downloadAddr`.
- In the 2024 capture the URLs say so: `lr=unwatermarked` in `playAddr` and `bitrateInfo`, `lr=tiktok_m` in `downloadAddr`. Newer URLs have `lr=all` or no `lr`.
- `downloadAddr` can be an empty string (7 of the 15 captured videos).

**Contrary:** in January 2026, `playAddr` sometimes gave a watermarked file when it was the only format offered ([#15690](https://github.com/yt-dlp/yt-dlp/issues/15690)). Prefer `bitrateInfo`.

#### Codecs and the best quality
**Observed:**
- `h264` and `h265_hvc1` (`bytevc1`) on the web. `bytevc2` (H.266) is marked "UNPLAYABLE" with preference −100 (yt-dlp L582–588). A maintainer says it comes from the mobile API ([#9575](https://github.com/yt-dlp/yt-dlp/pull/9575#issuecomment-3587297171)), and no capture has it.
- **The largest picture is usually HEVC.** In the feed capture, 3 of 6 videos had 1080p, always HEVC; their H.264 stopped at 576 wide. The best H.264 was 720 wide.
- The larger file often has a *lower* bitrate: 1080p HEVC at 1056 kbps against 576p H.264 at 1761 kbps. "Largest `Width × Height`, then bitrate" is what `bestParts` does. gallery-dl compares size only.
- **Login is not simply required for 1080p.** One user outside the US got 1080p only with cookies, then could no longer reproduce it ([#15690](https://github.com/yt-dlp/yt-dlp/issues/15690#issuecomment-3802706225)). Formats vary with region and session. Age-restricted posts do need login (yt-dlp L330–333).

**Inference:** the extension can only offer what TikTok gave this page. HEVC files may not play on a PC without HEVC support.

#### Downloading
**Observed (yt-dlp and its tracker):**
- CDN URLs in 2026 logs carry `tk=tt_chain_token`. The cookies set with the page are required ([#9997](https://github.com/yt-dlp/yt-dlp/issues/9997#issuecomment-2124861144)); users found `tt_chain_token` alone was enough in 2024. In July 2025 two users also needed `Referer` ([comment](https://github.com/yt-dlp/yt-dlp/issues/9997#issuecomment-3097298638)). yt-dlp always sends one (L671), and Brisk's notes also say it is needed.
- URLs expire: `expire` minus the time in `l=` is 40–48 h in the 2026 captures and 6 h in some older ones.
- IP binding: a maintainer called it only "possible" ([#9997](https://github.com/yt-dlp/yt-dlp/issues/9997#issuecomment-2138190640)).

**Reported by StreamAnywhere (one video, one US IP):** cookie + `Referer: https://www.tiktok.com/` → 200, and ranges work. Either one alone → 403. Another session's cookie → 403. `HEAD` → 403. The CDN allows CORS for `https://www.tiktok.com` only, with credentials.

| What the CDN needs | Fetch from the extension page (`include`) | Fetch inside the TikTok tab (`include`) |
|---|---|---|
| Cookie | Sent: host permission makes it count as same-site, unless third-party cookies are blocked ([Chrome docs][ck2]) | Sent (inference) |
| User-Agent | The browser's own | The browser's own |
| `Referer` | **Can't be TikTok's**: the header is forbidden to scripts, and a cross-origin `referrer` is replaced by the default ([Fetch spec][fs]) | `https://www.tiktok.com/` by default (inference) |
| CORS | Not needed (host permission) | Allowed, if the report above holds |

**Inferences:**
- `loadImageUrl` tries `omit`, then `include`, from the extension page, and never uses the tab for a video. If `Referer` is required, **both tries get 403**.
- Fixes, in order of preference:
  1. **Fetch inside the tab** and pass the file to the panel in pieces. No new permission. Content scripts follow the page's CORS rules ([Chrome docs][nr]). Today's `tabSideFetch` holds the whole file as a data URL, so it isn't suitable as is.
  2. **Use the `aweme/v1/play` URL** (ruled out by the live probe: it returns a web page) already in `UrlList`. StreamAnywhere got a 302 to a CDN link needing no cookie or `Referer`. But yt-dlp **drops** these URLs because they returned HTML pages ([#11034](https://github.com/yt-dlp/yt-dlp/issues/11034#issuecomment-2359311094), 2024; L656–657).
  3. **`declarativeNetRequest`** to set `Referer`. This is a new permission, which hasn't been approved, and Chrome's page doesn't say if it covers the extension's own requests.

#### Bot checks and signing
**Observed:**
- Page requests may get a "Please wait…" page with a small SHA-256 puzzle, answered in a cookie (yt-dlp L223–273). Since August 2026 TikTok also blocks known yt-dlp fingerprints ([#17437](https://github.com/yt-dlp/yt-dlp/pull/17437#issuecomment-5326759124)).
- Neither extractor computes `X-Bogus` or `msToken`.

**Inference:** none of this matters to a hook that reads what the real page already loaded. It would matter if the extension requested pages or `/api/` lists itself, so it shouldn't.

#### Other post types
- **Photo posts:** `imagePost.images[].imageURL.urlList[]` with `imageWidth`/`imageHeight`; sound in `music.playUrl` (gallery-dl L85–108). `video.duration` is 0 (yt-dlp L685). There is no video file to save.
- **Livestreams:** FLV and HLS from `webcast.tiktok.com/webcast/room/info` (yt-dlp L1656–1718). The collector already refuses live streams.

#### What the hook needs (recommendations)

Checked against `videodata.js` at `f6f4ba0`:
1. **`LIST_HINT`** (`/MPD|base_url/`) skips TikTok's text. Add `bitrateInfo`.
2. **`isMediaUrl`** rejects every TikTok file, because the path has no extension. Read `bitrateInfo` and `bitrateAudioInfo` by name instead of widening the test.
3. **`walk`** needs a `bitrateInfo` branch: `mp4` entries are files with sound, `dash` entries are video only, `bitrateAudioInfo` is the audio. Drop `bytevc2` and `downloadAddr`.
4. **`bestParts`** must compare files with sound against video + audio pairs by size. Today a pair always wins, even over a larger single file.
5. **Matching: id first.** `matchVideo` needs a length within 0.02 s before it looks at ids, so whole-second lengths would miss most videos and could pick a wrong one. Ignore both `video.duration` and the calculated length, and let an exact post id decide. Read it from the nearest ancestor of the `<video>` with a DOM id `xgwrapper-<n>-<postId>` (Brisk's method, confirmed live).
6. **Download inside the tab** and pass the file to the panel in pieces.

#### Contrary evidence and recent breakage
- Open in yt-dlp: [#17393](https://github.com/yt-dlp/yt-dlp/issues/17393) (page data sometimes missing), [#17604](https://github.com/yt-dlp/yt-dlp/issues/17604) (one browser imitation blocked) and [#18045](https://github.com/yt-dlp/yt-dlp/issues/18045) (403 with exported cookies; the title blames a different User-Agent). All concern fetching the page from outside a browser.
- "No sound" was reported from February 2026 ([#15891](https://github.com/yt-dlp/yt-dlp/issues/15891)) and fixed in yt-dlp in August. Codeberg gallery-dl skipped those files in November.
- StreamAnywhere and yt-dlp #11034 disagree on `aweme/v1/play`. Region, date or missing cookies could explain it.

#### Live probe (2026-12-21)

**Observed** by Claude in the user's logged-in Chrome 159, reads only: the For You feed (6 videos), one video page, one profile (hover preview and opened video), and Explore (hover preview). Files were fetched up to about their first 256 KB.

**Player and post id**
- Every `<video>` played a `blob:` URL, never `srcObject`.
- Every `<video>` sat inside an element with the id `xgwrapper-<n>-<postId>`. All 6 feed ids were found in the page data; on the video page, the profile and Explore, the current video's id agreed with the page address or the link beside the video.
- The feed has **no** `/video/<id>` link near the video, and its address is just `/foryou`. The wrapper is the only place the id was found there.
- The page keeps the next video's element loaded too, so the clicked element must be used, not the first one.

**Page data**
- Feed: the first videos are in the inline `__UNIVERSAL_DATA_FOR_REHYDRATION__` script; later ones came from `/api/recommend/item_list/` and `/api/preload/item_list/`. The page reads those with `clone()` and `json()`, which the hook sees.
- Video page: the post is in the inline script. The profile requested `/api/post/item_list/` and Explore `/api/explore/item_list/`. How those two are read was not seen, because the probe was installed after they had loaded.

**Length**
- Element `duration` minus the length calculated from `mp4` entries, for the 6 feed videos: 0.000, 0.127–0.161, 0.134, 0.142, 0.160 and 0.160 s. That is far outside the matcher's 0.02 s. `dash` entries were off by 4 s to 153 s.

**Downloading** (a 1080p `mp4` entry, a 1080p `dash` entry and its audio; the same result for all three)

| Fetch from the page | CDN URL |
|---|---|
| cookies + `Referer` (the default in the tab) | **206** with `Range`; for the two video files, **200** and the full size without it |
| cookies, no `Referer` | 403 |
| `Referer`, no cookies | 403 |
| neither | 403 |

- `aweme/v1/play` redirected to a **web page** (`text/html`) with cookies + `Referer`, with cookies only, and with neither.
- The `mp4` file had a video and a sound track. The `dash` file had video only and its `bitrateAudioInfo` file sound only; both were fragmented MP4.
- Links expire 48 h after they are issued.
- **Inference:** the extension page can't send TikTok's `Referer`, so it gets the "cookies, no `Referer`" result: 403. This was imitated from the page, not run from the extension itself.

**Quality:** 3 of the 6 feed videos played at 1080 wide, always HEVC. This Chrome plays HEVC. No TikTok logo was visible on the playing videos; no saved file was checked.

**Still open**
1. Does a `dash` video plus its audio join correctly in Mediabunny?
2. Does the profile and Explore data reach the hook when it starts with the page?
3. How long do links last if the session's cookie changes?
4. What does the page do without a login? Only a logged-in session was probed.

[y]: https://github.com/yt-dlp/yt-dlp/blob/5069ada7332af7fa0f9ac3c770f402489621cbd7/yt_dlp/extractor/tiktok.py
[g]: https://github.com/mikf/gallery-dl/blob/ba971ee32512958dc577c859c48f58261ea07997/gallery_dl/extractor/tiktok.py
[gc]: https://codeberg.org/mikf/gallery-dl/src/commit/aaeac5096300a215fe73f46fa3578a71964723af/gallery_dl/extractor/tiktok.py#L329-L360
[cx]: https://github.com/XertroV/discourse-rss-auto-archive-linked-content/blob/5c66c1ea1e0394001daac6c96c3f9a623af696cf/api-examples/tiktok_meta_video-255.json
[ck]: https://github.com/kaminski-pawel/tiktok-tracker/blob/7d7eef6b8a52d3d5408efd05ff1e77955e9dc372/data/response_examples/recommend_item_list_example1.json
[ct]: https://github.com/Traceryn/tiktok-sdk/blob/a1d75dc01c0cec16d6d4b431a75a2a2c1983d7dd/docs/responses/getVideo.json
[cm]: https://github.com/mmaaz-497/Watermark-Free-TikTok-Video-Download-API/blob/200539cbdd761039bea3278f5b937ce61260ce62/backend/tests/fixtures/upstream/real_saving_disabled.json
[cg]: https://github.com/gaberogan/shortsync/blob/b819c0d8e7002574022d4e0fc1654c124c5f24cc/src/mocks/tiktok-download.json
[ce]: https://github.com/eelegiap/scrapetok/tree/d1871f14b557fe55d706009704e4914528e5ec78/tiktok-data/other
[sa]: https://github.com/delucatech/StreamAnywhere/blob/9bbcafcc30cabe67d61edfc609cdf11804b2b93e/docs/RESEARCH.md
[br]: https://github.com/BrisklyDev/brisk-browser-extension/blob/ccad4e7d330aa3921b3ab98a3ee686f378343754/docs/video-button-fixes.md
[nb]: https://github.com/mpftc/tiktok-native-buffer/blob/426785db69b6e33bb00391afdb6a1ea5d905c7cf/src/page-adapter.cjs
[fs]: https://github.com/whatwg/fetch/blob/a6bf6049c21a475a4eb11e747021201174f1d683/fetch.bs#L9031-L9042
[ck2]: https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies
[nr]: https://developer.chrome.com/docs/extensions/develop/concepts/network-requests

## 3. Chrome extension building blocks (Chrome 159, MV3)

The What's new page (fetched 2026-12-16) has **no 2025–2026 entry** about native messaging, downloads, webRequest, cookies or FSA in side panels.

### 3.1 `chrome.downloads`

**Observed** (API reference):
- It needs the `"downloads"` permission.
- `DownloadOptions` has `url`, `filename`, `conflictAction`, `saveAs`, `method`, `headers` and `body`. Headers are "restricted to those allowed by XMLHttpRequest". HTTP(S) downloads send the host's cookies.
- `filename` is "A file path relative to the Downloads directory … Absolute paths, empty paths, and paths containing back-references '..' will cause an error."
- `saveAs` opens a file chooser.

**Observed** (fs spec IDL): `FileSystemHandle` exposes only `kind` and `name`. `resolve()` returns a path relative to another handle, never an OS path.

**Inference:**
- `downloads` can only target the chosen folder if the user happens to pick a folder inside Downloads *and* types its relative path.
- It is useful only as a "save elsewhere" escape hatch. Its strengths are that Chrome manages the transfer (it survives the panel closing) and sends cookies.

### 3.2 `chrome.webRequest` (non-blocking)

**Observed** (API reference):
- It needs `"webRequest"` plus host permissions. Blocking listeners in MV3 are "only available to policy installed extensions".
- Resource types include `media`, `xmlhttprequest` and `other`.
- `responseHeaders` in `extraInfoSpec` exposes headers in `onHeadersReceived`, `onResponseStarted` and `onCompleted`. `extraHeaders` is needed for CORS-violating headers.
- Response bodies are not exposed. `tabId` is -1 for requests not tied to a tab.

**Inference:**
- An MSE player fetches segments with `fetch`/XHR, so webRequest would see those URLs as `xmlhttprequest`, and a plain `<video src>` as `media`. Both come with sizes (`Content-Length`/`Content-Range`).
- It cannot see the JSON that holds `video_versions`. Reading that needs a MAIN-world script that wraps `fetch`, which is what `tools/video-probe.js` does.
- `performance.getEntriesByType('resource')` via `scripting.executeScript` gives the URLs without a new permission, but no headers.

### 3.3 Streaming to the chosen folder

**Observed:**
- `interface FileSystemWritableFileStream : WritableStream`, and changes are not visible "until the stream has been closed". The spec note says the buffer "can get arbitrarily large, so it is expected that implementations will not keep this in memory, but instead use a temporary file" (fs.spec.whatwg.org).
- The Chrome article shows `await response.body.pipeTo(writable);`, and notes `pipeTo()` closes the destination by default.
- Chromium names the temp file `<name>.crswap` (`file_system_access_file_handle_impl.cc` L802/L828).
- On close, `FileSystemAccessFileWriterImpl::MaybeStartClose` moves the swap file into place through `FileSystemAccessSafeMoveHelper`, with a quarantine callback (`file_system_access_file_writer_impl.cc` ~L267–291).
- `createWritable` has only the `keepExistingData` option.

**Inferences:**
- `fetch(url).then(r => r.body.pipeTo(await fh.createWritable()))` streams any size to disk at constant memory. Today's `write(blob)` path holds the whole file first.
- During a save, the disk briefly holds the `.crswap` file. A cancelled or crashed save leaves the target untouched.
- The side panel is the page doing the writing, so closing it mid-save aborts the stream. Long saves should say so in the UI.
- No side-panel-specific size limit was found. Side-panel permission handling is covered in `chrome-alignment.md` §5.2.

### 3.4 Cross-origin fetch from the extension, and cookies

**Observed:**
- "A script executing in an extension service worker or foreground tab can talk to remote servers outside of its origin, as long as the extension requests host permissions." Content scripts stay under the page's same-origin policy (network-requests guide).
- The extension already relies on this: its e2e fetches signed Instagram-style URLs from the extension page with `credentials: 'omit'` (`chrome-alignment.md` §4).

**Inferences** (no source states these):
- Instagram (`*.cdninstagram.com`) and Facebook (`*.fbcdn.net`) media URLs carry signed query parameters (`oe=` expiry, `oh=` hash). They fetch without cookies until the signature expires, the same as images do today.
- `bytestart`/`byteend` parameters on segment URLs are a player convention. Removing them may return the whole file. The probe checks this.
- Mux HLS uses the `token` query parameter, not cookies (Mux docs above).

### 3.5 Native messaging on Windows

**Observed** (native-messaging guide):
- The manifest has `name` (lowercase alphanumerics, `_` and `.`), `description`, `path` (may be relative to the manifest on Windows), `type: "stdio"`, and `allowed_origins` (no wildcards, for example `"chrome-extension://<id>/"`).
- Registry key: `HKCU\SOFTWARE\Google\Chrome\NativeMessagingHosts\<name>` (or HKLM). Its default value is the manifest's full path. Chrome checks the 32-bit view first, then the 64-bit view.
- It needs the `"nativeMessaging"` permission, and content scripts cannot call it.
- Framing is UTF-8 JSON preceded by a 32-bit length in native byte order. Max host→extension is **1 MB**; max extension→host is **64 MiB**. stdio must be set to `O_BINARY` on Windows.
- Arguments: the caller origin, plus `--parent-window=<handle>` on Windows (0 from a service worker).
- `sendNativeMessage` starts a new host process for each message. `connectNative` keeps the process "running until the port is destroyed".
- Lifecycle guide: since Chrome 105, `connectNative()` keeps a service worker alive. If the host exits, the port closes.

**Inference:**
- An unpacked extension's ID depends on its folder path unless the manifest has a `key`. So `allowed_origins` breaks if the folder moves, and the host install must be redone.
- A yt-dlp progress stream fits the limits easily. The host would run yt-dlp and stream progress lines back.

### 3.6 Blob size limits

**Observed** (`storage/browser/blob/README.md`, "Blob Storage Limits"):
- On 64-bit desktop (not ChromeOS/Android), the in-memory blob limit is **2 GB** and the disk limit is **disk_size / 10**.
- Blobs over the memory budget are paged or written to disk. The minimum free disk is twice the in-memory limit.

**Inference:**
- `response.blob()` works for typical reels, but a single `ArrayBuffer` (`arrayBuffer()`) would hold the whole file in the renderer.
- Streaming (§3.3) avoids both problems.

## 4. Joining DASH video and audio, or HLS, in the extension

### 4.1 Mediabunny

**Observed** (README and docs at `b984163`; npm):
- v1.66.8 was published 2026-12-15. The first release was 2025-06-16, and releases come roughly weekly. License MPL-2.0. "zero dependencies", 7.6k stars.
- It reads and writes "MP4, MOV, WebM, MKV, HLS, WAVE, MP3, Ogg, ADTS, FLAC, MPEG-TS". Its Conversion API offers "Transmuxing (changing the container format while copying media data)" and copies "media data whenever possible, otherwise transcoding it".
- **Two inputs, one output:** with `composable: true`, a conversion "only adds its own tracks to the output", "or even have multiple conversions target a single `Output`". Running conversions in lockstep with `execute({ until })` avoids buffering (`converting-media-files.md` §Composable conversions).
  - So: conversion 1 = video input with `audio: { discard: true }`, conversion 2 = audio input with `video: { discard: true }`, both feeding one `Mp4OutputFormat`.
  - The lower-level route is `EncodedPacketSink` → `EncodedVideoPacketSource`/`EncodedAudioPacketSource`.
- **To disk:** "`StreamTargetChunk` is designed such that it is compatible with the File System API's `FileSystemWritableFileStream`", for example `new StreamTarget(await handle.createWritable())`. `output.finalize()` closes it, and `StreamTarget` respects backpressure.
  - `fastStart: false` puts the `moov` box at the end and "uses the least memory".
  - `'fragmented'` writes fragmented MP4.
- **Remote input:** `UrlSource` fetches with ranges, accepts `requestInit` and `fetchFn`, and uses up to 2 parallel requests.
- **HLS:** `new Input({ source: new UrlSource('…m3u8'), formats: HLS_FORMATS })` exposes the playlist "as if they were a single giant input file". `HLS_FORMATS` "includes HLS as well as the commonly-used segment formats" (`reading-hls.md`).
- **Workers and CSP:** "Some features run code in a Web Worker, which by default is created from a `blob:` URL. If your Content Security Policy doesn't allow that, host `mediabunny.worker.js` yourself" and set `globalThis[Symbol.for('mediabunny:workerUrl')]`.
  - In `src/misc.ts` the only worker is an "unthrottled timer" used when `window` exists. The core has no WASM.
  - The `mediabunny.worker.js` release asset is 7.7 KB.
- **Size:** release bundles are `mediabunny.min.mjs` 767 KB and `mediabunny.mjs` 1.66 MB. The README says it is "as small as 5 kB gzipped" with tree-shaking. Codec extensions such as the AAC encoder (~1.1 MB) are separate and not needed for copying.

**Observed** (MV3 CSP reference): the default `extension_pages` policy is `script-src 'self'; object-src 'self';`, and the minimum is `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`. Remote scripts are not allowed.

**Inferences:**
- `blob:` workers fall under `script-src 'self'`, so the worker URL override is needed. The extension can ship the file locally.
- With no bundler in this repo, vendoring the 767 KB `min.mjs` is the simple route.
- Packet copy needs no WebCodecs encoder. So VP9/H.264 + AAC/Opus from Instagram copy as-is into MP4.

### 4.2 mp4box.js and ffmpeg.wasm

**Observed:**
- **mp4box.js:** npm `mp4box` 2.6.0 (2026-11-20), BSD-3-Clause. The README describes parsing, segmentation for MSE, and sample extraction. Writing a file back with media data needs `createFile(true)`, which keeps "the whole content of the 'mdat' boxes … in memory".
- **ffmpeg.wasm:** `@ffmpeg/core` 0.12.10 (2025-01-07, GPL-2.0-or-later). `ffmpeg-core.wasm` is 32.2 MB. The `@ffmpeg/ffmpeg` wrapper is MIT. The last repo commit was 2025-09-17. The FAQ gives a "2 GB" input "hard limit in WebAssembly", and says the multithreaded core is ~2× faster.
- MV3 allows `'wasm-unsafe-eval'` (above). Cross-origin isolation, which the `-mt` core's SharedArrayBuffer needs, is opt-in through the `cross_origin_embedder_policy` / `cross_origin_opener_policy` manifest keys (Chrome 93+).

**Inference:**
- mp4box.js would need hand-written muxing (merging `moov` boxes, interleaving), and it buffers in memory.
- ffmpeg.wasm works, but it is 40× larger, GPL, stale, and copies whole files into WASM memory. Neither beats Mediabunny here.

### 4.3 HLS by hand

**Observed:**
- yt-dlp's native HLS downloader writes the `#EXT-X-MAP` init section first, then the fragments (`downloader/hls.py` L233–250). It refuses a playlist whose init section appears after media fragments.
- For MPEG-TS it runs `FFmpegFixupM3u8PP`: `-f mp4` with stream copy, and `-bsf:a aac_adtstoasc` for AAC (`postprocessor/ffmpeg.py` L876–895).

**Inference:**
- fMP4/CMAF HLS can be joined into one fragmented MP4 by concatenating init + segments.
- TS segments need remuxing, because ADTS AAC must be converted to MP4 form. Mediabunny reads MPEG-TS and HLS, so it covers both without special code.
- AES-128 keys (`#EXT-X-KEY`) are handled by Mediabunny ("decryption keys" are abstracted). The probe should note whether VSCO's playlists use them.

## 5. External tools

### 5.1 yt-dlp: distribution and vetting

**Observed:**
- The official repo is `github.com/yt-dlp/yt-dlp`. The latest stable is **2026.12.12** (2026-12-13). Assets include `yt-dlp.exe` (23.7 MB), `SHA2-256SUMS` and `SHA2-512SUMS`, with GPG `.sig` files verifiable against `public.key` in the repo (README "Release Files").
- License: Unlicense, but release binaries bundle code under other licenses.
- Channels: `stable`, `nightly` and `master`. The README calls stable "often 'stale' and prone to external breakage" and recommends `nightly` "for regular users". Updates run with `yt-dlp -U` or `--update-to nightly`.
- Windows needs the MSVC 2010 x86 redistributable if `MSVCR100.dll` is missing.
- `curl_cffi` (impersonation) is "included in most builds *except* `yt-dlp` (Unix zipimport binary) and `yt-dlp_x86`". So `yt-dlp.exe` (x64) can run Instagram's logged-out GraphQL path (§2.1).
- **ffmpeg:** "Required for merging separate video and audio files". Without it, "the default becomes `-f best/bestvideo+bestaudio`", meaning the best single combined file. yt-dlp publishes builds at `github.com/yt-dlp/FFmpeg-Builds`.

### 5.2 gallery-dl

**Observed:**
- v1.32.22 (2026-12-04), GPL-2.0.
- The Windows exe is now linked from **Codeberg** (`codeberg.org/mikf/gallery-dl/releases/download/v1.32.22/gallery-dl.exe`). The GitHub release has no assets. Nightly builds are at `github.com/gdl-org/builds`.
- yt-dlp is an *optional* dependency, "HLS/DASH video downloads". The executables workflow installs `yt-dlp[default]` before PyInstaller.

**Inference:** the exe probably bundles yt-dlp. This is not verified.

- **Observed:** gallery-dl covers Instagram (cookies), Facebook (cookies, "Videos") and VSCO (no auth, `extractor.vsco.videos` default `true`).
- **Inference:** gallery-dl is the only one of the two tools that handles a VSCO *profile URL* with videos directly.

### 5.3 `--cookies-from-browser chrome` on Windows (decisive for B and C)

**Observed:**
- Google turned on App-Bound Encryption for Chrome cookies on Windows in Chrome 127 (Security Blog, 2024-07-30).
- yt-dlp `cookies.py` L528–565 (`WindowsChromeCookieDecryptor`) decrypts `v10` (AES-GCM with a DPAPI-protected key). It treats every other prefix as DPAPI, so `v20` values fail.
- Issue **#10927** "`--cookies-from-browser`: WARNING: failed to decrypt with DPAPI" was opened 2024-09-05, is **open**, and is labelled `bug`, `external-issue`, `core:cookies`.
- A member notes that skipping undecryptable cookies "would be equivalent to not passing `--cookies-from-browser chrome`".
- The only workaround in the thread (2026-01-07) is the `ApplicationBoundEncryptionEnabled` policy. A member replied that it disables "a security feature that prevents your cookies from being stolen" and "**It will wipe all of your cookies**".
- Issue **#7271** "'Permission denied' errors when Chrome/chromium-based browser is open in Windows" (2023-06-09) is also **open**.
- gallery-dl's `cookies.py` documents only "v10 or not v10" for Windows, so it has the same limit.

**Observed** (yt-dlp FAQ wiki): `--cookies FILE` takes a Netscape file whose first line is `# HTTP Cookie File` or `# Netscape HTTP Cookie File`, with CRLF line endings on Windows. The FAQ recommends "Get cookies.txt LOCALLY" and warns that the similarly named "Get cookies.txt" was "reported as malware".

**Observed:** the `chrome.cookies` API needs the `"cookies"` permission plus host permissions.

**Inference:**
- For logged-in content, a handoff must get cookies some other way: the extension writes a cookies.txt, the user exports one, or the user uses Firefox.
- That puts live Instagram/Facebook session tokens in a file on disk.
- Public Instagram posts and reels work without cookies (subject to rate limits). Facebook often does not.

## 6. Options compared

### (A) Built-in: fetch and stream into the folder, mux in-extension when needed

| Site / mode | What the extension would do | Works? |
|---|---|---|
| VSCO gallery mode | Keep `video_url` from `/api/3.0/medias/profile` (and `videoUrl` from page state). Mediabunny `Input(UrlSource(m3u8), HLS_FORMATS)` → MP4 `StreamTarget(writable)`. | **Likely** (720p cap per token; segment kind pending probe) |
| Instagram, Tabs/Collect | Get the media object's `video_versions[0].url` from page data (MAIN-world fetch hook, as in the probe) → `pipeTo`. Optional "best quality": DASH video and audio files from `video_dash_manifest` → Mediabunny composable mux. | **Likely** for progressive; DASH pending probe |
| Facebook, Tabs/Collect | `progressive_urls[].progressive_url` / `browser_native_hd_url` → `pipeTo`. DASH via manifest if no progressive URL. | **Likely**, but Facebook's data shape changes often (§2.2) |
| Plain `<video src=…mp4>` elsewhere (Collect) | Fetch `currentSrc` → `pipeTo`. | Yes |
| `blob:` MSE video with no URL in page data | Group the player's segment URLs (webRequest or resource timing), strip range parameters, fetch whole files, mux. | Fallback; generic, fragile |

- **Install:** nothing outside the extension. Permissions: maybe `webRequest`, which is optional since resource timing works without it. Mediabunny goes in `extension/vendor/`, plus a local worker file.
- **Failure modes:**
  - signed URLs expire, so data must be read fresh;
  - page-data shapes change;
  - the panel closes mid-save;
  - DRM (EME) videos can't be saved, which is out of scope anyway;
  - Instagram progressive may be ≤720p (§2.1).
- **Maintenance:** small field lists per site (`video_versions`, `progressive_urls`/`browser_native_*`, `video_url`). This is the same order of work as `vsco.js` today, and no extractor logic is copied.

### (B) Handoff to yt-dlp / gallery-dl through native messaging

| Site | Command the host would run | Works? |
|---|---|---|
| Instagram public | `yt-dlp.exe -P <folder> -o <name> <post URL>` | Yes while the logged-out GraphQL path holds (needs x64 exe for impersonation) |
| Instagram / Facebook logged-in | `… --cookies <file>` | Only with exported cookies (§5.3); Chrome cookies are unreadable |
| Facebook public | same | Often; frequent breakage (§2.2) |
| VSCO | `gallery-dl.exe -D <folder> -f <name> <profile or /video/ URL>` | Yes if the exe bundles yt-dlp (unverified) |

- **Install:**
  - `yt-dlp.exe` and `ffmpeg.exe`, plus gallery-dl for VSCO;
  - a host program (script or exe) that frames stdio;
  - the host manifest JSON;
  - an HKCU registry value;
  - the `nativeMessaging` permission;
  - a stable extension ID (`key` in the manifest);
  - and the folder's OS path typed into settings (§3.1).
- **Failure modes:**
  - a stale yt-dlp (needs `-U`/nightly);
  - missing ffmpeg, which silently gives lower quality;
  - cookies;
  - antivirus flagging a PyInstaller exe;
  - registry or ID drift;
  - files written outside FSA, so the panel can't number them without the host reporting back.
- **Maintenance:** an installer and updater for three binaries, plus a second program to keep in sync with the extension. It gains the best extractors, but the pieces the user needs (cookies, folder path) are the parts it handles worst on Windows.

### (C) "Copy command" fallback

The panel builds a command for the selected video and copies it. The user pastes it into a terminal. For example (folder path entered once in settings; names continue the panel's numbering):

```
yt-dlp -P "D:\Pictures\House" -o "House_07.%(ext)s" "https://www.instagram.com/reel/<code>/"
yt-dlp -P "D:\Pictures\House" -o "House_%(autonumber)02d.%(ext)s" --autonumber-start 7 <url1> <url2>
gallery-dl -D "D:\Pictures\House" -f "House_07.{extension}" "https://vsco.co/<user>/video/<id>"
```

(`-P`, `-o` and `%(autonumber)` are from the yt-dlp README. `-D` ("Exact location") and `-f` ("Filename format string") are from gallery-dl `docs/options.md`. gallery-dl's VSCO metadata has no counter field (`vsco.py` L59–69), so a whole-profile run can't continue the panel's numbering; one command per video can.)

- **Install:** the user installs `yt-dlp.exe` (+ ffmpeg) themselves. The extension adds nothing.
- **Failure modes:** the same as B, plus manual steps. Copying a direct `stream.mux.com/….m3u8?token=` URL would also work with yt-dlp's generic HLS path, but the token expires and ffmpeg is needed if the segments are TS.
- **Maintenance:** near zero, just a string template.

### Summary

| | A built-in | B native messaging | C copy command |
|---|---|---|---|
| VSCO | Yes (HLS via Mediabunny) | Yes (gallery-dl) | Yes (gallery-dl) |
| Instagram public | Yes (progressive; DASH with mux) | Yes | Yes |
| Logged-in-only content | Yes (page already has the data) | Needs exported cookies | Needs exported cookies |
| Saves into chosen folder with panel names | Yes | Needs OS path; host reports names | Needs OS path; user runs it |
| Extra installs | None | 3 binaries + host + registry | 1–2 binaries |
| Main risk | Site data shape changes | Cookies, updates, install drift | Cookies, manual |

**Recommendation:**
1. Build **A**, in this order:
   1. Switch `writeFile` to stream (`pipeTo`) for large files.
   2. VSCO: keep `video_url` and remux HLS with Mediabunny.
   3. Instagram and Facebook progressive URLs from page data.
   4. DASH pairs, only if the probe shows progressive is missing or noticeably lower quality.
2. Offer **C** as a "copy yt-dlp command" item for videos A can't resolve.
3. Skip **B** unless C proves to be used often.

## 7. Live probe results

**Observed** with `tools/video-probe.js` in the user's logged-in Chrome 159 on 2026-12-16. - **Run 1, Instagram:** three videos, one in the home feed and two on post pages.
- **Run 2, Facebook:** three videos.
- **Run 3, Instagram re-run:** three reels.
- **Run 4, driven by Claude in the user's Chrome:** a page-data hook was installed, then the run moved through reels with the hook active.
  - Instagram `/reels/`: 13 reels.
  - Facebook `/reel/`: 3 reels with 7 videos' data. Here the hook was installed 1 s after navigation.

  All checks were reads only: no likes, follows or comments.

The user found no VSCO videos to test. VSCO rests on gallery-dl's source (§2.3) until a real example turns up.

| Site / page | `<video>` src kind (file URL / `blob:` MSE) | Files fetched, and tracks in each (video, audio, both; mp4/fMP4/TS/m3u8) | Range params on segment URLs; full file without them? | Progressive URL in page data? (key, e.g. `video_versions`, `progressive_url`, `video_url`) | Resolution: progressive vs DASH/HLS |
|---|---|---|---|---|---|
| Instagram home feed (reel) | `blob:` MSE, element 1440×2560 | 2 files: fMP4 **video only** 1440×2560, fMP4 **audio only** | `bytestart`/`byteend`, 2 pieces each; without them the CDN answers 206 with a valid fMP4 head (`ftyp`/`moov`) | 56 video URLs; `video_versions[].url` files are **video + audio at 720×1280 / 720×900**; also JSON `base_url` lists (360×640 … 1080×1920, audio) | progressive 720 wide vs DASH up to 1440×2560 |
| Instagram post page (×2) | `blob:` MSE, element 720×1280 | video only 720×1280 + audio only; video only **1080×1920** + audio only (the player stepped up after the seek) | same | 130 / 171 video URLs; 3 / 12 embedded `video_dash_manifest` XML strings | as above |
| Instagram reels (run 3) | `blob:` MSE, 720×1280, 21–29 s | **nothing fetched after the click**: the short reels were already fully buffered, so skipping ahead caused no requests. Files on the page were all video-only or audio-only fMP4. | same | probe saw only 1 URL: the reels' data had loaded *before* the paste | — |
| Facebook (3 videos, 30 s, 43 s, 11 min) | **`srcObject`**, no `src`, no `blob:` URL | **0 media requests visible to the page**, not even for the 11-minute video | — | 29–116 video URLs; **65–204 quality lists** (parsed manifests) in data seen after the paste | not determined |
| Instagram `/reels/` (run 4) | `blob:` MSE | — | — | Each media object (`code`, `pk`, `id`, `video_versions`, `video_dash_manifest`) is in `/api/graphql` XHR responses (`responseType` `""`). Every reel whose data arrived after the hook was found; the 3 not found had loaded before the hook. | DASH up to 1080×1920; `video_versions` always 720 wide (or less) |
| Facebook `/reel/` (run 4) | **`srcObject` = `MediaSourceHandle`** on all 3 videos (player in a dedicated worker) | — | DASH `BaseURL`s are **whole files** with `SegmentBase` (no range parameters). The best video (1440×2560, fMP4, video only) and the audio file (fMP4, audio only) both fetched with `credentials: 'omit'` → 206. | One `/api/graphql/` XHR (1.7 MB) held, for each of 7 videos, an object `{id, dash_manifests[].manifest_xml, dash_manifest_urls, progressive_urls[{metadata.quality SD/HD, progressive_url}], hls_playlist_urls}`, with `playable_duration_in_ms` 2 levels up. `id` = the number in `/reel/<id>`. | HD single file: **720×1280 vs DASH 1440×2560**; 1920×998 = DASH max; **1280×720 vs DASH 1920×1080** (that HD file had no audio track in its header); 720×1280 vs 1080×1920 |
| VSCO gallery / video | pending | pending (m3u8? TS or fMP4 segments? `#EXT-X-KEY`?) | n/a | pending (`video_url` present?) | pending (720p?) |

## 8. Contrary evidence and limits

- **Progressive vs DASH quality, resolved for Instagram.** Even from Chrome itself, every `video_versions` file with sound measured 720 px wide, while the played DASH files were 1080 and 1440 wide (§7). This matches gallery-dl #6379.
- **Facebook plays video from a worker (observed in run 4).** `video.srcObject.constructor.name` is `MediaSourceHandle` on every video, and the page loads `static_resources/webworker/…` scripts. The worker's fetches don't show in the page's Resource Timing or in a page-level `fetch` hook (run 2: 0 requests).
- **Duration ties a video to its data (observed in run 4).**
  - Instagram: element `duration` vs manifest `mediaPresentationDuration`: 11.113332 vs 11.113334, 13.001722 vs 13.001723, 9.666666 vs 9.666667. Some differ by up to 0.015 s (89.967 vs 89.977, 20.000 vs 20.014).
  - Facebook: 57.900 vs 57.909 (data `playable_duration_in_ms` 57910), 352.235 vs 352.235, 631.367 vs 631.381.
  - A fixed tolerance of 0.15 s gave two candidates once (11.1209 vs 11.1133). **The nearest duration within 0.05 s, if clearly nearer than the next one, picked the right single object every time.** Equal durations (for example many reels of exactly 15 s) are the known weakness, so use the id in the page URL or the post link to break ties: `/reels/<code>/` ↔ `code`, `/reel/<id>` ↔ `id`.
- **Facebook's HD single file is sometimes full quality and sometimes not** (run 4): 1 of 4 matched the DASH maximum. Like Instagram, the best quality needs DASH video + audio joined.
- **Watching the network can't identify the clicked video.** Facebook's requests are invisible to the page, and short Instagram reels are fully buffered before anyone clicks. `chrome.webRequest` would see worker requests, but not a video that is already buffered. The link has to come from the page data: by **duration** (the element knows it to the millisecond, and data has `video_duration`, `playable_duration_in_ms` or the manifest's `mediaPresentationDuration`) or by the **post link** around the video (its id or shortcode is in the data). The probe now tests both (§10, phase 4).
- **Data loaded before the script starts is invisible** unless it was in an inline script (run 3). A collect-mode helper started when collect mode starts would miss videos already on screen. A reload or scrolling on fixes this.
- **Instagram CDN headers.** The page could not read `Content-Range` (not CORS-exposed), so sizes showed as `?`. The extension page, with host permissions, can read it.
- **One `video_versions` entry was video only** (720×900, no audio track). Silent posts exist, so "single file" does not always mean "with sound".
- **VSCO field names come from gallery-dl, not from VSCO.** They match what `vsco.js` already reads (`is_video`, `responsive_url`), but the `video_url` key in the profile API response has not been seen live.
- **The 720p cap** comes from one token quoted in March 2025.
- **yt-dlp's Instagram logged-out path** depends on a hard-coded GraphQL `doc_id` (`27130156389949648`), which Instagram rotates. Approach A doesn't depend on it.
- **Chrome may ship a cookie-export path.** I found no Chrome or yt-dlp source saying App-Bound Encryption will be relaxed for third-party readers. A secondary source, Unit 42's "C4 Bomb" write-up (https://unit42.paloaltonetworks.com/c4-bomb-blowing-up-chromes-appbound-cookie-encryption/), shows malware-style bypasses. A downloader would not adopt those.
- **Not verified:**
  - whether Facebook/Instagram CDNs reject requests without a `Referer`;
  - whether gallery-dl's exe includes yt-dlp;
  - whether Mux segments are TS or fMP4;
  - whether `mediabunny`'s HLS reader accepts Mux's token-carrying segment URLs as relative URLs.

## 9. Open questions that could change the recommendation

1. **Live probe results (§7)** matter most. If Instagram and Facebook always expose a progressive URL at full resolution, A needs no muxing for them. If the page data has no URL for logged-in feeds (only `blob:` MSE with range-split files), A falls back to segment grouping, and C becomes more attractive.
2. Does VSCO's profile API still return `video_url` as a signed `stream.mux.com` m3u8, and with which segment format? This decides whether Mediabunny's HLS reader is needed or a plain concatenation is enough.
3. Do Instagram/Facebook segment URLs return the whole file once the range parameters are removed, and do the CDNs require a `Referer`? (CORS headers do not matter for the extension page, which has host permissions.) A ranged GET in the probe answers this.
4. Will yt-dlp#10927 ever be fixed? Today the only "fix" disables a Chrome security feature. If it stays open, any B or C design needs exported cookies for logged-in content.
5. How large are typical saves? Anything over a few hundred MB makes the streaming `writeFile` change (§3.3) mandatory, not optional.
6. **TikTok:** the four points under "Still open" in §2.4. None is expected to change the design.

## 10. Plan (approved phase by phase)

**Status, 2026-12-21:** phases 1 and 2 are merged (PRs #5 and #6). Phase 3 (VSCO videos) is **paused** by the user: nothing depends on it. Phase 4 part 1 (Alt+click on a `<video>` that plays a file) is PR #7. Phase 4 part 2 and phase 5 are built together on `video-streamed`:
- **Hook start: option (a)**, chosen by the user. The hook runs while the panel is open. It is injected into the active tab when collect mode starts, and while the panel is open it is also registered (`registerContentScripts`, `document_start`, MAIN world, not persisted) so that pages loaded or reloaded meanwhile get it from their first script on. The panel unregisters it when it closes, and the collector removes it from the page.
- **Matching:** nearest duration within 0.02 s if clearly nearer (0.05 s took other reels when the clicked one's data hadn't been seen; live matches were all within 0.015 s), after dropping lists another post's link names. The post is the largest box around the video that holds no other video. Then the post's own link ids, the page URL, and the media file names the page fetched, as tie-breakers.
- **Reading page data safely:** `fetch` is left alone. The hook wraps XHR `send` and `Response.prototype.text`/`json`, so it sees exactly what the page reads. Two earlier designs failed QA: `res.clone()` (Chrome downloads into the copy without limit, even for a stream the page cancels or never reads) and a pass-through body (clones lost `url`/`redirected`, aborts rejected with `TypeError`). It reads only while the tab's collector says it is alive, or for 30 s after starting.
- **Full quality:** the best video file and the best audio file, byte-range parameters removed, joined with Mediabunny 1.66.8 (vendored after dependency vetting; approved by the user) into an MP4 written straight into the folder. With no separate audio, the largest single file is saved.
- **Instagram's ≤720 single file** is only the fallback; the user chose to wait for the join rather than ship it first.

Direction **A** (built in), with **C** (copy a yt-dlp command) as a later fallback, and **B** (native messaging) not built. Each phase is one PR, and the cheapest, most certain phases come first. Phase 0 can change phases 3 and 5.

| Phase | What | Main files | Depends on |
|---|---|---|---|
| 0 | **Live probe.** Run `tools/video-probe.js` on Instagram (post, reel), Facebook (video, reel) and VSCO. Fill in §7: src kind, files and tracks, resolution of the single-file mp4 vs the streamed files, and VSCO segment format. | none | — |
| 1 | **Streamed saves.** `writeFile` also accepts a `Response`/`ReadableStream` and pipes it into the writable. Videos never become one Blob. Per-file progress for large files; warn that closing the panel stops a save. Images keep today's path. | `lib/folder.js`, `sidepanel/sidepanel.js` (`onDownload`) | — |
| 2 | **Tabs mode: a tab showing a video file.** `loader.js`/`imagetype.js` recognise `video/*` (mp4, webm, mov) and return a video item instead of "not an image". Tile shows a poster frame (from a `<video>` element), duration and size. Saved through phase 1. | `lib/loader.js`, `lib/imagetype.js`, side panel tiles | 1 |
| 3 | **VSCO videos.** `makeItem` keeps `video_url` (API) / `videoUrl` (page state) for video items. Save by remuxing the HLS stream to MP4 with Mediabunny (vendored `min.mjs` + local worker file), or by plain concatenation if phase 0 shows fMP4 segments with no `#EXT-X-KEY`. "N videos skipped" goes away. | `lib/vsco.js`, side panel, `extension/vendor/` | 0, 1; vetting Mediabunny |
| 4 | **Collect mode: Alt+click a video.** A plain `<video src>` file is collected directly. For a `blob:`/`srcObject` video, a MAIN-world helper keeps the quality lists from page data: DASH manifests plus the single files and ids stored next to them. It ties the clicked video to one list by the **nearest duration** (within 0.05 s), with the id from the page URL or the post's links as a tie-breaker. It then saves the best video + audio (phase 5), or the single file with sound if there is no manifest. Run 4 confirmed this on both sites (§8). | `content/collect.js`, new MAIN-world script, side panel | 0, 1 |
| 5 | **Full quality on Instagram and Facebook** (confirmed needed by phase 0: Instagram's single file is ≤720 wide, and Facebook's HD file is often below the DASH maximum). For the clicked video, find its quality list in page data by the file names it plays, take the best video and the audio, drop the range parameters, and join them with Mediabunny into one MP4. Offer the 720 single file as a quick fallback. Plus the "copy yt-dlp command" item for videos that still can't be resolved. | collect helper, side panel, `lib/` | 0, 3, 4 |
| 6 | **TikTok** (probed live, §2.4; built 2026-12-21 on `video-tab-download`, tested offline, then by hand on TikTok by the user, who reports it works). Read `bitrateInfo`/`bitrateAudioInfo`, match by the post id in the player's wrapper, and download inside the tab, handing the file to the panel in pieces. Join `dash` video and audio as in phase 5. | `content/videodata.js`, `content/collect.js`, `lib/tabfetch.js`, `lib/loader.js`, `lib/mux.js`, side panel | 4, 5 |

**After the Instagram probe:** phases 4 and 5 should probably ship together for Instagram. A 720p-only collect mode would be a visible step down from what the site plays. Facebook and VSCO results may still reorder this.

**Naming.** Videos share the image sequence and get their real extension (`House_03.mp4` between `House_02.jpg` and `House_04.jpg`). The extension comes from the container that is actually saved, not from the URL.

**Decision needed for phase 4: when the data hook starts.** Run 4 showed that data loaded before the hook is lost: 3 of 13 Instagram reels. Options:
- **(a)** Start the hook with collect mode, and tell the user to reload the page (or scroll on) if an Alt+clicked video isn't found.
- **(b)** Register a MAIN-world `document_start` script, through `chrome.scripting.registerContentScripts`, on sites the user switches on for videos. It keeps only responses that contain a manifest. No site names in code.
- **(c)** The same as (b), on every site all the time. That adds cost to all browsing.

Recommendation: **(b)**, with (a)'s reload hint as the fallback.

**Docs.** As with collect mode, the README describes video behaviour without naming sites. Update "Known limitations" in each phase.

**Not approved yet:** vendoring Mediabunny (run the dependency vetting first), any new permission (none planned for phases 1–4), and whether to branch from `collect-mode` now or from `main` after PR #4 is merged.
