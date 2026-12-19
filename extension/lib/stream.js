// Helpers for saving large files as a stream instead of one Blob in memory.

/**
 * Reads at least `n` bytes from the start of `source` (fewer if it is shorter),
 * for checking a file's type before saving it.
 * @param {ReadableStream<Uint8Array>} source
 * @returns {Promise<{ head: Uint8Array, stream: ReadableStream<Uint8Array> }>}
 *   `stream` gives the whole content again, including the bytes in `head`.
 */
export async function peekBytes(source, n) {
  const reader = source.getReader();
  const seen = [];
  let size = 0;
  let ended = false;
  try {
    while (size < n) {
      const { done, value } = await reader.read();
      if (done) { ended = true; break; }
      seen.push(value);
      size += value.length;
    }
  } catch (err) {
    reader.releaseLock();
    throw err;
  }
  const head = new Uint8Array(size);
  let at = 0;
  for (const part of seen) { head.set(part, at); at += part.length; }

  let replayed = false;
  const stream = new ReadableStream({
    async pull(c) {
      if (!replayed) {
        replayed = true;
        if (head.length) return c.enqueue(head);
      }
      if (ended) return c.close();
      const { done, value } = await reader.read();
      if (done) c.close();
      else c.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); },
  }, { highWaterMark: 0 });
  return { head, stream };
}

/**
 * An AbortSignal that fires when nothing has happened for `ms` milliseconds.
 * Call touch() whenever bytes arrive, and done() when finished.
 */
export function idleAbort(ms) {
  const controller = new AbortController();
  let timer = 0;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new DOMException('The download stalled', 'TimeoutError')), ms);
  };
  touch();
  return { signal: controller.signal, touch, done: () => clearTimeout(timer) };
}

/** Content-Length of a Response, when it is the number of bytes the body will give; else 0. */
export function bodySize(res) {
  if (res.headers.get('content-encoding')) return 0;
  const n = Number(res.headers.get('content-length'));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/** "12.3 of 45.8 MB", or "12.3 MB" when the total is unknown (0). */
export function sizeProgress(written, total) {
  const mb = (n) => (n / (1024 * 1024)).toFixed(1);
  return total ? `${mb(written)} of ${mb(total)} MB` : `${mb(written)} MB`;
}
