import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { useEffect, useRef } from "react";
import { CHATGPT_VOICE_LABEL, useChatGptVoiceChoice } from "../../speech/chatGptVoice";
import { SelectItem } from "../ui/select";
import { ChatGptAccountRow } from "./ChatGptAccountRow";
import { SpeechProviderIcon } from "./SpeechProviderIcon";

/** The provider picker's value for ChatGPT, which no saved provider or environment id equals. */
const CHATGPT_VOICE_SOURCE = "chatgpt";
// T3 saves ChatGPT as a system voice, which the desktop app keeps as it is.
const SYSTEM_VOICE = { provider: "system", environmentId: null, model: "", voice: "" } as const;

const entry = (
  <span className="flex min-w-0 items-center gap-2">
    <SpeechProviderIcon provider="openai" />
    <span className="truncate">{CHATGPT_VOICE_LABEL}</span>
  </span>
);

/**
 * ChatGPT among T3's read-aloud providers. T3's own settings page holds one line for each part
 * returned here and nothing else, so an official change to that page rarely meets ours.
 */
export function useChatGptVoiceSetting(provider: ReadAloudSettings["provider"]) {
  const [chosen, setChosen] = useChatGptVoiceChoice();
  // ChatGPT is saved as a system voice, so only that choice can carry it.
  const on = chosen && provider === "system";
  const was = useRef(provider);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Some providers replace ChatGPT only once their own dialog is confirmed, which the saved provider alone tells.
  useEffect(() => {
    if (chosen && was.current === "system" && provider !== "system") setChosen(false);
    was.current = provider;
  }, [chosen, provider, setChosen]);
  return {
    /** Spread on the picker after its own value: ChatGPT is the chosen entry when it reads. */
    select: on ? { value: CHATGPT_VOICE_SOURCE } : {},
    /** First line of the picker's handler; true when the pick was ChatGPT and is dealt with. */
    picked(value: string, change: (patch: typeof SYSTEM_VOICE) => void) {
      const chatGpt = value === CHATGPT_VOICE_SOURCE;
      // Choosing these replaces ChatGPT, as choosing any provider replaces every other one.
      if (chatGpt || value === "off" || value === "system") setChosen(chatGpt);
      if (chatGpt) change(SYSTEM_VOICE);
      return chatGpt;
    },
    /** First in the picker's closed face; it hides what follows, which names the system voice. */
    value: on ? <span className="contents [&~*]:hidden">{entry}</span> : null,
    /** ChatGPT's entry in the list, among the choices of this device. */
    item: <SelectItem value={CHATGPT_VOICE_SOURCE}>{entry}</SelectItem>,
    /** Put before the voice row, which it hides: ChatGPT speaks in its own account's voice. */
    row: on ? <ChatGptAccountRow className="[&+*]:hidden" /> : null,
  };
}
