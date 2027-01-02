import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { forgetTake, readTake, saveTake, type SavedTake } from "./emberDictationStore";
import type { VoiceInputSession, VoiceInputTarget } from "./voiceInputSession";

const SAVE_FAILED = "Couldn’t save dictation on this device. Keep this window open.";
const BUSY = "This recording is open in another window.";
const UNAVAILABLE = "Couldn’t recover this recording. Check your voice settings and try again.";
const PAGE_SAMPLES = 8_000;

let flushDraft = () => true;

/** Keep the audio until the composer's normally debounced write has run. */
export function bindDictationFlush(flush: () => boolean) {
  flushDraft = flush;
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

class Recording {
  info: SavedTake;
  readonly lease: ReturnType<typeof hold>;
  readonly replay: boolean;
  private pieces: Float32Array<ArrayBuffer>[] = [];
  private count = 0;
  private writes: Promise<void> = Promise.resolve();
  private readonly warn: () => void;
  retained = false;
  committed = false;

  constructor(info: SavedTake, replay: boolean, warn: () => void) {
    this.info = info;
    this.replay = replay;
    this.warn = warn;
    this.lease = hold(info.id);
    window.addEventListener("pagehide", this.flush);
  }

  capture(samples: Float32Array<ArrayBuffer>) {
    if (this.replay) return;
    this.pieces.push(samples);
    this.count += samples.length;
    if (this.count >= PAGE_SAMPLES || !this.info.samples) this.flush();
  }

  readonly flush = () => {
    if (!this.count) return;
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
  };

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
  private snapshot = { revision: 0, warning: "" };

  constructor(grant: string | null, hasConsent: () => boolean) {
    this.grant = grant;
    this.hasConsent = hasConsent;
  }

  readonly subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };

  readonly read = () => this.snapshot;

  private changed(warning = this.snapshot.warning) {
    this.snapshot = { revision: this.snapshot.revision + 1, warning };
    for (const notify of this.listeners) notify();
  }

  private readonly failed = () => {
    if (!this.snapshot.warning) this.changed(SAVE_FAILED);
  };

  transition(state: VoiceInputState, target: VoiceInputTarget | null) {
    if (state.phase === "preparing") {
      if (this.current?.retained && this.current.info.owner === target?.ownerKey) {
        this.current.retained = false;
        return;
      }
      this.detach();
      if (!target?.recoverable || target.attachRecording || !this.grant) return;
      const take = this.next;
      this.current = new Recording(
        take ?? {
          id: crypto.randomUUID(),
          grant: this.grant,
          owner: target.ownerKey,
          updated: Date.now(),
          samples: 0,
        },
        Boolean(take),
        this.failed,
      );
      this.changed("");
      return;
    }
    const current = this.current;
    if (!current) return;
    if (state.phase === "transcribing") current.flush();
    if (state.phase === "error") {
      current.flush();
      if (state.hasRetainedRetry) current.retained = true;
      else this.detach();
    }
    if (state.phase === "idle") {
      // Dismissing an error is not permission to discard its only recording.
      const remove = current.committed ? flushDraft() : !current.retained;
      this.detach(remove);
    }
  }

  capture(samples: Float32Array<ArrayBuffer>) {
    this.current?.capture(samples);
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

  committed() {
    if (this.current) this.current.committed = true;
  }

  detach(remove = false) {
    const current = this.current;
    this.current = undefined;
    if (current) void current.end(remove).then(() => this.changed(), this.failed);
  }

  async recover(take: SavedTake, session: VoiceInputSession, target: VoiceInputTarget) {
    if (
      this.next ||
      this.current ||
      !target.recoverable ||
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

export function dictationControls(
  session: VoiceInputSession | null,
  target: () => VoiceInputTarget,
  input: { ownerKey: string; disabled?: boolean | undefined; presented?: boolean | undefined },
  raw: boolean,
) {
  if (!session || !session.key.grantId || input.presented === false || raw) return null;
  return { session, target, owner: input.ownerKey, disabled: Boolean(input.disabled) };
}
