import { getMessages, msg } from "gt-react";
import type { createReadAloudController, SpeechPlayback } from "@t3tools/client-runtime/read-aloud";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { toastManager } from "../components/ui/toast";
import { chatGptPlayback } from "./chatGptPlayback";
import {
  CHATGPT_ACCOUNT_COPY,
  CHATGPT_VOICE_LABEL,
  type ChatGptAccount,
  chatGptSpokeWith,
  readChatGptAccountChoice,
  readChatGptVoiceChoice,
} from "./chatGptVoice";

/**
 * Everything T3's read-aloud player needs to read with ChatGPT. T3's own readAloud.ts holds three
 * lines for it: the import, one in its speech maker, and the install below its player.
 */
type Player = ReturnType<typeof createReadAloudController>;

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

let player: Player | undefined;
let element: () => HTMLAudioElement = () => new Audio();

/** A ChatGPT reading that cannot go on is paused where it stopped, so Resume goes on from there. */
function pauseChatGptReading(reason: string) {
  player?.pause();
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

/** Whether the player asks for a reading that ChatGPT is to speak. */
export const chatGptReads = (settings: ReadAloudSettings) =>
  settings.provider === "local" && settings.model === CHATGPT_READING;

/** The speech for a reading that `chatGptReads`. */
export function chatGptReading(
  text: string,
  settings: ReadAloudSettings,
  signal: AbortSignal,
  from: number | undefined,
): Promise<SpeechPlayback> {
  return chatGptPlayback(
    element(),
    // The player hands over the sentence around a chosen word; ChatGPT starts at the word.
    { text, from, speed: settings.speed, account: readChatGptAccountChoice() },
    signal,
    { interrupted: pauseChatGptReading, spokeWith: noteChatGptAccount },
  );
}

/**
 * Has `controller` read with ChatGPT whenever that is the choice, through `audio`: the element
 * the player has already started within a click, which WebKit needs.
 */
export function installChatGptVoice(controller: Player, audio: () => HTMLAudioElement) {
  const { start, toggle } = controller;
  player = controller;
  element = audio;
  const reads: Pick<Player, "start" | "toggle"> = {
    start: (id, markdown, settings, ...rest) => start(id, markdown, forPlayer(settings), ...rest),
    toggle: (id, markdown, settings, host) => toggle(id, markdown, forPlayer(settings), host),
  };
  Object.assign(controller, reads);
}
