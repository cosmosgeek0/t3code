import type {
  PreparedVoiceTranscription,
  VoiceTranscriptionOptions,
} from "@t3tools/client-runtime/voice-input";
import type { SpeechStreamText } from "@t3tools/contracts/speech";

export interface Checkpoint {
  readonly text: string;
  /** First sample that still needs recognition. Never guess from a word overlap. */
  readonly through: number;
}

type Frame = Float32Array<ArrayBuffer>;
type Recognize = PreparedVoiceTranscription["transcribe"];
const HZ = 16_000;
const FRAME = HZ / 10;

function join(left: string, right: string) {
  if (!left || !right) return left || right;
  const space =
    /^[.,?!:;…)\]}।،。？！，、]/u.test(right) ||
    /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Thai}]$/u.test(left)
      ? ""
      : " ";
  return left + space + right;
}

/** A late or revised hypothesis may only change the part after the confirmed prefix. */
export function advancePreview(last: SpeechStreamText, next: SpeechStreamText) {
  return next.committed.startsWith(last.committed) ? next : last;
}

function power(frame: Frame) {
  let sum = 0;
  for (const sample of frame) sum += sample * sample;
  return sum / frame.length;
}

// With no long pause, use the quietest join in the last four seconds. Inspect
// 10 ms on either side. Leave at least one second to start the next phrase.
function quietJoin(frames: Frame[]) {
  let best = Infinity;
  let index = frames.length;
  for (let i = frames.length - 40; i <= frames.length - 10; i++) {
    const energy = power(frames[i - 1]!.subarray(-160)) + power(frames[i]!.subarray(0, 160));
    if (energy <= best) {
      best = energy;
      index = i;
    }
  }
  return index;
}

/** One in-flight request, no overlapping audio. The original recording remains available on error. */
class Phrases {
  private frames: Frame[] = [];
  private quiet = 0;
  private peak = 0;
  private tail: Promise<void> = Promise.resolve();
  private error: { cause: unknown } | undefined;
  private providerRejected = false;
  private checkpoint: Checkpoint;
  private readonly recognize: Recognize;
  private readonly signal: AbortSignal;
  private readonly interrupted: (() => void) | undefined;
  private readonly save: (checkpoint: Checkpoint) => void;

  constructor(
    checkpoint: Checkpoint,
    recognize: Recognize,
    signal: AbortSignal,
    save: (checkpoint: Checkpoint) => void,
    interrupted?: () => void,
  ) {
    this.interrupted = interrupted;
    this.checkpoint = checkpoint;
    this.recognize = recognize;
    this.signal = signal;
    this.save = save;
  }

  feed(frame: Frame) {
    if (this.signal.aborted || this.error) return;
    const energy = power(frame);
    this.peak = Math.max(this.peak, energy);
    this.quiet = energy <= Math.min(0.000064, this.peak / 100) ? this.quiet + 1 : 0;
    const length = this.frames.push(frame);
    // Prefer a natural pause after four seconds. In steady speech, accept a shorter
    // pause after twelve seconds and bound the wait even in a noisy room.
    if (length >= 40 && this.quiet >= (length >= 120 ? 2 : 4)) {
      this.seal();
    } else if (length >= 200) {
      const rest = this.frames.splice(quietJoin(this.frames));
      this.seal();
      for (const tail of rest) this.feed(tail);
    }
  }

  private seal() {
    if (!this.frames.length || this.error) return;
    const frames = this.frames;
    const voiced = this.peak >= 1 / 32_768 ** 2;
    this.frames = [];
    this.quiet = 0;
    this.peak = 0;
    this.tail = this.tail
      .then(async () => {
        if (this.error || this.signal.aborted) return;
        const samples = frames.reduce((n, frame) => n + frame.length, 0);
        let words = "";
        if (voiced) {
          // Stop can flush just a few milliseconds after a pause. A provider can reject
          // this as too short. Pad in the request only, never in our sample offsets.
          if (samples < HZ) frames.push(new Float32Array(HZ - samples));
          const url = URL.createObjectURL(new Blob(frames, { type: "application/octet-stream" }));
          try {
            words = (await this.recognize(url, { signal: this.signal })).trim();
          } catch (cause) {
            this.providerRejected = true;
            throw cause;
          } finally {
            try {
              URL.revokeObjectURL(url);
            } catch {
              // Cleanup cannot invalidate an already recognized phrase.
            }
          }
        }
        this.signal.throwIfAborted();
        this.checkpoint = {
          text: join(this.checkpoint.text, words),
          through: this.checkpoint.through + samples,
        };
        // A journal or preview failure must not be reported as a failed recognition.
        try {
          this.save(this.checkpoint);
        } catch {
          // The next phrase can still build on the in-memory checkpoint.
        }
      })
      .catch((cause: unknown) => {
        this.error = { cause };
        if (!this.signal.aborted) {
          try {
            this.interrupted?.();
          } catch {
            // A notification is optional. Keep the original service error for Retry.
          }
        }
      });
  }

  async finish() {
    this.seal();
    await this.tail;
    this.signal.throwIfAborted();
    // Only a real rejection from the recognizer should reach T3's Retry path.
    // If constructing a clip failed, T3 still owns the original intact file.
    if (this.error && this.providerRejected) throw this.error.cause;
    return this.error ? null : this.checkpoint.text;
  }
}

export class LiveTranscript {
  private live: Phrases | undefined;
  private readonly progress: () => Checkpoint;
  private readonly save: (checkpoint: Checkpoint) => void;
  private readonly recognize: Recognize;

  constructor(
    recognize: Recognize,
    progress: () => Checkpoint,
    save: (checkpoint: Checkpoint) => void,
    signal: AbortSignal,
    replay: boolean,
    interrupted: () => void,
  ) {
    this.recognize = recognize;
    this.progress = progress;
    this.save = save;
    if (!replay) this.live = new Phrases(progress(), recognize, signal, save, interrupted);
  }

  feed(frame: Frame) {
    this.live?.feed(frame);
  }

  readonly finish = async (uri: string, { signal }: VoiceTranscriptionOptions) => {
    const live = this.live;
    this.live = undefined;
    if (live) return (await live.finish()) ?? this.recognize(uri, { signal });
    // Retries and reloads keep accepted text. Decode only the unfinished suffix.
    const checkpoint = this.progress();
    const response = await fetch(uri, { signal });
    const samples = new Float32Array(await response.arrayBuffer());
    signal.throwIfAborted();
    const resume = new Phrases(checkpoint, this.recognize, signal, this.save);
    for (let i = checkpoint.through; i < samples.length; i += FRAME) {
      resume.feed(samples.subarray(i, i + FRAME));
    }
    return (await resume.finish()) ?? this.recognize(uri, { signal });
  };
}
