// Plays a collected video in its tile without following redirects.
//
// A <video> pointed at the site's own link follows any redirect, with the
// browser's cookies, so a public page could lead it to an address on the
// user's private network. The tile gets an address inside the extension
// instead; the service worker (background.js) answers it from the link and
// refuses redirects.

const PREVIEW_PATH = '/video-preview';

/**
 * The address a tile plays a video from.
 * @param {string} url where the video's bytes came from, after any redirect (already checked)
 * @param {boolean} cookies whether the link only worked with the browser's cookies
 */
export function previewAddress(url, cookies) {
  return `${PREVIEW_PATH}?${new URLSearchParams({ cookies: cookies ? '1' : '0', url })}`;
}

/**
 * The answer to a tile's request, or null when the request is for something else.
 * @param {Request} request
 * @param {string} origin the extension's own origin
 * @returns {Promise<Response>|null}
 */
export function answerPreview(request, origin) {
  const address = new URL(request.url);
  if (address.origin !== origin || address.pathname !== PREVIEW_PATH) return null;
  const url = address.searchParams.get('url') || '';
  if (!/^https?:\/\//i.test(url)) return Promise.resolve(Response.error());
  const range = request.headers.get('range');
  return fetch(url, {
    credentials: address.searchParams.get('cookies') === '1' ? 'include' : 'omit',
    redirect: 'error',
    headers: range ? { range } : {},
    signal: request.signal,
  }).catch(() => Response.error());
}
