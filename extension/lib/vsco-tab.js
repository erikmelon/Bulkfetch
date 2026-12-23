// The parts of VSCO mode that run inside the VSCO tab, through
// chrome.scripting.executeScript (isolated world). Each injected function
// must be self-contained: it is serialized, so it can't use imports or
// anything outside its own body. The panel drives the loop, so it can show
// progress, pause between requests and stop when asked.

import { withTimeout } from './loader.js';
import { isVscoUrl } from './vsco.js';

const INJECT_TIMEOUT_MS = 30_000;

async function run(tabId, func, args = []) {
  const tab = await chrome.tabs.get(tabId);
  if (!isVscoUrl(tab?.url || '') || (tab?.pendingUrl && !isVscoUrl(tab.pendingUrl))) {
    throw new Error('The tab is no longer on VSCO');
  }
  const [injection] = await withTimeout(
    chrome.scripting.executeScript({ target: { tabId }, func, args }),
    INJECT_TIMEOUT_MS,
  );
  if (injection?.error) throw new Error(String(injection.error.message || injection.error));
  return injection?.result;
}

/**
 * Runs in the tab. Fetches the gallery page fresh (the tab may have moved
 * around inside the site since it loaded, so its own HTML can be for another
 * page) and returns the __PRELOADED_STATE__ script text. Falls back to the
 * tab's own document.
 */
async function tabReadStateScript(username) {
  const host = location.hostname.toLowerCase();
  if ((location.protocol !== 'https:' && location.protocol !== 'http:') || (host !== 'vsco.co' && host !== 'www.vsco.co')) {
    throw new Error('The tab is no longer on VSCO');
  }
  const find = (doc) => [...doc.scripts].find((s) => s.textContent.includes('__PRELOADED_STATE__'))?.textContent || '';
  const out = { text: '', source: '', httpStatus: 0 };
  try {
    const res = await fetch(`/${encodeURIComponent(username)}/gallery`, { credentials: 'include' });
    out.httpStatus = res.status;
    const html = await res.text();
    out.text = find(new DOMParser().parseFromString(html, 'text/html'));
    if (out.text) out.source = 'fetch';
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  if (!out.text) {
    out.text = find(document);
    if (out.text) out.source = 'document';
  }
  return out;
}

/** Runs in the tab: one page of the gallery from VSCO's own API, with the tab's cookies. */
async function tabFetchApiPage(siteId, cursor, limit) {
  const host = location.hostname.toLowerCase();
  if ((location.protocol !== 'https:' && location.protocol !== 'http:') || (host !== 'vsco.co' && host !== 'www.vsco.co')) {
    throw new Error('The tab is no longer on VSCO');
  }
  const q = new URLSearchParams({ site_id: siteId, limit: String(limit), cursor });
  try {
    const res = await fetch(`/api/3.0/medias/profile?${q}`, { credentials: 'include', headers: { accept: 'application/json' } });
    if (!res.ok) return { httpStatus: res.status };
    return { httpStatus: res.status, json: await res.json() };
  } catch (err) {
    return { httpStatus: 0, error: String((err && err.message) || err) };
  }
}

/**
 * Runs in the tab: scrolls to the bottom once, waits for more photos to
 * load, and reports every photo link now on the page with its position.
 */
async function tabScrollAndRead(waitMs) {
  const host = location.hostname.toLowerCase();
  if ((location.protocol !== 'https:' && location.protocol !== 'http:') || (host !== 'vsco.co' && host !== 'www.vsco.co')) {
    throw new Error('The tab is no longer on VSCO');
  }
  window.scrollTo(0, document.documentElement.scrollHeight);
  await new Promise((r) => setTimeout(r, waitMs));
  const links = [];
  for (const a of document.querySelectorAll('a[href*="/media/"]')) {
    const img = a.querySelector('img');
    const rect = a.getBoundingClientRect();
    links.push({
      href: a.getAttribute('href') || '',
      src: img ? (img.currentSrc || img.src || '') : '',
      isVideo: !!a.querySelector('video'),
      top: Math.round(rect.top + window.scrollY),
      left: Math.round(rect.left + window.scrollX),
    });
  }
  return { links, atBottom: window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4 };
}

export const readStateScript = (tabId, username) => run(tabId, tabReadStateScript, [username]);
export const fetchApiPage = (tabId, siteId, cursor, limit = 14) => run(tabId, tabFetchApiPage, [siteId, cursor, limit]);
export const scrollAndRead = (tabId, waitMs = 1500) => run(tabId, tabScrollAndRead, [waitMs]);
