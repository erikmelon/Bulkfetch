import { watchForClosedPanels } from './lib/panel-cleanup.js';
import { answerPreview } from './lib/preview.js';

// Clicking the toolbar icon opens the side panel. A popup is not used
// because it would close as soon as the folder dialog takes focus.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('Could not set side panel behavior', err));

watchForClosedPanels();

// Registered video and picker previews are answered via opaque session tokens (see lib/preview.js).
self.addEventListener('fetch', (event) => {
  const answer = answerPreview(event.request, location.origin);
  if (answer) event.respondWith(answer);
});
