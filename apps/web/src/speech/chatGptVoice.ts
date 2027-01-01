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
