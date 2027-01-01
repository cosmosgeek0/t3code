import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { chatGptPieces, chatGptPlayback } from "./chatGptPlayback";
import type { emberSpeak } from "./emberHelper";

// A tone made for this test: 15 ADTS frames of AAC LC at 24 kHz, mono, 0.64 s. ChatGPT answers
// each piece of a reply in this format.
const CLIP_SECONDS = 0.64;
const CLIP = Uint8Array.from(
  atob(
    "//lYYAFgAADQAAf/+VhgDMAAAQwVLYxwEgQofD2GVh4nQ8rcX114EcE1O2DTySKAi8FnUCGUQT+CP3SJ/hc+tpL1WAjpzEo7iI4GTn5NbkImVQ/nvmdbY5qqNX02dHCnBnZ2dnmkmdHZzdnZ2eaYM4D/+VhgDYAAAR4VGJYiOAkSRhMAhCAz5rI41rXT4tawsmUN3QdnpJn58dISQ2kRpynhn+U/ynHEhwMiBhwMOBgYGBudXgY2SlBkXEoS2T8dk+XjKXEc1SMvF/iH5kRBgaSqjTehU5gCAUbgAg7/+VhgCEAAAU4VAJYgWhhWAxEA3f//nzZeDFqUATlEoMnllllllx5VLLKihnVnEVOaoBzZ1pxkTFRKovAAEwECYlz/+VhgC+AAASIVBJYgUjBOAhEA2/n3zv//y4ksQJzZgfy/kDcplgcmOTJQkJCQkJCdchISEhJw4ElUokJaK0wmZ4ZzhxpLxhttk/Wf7bHsFiL12TwwJzwi5IBMEwmRp//5WGALIAABJBUQlBBSME4DEQDPX5z/92lrWilAoAYGHWJfzAMDAwNQBhwMDAwMDAzI4GBgYcOBgbUwcDMkgbO8bBvKvzK3UF4c6lxUUxK35heCYWARKnav//lYYApAAAEgFQiWEFkc2AIRANz3+X/6uBoBRgHO88mceSvPebzzzzzz3PSznee5H9Lqzn2NKaqbjnudBHjXHHK148UxgLiXgjiBECQCwAVEuP/5WGAI4AABNBUcwLJBpAYiAZnz4f/x/V2mYAZAAL/1SWOhfTR0dFCF9FHTh0mDIwo417EQMqjiyFIlhLvFKRABkBdAqQpw//lYYAsgAAEiFRzAtFicBCIBuff39P/+8aIkmCjAxyiQfgQZNyyyygyI2DgwMbRDkSIGeVFQRG85bMdLMmzdFtSlMVZueKqcDOH5q3wRL3gqmSqmFwXC4lz/+VhgDEAAASQVJMCUYKACIwGfn5d//x8LWstgDAZY5Yhrf/XIJCQkJShIkJCQkJCQk4EhISEnNchKVKlCSoTTShIQctZ0i8c042cCRkjFVOcto+ES84xsmUtZYAC4CII24P/5WGALwAABIBUQlhBSMEwCEIBEQDT7d7/+2k4LLZV7KADfRr3bafPhb169e8a9eJEgYGBh2tgYkDAwNzocSBqAMyDAyI3rY3a6BU90a6cjsLwLCVSfW4ADSAgWFOD/+VhgCSAAAR4VJMCyIpBKAhGAhEA2evznP//doGZEFAus6zXyP/1hY88z997z27n1lXQlMBTQAqAFl0so6QL3gsEiYVBMLCXA//lYYArAAAEgFSTApGCcBCIBt/b55f/yaTQWMBgZRMBn8mlNMemwmmmOHEumUpyaaaGaY5klp4Lmmtees5W2y1iMrXnCROBiD9BOAnFVcWAxgIljq4D/+VhgC+AAAR4VEJYgSyEKJwEIQIz3/Ln//1F2sswMpYBtbXrJJ5wLB2cyZzdHYmdnYmdiZ2fW7Ezs7KHWEmeTVwYGBjaKuDAjMuYwIbMVqe3UrRx0rqndUAAKwiU5B//5WGAHoAABHhUYljQpHC5mWZevZ1onVrcVGiGQh4CAlhZ5dn2HVG3mFEhu3buowMD5E88888889yLnd4A=",
  ),
  (character) => character.charCodeAt(0),
);

type Cut = { readonly bytes: number; readonly lost: boolean };
/**
 * One answer of the helper, naming the account that spoke: the clip whole, or only its first
 * `bytes`, then lost or simply over.
 */
function answer(cut?: Cut, account = "Codex") {
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      // What arrived before a connection is lost is still read, as it is from a real one.
      pull(controller) {
        if (sent && cut?.lost) return controller.error(new TypeError("network error"));
        if (sent) return controller.close();
        sent = true;
        controller.enqueue(CLIP.slice(0, cut?.bytes ?? CLIP.length));
      },
    }),
    {
      headers: {
        "content-type": "audio/aac",
        "x-ember-account": encodeURIComponent(account),
        "x-ember-account-id": account.toLowerCase(),
      },
    },
  );
}
const refusal = (reason: string) =>
  Object.assign(new Error(`ChatGPT said ${reason}.`), { ember: reason });
/**
 * A helper that answers its requests with `answers` in turn, then with the whole clip. A name
 * answers whole as that account.
 */
function helper(...answers: ReadonlyArray<Cut | Error | string>) {
  const left = [...answers];
  const asked: string[] = [];
  const accounts: Array<string | undefined> = [];
  const signals: AbortSignal[] = [];
  const speak: typeof emberSpeak = async (input, signal) => {
    asked.push(input.text);
    accounts.push(input.account);
    signals.push(signal);
    const next = left.shift();
    if (next instanceof Error) throw next;
    return typeof next === "string" ? answer(undefined, next) : answer(next);
  };
  return { speak, asked, accounts, signals };
}
const WHOLE = undefined as unknown as Cut;

const sentence = (index: number) =>
  `Sentence number ${index} of this reply is here to be read aloud in its turn.`;
// Long enough for three pieces: a short first one and two of the longer ones.
const REPLY = Array.from({ length: 20 }, (_, index) => sentence(index + 1)).join(" ");
const PIECES = chatGptPieces(REPLY);
const bufferedEnd = (audio: HTMLAudioElement) =>
  audio.buffered.length ? audio.buffered.end(audio.buffered.length - 1) : 0;
// A browser plays audio only once the page has been clicked.
async function clickedPage() {
  const button = document.body.appendChild(document.createElement("button"));
  await userEvent.click(button);
  button.remove();
}
function silentAudio() {
  const audio = new Audio();
  audio.muted = true;
  return audio;
}
const never = new AbortController().signal;

it("plays a reply's pieces in order as one recording, through a pause and a change of speed", async () => {
  await clickedPage();
  expect(PIECES).toHaveLength(3);
  const { speak, asked } = helper();
  const audio = silentAudio();
  const playback = await chatGptPlayback(
    audio,
    { text: REPLY, speed: 1 },
    never,
    { interrupted: vi.fn() },
    speak,
  );
  await playback.play();
  await vi.waitFor(() => expect(bufferedEnd(audio)).toBeCloseTo(3 * CLIP_SECONDS, 2));
  expect(asked).toEqual(PIECES);
  playback.pause();
  expect(audio.paused).toBe(true);
  playback.setSpeed?.(4);
  expect(audio.playbackRate).toBe(4);
  await playback.play();
  await playback.finished;
  // The recording is exactly as long as its pieces together: nothing between them, nothing lost.
  expect(audio.currentTime).toBeCloseTo(3 * CLIP_SECONDS, 2);
  expect(asked).toHaveLength(3);
  playback.stop();
  expect(audio.getAttribute("src")).toBeNull();
});

it("starts at a chosen word, and a second reading takes the player over", async () => {
  await clickedPage();
  const first = helper();
  const audio = silentAudio();
  // A word in the middle of the second sentence: speech starts at it, not at the sentence.
  const from = REPLY.indexOf("reply", REPLY.indexOf(sentence(2)));
  const stopped = new AbortController();
  const one = await chatGptPlayback(
    audio,
    { text: REPLY, from, speed: 4 },
    stopped.signal,
    { interrupted: vi.fn() },
    first.speak,
  );
  expect(first.asked[0]).toMatch(
    /^reply is here to be read aloud in its turn\. Sentence number 3 /,
  );
  await vi.waitFor(() => expect(first.asked).toEqual(chatGptPieces(REPLY.slice(from))));
  await one.play();

  const second = helper();
  const two = await chatGptPlayback(
    audio,
    { text: REPLY, speed: 4 },
    never,
    { interrupted: vi.fn() },
    second.speak,
  );
  // The first reading is ended after the second has begun, and leaves the second its sound.
  stopped.abort();
  one.stop();
  expect(first.signals.every((signal) => signal.aborted)).toBe(true);
  await two.play();
  await two.finished;
  expect(second.asked).toEqual(PIECES);
  expect(audio.currentTime).toBeCloseTo(3 * CLIP_SECONDS, 2);
  two.stop();
});

it("asks for the chosen account and says which one spoke, whenever that changes", async () => {
  await clickedPage();
  // ChatGPT refuses the chosen account from the second piece on, and Ember takes another.
  const { speak, accounts } = helper("Work", "Personal", "Personal");
  const spokeWith = vi.fn();
  const audio = silentAudio();
  const playback = await chatGptPlayback(
    audio,
    { text: REPLY, speed: 4, account: "work" },
    never,
    { interrupted: vi.fn(), spokeWith },
    speak,
  );
  await playback.play();
  await playback.finished;
  expect(accounts).toEqual(["work", "work", "work"]);
  expect(spokeWith.mock.calls).toEqual([
    [{ id: "work", name: "Work" }],
    [{ id: "personal", name: "Personal" }],
  ]);
  // The reading went on through the change: all three pieces, as one recording.
  expect(audio.currentTime).toBeCloseTo(3 * CLIP_SECONDS, 2);
  playback.stop();

  // With no account chosen, none is asked for.
  const auto = helper();
  const unchosen = await chatGptPlayback(
    audio,
    { text: REPLY, speed: 4, account: "" },
    never,
    { interrupted: vi.fn() },
    auto.speak,
  );
  unchosen.stop();
  expect(auto.accounts[0]).toBeUndefined();
});

it("takes a piece that arrived cut out again and asks for it once more", async () => {
  await clickedPage();
  // Lost on the way, and over too early inside a frame though its answer ended well.
  for (const lost of [true, false]) {
    const { speak, asked } = helper(WHOLE, { bytes: 700, lost });
    const audio = silentAudio();
    const playback = await chatGptPlayback(
      audio,
      { text: REPLY, speed: 4 },
      never,
      { interrupted: vi.fn() },
      speak,
    );
    await vi.waitFor(() => expect(asked).toHaveLength(4));
    expect(asked).toEqual([PIECES[0], PIECES[1], PIECES[1], PIECES[2]]);
    await playback.play();
    await playback.finished;
    expect(audio.currentTime).toBeCloseTo(3 * CLIP_SECONDS, 2);
    playback.stop();
  }
});

it("pauses where speech stopped when a piece fails twice, and goes on from there", async () => {
  await clickedPage();
  const { speak, asked } = helper(
    WHOLE,
    { bytes: 700, lost: true },
    { bytes: 700, lost: true },
    // Asking again at once cannot help when every account was just refused.
    refusal("signed-out"),
  );
  const audio = silentAudio();
  const interrupted = vi.fn<(reason: string) => void>(() => audio.pause());
  const playback = await chatGptPlayback(
    audio,
    { text: REPLY, speed: 4 },
    never,
    { interrupted },
    speak,
  );
  await playback.play();
  await vi.waitFor(() =>
    expect(interrupted).toHaveBeenCalledExactlyOnceWith("ChatGPT's speech was cut off."),
  );
  // The first piece played out and the cut one is not in the recording: the reading has not
  // ended, and nothing after the failed piece was asked for.
  expect(bufferedEnd(audio)).toBeCloseTo(CLIP_SECONDS, 2);
  expect(audio.currentTime).toBeGreaterThan(CLIP_SECONDS - 0.3);
  expect(audio.ended).toBe(false);
  expect(asked).toEqual([PIECES[0], PIECES[1], PIECES[1]]);
  await playback.play();
  expect(interrupted).toHaveBeenLastCalledWith("ChatGPT said signed-out.");
  expect(asked).toEqual([PIECES[0], PIECES[1], PIECES[1], PIECES[1]]);
  await playback.play();
  await playback.finished;
  expect(asked).toEqual([PIECES[0], PIECES[1], PIECES[1], PIECES[1], PIECES[1], PIECES[2]]);
  expect(audio.currentTime).toBeCloseTo(3 * CLIP_SECONDS, 2);
  playback.stop();
});

it("frees its stream when a reading cannot start or is cancelled before it does", async () => {
  using made = vi.spyOn(URL, "createObjectURL");
  using freed = vi.spyOn(URL, "revokeObjectURL");
  const failing = helper(refusal("unavailable"), refusal("unavailable"));
  const audio = silentAudio();
  await expect(
    chatGptPlayback(
      audio,
      { text: REPLY, speed: 1 },
      never,
      { interrupted: vi.fn() },
      failing.speak,
    ),
  ).rejects.toThrow("ChatGPT said unavailable.");
  expect(failing.asked).toHaveLength(2);
  expect(freed).toHaveBeenLastCalledWith(made.mock.results.at(-1)?.value);
  expect(audio.getAttribute("src")).toBeNull();

  const cancelled = new AbortController();
  const asked = vi.fn();
  const starting = chatGptPlayback(
    audio,
    { text: REPLY, speed: 1 },
    cancelled.signal,
    { interrupted: vi.fn() },
    (_input, signal) => {
      asked();
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    },
  );
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  cancelled.abort();
  await expect(starting).rejects.toMatchObject({ name: "AbortError" });
  expect(freed).toHaveBeenLastCalledWith(made.mock.results.at(-1)?.value);
  expect(audio.getAttribute("src")).toBeNull();
});
