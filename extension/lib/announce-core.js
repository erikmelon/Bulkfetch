// Persistent visually-hidden ARIA live regions (polite + assertive) for
// announcing dynamic status messages and errors without moving focus.
// Follows W3C ARIA22 (role="status") and ARIA19 (role="alert") for WCAG 2.2 SC 4.1.3.
// Classic script so it can be pre-injected before content/collect.js and
// re-exported by extension/lib/announce.js.

(() => {
  if (globalThis.__tidAnnounce?.createAnnouncer) return;

  const VISUALLY_HIDDEN_STYLE = [
    'position:fixed',
    'top:0',
    'left:0',
    'width:1px',
    'height:1px',
    'margin:0',
    'padding:0',
    'border:0',
    'overflow:hidden',
    'clip-path:inset(50%)',
    'white-space:nowrap',
    'pointer-events:none',
  ].join(';');

  /**
   * Mounts persistent polite (`role="status"`) and assertive (`role="alert"`)
   * live regions that stay in the DOM and are never hidden with `display: none`.
   *
   * @param {object} [options]
   * @param {Document} [options.document]
   * @param {Element|ShadowRoot} [options.container]
   * @param {string} [options.className]
   * @param {(fn: () => void) => any} [options.schedule]
   * @param {(handle: any) => void} [options.cancelSchedule]
   */
  function createAnnouncer(options = {}) {
    const doc = options.document || globalThis.document;
    const mountTarget = options.container || doc.body || doc.documentElement;
    const customSchedule = typeof options.schedule === 'function' ? options.schedule : null;
    const customCancel = typeof options.cancelSchedule === 'function' ? options.cancelSchedule : null;

    const wrapper = doc.createElement('div');
    if (options.className) wrapper.className = options.className;
    wrapper.style.cssText = VISUALLY_HIDDEN_STYLE;
    wrapper.setAttribute('data-announcer', '');

    const polite = doc.createElement('div');
    polite.setAttribute('role', 'status');
    polite.setAttribute('aria-live', 'polite');
    polite.setAttribute('aria-atomic', 'true');

    const assertive = doc.createElement('div');
    assertive.setAttribute('role', 'alert');
    assertive.setAttribute('aria-live', 'assertive');
    assertive.setAttribute('aria-atomic', 'true');

    const appendNode = (parent, child) => {
      if (typeof parent.appendChild === 'function') return parent.appendChild(child);
      if (typeof parent.append === 'function') return parent.append(child);
      return parent.insertBefore(child, null);
    };
    appendNode(wrapper, polite);
    appendNode(wrapper, assertive);
    appendNode(mountTarget, wrapper);

    const regions = { polite, assertive };
    const pending = { polite: null, assertive: null };
    const lastMessage = { polite: '', assertive: '' };
    let destroyed = false;

    function scheduleWrite(fn) {
      if (customSchedule) {
        const id = customSchedule(fn);
        return { custom: true, id };
      }
      if (typeof requestAnimationFrame === 'function' && !doc.hidden) {
        return { raf: true, id: requestAnimationFrame(fn) };
      }
      return { raf: false, id: setTimeout(fn, 16) };
    }

    function cancelPending(channel) {
      const handle = pending[channel];
      if (!handle) return;
      pending[channel] = null;
      if (handle.custom) {
        customCancel?.(handle.id);
      } else if (handle.raf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle.id);
      } else {
        clearTimeout(handle.id);
      }
    }

    function clear(priority) {
      const channels = priority === 'polite' || priority === 'assertive'
        ? [priority]
        : ['polite', 'assertive'];
      for (const channel of channels) {
        cancelPending(channel);
        regions[channel].textContent = '';
        lastMessage[channel] = '';
      }
    }

    /**
     * Announces a message in the polite or assertive live region.
     * Clears previous text synchronously and writes on the next frame/tick so
     * identical consecutive messages re-announce reliably.
     *
     * @param {string} message
     * @param {'polite'|'assertive'} [priority='polite']
     * @param {{ dedupe?: boolean }} [announceOptions]
     * @returns {boolean} true if an announcement was scheduled
     */
    function announce(message, priority = 'polite', announceOptions = {}) {
      if (destroyed) return false;
      const channel = priority === 'assertive' ? 'assertive' : 'polite';
      const text = typeof message === 'string' ? message.trim() : '';
      if (!text) {
        clear(channel);
        return false;
      }
      if (announceOptions?.dedupe && text === lastMessage[channel]) {
        return false;
      }
      cancelPending(channel);
      const region = regions[channel];
      region.textContent = '';
      lastMessage[channel] = text;
      pending[channel] = scheduleWrite(() => {
        pending[channel] = null;
        if (destroyed) return;
        region.textContent = text;
      });
      return true;
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelPending('polite');
      cancelPending('assertive');
      wrapper.remove();
    }

    return {
      announce,
      clear,
      destroy,
      regions,
      container: wrapper,
    };
  }

  globalThis.__tidAnnounce = { createAnnouncer };
})();
