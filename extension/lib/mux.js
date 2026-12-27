// Joins a video-only file and an audio-only file (the separate DASH tracks a
// streamed player plays) into one MP4, copying the packets without
// re-encoding. Both files are read from their URLs piece by piece and the MP4
// is written straight into the folder, so neither has to fit in memory.
// Uses the vendored Mediabunny (vendor/mediabunny, MPL-2.0).

const MEDIABUNNY = '../vendor/mediabunny/mediabunny.min.mjs';
// Mediabunny makes a timer worker from a blob: URL by default, which the
// extension's CSP blocks; point it at the shipped copy instead.
const WORKER_URL = Symbol.for('mediabunny:workerUrl');
const RETRIES = 3;

/**
 * A writer for folder.writeFile: joins `video` and `audio` into the stream it is given.
 * @param {{video: string, audio: string, fetchVideo: import('./loader.js').Fetch,
 *   fetchAudio: import('./loader.js').Fetch, signal?: AbortSignal}} options
 *   fetchVideo, fetchAudio: how loading each file worked; signal: aborts the downloads (the panel's stall timer)
 * @returns {(writable: WritableStream) => Promise<void>}
 */
export function joinTracks({ video, audio, fetchVideo, fetchAudio, signal }) {
  return async (writable) => {
    globalThis[WORKER_URL] ??= chrome.runtime.getURL('vendor/mediabunny/mediabunny.worker.js');
    const { Input, Output, UrlSource, ALL_FORMATS, Mp4OutputFormat, StreamTarget, Conversion } = await import(MEDIABUNNY);
    const abort = new AbortController();
    const trackSignal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
    const open = (url, fetchFile) => new Input({
      formats: ALL_FORMATS,
      source: new UrlSource(url, {
        // Mediabunny retries forever by default; a stalled download (the
        // panel's timer aborts it) must end the save, a brief error may not.
        getRetryDelay: (attempts) => (trackSignal.aborted || attempts >= RETRIES ? null : 1),
        fetchFn: (u, init = {}) => fetchFile(u, {
          ...init, signal: init.signal ? AbortSignal.any([trackSignal, init.signal]) : trackSignal,
        }),
      }),
    });
    const videoIn = open(video, fetchVideo);
    const audioIn = open(audio, fetchAudio);
    // moov at the end: the least memory (the file is written front to back).
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(writable) });
    let pending = null;
    try {
      pending = [
        Conversion.init({ input: videoIn, output, audio: { discard: true }, composable: true, showWarnings: false }),
        Conversion.init({ input: audioIn, output, video: { discard: true }, composable: true, showWarnings: false }),
      ];
      const [pictures, sound] = await Promise.all(pending);
      pending = null;
      if (!pictures.utilizedTracks.some((t) => t.isVideoTrack())) throw new Error('The video file has no picture');
      if (!sound.utilizedTracks.some((t) => t.isAudioTrack())) throw new Error('The audio file has no sound');
      await output.start();
      // In step, one second at a time, so neither track runs far ahead and piles up in memory.
      for (let until = 1; pictures.state !== 'done' || sound.state !== 'done'; until += 1) {
        pending = [pictures.execute({ until }), sound.execute({ until })];
        await Promise.all(pending);
        pending = null;
      }
      await output.finalize();
    } catch (err) {
      abort.abort();
      if (pending) await Promise.allSettled(pending);
      await output.cancel().catch(() => {});
      throw err;
    } finally {
      videoIn.dispose();
      audioIn.dispose();
    }
  };
}
