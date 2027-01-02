import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { VOICE_AUDIO_GRANT_STORAGE_KEY } from "@t3tools/client-runtime/voice-input";
import { render, stubGlobal } from "../../test/render";
import { randomUUID } from "../lib/utils";
import { DictationDraft } from "./emberDictationDraft";
import { dictationControls } from "./emberDictation";
import { readTake, savedTakes } from "./emberDictationStore";
import { VoiceInputSession, type VoiceInputTarget } from "./voiceInputSession";

function editor(owner: string) {
  let text = "";
  const commits: string[] = [];
  const target: VoiceInputTarget = {
    ownerKey: owner,
    recoverable: true,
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
      clientSettings: DEFAULT_CLIENT_SETTINGS,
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
    feed: (value: number) => receive({ data: new Float32Array(1_600).fill(value) }),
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
  expect(pages.at(-1)!.at(-1)).toBeCloseTo(46 / 50);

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
