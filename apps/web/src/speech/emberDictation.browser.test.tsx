import { createRef } from "react";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../components/ComposerPromptEditorTiptap";
import { expect, it, vi } from "vite-plus/test";
import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { decodeSpeechPcmRequest } from "@t3tools/shared/speech";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { VOICE_AUDIO_GRANT_STORAGE_KEY } from "@t3tools/client-runtime/voice-input";
import { render, stubGlobal } from "../../test/render";
import { randomUUID } from "../lib/utils";
import { readComposerDraftPrompt, useComposerDraftStore } from "../composerDraftStore";
import { readAloudController } from "./readAloud";
import { DictationDraft } from "./emberDictationDraft";
import { dictationControls } from "./emberDictation";
import { readTake, savedTakes } from "./emberDictationStore";
import { VoiceInputSession, type VoiceInputTarget } from "./voiceInputSession";

function editor(owner: string, streaming = true) {
  let text = "";
  const commits: string[] = [];
  const target: VoiceInputTarget = {
    ownerKey: owner,
    storedDictation: () => text,
    persistent: true,
    label: null,
    open: null,
    readDraft: () => ({ text, selection: { start: text.length, end: text.length } }),
    commitDraft: (next) => {
      text = next;
      commits.push(text);
    },
    readContext: () => ({
      environmentId: EnvironmentId.make("local-test"),
      projectName: null,
      projectWords: [],
      clientSettings: { ...DEFAULT_CLIENT_SETTINGS, speechStreaming: streaming },
      cleanup: false,
      cleanupPrepared: null,
      partialText: true,
    }),
  };
  return {
    target,
    commits,
    type: (words: string) => {
      text += words;
    },
  };
}

function tone(amplitude: number) {
  const pcm = new Float32Array(1_600);
  for (let i = 0; i < pcm.length; i++) pcm[i] = amplitude * Math.cos((2 * Math.PI * i) / 64);
  return pcm;
}

// Send deterministic 100 ms frames to T3's real worklet receiver. No device or network access.
function audioSource(recognize: (pcm: Float32Array) => Promise<string>) {
  const resources = new DisposableStack();
  const track = new EventTarget();
  const stream = { getTracks: () => [Object.assign(track, { stop() {} })] };
  const microphone = resources.use(
    vi
      .spyOn(navigator.mediaDevices, "getUserMedia")
      .mockResolvedValue(stream as unknown as MediaStream),
  );
  let receive: (event: { data: Float32Array | "stopped" }) => void;
  resources.use(
    stubGlobal(
      "AudioContext",
      class extends EventTarget {
        audioWorklet = { addModule: async () => {} };
        createMediaStreamSource() {
          return { connect() {} };
        }
        resume = async () => {};
        close = async () => {};
      },
    ),
  );
  resources.use(
    stubGlobal(
      "AudioWorkletNode",
      class {
        port = {
          set onmessage(fn: typeof receive) {
            receive = fn;
          },
          postMessage(message: string) {
            if (message === "stop") receive({ data: "stopped" });
          },
          close() {},
        };
        connect() {}
        disconnect() {}
      },
    ),
  );
  resources.use(
    stubGlobal("desktopBridge", {
      getClientPlatform: () => "darwin",
      getLocalEnvironmentBootstraps: () => [],
      getLocalEnvironmentEnabled: () => false,
      appleSpeech: {
        prepare: async () => ({ ok: true, value: "en" }),
        transcribe: async ({ pcm }: { pcm: Uint8Array<ArrayBuffer> }) => ({
          ok: true,
          value: await recognize(new Float32Array(pcm.buffer)),
        }),
      },
    }),
  );
  const grantId = randomUUID();
  const previous = localStorage.getItem(VOICE_AUDIO_GRANT_STORAGE_KEY);
  localStorage.setItem(
    VOICE_AUDIO_GRANT_STORAGE_KEY,
    JSON.stringify({ id: grantId, destination: { kind: "device" } }),
  );
  resources.defer(() => {
    if (previous) localStorage.setItem(VOICE_AUDIO_GRANT_STORAGE_KEY, previous);
    else localStorage.removeItem(VOICE_AUDIO_GRANT_STORAGE_KEY);
  });
  return {
    microphone,
    grantId,
    open() {
      const session = new VoiceInputSession({
        environmentId: null,
        grantId,
        cloudModel: undefined,
        cloudProvider: undefined,
      });
      resources.defer(() => session.dispose());
      return session;
    },
    feed: (value: number) => receive({ data: tone(value) }),
    tail: (length: number) => receive({ data: tone(0.2).slice(0, length) }),
    interrupt: () => track.dispatchEvent(new Event("ended")),
    [Symbol.dispose]: () => resources.dispose(),
  };
}

it("offers the original draft its audio after a reload, retains edits on retry and removes it once", async () => {
  const calls: number[] = [];
  using audio = audioSource(async (pcm) => {
    calls.push(pcm.length);
    if (calls.length === 1) throw new Error("offline");
    return "spoken words";
  });
  const first = audio.open();
  const draft = editor(randomUUID());
  await first.start(draft.target);
  expect(first.state.phase).toBe("recording");
  for (let i = 0; i < 47; i++) audio.feed(i / 50);
  const ownerKey = draft.target.ownerKey;
  const [checkpoint] = await savedTakes(ownerKey);
  expect(checkpoint!.samples).toBeGreaterThanOrEqual(42 * 1_600);
  expect(await savedTakes("another draft")).toEqual([]);
  first.dispose();
  const [saved] = await savedTakes(ownerKey);
  const { pages } = await readTake(saved!);
  expect(pages.at(-1)!.at(-1_600)).toBeCloseTo(46 / 50);

  const second = audio.open();
  const { dictation } = dictationControls(second, () => draft.target, { ownerKey }, false);
  await using screen = await render(<DictationDraft controls={dictation} />);
  const restore = screen.getByRole("button", { name: "Recover" });
  await expect.element(restore).toBeVisible();
  expect(calls).toEqual([]);
  draft.type("typed");
  await restore.click();
  await vi.waitFor(() => expect(second.state.hasRetainedRetry).toBe(true));
  expect(draft.commits).toEqual([]);
  draft.type(" again");
  await second.start(draft.target);
  expect(calls).toEqual([47 * 1_600, 47 * 1_600]);
  expect(draft.commits).toEqual(["typed again spoken words"]);
  expect(audio.microphone).toHaveBeenCalledTimes(1);
  await vi.waitFor(async () => expect(await savedTakes(ownerKey)).toEqual([]));
});

it("saves the last short piece on microphone interruption but forgets an explicit cancel", async () => {
  using audio = audioSource(async () => "heard");
  const session = audio.open();
  const { target } = editor(randomUUID());
  await session.start(target);
  audio.feed(0.1);
  audio.feed(0.25);
  audio.interrupt();
  expect(session.state.phase).toBe("error");
  const [saved] = await savedTakes(target.ownerKey);
  expect(saved!.samples).toBe(3_200);
  await session.dictation.discard(saved!);
  expect(await savedTakes(target.ownerKey)).toEqual([]);
  await session.start(target);
  audio.feed(0.5);
  session.cancel();
  await vi.waitFor(async () => expect(await savedTakes(target.ownerKey)).toEqual([]));
});

// Each of 120 six-second phrases carries its sequence number, followed by a 400 ms pause.
function phrase(audio: ReturnType<typeof audioSource>, n: number) {
  for (let i = 0; i < 56; i++) audio.feed((100 + n) / 256);
  for (let i = 0; i < 4; i++) audio.feed(0);
}

it("dictates twelve minutes and retries from the first failed phrase without losing or repeating one", async () => {
  const asked: number[] = [];
  const lengths: number[] = [];
  const first = Promise.withResolvers<void>();
  let interrupted = false;
  using audio = audioSource(async (pcm) => {
    const n = pcm[0]! * 256 - 100;
    asked.push(n);
    lengths.push(pcm.length);
    if (n === 1) first.resolve();
    if (n === 61 && !interrupted) {
      interrupted = true;
      throw new Error("offline");
    }
    return "word" + n;
  });
  const session = audio.open();
  const draft = editor(randomUUID());
  const { ownerKey } = draft.target;
  const { dictation } = dictationControls(session, () => draft.target, { ownerKey }, false);
  await using screen = await render(
    <>
      <DictationDraft controls={dictation} />
      <textarea onInput={(event) => draft.type(event.currentTarget.value)} />
    </>,
  );
  const speak = vi.fn();
  using _speaker = stubGlobal("speechSynthesis", {
    getVoices: () => [],
    resume() {},
    cancel() {},
    speak,
  });
  const reading = readAloudController.start("reading", "Previous answer.", {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "system",
    voice: "",
  });
  try {
    await vi.waitFor(() => expect(speak).toHaveBeenCalledOnce());
    await session.start(draft.target);
    phrase(audio, 1);
    await first.promise;
    const preview = screen.getByRole("region", { name: "Dictation preview" });
    await expect.element(preview).toHaveTextContent("word1");
    await screen.getByRole("textbox").fill("typed");
    expect(draft.commits).toEqual([]);
    for (let n = 2; n <= 120; n++) phrase(audio, n);
    await session.stop();
    expect(session.state.hasRetainedRetry).toBe(true);
    expect(draft.commits).toEqual([]);
    const [take] = await savedTakes(ownerKey);
    expect(take!.samples).toBe(12 * 60 * 16_000);
    expect(take!.checkpoint?.through).toBe(6 * 60 * 16_000);
    expect(asked).toHaveLength(61);
    draft.type(" more");
    await session.start(draft.target);
    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    expect(asked).toEqual([...ids.slice(0, 61), ...ids.slice(60)]);
    expect(lengths.every((length) => length === 6 * 16_000)).toBe(true);
    expect(draft.commits).toEqual(["typed more " + ids.map((id) => "word" + id).join(" ")]);
    expect(readAloudController.getSnapshot().status).toBe("playing");
    expect(audio.microphone).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () => expect(await savedTakes(ownerKey)).toEqual([]));
  } finally {
    readAloudController.stop();
    await reading;
  }
});

it("keeps committed words when native hypotheses change and hides them on another draft", async () => {
  using audio = audioSource(async () => "kept last");
  const session = audio.open();
  const { target } = editor(randomUUID());
  const controls = (ownerKey: string) =>
    dictationControls(session, () => target, { ownerKey }, false).dictation;
  await using screen = await render(<DictationDraft controls={controls(target.ownerKey)} />);
  await session.start(target);
  audio.feed(0.2);
  session.dictation.partial({ committed: "kept ", tentative: "late" });
  const preview = screen.getByRole("region", { name: "Dictation preview" });
  await expect.element(preview).toHaveTextContent("kept late");
  session.dictation.partial({ committed: "kept ", tentative: "last" });
  session.dictation.partial({ committed: "stale", tentative: "result" });
  await expect.element(preview).toHaveTextContent("kept last");
  await screen.rerender(<DictationDraft controls={controls("other")} />);
  await expect.element(preview).not.toBeInTheDocument();
  expect((await savedTakes(target.ownerKey))[0]?.nativeText).toBe("kept ");
  session.cancel();
});

it("uses the chosen OpenAI host and retries only the missing phrase after reconnecting", async () => {
  const environmentId = EnvironmentId.make("dictation-cloud");
  const target = new BearerConnectionTarget({
    environmentId,
    connectionId: "test-cloud",
    label: "Test",
  });
  const base = "https://speech.example.test";
  const original = globalThis.fetch;
  const samples: number[] = [];
  using _http = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(base)) return original(input, init);
    if (request.url.endsWith("/api/voice/cloud/keys")) {
      return Response.json({ openai: true, xai: false });
    }
    if (!request.url.endsWith("/api/voice/cloud/openai/transcribe")) {
      return new Response(null, { status: 400 });
    }
    const { pcm } = decodeSpeechPcmRequest(new Uint8Array(await request.arrayBuffer()));
    samples.push(pcm.byteLength / 4);
    return Response.json({ text: "echo" });
  });
  using audio = audioSource(async () => "wrong destination");
  localStorage.setItem(
    VOICE_AUDIO_GRANT_STORAGE_KEY,
    JSON.stringify({
      id: audio.grantId,
      destination: { kind: "cloud", environmentId, provider: "openai" },
    }),
  );
  const session = new VoiceInputSession({
    grantId: audio.grantId,
    environmentId,
    cloudProvider: "openai",
    cloudModel: undefined,
  });
  const connection = {
    environmentId,
    target,
    label: "Test",
    httpBaseUrl: base,
    socketUrl: "wss://speech.example.test/ws",
    httpAuthorization: { _tag: "Bearer" as const, token: "test-connection" },
  };
  session.setConnection(connection);
  try {
    const draft = editor(randomUUID());
    await session.start(draft.target);
    phrase(audio, 1);
    await vi.waitFor(() => expect(session.dictation.read().preview.committed).toBe("echo"));
    session.setConnection(null);
    phrase(audio, 2);
    await vi.waitFor(() => expect(session.dictation.read().warning).toContain("Still recording"));
    await session.stop();
    expect(session.state.hasRetainedRetry).toBe(true);
    expect(draft.commits).toEqual([]);
    expect(samples).toEqual([96_000]);
    session.setConnection({ ...connection });
    await session.start(draft.target);
    expect(samples).toEqual([96_000, 96_000]);
    expect(draft.commits).toEqual(["echo echo"]);
  } finally {
    session.dispose();
  }
});

it("resumes from the saved audio offset after closing mid-phrase, with no re-upload of accepted words", async () => {
  const calls: number[] = [];
  using audio = audioSource(async (pcm) => {
    const n = pcm[0]! * 256 - 100;
    calls.push(n);
    return "part" + n;
  });
  const owner = randomUUID();
  const session = audio.open();
  await session.start(editor(owner).target);
  phrase(audio, 1);
  phrase(audio, 2);
  await vi.waitFor(() => expect(session.dictation.read().preview.committed).toBe("part1 part2"));
  for (let i = 0; i < 18; ++i) audio.feed(103 / 256);
  session.dispose();
  const [take] = await savedTakes(owner);
  expect(take!.checkpoint).toEqual({ text: "part1 part2", through: 192_000 });
  const fresh = audio.open();
  const draft = editor(owner);
  const recover = () => fresh.dictation.recover(take!, fresh, draft.target);
  await Promise.all([recover(), recover()]);
  expect(calls).toEqual([1, 2, 3]);
  expect(draft.commits).toEqual(["part1 part2 part3"]);
  expect(audio.microphone).toHaveBeenCalledOnce();
  await vi.waitFor(async () => expect(await savedTakes(owner)).toEqual([]));
});

// A throwaway, same-origin test document owns the recording and its IndexedDB connection.
// Replacing the document destroys its JS state without running our session's dispose path.
it("recovers ten minutes in a fresh document with the next phrase interrupted", async () => {
  const frame = document.createElement("iframe");
  const owner = randomUUID();
  const speech = async (pcm: Float32Array) => "p" + (pcm[0]! * 256 - 100);
  using audio = audioSource(speech);
  const load = async () => {
    const loaded = Promise.withResolvers<void>();
    frame.addEventListener("load", () => loaded.resolve(), { once: true });
    frame.srcdoc = "<script>window.openSpeech = (name) => import(name)</script>";
    if (!frame.isConnected) document.body.append(frame);
    await loaded.promise;
    const scope = frame.contentWindow as Window & {
      openSpeech(name: string): Promise<typeof import("./emberDictation")>;
    };
    const module = new URL("emberDictation.ts", import.meta.url);
    return scope.openSpeech(module.href);
  };

  try {
    const original = await load();
    const recording = new original.EmberDictation(audio.grantId, () => true);
    const draft = editor(owner);
    recording.transition({ phase: "preparing", error: null, errorAction: null }, draft.target);
    const abort = new AbortController();
    recording.prepare(
      {
        locale: "en",
        transcribe: async (uri) => speech(new Float32Array(await (await fetch(uri)).arrayBuffer())),
      },
      [],
      abort.signal,
      true,
    );
    const expected = Array.from({ length: 101 }, (_, i) => "p" + (i + 1));
    const recognized = Promise.withResolvers<void>();
    const unsubscribe = recording.subscribe(() => {
      if (recording.read().preview.committed.endsWith("p100")) recognized.resolve();
    });
    for (let n = 1; n <= 100; n++) {
      for (let i = 0; i < 60; i++) {
        recording.capture(tone(i < 56 ? (100 + n) / 256 : 0));
      }
    }
    await recognized.promise;
    unsubscribe();
    for (let i = 0; i < 10; i++) recording.capture(tone(201 / 256));
    // The reader is in a different document. Wait for the 601st second's
    // transaction before measuring its length, then navigate mid-page.
    await recording.flush();
    const [saved] = await savedTakes(owner);
    expect(saved!.checkpoint?.through).toBe(600 * 16_000);
    expect(saved!.samples).toBe(601 * 16_000);
    recording.capture(tone(201 / 256));
    recording.capture(tone(201 / 256));
    const current = await load();
    expect(current.EmberDictation).not.toBe(original.EmberDictation);
    const [persisted] = await savedTakes(owner);
    expect(persisted!.samples).toBeGreaterThanOrEqual(saved!.samples);
    const reopened = audio.open();
    const composer = editor(owner);
    await reopened.dictation.recover(persisted!, reopened, composer.target);
    expect(composer.commits).toEqual([expected.join(" ")]);
    expect(audio.microphone).not.toHaveBeenCalled();
    await vi.waitFor(async () => expect(await savedTakes(owner)).toEqual([]));
  } finally {
    frame.remove();
  }
});

it("keeps the words and blocks a queued send if the editor refuses a replacement", async () => {
  const recognize = vi.fn(async () => "saved");
  using audio = audioSource(recognize);
  const draft = editor(randomUUID());
  const session = audio.open();
  const submit = vi.fn();
  await session.start({ ...draft.target, commitDraft() {} });
  phrase(audio, 1);
  expect(session.queueSubmission(draft.target.ownerKey, submit)).toBe(true);
  await vi.waitFor(() => expect(session.state.phase).toBe("idle"));
  expect(session.state.error).toBeNull();
  expect(submit).not.toHaveBeenCalled();
  const [take] = await savedTakes(draft.target.ownerKey);
  expect(take!.checkpoint?.text).toBe("saved");
  await session.dictation.recover(take!, session, draft.target);
  expect(draft.commits).toEqual(["saved"]);
  expect(recognize).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});

it("won’t replay a recording for a different draft or a revoked voice destination", async () => {
  const recognize = vi.fn(async () => "unreachable");
  using audio = audioSource(recognize);
  const draft = editor(randomUUID());
  const original = audio.open();
  await original.start(draft.target);
  audio.feed(0.2);
  original.dispose();
  const [take] = await savedTakes(draft.target.ownerKey);
  const fresh = audio.open();
  await fresh.dictation.recover(take!, fresh, editor("other").target);
  localStorage.removeItem(VOICE_AUDIO_GRANT_STORAGE_KEY);
  await fresh.dictation.recover(take!, fresh, draft.target);
  expect(draft.commits).toEqual([]);
  expect(recognize).not.toHaveBeenCalled();
  expect(audio.microphone).toHaveBeenCalledOnce();
  await fresh.dictation.discard(take!);
  expect(await savedTakes(draft.target.ownerKey)).toEqual([]);
});

it("splits uninterrupted speech at a quiet join, sending every sample once", async () => {
  const parts: Float32Array[] = [];
  using audio = audioSource(async (pcm) => {
    parts.push(pcm);
    return "section" + parts.length;
  });
  const session = audio.open();
  const draft = editor(randomUUID());
  await session.start(draft.target);
  // Neither of the two quietest frames is silent enough to count as a pause.
  const samples = Array.from({ length: 240 }, (_, i) => (i === 175 || i === 176 ? 0.04 : 0.2));
  for (const amplitude of samples) audio.feed(amplitude);
  await session.stop();
  expect(parts.map((part) => part.length)).toEqual([176 * 1_600, 64 * 1_600]);
  const joined = new Float32Array(240 * 1_600);
  joined.set(parts[0]!);
  joined.set(parts[1]!, parts[0]!.length);
  expect(samples.every((amplitude, i) => joined[i * 1_600] === Math.fround(amplitude))).toBe(true);
  expect(draft.commits).toEqual(["section1 section2"]);
});

it("respects disabled streaming without disabling recovery", async () => {
  const sizes: number[] = [];
  using audio = audioSource(async (pcm) => {
    sizes.push(pcm.length);
    return "whole take";
  });
  const session = audio.open();
  const draft = editor(randomUUID(), false);
  await session.start(draft.target);
  phrase(audio, 1);
  phrase(audio, 2);
  expect(await savedTakes(draft.target.ownerKey)).toHaveLength(1);
  expect(sizes).toEqual([]);
  await session.stop();
  expect(sizes).toEqual([192_000]);
  expect(draft.commits).toEqual(["whole take"]);
});

function existingChat() {
  const ref = scopeThreadRef(EnvironmentId.make("aws"), ThreadId.make(randomUUID()));
  const store = useComposerDraftStore.getState();
  const draft = editor(scopedThreadKey(ref));
  const before = "Review @source.ts first.";
  draft.type(before);
  store.setPrompt(ref, before);
  return {
    ...draft,
    before,
    target: {
      ...draft.target,
      storedDictation: () => readComposerDraftPrompt(ref),
      commitDraft: (next: string) => {
        draft.target.commitDraft(next, { start: next.length, end: next.length });
        store.setPrompt(ref, next);
      },
    },
    [Symbol.dispose]: () => useComposerDraftStore.setState(store, true),
  };
}

it.each([1, 100])("stops on existing chat text after %i phrases", async (count) => {
  using chat = existingChat();
  using audio = audioSource(async () => "spoken");
  const session = audio.open();
  await session.start(chat.target);
  for (let n = 1; n <= count; n++) phrase(audio, n);
  if (count === 100) audio.tail(528);
  await session.stop();
  expect(session.state.phase).toBe("idle");
  const expected = count === 100 ? 101 : count;
  expect(chat.commits).toEqual([chat.before + " spoken".repeat(expected)]);
});

it("keeps a successful Stop when the stored chat prompt lags behind its editor", async () => {
  using chat = existingChat();
  using audio = audioSource(async () => "result");
  const session = audio.open();
  await session.start({ ...chat.target, storedDictation: () => chat.before });
  phrase(audio, 1);
  await session.stop();
  expect(chat.commits).toEqual([chat.before + " result"]);
  expect(session.state).toMatchObject({ phase: "idle", error: null });
  expect(session.state.hasRetainedRetry).not.toBe(true);
  const [saved] = await savedTakes(chat.target.ownerKey);
  expect(saved!.checkpoint?.text).toBe("result");
  const fresh = audio.open();
  await fresh.dictation.recover(saved!, fresh, chat.target);
  expect(chat.commits).toEqual([chat.before + " result"]);
  expect(audio.microphone).toHaveBeenCalledOnce();
  await fresh.dictation.discard(saved!);
});

it("keeps accepted words and the short last syllable when the service rejects tiny audio", async () => {
  using chat = existingChat();
  using audio = audioSource(async (pcm) => {
    if (pcm.length < 16_000) throw new Error("audio too short");
    return pcm[0] === Math.fround(0.2) ? "last" : "first";
  });
  const session = audio.open();
  await session.start(chat.target);
  phrase(audio, 1);
  await vi.waitFor(() => expect(session.dictation.read().preview.committed).toBe("first"));
  audio.tail(528);
  await session.stop();
  expect(session.state).toMatchObject({ phase: "idle", error: null });
  expect(chat.commits).toEqual([chat.before + " first last"]);
});

it("treats the inline Tab suggestion as a placeholder, never a part of dictation", async () => {
  const ref = createRef<ComposerPromptEditorHandle>();
  const suggestion = "Run the tests";
  using audio = audioSource(async () => "actual words");
  const session = audio.open();
  const thread = scopeThreadRef(EnvironmentId.make("aws"), ThreadId.make("chat"));
  const draft = editor(scopedThreadKey(thread));
  const view = (value: string, offer: boolean) => (
    <ComposerPromptEditorTiptap
      editorRef={ref}
      value={value}
      cursor={value.length}
      richTextEnabled
      contextRecords={new Map()}
      skills={[]}
      disabled={false}
      offerId={offer ? "pending" : null}
      placeholder={offer ? suggestion : ""}
      placeholderSuffix={offer ? <kbd>Tab</kbd> : null}
      onChange={() => {}}
      onPaste={() => {}}
    />
  );
  await using screen = await render(view("", true));
  await expect.element(screen.getByRole("textbox")).toHaveAttribute("aria-placeholder", suggestion);
  await expect.element(screen.getByText("Tab", { exact: true })).toBeVisible();
  const readDraft = () => ({
    text: ref.current!.readSnapshot().value,
    selection: ref.current!.readSelectionRange("dictation"),
  });
  expect(readDraft().text).toBe("");
  await session.start({ ...draft.target, readDraft });
  await screen.rerender(view("", false));
  phrase(audio, 1);
  await session.stop();
  expect(session.state.phase).toBe("idle");
  expect(draft.commits).toEqual(["actual words"]);
  await screen.rerender(view(draft.commits[0]!, false));
  await expect.element(screen.getByRole("textbox")).toHaveTextContent("actual words");
});

it("keeps a successful result when the recovery check itself throws", async () => {
  using chat = existingChat();
  using audio = audioSource(async () => "once");
  const session = audio.open();
  await session.start({
    ...chat.target,
    storedDictation: () => {
      throw new Error("draft is not readable");
    },
  });
  phrase(audio, 1);
  await session.stop();
  expect(session.state).toMatchObject({ phase: "idle", error: null });
  const [saved] = await savedTakes(chat.target.ownerKey);
  expect(saved!.samples).toBe(96_000);
  await session.dictation.recover(saved!, session, chat.target);
  expect(chat.commits).toEqual([chat.before + " once"]);
  await session.dictation.discard(saved!);
});

it("uses the intact recording when the browser cannot construct a preview clip", async () => {
  using chat = existingChat();
  const sizes: number[] = [];
  using audio = audioSource(async (pcm) => {
    sizes.push(pcm.length);
    return "intact";
  });
  const session = audio.open();
  await session.start(chat.target);
  using _clip = vi.spyOn(URL, "createObjectURL").mockImplementationOnce(() => {
    throw new Error("clip unavailable");
  });
  phrase(audio, 1);
  await vi.waitFor(() => expect(session.dictation.read().warning).toContain("Still recording"));
  phrase(audio, 2);
  await session.stop();
  expect(session.state.phase).toBe("idle");
  expect(sizes).toEqual([192_000]);
  expect(chat.commits).toEqual([chat.before + " intact"]);
});

it("keeps successful recognition and insertion independent of failed recovery storage", async () => {
  using chat = existingChat();
  using audio = audioSource(async () => "kept");
  const session = audio.open();
  await session.start(chat.target);
  using _storage = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
    throw new DOMException("Disk full", "QuotaExceededError");
  });
  phrase(audio, 1);
  await vi.waitFor(() => expect(session.dictation.read().warning).toContain("save dictation"));
  await session.stop();
  expect(session.state).toMatchObject({ phase: "idle", error: null });
  expect(chat.commits).toEqual([chat.before + " kept"]);
});
