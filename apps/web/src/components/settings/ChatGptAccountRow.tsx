import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  CHATGPT_ACCOUNT_COPY as COPY,
  chatGptSpokeWith,
  useChatGptAccountChoice,
} from "../../speech/chatGptVoice";
import { emberAccounts, type EmberAccount } from "../../speech/emberHelper";
import { usePrimaryEnvironment } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";

// The select's value for no chosen account; an instance id is never empty.
const AUTO = "";

/**
 * Which Codex account ChatGPT readings speak with, and which one they really use: Ember takes the
 * next signed-in account when the chosen one is signed out or ChatGPT refuses it.
 */
export function ChatGptAccountRow({
  load = emberAccounts,
  className,
}: {
  readonly load?: typeof emberAccounts;
  readonly className?: string;
}) {
  // What Ember needs of T3 to start: its settings, which name the Codex accounts, and leave to
  // open a terminal. On a fresh page both arrive after this row shows; it then lists anew.
  const host = usePrimaryEnvironment();
  const mayStart = useEnvironmentScope(host?.environmentId ?? null, AuthTerminalOperateScope);
  const ready = mayStart && Boolean(host?.serverConfig?.homeDirectory);
  return <AccountRow key={String(ready)} load={load} className={className} />;
}

function AccountRow({
  load,
  className,
}: {
  readonly load: typeof emberAccounts;
  readonly className: string | undefined;
}) {
  const [choice, setChoice] = useChatGptAccountChoice();
  const spokeWith = useSyncExternalStore(chatGptSpokeWith.subscribe, chatGptSpokeWith.get);
  const [listed, setListed] = useState<
    { readonly accounts: ReadonlyArray<EmberAccount> } | { readonly problem: string } | null
  >(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only Ember, a program outside the page, knows which Codex accounts are signed in, and a reading can change which one speaks.
  useEffect(() => {
    let current = true;
    const list = () =>
      void load().then(
        (accounts) => current && setListed({ accounts }),
        (error: unknown) =>
          current && setListed({ problem: error instanceof Error ? error.message : String(error) }),
      );
    list();
    const unsubscribe = chatGptSpokeWith.subscribe(list);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [load]);

  const accounts = listed && "accounts" in listed ? listed.accounts : [];
  const name = (id: string) => accounts.find((account) => account.id === id)?.name ?? id;
  const chosen = accounts.find((account) => account.id === choice);
  const next = accounts.find((account) => account.signedIn);
  const line =
    listed === null
      ? COPY.loading
      : "problem" in listed
        ? listed.problem
        : spokeWith
          ? choice && spokeWith.id !== choice
            ? COPY.usedInstead(name(choice), spokeWith.name)
            : COPY.used(spokeWith.name)
          : !next
            ? COPY.none
            : choice && !chosen?.signedIn
              ? COPY.readsInstead(name(choice), next.name)
              : COPY.reads((chosen ?? next).name);
  return (
    <SettingsRow
      className={className}
      title={COPY.row}
      devicePreference
      description={line}
      control={
        <Select value={choice} onValueChange={(value) => setChoice(value ?? AUTO)}>
          <SelectTrigger size="sm" aria-label={COPY.row}>
            <SelectValue>{choice ? name(choice) : COPY.auto}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={AUTO}>{COPY.auto}</SelectItem>
            {accounts.map((account) => (
              <SelectItem key={account.id} value={account.id}>
                {`${account.name} · ${account.signedIn ? COPY.signedIn : COPY.signedOut}`}
              </SelectItem>
            ))}
            {choice && listed && "accounts" in listed && !chosen ? (
              <SelectItem value={choice}>{`${choice} · ${COPY.removed}`}</SelectItem>
            ) : null}
          </SelectPopup>
        </Select>
      }
    />
  );
}
