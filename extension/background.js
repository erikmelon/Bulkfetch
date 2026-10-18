// Clicking the toolbar icon opens the side panel. A popup is not used
// because it would close as soon as the folder dialog takes focus.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('Could not set side panel behavior', err));
