import * as Hash from "effect/Hash";
import type {
  PreparedVoiceTranscription,
  VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import type { SpeechStreamText } from "@t3tools/contracts/speech";
import { advancePreview, LiveTranscript, type Checkpoint } from "./emberLiveTranscript";
import { randomUUID } from "../lib/utils";
import {
  flushDictationDraft,
  forgetTake,
  readTake,
  saveTake,
  type SavedTake,
} from "./emberDictationStore";
import type { VoiceInputSession, VoiceInputTarget } from "./voiceInputSession";

const SAVE_FAILED = "Couldn’t save dictation on this device. Keep this window open.";
const BUSY = "This recording is open in another window.";
const PAUSED = "Transcription paused. Still recording. Stop and retry to finish.";
const UNAVAILABLE = "Couldn’t recover this recording. Check your voice settings and try again.";
const PAGE_SAMPLES = 8_000;

// A fingerprint is enough to reject a second insertion. Never journal the user's typed draft.
function stamp(text: string | undefined) {
  return text === undefined ? null : text.length + "-" + Hash.string(text);
}

export function mayRestore(take: SavedTake, target: () => VoiceInputTarget) {
  if (take.beforeInsert === null) return false;
  const complete = take.checkpoint?.through === take.samples ? take.checkpoint.text : "";
  if (take.beforeInsert === undefined && !complete) return true;
  try {
    const text = target().readDraft()?.text;
    // Older builds could retain a take after already inserting its entire result.
    if (take.beforeInsert === undefined) return text !== undefined && !text.includes(complete);
    return stamp(text) === take.beforeInsert;
  } catch {
    return false;
  }
}

// A second window must never recover or discard an in-progress take.
function hold(id: string) {
  const claimed = Promise.withResolvers<boolean>();
  const released = Promise.withResolvers<void>();
  if (navigator.locks) {
    void navigator.locks
      .request(`dictation:${id}`, { ifAvailable: true }, (lock) => {
        claimed.resolve(Boolean(lock));
        if (lock) return released.promise;
      })
      .catch(() => claimed.resolve(false));
  } else {
    claimed.resolve(true);
  }
  return { ready: claimed.promise, release: released.resolve };
}

const EMPTY: SpeechStreamText = { committed: "", tentative: "" };

class Recording {
  info: SavedTake;
  readonly lease: ReturnType<typeof hold>;
  readonly replay: boolean;
  private pieces: Float32Array<ArrayBuffer>[] = [];
  private count = 0;
  private writes: Promise<void> = Promise.resolve();
  private readonly warn: () => void;
  retained = false;
  phrases: LiveTranscript | undefined;
  before: string | undefined;
  keep = false;

  constructor(info: SavedTake, replay: boolean, warn: () => void) {
    this.info = info;
    this.replay = replay;
    this.warn = warn;
    this.lease = hold(info.id);
    window.addEventListener("pagehide", this.flush);
  }

  capture(samples: Float32Array<ArrayBuffer>) {
    if (this.replay) return;
    this.phrases?.feed(samples);
    this.pieces.push(samples);
    this.count += samples.length;
    if (this.count >= PAGE_SAMPLES || !this.info.samples) this.flush();
  }

  readonly flush = () => {
    if (!this.count) return this.writes;
    const page = new Float32Array(this.count);
    let offset = 0;
    for (const piece of this.pieces) {
      page.set(piece, offset);
      offset += piece.length;
    }
    this.pieces = [];
    this.count = 0;
    this.info = { ...this.info, updated: Date.now(), samples: this.info.samples + page.length };
    this.writes = saveTake(this.info, page).catch(this.warn);
    return this.writes;
  };

  saveText(text: string, checkpoint?: Checkpoint) {
    this.flush();
    this.info = {
      ...this.info,
      updated: Date.now(),
      ...(checkpoint ? { checkpoint } : { nativeText: text }),
    };
    this.writes = saveTake(this.info).catch(this.warn);
  }

  preserve() {
    this.keep = true;
    this.info = { ...this.info, beforeInsert: stamp(this.before) };
    this.writes = saveTake(this.info).catch(this.warn);
  }

  async restore(signal: AbortSignal) {
    if (!(await this.lease.ready)) throw new Error(BUSY);
    const { saved, pages } = await readTake(this.info);
    signal.throwIfAborted();
    this.info = saved;
    return pages;
  }

  async end(remove: boolean) {
    window.removeEventListener("pagehide", this.flush);
    try {
      if (!remove) this.flush();
      await this.writes;
      if (remove && this.info.samples && (await this.lease.ready)) await forgetTake(this.info.id);
    } finally {
      this.lease.release();
    }
  }
}

export class EmberDictation {
  private current: Recording | undefined;
  private next: SavedTake | undefined;
  private readonly grant: string | null;
  private readonly hasConsent: () => boolean;
  private readonly listeners = new Set<() => void>();
  private snapshot = { revision: 0, warning: "", preview: EMPTY };
  private enabled = false;

  constructor(grant: string | null, hasConsent: () => boolean) {
    this.grant = grant;
    this.hasConsent = hasConsent;
  }

  readonly subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };

  readonly read = () => this.snapshot;

  private changed(warning = this.snapshot.warning, preview = this.snapshot.preview) {
    this.snapshot = { revision: this.snapshot.revision + 1, warning, preview };
    for (const notify of this.listeners) {
      try {
        notify();
      } catch {
        // An unmounted preview must not interrupt T3's voice controller.
      }
    }
  }

  private readonly failed = () => {
    if (this.snapshot.warning !== SAVE_FAILED) this.changed(SAVE_FAILED);
  };

  transition(state: VoiceInputState, target: VoiceInputTarget | null) {
    try {
      this.observe(state, target);
    } catch {
      this.failed();
    }
  }

  private observe(state: VoiceInputState, target: VoiceInputTarget | null) {
    if (state.phase === "preparing") {
      if (this.current?.retained && this.current.info.owner === target?.ownerKey) {
        this.current.retained = false;
        return;
      }
      this.detach();
      if (!target?.storedDictation || target.attachRecording || !this.grant) return;
      const take = this.next;
      this.current = new Recording(
        take ?? {
          id: randomUUID(),
          grant: this.grant,
          owner: target.ownerKey,
          updated: Date.now(),
          samples: 0,
        },
        Boolean(take),
        this.failed,
      );
      this.enabled = target.readContext().clientSettings.speechStreaming;
      this.changed("", {
        committed: take?.checkpoint?.text ?? take?.nativeText ?? "",
        tentative: "",
      });
      return;
    }
    const current = this.current;
    if (!current) return;
    if (state.phase === "transcribing") {
      current.flush();
      if (this.snapshot.warning === PAUSED) this.changed("");
    }
    if (state.phase === "error") {
      current.flush();
      if (state.hasRetainedRetry) current.retained = true;
      else this.detach();
    }
    if (state.phase === "idle") {
      // Dismissing an error is not permission to discard its only recording.
      this.detach(!current.keep && !current.retained);
    }
  }

  get usesPhrases() {
    return Boolean(this.current && (this.enabled || this.current.info.checkpoint));
  }

  partial(update: SpeechStreamText) {
    const current = this.current;
    if (!current || current.retained || current.replay) return;
    const previous = this.snapshot.preview;
    const preview = advancePreview(previous, update);
    if (previous.committed !== preview.committed) {
      try {
        current.saveText(preview.committed);
      } catch {
        this.failed();
      }
    }
    if (previous !== preview) this.changed(undefined, preview);
  }

  prepare<T extends PreparedVoiceTranscription>(
    prepared: T,
    frames: Float32Array<ArrayBuffer>[],
    signal: AbortSignal,
    live: boolean,
  ) {
    const current = this.current;
    if (!current || !this.usesPhrases || prepared.streaming || signal.aborted) return prepared;
    try {
      const phrases = new LiveTranscript(
        prepared.transcribe,
        () => current.info.checkpoint ?? { text: "", through: 0 },
        (checkpoint) => {
          if (this.current !== current) return;
          current.saveText(checkpoint.text, checkpoint);
          this.changed(undefined, { committed: checkpoint.text, tentative: "" });
        },
        signal,
        !live,
        () => {
          if (this.current === current && !this.snapshot.warning) this.changed(PAUSED);
        },
      );
      current.phrases = phrases;
      if (live) for (const frame of frames) phrases.feed(frame);
      return { ...prepared, transcribe: phrases.finish };
    } catch {
      current.phrases = undefined;
      return prepared;
    }
  }

  capture(samples: Float32Array<ArrayBuffer>) {
    try {
      this.current?.capture(samples);
    } catch {
      this.failed();
    }
  }

  get replaying() {
    return this.current?.replay === true;
  }

  async replay(signal: AbortSignal) {
    const current = this.current;
    if (!current?.replay || !this.hasConsent()) throw new Error(UNAVAILABLE);
    const pages = await current.restore(signal);
    if (current !== this.current || !this.hasConsent()) throw new Error(UNAVAILABLE);
    return pages;
  }

  flush() {
    try {
      return this.current?.flush();
    } catch {
      this.failed();
    }
  }

  rememberDraft(text: string | undefined) {
    if (this.current) this.current.before = text;
  }

  // T3 has already called the editor. Its storage can lag behind or normalize rich text.
  // A false result only withholds a queued Send. It must never turn Stop into Retry.
  committed(target: VoiceInputTarget | null, text: string) {
    const current = this.current;
    if (!current) return true;
    try {
      if (current.info.owner === target?.ownerKey && target.storedDictation?.() === text) {
        if (flushDictationDraft()) return true;
      }
    } catch {
      // Keep the audio if checking the draft or flushing it was inconclusive.
    }
    try {
      current.preserve();
    } catch {
      current.keep = true;
    }
    return false;
  }

  detach(remove = false) {
    const current = this.current;
    this.current = undefined;
    if (current) this.changed("", EMPTY);
    if (current) void current.end(remove).then(() => this.changed(), this.failed);
  }

  async recover(take: SavedTake, session: VoiceInputSession, target: VoiceInputTarget) {
    if (this.next || this.current || !mayRestore(take, () => target)) return;
    if (
      !target.storedDictation ||
      target.attachRecording ||
      target.ownerKey !== take.owner ||
      this.grant !== take.grant ||
      !this.hasConsent()
    ) {
      this.changed(UNAVAILABLE);
      return;
    }
    this.next = take;
    try {
      await session.start(target);
      if (this.replaying && session.state.phase === "recording") await session.stop();
    } finally {
      this.next = undefined;
    }
  }

  async discard(take: SavedTake) {
    const lease = hold(take.id);
    try {
      if (!(await lease.ready)) {
        this.changed(BUSY);
        return;
      }
      await forgetTake(take.id);
      this.changed("");
    } catch {
      this.changed(SAVE_FAILED);
    } finally {
      lease.release();
    }
  }
}

export function dictationPreview(draft?: { readonly attachStoredAudio?: unknown }) {
  return draft?.attachStoredAudio ? { partialText: true } : {};
}

export function dictationControls(
  session: VoiceInputSession | null,
  target: () => VoiceInputTarget,
  input: { ownerKey: string; disabled?: boolean | undefined; presented?: boolean | undefined },
  raw: boolean,
) {
  if (!session || !session.key.grantId || input.presented === false || raw) return {};
  return {
    dictation: { session, target, owner: input.ownerKey, disabled: Boolean(input.disabled) },
  };
}
