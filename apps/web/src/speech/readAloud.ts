import { getMessages, msg } from "gt-react";
import { prepareReadAloudMath } from "./readAloudMath";
import {
  appleSystemSpeechRate,
  createEnvironmentReadAloud,
  createReadAloudController,
  createSystemSpeech,
  isAppleWebKit,
  type SpeechPlayback,
} from "@t3tools/client-runtime/read-aloud";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { toastManager } from "../components/ui/toast";
import { readPreparedConnection } from "../state/session";
import { chatGptPlayback } from "./chatGptPlayback";
import {
  CHATGPT_ACCOUNT_COPY,
  CHATGPT_VOICE_LABEL,
  type ChatGptAccount,
  chatGptSpokeWith,
  readChatGptAccountChoice,
  readChatGptVoiceChoice,
} from "./chatGptVoice";
import { canCapturePlayback, playbackLevels } from "./playbackLevels";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";

// Chromium starts loading the voices when they are first asked for, and returns none until then.
// A computer without voices never reports any, so the wait is bounded.
async function loadSystemVoices() {
  if (speechSynthesis.getVoices().length > 0) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      speechSynthesis.removeEventListener("voiceschanged", check);
      resolve();
    };
    const check = () => {
      if (speechSynthesis.getVoices().length > 0) finish();
    };
    const timer = setTimeout(finish, 2_000);
    speechSynthesis.addEventListener("voiceschanged", check);
  });
}

// Chromium's Linux speech engine stays silent after a cancel while paused, fails when a piece ends
// while paused, and skips the rest of the piece on resume. There a pause cancels the speech instead,
// and playing speaks again from the current position.
const pausesByCancelling = () => /Linux(?!; Android)/.test(navigator.userAgent);

async function systemPlayback(
  text: string,
  voice: string,
  speed: number,
  language: string,
  signal: AbortSignal,
): Promise<SpeechPlayback> {
  if (!("speechSynthesis" in window))
    throw new Error("System voices are not available in this browser.");
  if (voice) await loadSystemVoices();
  signal.throwIfAborted();
  const systemVoice = speechSynthesis.getVoices().find((entry) => entry.voiceURI === voice) ?? null;
  // Chrome drops the events of an utterance nothing refers to.
  const utterances: SpeechSynthesisUtterance[] = [];
  const speech = createSystemSpeech({
    text,
    voice: JSON.stringify([voice, language]),
    speakPiece: (piece, { onWord, onDone, onError }) => {
      const utterance = new SpeechSynthesisUtterance(piece);
      utterance.rate = isAppleWebKit(navigator.userAgent) ? appleSystemSpeechRate(speed) : speed;
      if (language !== "auto") utterance.lang = language;
      utterance.voice = systemVoice;
      utterance.onend = onDone;
      utterance.onerror = () =>
        onError(new Error("The system voice could not read this response."));
      // Some voices, such as Chrome's network voices, send no boundaries; those read unhighlighted.
      utterance.onboundary = (event) => {
        if (event.name === "word") onWord(event.charIndex);
      };
      utterances.push(utterance);
      speechSynthesis.speak(utterance);
    },
  });
  const silence = () => {
    speech.interrupt();
    speechSynthesis.cancel();
    utterances.length = 0;
  };
  let started = false;
  return {
    play: async () => {
      speechSynthesis.resume();
      if (started) return;
      started = true;
      speech.speak();
    },
    pause: () => {
      if (!pausesByCancelling()) {
        speechSynthesis.pause();
        return;
      }
      silence();
      started = false;
    },
    stop: () => {
      silence();
      speech.finish();
    },
    finished: speech.finished,
    position: speech.position,
    words: speech.words,
  };
}

// Each one moves the media clock or starts or stops it.
const CLOCK_EVENTS = ["play", "playing", "pause", "seeked", "ratechange", "waiting"] as const;

const environmentReadAloud = createEnvironmentReadAloud({
  connection: readPreparedConnection,
  run: (effect, signal) => runEnvironmentSpeech(effect, signal && { signal }),
});

export const warmReadAloud = environmentReadAloud.warm;

// WebKit grants playback to the element touched by the gesture. Start it with one silent
// WAV sample while the click is still active, then reuse it for each generated chunk.
const SILENT_WAV =
  "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
let speechAudio: HTMLAudioElement | undefined;

function primeAudio() {
  const audio = (speechAudio ??= new Audio());
  if (audio.onended || canCapturePlayback(audio)) return;
  audio.src = SILENT_WAV;
  void audio.play().catch(() => {});
}

/**
 * ChatGPT is chosen on top of a saved system voice, but the shared player reads a system voice in
 * pieces, each made only when the one before has ended. That would leave a pause between them, so
 * a ChatGPT reading goes to the player as speech made elsewhere, which it hands over whole.
 */
const CHATGPT_READING = "chatgpt-read-aloud";
const forPlayer = (settings: ReadAloudSettings): ReadAloudSettings =>
  settings.provider === "system" && readChatGptVoiceChoice()
    ? { ...settings, provider: "local", environmentId: null, model: CHATGPT_READING }
    : settings;

// Said after the reason, as Ember's own messages are: in English, which is all Ember speaks.
const RESUME_HINT = "Press Resume to go on from here.";

/** A ChatGPT reading that cannot go on is paused where it stopped, so Resume goes on from there. */
function pauseChatGptReading(reason: string) {
  player.pause();
  const description = `${reason} ${RESUME_HINT}`;
  void getMessages().then((resolve) =>
    toastManager.add({ type: "error", title: resolve(msg("Could not read aloud")), description }),
  );
}

/** Keeps the account a ChatGPT reading spoke with, and says so when it is not the chosen one. */
function noteChatGptAccount(account: ChatGptAccount) {
  chatGptSpokeWith.set(account);
  const chosen = readChatGptAccountChoice();
  if (!chosen || chosen === account.id) return;
  const description = CHATGPT_ACCOUNT_COPY.switched(account.name);
  // Shown longer than a passing notice: the reading goes on, and it is the only word of the change.
  toastManager.add({ type: "warning", title: CHATGPT_VOICE_LABEL, description, timeout: 20_000 });
}

const player = createReadAloudController(
  async (text, settings, signal, from) => {
    if (settings.provider === "local" && settings.model === CHATGPT_READING)
      return chatGptPlayback(
        (speechAudio ??= new Audio()),
        // The player hands over the sentence around a chosen word; ChatGPT starts at the word.
        { text, from, speed: settings.speed, account: readChatGptAccountChoice() },
        signal,
        { interrupted: pauseChatGptReading, spokeWith: noteChatGptAccount },
      );
    if (settings.provider === "system")
      return systemPlayback(text, settings.voice, settings.speed, settings.language, signal);
    const speech = await environmentReadAloud.start(text, settings, signal, from);
    signal.throwIfAborted();
    const audio = (speechAudio ??= new Audio());
    // CORS mode, like the environment's API requests, so the waveform can read what plays.
    audio.crossOrigin = "anonymous";
    audio.src = speech.url;
    audio.defaultPlaybackRate = audio.playbackRate = speech.rate(settings.speed);
    // Where in the speech the element's audio starts, once a seek opened it again.
    let opensAt = 0;
    let done: () => void = () => {};
    const finished = new Promise<void>((resolve, reject) => {
      done = resolve;
      audio.onended = done;
      audio.onerror = () => reject(new Error("Could not play the generated speech."));
    });
    let timed: ReturnType<typeof speech.timedWords> | null = null;
    // Safari cannot capture the audio element's output, so the meter follows the loudness the
    // environment measured instead.
    const measured = !canCapturePlayback(audio);
    const timedWords = () => {
      if (timed) return timed;
      const created = speech.timedWords(
        () => ({
          seconds: opensAt + audio.currentTime,
          rate: audio.playbackRate,
          playing: !audio.paused,
        }),
        measured,
      );
      for (const type of CLOCK_EVENTS) audio.addEventListener(type, created.refresh);
      return (timed = created);
    };
    return {
      play: () => audio.play(),
      pause: () => audio.pause(),
      stop: () => {
        if (timed) for (const type of CLOCK_EVENTS) audio.removeEventListener(type, timed.refresh);
        timed?.stop();
        done();
        if (audio.onended !== done) return;
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      },
      finished,
      words: (listener) => timedWords().subscribe(listener),
      seek: (at) => {
        const seconds = timed?.secondsAt(at);
        if (seconds === undefined) return false;
        if (seekable(audio, seconds - opensAt)) audio.currentTime = seconds - opensAt;
        else {
          // A live stream ignores seeks beyond what the browser can seek; the environment opens
          // the audio there instead.
          const playing = !audio.paused;
          opensAt = seconds;
          audio.src = speech.urlAt(seconds);
          if (playing) void audio.play().catch(() => {});
        }
        timed?.refresh();
        return true;
      },
      setSpeed: (speed) => {
        audio.defaultPlaybackRate = audio.playbackRate = speech.rate(speed);
        timed?.refresh();
      },
      levels: (listener) =>
        measured ? timedWords().followLevels(listener) : playbackLevels(audio, listener),
    };
  },
  getMessages,
  prepareReadAloudMath,
  { primeAudio },
);

export const readAloudController: typeof player = {
  ...player,
  start: (id, markdown, settings, ...rest) =>
    player.start(id, markdown, forPlayer(settings), ...rest),
  toggle: (id, markdown, settings, host) => player.toggle(id, markdown, forPlayer(settings), host),
};

function seekable(audio: HTMLAudioElement, seconds: number) {
  for (let index = 0; index < audio.seekable.length; index++)
    if (audio.seekable.start(index) <= seconds && seconds <= audio.seekable.end(index)) return true;
  return false;
}
