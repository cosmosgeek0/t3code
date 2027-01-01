import * as Schema from "effect/Schema";
import { readLocalStorageValue, useLocalStorage } from "../hooks/useLocalStorage";

/**
 * Read aloud with ChatGPT is a choice of this interface alone. T3's own settings cannot keep it:
 * the desktop app decodes every save with its schema, which turns a saved `chatgpt` into `off`.
 * So it is kept here, on top of a saved system voice, which is what the bundled interface reads
 * with when it is restored.
 */
const CHATGPT_VOICE_KEY = "t3code:read-aloud-chatgpt:v1";
const ChatGptVoiceChoice = Schema.Boolean;

export const CHATGPT_VOICE_LABEL = "ChatGPT";

export function useChatGptVoiceChoice() {
  return useLocalStorage(CHATGPT_VOICE_KEY, false, ChatGptVoiceChoice);
}
export function readChatGptVoiceChoice() {
  return readLocalStorageValue(CHATGPT_VOICE_KEY, false, ChatGptVoiceChoice);
}

/**
 * Which of T3's Codex accounts ChatGPT readings speak with: a provider instance id, or empty for
 * the first one signed in. Kept beside the ChatGPT choice, and for the same reason.
 */
const CHATGPT_ACCOUNT_KEY = "t3code:read-aloud-chatgpt-account:v1";
const ChatGptAccountChoice = Schema.String;

export function useChatGptAccountChoice() {
  return useLocalStorage(CHATGPT_ACCOUNT_KEY, "", ChatGptAccountChoice);
}
export function readChatGptAccountChoice() {
  return readLocalStorageValue(CHATGPT_ACCOUNT_KEY, "", ChatGptAccountChoice);
}

/** A Codex account as Ember names it. */
export interface ChatGptAccount {
  readonly id: string;
  readonly name: string;
}

// The account Ember last spoke with. It is the chosen one only while that one is signed in and
// ChatGPT accepts it, so what was really used is kept to be shown.
let spokeWith: ChatGptAccount | null = null;
const spokeWithListeners = new Set<() => void>();
export const chatGptSpokeWith = {
  get: () => spokeWith,
  set(account: ChatGptAccount | null) {
    if (spokeWith?.id === account?.id && spokeWith?.name === account?.name) return;
    spokeWith = account;
    for (const listener of spokeWithListeners) listener();
  },
  subscribe(listener: () => void) {
    spokeWithListeners.add(listener);
    return () => {
      spokeWithListeners.delete(listener);
    };
  },
};

// Ember's own words, in English like its messages, and kept out of T3's translation files, which
// change with every official update.
export const CHATGPT_ACCOUNT_COPY = {
  row: "Codex account",
  auto: "Auto",
  signedIn: "signed in",
  signedOut: "signed out",
  removed: "no longer in T3",
  loading: "Looking for Codex accounts signed in with ChatGPT.",
  none: "No Codex account is signed in with ChatGPT. Sign in to Codex to use this voice.",
  reads: (name: string) => `Reads with ${name}.`,
  readsInstead: (chosen: string, name: string) =>
    `${chosen} is not signed in, so readings use ${name}.`,
  used: (name: string) => `The last reading used ${name}.`,
  usedInstead: (chosen: string, name: string) =>
    `The last reading used ${name}: ${chosen} was signed out or refused by ChatGPT.`,
  switched: (name: string) =>
    `Reading with ${name}. The chosen Codex account is signed out or was refused by ChatGPT.`,
};
