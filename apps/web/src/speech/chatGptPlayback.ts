import type { SpeechPlayback } from "@t3tools/client-runtime/read-aloud";
import { splitReadAloudSpans } from "@t3tools/shared/read-aloud";
import { randomUUID } from "../lib/utils";
import { emberRefusal, emberSpeak } from "./emberHelper";
import { emberSpokeWith } from "./emberWire";
import { canCapturePlayback, playbackLevels } from "./playbackLevels";

// ChatGPT answers a short text sooner, so reading starts with a short piece.
const FIRST_PIECE_LENGTH = 300;
const PIECE_LENGTH = 1_000;
// Speech is made this far ahead of what plays, and no further.
const AHEAD_SECONDS = 90;
// Less than this left to play counts as played out.
const PLAYED_OUT_SECONDS = 0.25;
const CUT_OFF = "ChatGPT's speech was cut off.";
const UNPLAYABLE = "Could not play the generated speech.";

/** `text` in the pieces ChatGPT is asked for one after the other, cut at sentence ends. */
export function chatGptPieces(text: string): ReadonlyArray<string> {
  const first = splitReadAloudSpans(text, FIRST_PIECE_LENGTH)[0];
  if (!first) return [];
  const rest = text.slice(first.start + first.text.length);
  return [first.text, ...splitReadAloudSpans(rest, PIECE_LENGTH).map((span) => span.text)];
}

/**
 * Follows the ADTS frames of one piece as its bytes arrive. Each frame's header names its length,
 * so speech that stops inside a frame is known to be cut, however its answer ended.
 */
function adtsFrames() {
  const header = new Uint8Array(6);
  let held = 0;
  let left = 0;
  let frames = 0;
  return {
    push(bytes: Uint8Array) {
      for (let at = 0; at < bytes.length;) {
        if (left > 0) {
          const taken = Math.min(left, bytes.length - at);
          left -= taken;
          at += taken;
          continue;
        }
        header[held++] = bytes[at++]!;
        if (held < header.length) continue;
        held = 0;
        const length = ((header[3]! & 0x03) << 11) | (header[4]! << 3) | (header[5]! >> 5);
        if (header[0] !== 0xff || (header[1]! & 0xf6) !== 0xf0 || length < 7)
          throw new Error(CUT_OFF);
        left = length - header.length;
        frames++;
      }
    },
    whole: () => frames > 0 && left === 0 && held === 0,
  };
}

/**
 * Reads `text` from offset `from` in ChatGPT's voice through `audio`. Each piece comes as AAC in
 * ADTS frames, which need no container, so all go into one media stream and play as one recording.
 * No piece is skipped: one that fails or arrives cut is taken out and asked for once more; if that
 * fails too, what came before plays out, `interrupted` is told why, and `play` asks for it again.
 */
export async function chatGptPlayback(
  audio: HTMLAudioElement,
  reading: {
    readonly text: string;
    readonly from?: number | undefined;
    readonly speed: number;
    /** The Codex account to speak with; without one, or when it cannot, Ember takes another. */
    readonly account?: string | undefined;
  },
  signal: AbortSignal,
  told: {
    readonly interrupted: (reason: string) => void;
    /** Called with the account that speaks, at first and whenever it changes. */
    readonly spokeWith?: (account: { readonly id: string; readonly name: string }) => void;
  },
  speak: typeof emberSpeak = emberSpeak,
): Promise<SpeechPlayback> {
  if (typeof MediaSource === "undefined" || !MediaSource.isTypeSupported("audio/aac"))
    throw new Error("This version of T3 Code cannot play ChatGPT's voice.");
  const stopped = new AbortController();
  const abort = () => stopped.abort();
  signal.addEventListener("abort", abort, { once: true });
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  const ahead = () =>
    audio.buffered.length ? audio.buffered.end(audio.buffered.length - 1) - audio.currentTime : 0;
  // Why no more speech is coming, until `play` asks again; `gaveUp` settles when that is reported.
  let failure: string | null = null;
  let gaveUp = Promise.withResolvers<void>();
  const stalled = () => {
    if (failure === null || audio.paused || ahead() > PLAYED_OUT_SECONDS) return;
    gaveUp.resolve();
    told.interrupted(failure);
  };
  const release = () => {
    stopped.abort();
    signal.removeEventListener("abort", abort);
    audio.removeEventListener("waiting", stalled);
    URL.revokeObjectURL(url);
    // A newer reading may already own the element.
    if (audio.src !== url) return;
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  };
  try {
    audio.src = url;
    audio.defaultPlaybackRate = audio.playbackRate = reading.speed;
    audio.addEventListener("waiting", stalled);
    await new Promise((resolve) => source.addEventListener("sourceopen", resolve, { once: true }));
    stopped.signal.throwIfAborted();
    const buffer = source.addSourceBuffer("audio/aac");
    // ADTS carries no timestamps, so each piece follows the one before it.
    buffer.mode = "sequence";
    const updated = (update: () => void) =>
      new Promise<void>((resolve, reject) => {
        const settle = (event: Event) => {
          buffer.removeEventListener("updateend", settle);
          buffer.removeEventListener("error", settle);
          if (event.type === "error") reject(new Error(UNPLAYABLE));
          else resolve();
        };
        buffer.addEventListener("updateend", settle);
        buffer.addEventListener("error", settle);
        try {
          update();
        } catch {
          settle(new Event("error"));
        }
      });
    const end = () =>
      buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) : 0;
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

    const pieces = chatGptPieces(reading.text.slice(reading.from ?? 0));
    const id = randomUUID();
    const first = Promise.withResolvers<void>();
    // The first piece not yet whole in the stream.
    let next = 0;
    let speaker: string | undefined;
    const append = async (piece: string) => {
      const start = end();
      try {
        const response = await speak(
          { text: piece, reading: id, ...(reading.account ? { account: reading.account } : {}) },
          stopped.signal,
        );
        const by = emberSpokeWith(response);
        if (by && by.id !== speaker) {
          speaker = by.id;
          told.spokeWith?.(by);
        }
        const frames = adtsFrames();
        const reader = response.body!.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          stopped.signal.throwIfAborted();
          frames.push(value);
          await updated(() => buffer.appendBuffer(value));
          first.resolve();
        }
        if (!frames.whole()) throw new Error(CUT_OFF);
      } catch (error) {
        // A piece that did not arrive whole is taken out again, so the next try speaks all of it
        // and none of it twice. Speech already heard from it starts again at its beginning.
        if (!stopped.signal.aborted && source.readyState === "open") {
          buffer.abort();
          if (end() > start) await updated(() => buffer.remove(start, end()));
          buffer.timestampOffset = start;
          if (audio.currentTime > start) audio.currentTime = start;
        }
        throw error;
      }
    };
    const run = () => {
      gaveUp = Promise.withResolvers<void>();
      void (async () => {
        for (; next < pieces.length; next++) {
          while (ahead() > AHEAD_SECONDS && !stopped.signal.aborted) await played();
          stopped.signal.throwIfAborted();
          const piece = pieces[next]!;
          await append(piece).catch((error: unknown) => {
            // Asked once more, unless ChatGPT has just refused every account.
            const final = emberRefusal(error) === "signed-out";
            if (stopped.signal.aborted || final) throw error;
            return append(piece);
          });
        }
        if (source.readyState === "open") source.endOfStream();
      })().catch((error: unknown) => {
        if (stopped.signal.aborted) return first.reject(error);
        failure =
          error instanceof Error &&
          !(error instanceof TypeError) &&
          !(error instanceof DOMException)
            ? error.message
            : CUT_OFF;
        // Before any sound, the failure is the reading's own.
        first.reject(new Error(failure));
        stalled();
      });
    };
    run();
    await first.promise;

    let done: () => void = () => {};
    const finished = new Promise<void>((resolve, reject) => {
      done = resolve;
      audio.onended = done;
      audio.onerror = () => reject(new Error(UNPLAYABLE));
    });
    return {
      play: async () => {
        if (failure !== null) {
          failure = null;
          run();
        }
        // When the piece fails again no sound comes, and the reading has been interrupted anew.
        await Promise.race([audio.play(), gaveUp.promise]);
      },
      pause: () => audio.pause(),
      stop: () => {
        release();
        done();
      },
      finished,
      setSpeed: (next) => {
        audio.defaultPlaybackRate = audio.playbackRate = next;
      },
      ...(canCapturePlayback(audio)
        ? { levels: (listener: (level: number) => void) => playbackLevels(audio, listener) }
        : {}),
    };
  } catch (error) {
    release();
    throw error;
  }
}
