import type { SpeechPlayback } from "@t3tools/client-runtime/read-aloud";
import { splitReadAloudSpans } from "@t3tools/shared/read-aloud";
import { randomUUID } from "../lib/utils";
import { emberSpeak } from "./emberHelper";
import { canCapturePlayback, playbackLevels } from "./playbackLevels";

// ChatGPT answers a short text sooner, so reading starts with a short piece.
const FIRST_PIECE_LENGTH = 300;
const PIECE_LENGTH = 1_000;
// Speech is made this far ahead of what plays, and no further.
const AHEAD_SECONDS = 90;

/** `text` in the pieces ChatGPT is asked for one after the other, cut at sentence ends. */
export function chatGptPieces(text: string): ReadonlyArray<string> {
  const first = splitReadAloudSpans(text, FIRST_PIECE_LENGTH)[0];
  if (!first) return [];
  const rest = text.slice(first.start + first.text.length);
  return [first.text, ...splitReadAloudSpans(rest, PIECE_LENGTH).map((span) => span.text)];
}

/**
 * Reads `text` in ChatGPT's voice through `audio`. ChatGPT answers each piece with AAC in ADTS
 * frames, which need no container: the pieces are appended to one media stream as they arrive, so
 * they play as one recording, with no break where one ends and the next begins.
 */
export async function chatGptPlayback(
  audio: HTMLAudioElement,
  text: string,
  speed: number,
  signal: AbortSignal,
): Promise<SpeechPlayback> {
  if (typeof MediaSource === "undefined" || !MediaSource.isTypeSupported("audio/aac"))
    throw new Error("This version of T3 Code cannot play ChatGPT's voice.");
  const stopped = new AbortController();
  const stop = () => stopped.abort();
  signal.addEventListener("abort", stop, { once: true });
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  audio.src = url;
  audio.defaultPlaybackRate = audio.playbackRate = speed;
  await new Promise((resolve) => source.addEventListener("sourceopen", resolve, { once: true }));
  const buffer = source.addSourceBuffer("audio/aac");
  // ADTS carries no timestamps, so each piece follows the one before it.
  buffer.mode = "sequence";
  const append = (bytes: Uint8Array<ArrayBuffer>) =>
    new Promise<void>((resolve, reject) => {
      const settle = (event: Event) => {
        buffer.removeEventListener("updateend", settle);
        buffer.removeEventListener("error", settle);
        if (event.type === "error") reject(new Error("Could not play the generated speech."));
        else resolve();
      };
      buffer.addEventListener("updateend", settle);
      buffer.addEventListener("error", settle);
      buffer.appendBuffer(bytes);
    });
  const ahead = () =>
    audio.buffered.length ? audio.buffered.end(audio.buffered.length - 1) - audio.currentTime : 0;
  const played = () =>
    new Promise<void>((resolve) => {
      const settle = () => {
        audio.removeEventListener("timeupdate", settle);
        stopped.signal.removeEventListener("abort", settle);
        resolve();
      };
      audio.addEventListener("timeupdate", settle);
      stopped.signal.addEventListener("abort", settle);
    });

  const reading = randomUUID();
  const first = Promise.withResolvers<void>();
  const speech = (async () => {
    for (const piece of chatGptPieces(text)) {
      while (ahead() > AHEAD_SECONDS && !stopped.signal.aborted) await played();
      const response = await emberSpeak({ text: piece, reading }, stopped.signal);
      const reader = response.body!.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        stopped.signal.throwIfAborted();
        await append(value);
        first.resolve();
      }
    }
    if (source.readyState === "open") source.endOfStream();
  })();
  // The first request's failure is the reading's; later ones end it through `finished`.
  speech.catch(first.reject);
  await first.promise;

  let done: () => void = () => {};
  const finished = new Promise<void>((resolve, reject) => {
    done = resolve;
    audio.onended = done;
    audio.onerror = () => reject(new Error("Could not play the generated speech."));
    speech.catch(reject);
  });
  return {
    play: () => audio.play(),
    pause: () => audio.pause(),
    stop: () => {
      stop();
      signal.removeEventListener("abort", stop);
      done();
      URL.revokeObjectURL(url);
      // A newer reading may already own the element.
      if (audio.onended !== done) return;
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    },
    finished,
    setSpeed: (next) => {
      audio.defaultPlaybackRate = audio.playbackRate = next;
    },
    ...(canCapturePlayback(audio)
      ? { levels: (listener: (level: number) => void) => playbackLevels(audio, listener) }
      : {}),
  };
}
