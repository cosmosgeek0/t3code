import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { CircleCheckIcon, RefreshCwIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { APP_VERSION } from "../../branding";
import { interfaceStatus } from "../../interfaceStatus";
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
export function InterfaceUpdateNotice() {
  const status = useSyncExternalStore(interfaceStatus.subscribe, interfaceStatus.get);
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
