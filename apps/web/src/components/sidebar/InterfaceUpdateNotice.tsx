import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { CircleCheckIcon, RefreshCwIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { APP_VERSION } from "../../branding";
import { loadInterface } from "../../interfaceUpdate";
import { readAloudController } from "../../speech/readAloud";
import { hasActiveVoiceInputMatching } from "../../speech/voiceInputSession";
import { interfaceStatus, type InterfaceStatus } from "../../interfaceStatus";
import {
  interfaceNoticeCopy,
  interfaceUpdatedCopy,
  interfaceWithoutCopy,
} from "../../interfaceUpdate.logic";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { InlineButton } from "../ui/button";

// English like the notice itself, and kept out of T3's translation files.
const OPEN_CHAT = "Open the repair chat";
const DETAILS = "Details";
const DISMISS = "Dismiss";
const ICONS = { working: RefreshCwIcon, good: CircleCheckIcon, bad: TriangleAlertIcon };
const ICON_TONES = {
  working: "text-muted-foreground",
  good: "text-success",
  bad: "text-warning-foreground",
};

/**
 * What stands between T3's updates and this interface, beside T3's own update control: whether
 * the matching interface is being prepared, is ready, or does not fit, and what is being done.
 * It stays for as long as it is true. Only the word that an update happened can be dismissed.
 */
const controls = {
  voiceActive: () => hasActiveVoiceInputMatching(() => true),
  reading: (): string => readAloudController.getSnapshot().status,
  load: loadInterface,
};

export function InterfaceUpdateNotice({ actions = controls }: { actions?: typeof controls }) {
  const status = useSyncExternalStore(interfaceStatus.subscribe, interfaceStatus.get);
  return (
    <>
      <UpdateDetails status={status} />
      {status.refresh ? <RefreshNotice actions={actions} /> : null}
    </>
  );
}

function UpdateDetails({ status }: { status: InterfaceStatus }) {
  const environmentId = usePrimaryEnvironmentId();
  const navigate = useNavigate();
  const { notice, updated, without } = status;
  const copy = notice
    ? interfaceNoticeCopy(notice, APP_VERSION)
    : updated
      ? interfaceUpdatedCopy(updated)
      : without.length > 0
        ? interfaceWithoutCopy(without)
        : null;
  if (!copy) return null;
  const Icon = ICONS[copy.tone];
  const thread = notice && "thread" in notice ? notice.thread : null;
  return (
    <Alert variant="sidebar" controlAlignment="first-line" data-interface-update={copy.tone}>
      <Icon className={ICON_TONES[copy.tone]} />
      <AlertTitle>{copy.head}</AlertTitle>
      <AlertDescription>
        {copy.body}{" "}
        {thread && environmentId ? (
          <InlineButton
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(
                  scopeThreadRef(environmentId, ThreadId.make(thread)),
                ),
              })
            }
          >
            {OPEN_CHAT}
          </InlineButton>
        ) : null}
        {copy.detail ? (
          <details className="mt-1">
            <summary className="cursor-pointer">{DETAILS}</summary>
            <p className="max-h-40 overflow-y-auto break-words whitespace-pre-wrap">
              {copy.detail}
            </p>
          </details>
        ) : null}
      </AlertDescription>
      {!notice && updated ? (
        <AlertAction>
          <InlineButton aria-label={DISMISS} onClick={interfaceStatus.dismissUpdated}>
            <XIcon className="size-3.5" />
          </InlineButton>
        </AlertAction>
      ) : null}
    </Alert>
  );
}

// Voice sessions can move between chats. Query the whole registry while the offer is visible.
const VOICE = "Wait for voice input to finish.";
const READING = "Stop Read Aloud first.";

function followAudio(changed: () => void) {
  const unsubscribe = readAloudController.subscribe(changed);
  const timer = window.setInterval(changed, 250);
  return () => {
    unsubscribe();
    window.clearInterval(timer);
  };
}

const READY = "A newer interface is ready";
const RELOAD = "Loading it will reload this window.";
const LOAD = "Load now";
const RETRY = "Could not load the interface. Try again.";

function RefreshNotice({ actions }: { actions: typeof controls }) {
  const blockedReason = () => {
    if (actions.voiceActive()) return VOICE;
    const status = actions.reading();
    return status === "playing" || status === "loading" || status === "paused" ? READING : null;
  };
  const reason = useSyncExternalStore(followAudio, blockedReason);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    if (loading || blockedReason()) return;
    setLoading(true);
    setFailed(false);
    // A busy updater can decline the request. Only another click may try again.
    if (await actions.load().catch(() => false)) {
      await new Promise((resolve) => window.setTimeout(resolve, 10_000));
    }
    setFailed(true);
    setLoading(false);
  };
  return (
    <Alert variant="sidebar" controlAlignment="first-line">
      <CircleCheckIcon className={ICON_TONES.good} />
      <AlertTitle>{READY}</AlertTitle>
      <AlertDescription>
        <div>{RELOAD}</div>
        {reason ?? (failed ? RETRY : null)}{" "}
        <InlineButton disabled={loading || reason !== null} onClick={() => void load()}>
          {LOAD}
        </InlineButton>
      </AlertDescription>
    </Alert>
  );
}
