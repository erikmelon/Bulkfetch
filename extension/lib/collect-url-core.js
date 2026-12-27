// Shared SSRF URL validation for Collect mode.
//
// Loaded both as a classic script (injected before content/collect.js in the
// isolated world via chrome.scripting.executeScript) and as a side-effect ES
// module import from lib/collect-url.js.
//
// Collect mode takes URLs from web pages (DOM attributes, CSS backgrounds,
// and MAIN-world video data). Because the extension holds <all_urls> host
// permissions, extension-context fetches bypass CORS, Private Network Access,
// and SameSite protections. These helpers:
// 1. Restrict Collect mode URLs to http: / https:.
// 2. Block loopback, link-local, and private-network hosts when the page
//    itself is a public (or unknown) origin.
(() => {
  if (globalThis.__tidCollectUrl) return;

  function isPrivateIPv4(a, b, c) {
    if (a === 0) return true; // 0.0.0.0/8 (unspecified / "this network")
    if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (RFC 6598 CGNAT)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
    if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
    if (a >= 224) return true; // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved/broadcast
    return false;
  }

  function parseIPv4(host) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!m) return null;
    const octets = m.slice(1).map(Number);
    if (octets.some((n) => n < 0 || n > 255)) return null;
    return octets;
  }

  /** Parses an IPv6 literal (without brackets) into 8 uint16 words, or null if invalid. */
  function parseIPv6(addr) {
    const clean = addr.split('%')[0].toLowerCase();
    if (!clean) return null;
    const halves = clean.split('::');
    if (halves.length > 2) return null;

    const parseSide = (side) => {
      if (!side) return [];
      const parts = side.split(':');
      const words = [];
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part.includes('.')) {
          if (i !== parts.length - 1) return null;
          const v4 = parseIPv4(part);
          if (!v4) return null;
          words.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
        } else {
          if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
          words.push(Number.parseInt(part, 16));
        }
      }
      return words;
    };

    const left = parseSide(halves[0]);
    const right = halves.length === 2 ? parseSide(halves[1]) : [];
    if (!left || !right) return null;

    if (halves.length === 1) {
      return left.length === 8 ? left : null;
    }
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...Array(missing).fill(0), ...right];
  }

  const LOCAL_SUFFIXES = ['localhost', 'local', 'internal', 'home.arpa', 'localdomain'];

  function isPrivateIPv6(addr) {
    const w = parseIPv6(addr);
    if (!w) return true; // fail closed on malformed IPv6 literal
    const allZero = w.every((x) => x === 0);
    if (allZero) return true; // ::
    const prefixZero6 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0;
    if (prefixZero6 && w[6] === 0 && w[7] === 1) return true; // ::1 loopback
    // IPv4-mapped (::ffff:0:0/96)
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) {
      return isPrivateIPv4(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    // IPv4-translated (::ffff:0:0:0/96, RFC 2765)
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0xffff && w[5] === 0) {
      return isPrivateIPv4(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    // IPv4-compatible (::/96)
    if (prefixZero6) {
      return isPrivateIPv4(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    // NAT64 well-known prefix (64:ff9b::/96)
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return isPrivateIPv4(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    // Local-use NAT64 prefix (64:ff9b:1::/48, RFC 8215)
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0x0001) return true;
    // Discard-only prefix (100::/64, RFC 6666)
    if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return true;
    // 6to4 (2002::/16) with embedded IPv4 in w[1..2]
    if (w[0] === 0x2002) {
      return isPrivateIPv4(w[1] >> 8, w[1] & 0xff, w[2] >> 8);
    }
    if ((w[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 (ULA)
    if ((w[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
    if ((w[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 (deprecated site-local)
    if ((w[0] & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)
    return false;
  }

  /** True when `hostname` refers to a loopback, link-local, private-network, or local host. */
  function isPrivateOrLocalHost(hostname) {
    if (typeof hostname !== 'string' || !hostname) return true;
    const raw = hostname.trim().toLowerCase();
    if (!raw) return true;
    if (raw.startsWith('[') && raw.endsWith(']')) {
      return isPrivateIPv6(raw.slice(1, -1));
    }
    if (raw.includes(':')) {
      return isPrivateIPv6(raw);
    }
    const host = raw.replace(/\.+$/, '');
    if (!host) return true;
    if (!host.includes('.')) return true;
    if (LOCAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) {
      return true;
    }
    const v4 = parseIPv4(host);
    if (v4) return isPrivateIPv4(v4[0], v4[1], v4[2]);
    return false;
  }

  function parseHttpUrl(url) {
    if (typeof url !== 'string' || !url) return null;
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (!u.hostname) return null;
      return u;
    } catch {
      return null;
    }
  }

  /** True when the page itself is on this computer or a private network. */
  function isLocalPage(pageUrl) {
    const page = parseHttpUrl(pageUrl);
    return Boolean(page && isPrivateOrLocalHost(page.hostname));
  }

  /**
   * True when `targetUrl` may be fetched by Collect mode for a pick from `pageUrl`.
   * Only http: and https: URLs are allowed. Loopback, link-local, and private
   * hosts are rejected unless `pageUrl` itself is a local/private HTTP(S) origin.
   */
  function isAllowedCollectUrl(targetUrl, pageUrl) {
    const target = parseHttpUrl(targetUrl);
    if (!target) return false;
    return !isPrivateOrLocalHost(target.hostname) || isLocalPage(pageUrl);
  }

  globalThis.__tidCollectUrl = Object.freeze({
    isPrivateOrLocalHost,
    isAllowedCollectUrl,
    isLocalPage,
    parseHttpUrl,
  });
})();
