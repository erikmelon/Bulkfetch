// ES module wrapper around the shared classic announcer core so both
// extension module pages (side panel) and injected classic scripts
// (content/collect.js) share a single live-region implementation.
import './announce-core.js';

export const { createAnnouncer } = globalThis.__tidAnnounce;
