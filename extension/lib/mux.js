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
    const open = (url, fetchFile) => new Input({
      formats: ALL_FORMATS,
      source: new UrlSource(url, {
        // Mediabunny retries forever by default; a stalled download (the
        // panel's timer aborts it) must end the save, a brief error may not.
        getRetryDelay: (attempts) => (signal?.aborted || attempts >= RETRIES ? null : 1),
        fetchFn: (u, init = {}) => fetchFile(u, {
          ...init, signal: signal && init.signal ? AbortSignal.any([signal, init.signal]) : (signal ?? init.signal),
        }),
      }),
    });
    const videoIn = open(video, fetchVideo);
    const audioIn = open(audio, fetchAudio);
    // moov at the end: the least memory (the file is written front to back).
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(writable) });
    try {
      // Reads the start of both files at once. The conversions are still set up in turn, so the picture stays the first track.
      await Promise.all([videoIn.getTracks(), audioIn.getTracks()]);
      const pictures = await Conversion.init({ input: videoIn, output, audio: { discard: true }, composable: true, showWarnings: false });
      const sound = await Conversion.init({ input: audioIn, output, video: { discard: true }, composable: true, showWarnings: false });
      if (!pictures.utilizedTracks.some((t) => t.isVideoTrack())) throw new Error('The video file has no picture');
      if (!sound.utilizedTracks.some((t) => t.isAudioTrack())) throw new Error('The audio file has no sound');
      await output.start();
      // In step, one second at a time, so neither track runs far ahead and piles up in memory.
      for (let until = 1; pictures.state !== 'done' || sound.state !== 'done'; until += 1) {
        await Promise.all([pictures.execute({ until }), sound.execute({ until })]);
      }
      await output.finalize();
    } catch (err) {
      await output.cancel().catch(() => {});
      throw err;
    } finally {
      videoIn.dispose();
      audioIn.dispose();
    }
  };
}
