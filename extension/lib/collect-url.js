// URL validation for Collect mode (ES module facade over lib/collect-url-core.js).
import './collect-url-core.js';

const {
  isPrivateOrLocalHost: coreIsPrivateOrLocalHost,
  isAllowedCollectUrl: coreIsAllowedCollectUrl,
  isLocalPage: coreIsLocalPage,
  parseHttpUrl,
} = globalThis.__tidCollectUrl;

/** True when `hostname` refers to a loopback, link-local, private-network, or local host. */
export const isPrivateOrLocalHost = coreIsPrivateOrLocalHost;

/**
 * True when `targetUrl` may be fetched by Collect mode for a pick from `pageUrl`.
 * Only http: and https: URLs are allowed. Loopback, link-local, and private
 * hosts are rejected unless `pageUrl` itself is a local/private HTTP(S) origin.
 */
export const isAllowedCollectUrl = coreIsAllowedCollectUrl;

/** True when the page itself is on this computer or a private network. */
export const isLocalPage = coreIsLocalPage;

/**
 * True when Chrome allows extensions to inject content scripts into `pageUrl`.
 * Rejects non-HTTP(S) schemes (chrome://, about:, edge://, chrome-extension://)
 * and the Chrome Web Store.
 */
export function isScriptablePageUrl(pageUrl) {
  const page = parseHttpUrl(pageUrl);
  if (!page) return false;
  const host = page.hostname.toLowerCase();
  if (host === 'chromewebstore.google.com') return false;
  if (host === 'chrome.google.com' && page.pathname.startsWith('/webstore')) return false;
  return true;
}
