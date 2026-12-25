import { answerPreview } from './lib/preview.js';

// Clicking the toolbar icon opens the side panel. A popup is not used
// because it would close as soon as the folder dialog takes focus.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('Could not set side panel behavior', err));

// Collected videos play in their tiles through here (see lib/preview.js).
self.addEventListener('fetch', (event) => {
  const answer = answerPreview(event.request, location.origin);
  if (answer) event.respondWith(answer);
});
