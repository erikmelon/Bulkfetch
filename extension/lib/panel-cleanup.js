// Cleans up after the side panel, from the service worker (background.js).
//
// The panel also does this itself on pagehide, but Chrome closes the real side
// panel before those requests take effect. Only a panel in a normal window
// gets to finish them.

import { TOKEN_KEY_PREFIX } from './preview.js';

// Kept in step with videoDataScriptId() in sidepanel/sidepanel.js.
const VIDEO_DATA_ID_PREFIX = 'tid-video-data-';
const PANEL_PATH = 'sidepanel/sidepanel.html';

async function isPanelOpen() {
  // By address: a side panel's context has no window ID, and a panel in a normal window is a tab context.
  const address = chrome.runtime.getURL(PANEL_PATH);
  const contexts = await chrome.runtime.getContexts({});
  return contexts.some((c) => c.documentUrl?.startsWith(address));
}

/**
 * Once no panel is open in any window, removes the video data hook from new
 * pages and forgets the preview tokens. A hook runs in every window, so one
 * left by a closed panel can stay while another panel is open.
 */
export async function cleanUpAfterPanels() {
  // Listed before looking for panels: whatever a panel that opens meanwhile adds isn't in these lists.
  const [scripts, session] = await Promise.all([
    chrome.scripting.getRegisteredContentScripts(),
    chrome.storage.session.get(null),
  ]);
  const ids = scripts.map((s) => s.id).filter((id) => id.startsWith(VIDEO_DATA_ID_PREFIX));
  const tokens = Object.keys(session).filter((key) => key.startsWith(TOKEN_KEY_PREFIX));
  if (!ids.length && !tokens.length) return;
  if (await isPanelOpen()) return;
  await Promise.all([
    // One call each: Chrome removes none of them if one is already gone.
    ...ids.map((id) => chrome.scripting.unregisterContentScripts({ ids: [id] }).catch(() => {})),
    tokens.length ? chrome.storage.session.remove(tokens) : null,
  ]);
}

/** Call while the service worker starts, so that Chrome wakes it for these events. */
export function watchForClosedPanels() {
  const cleanUp = () => cleanUpAfterPanels().catch((err) => console.warn('Could not clean up after the side panel', err));
  chrome.sidePanel.onClosed?.addListener(cleanUp); // Chrome 142+
  // Also look when a page starts loading. Older versions don't tell when the panel closes. When another
  // side panel takes its place, Chrome says so at once but keeps our page until that one closes, in silence.
  chrome.tabs.onUpdated.addListener((_tabId, change) => (change.status === 'loading' ? cleanUp() : undefined));
}
