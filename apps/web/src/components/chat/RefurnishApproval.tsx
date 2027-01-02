/*
 * Adapted from Refurnish, https://github.com/maria-rcks/refurnish
 * MIT License
 *
 * Copyright (c) 2026 T3 Tools Inc.
 * Copyright (c) 2026 maria-rcks
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_LABEL,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import { msg, T, useMessages, type Msg } from "gt-react";
import { type PendingApproval } from "../../session-logic";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ApprovalText } from "./ApprovalText";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";
import type { TimelineRowSharedState } from "./timelineRowContext";

const APPROVAL_PRESENTATION = {
  command: {
    label: msg("Command approval"),
    detailLabel: msg({ context: "noun, shell command awaiting approval" })`Command`,
  },
  "file-change": { label: msg("File change approval"), detailLabel: msg("File change") },
  "file-read": { label: msg("File read approval"), detailLabel: msg("File to read") },
  permission: { label: msg("App permission approval"), detailLabel: msg("Permission request") },
  "mcp-elicitation": { label: msg("App access approval"), detailLabel: msg("App access request") },
} satisfies Record<PendingApproval["requestKind"], { label: string; detailLabel: string | Msg }>;

export function approvalTitle(approval: PendingApproval) {
  return approval.pushHooks
    ? PUSH_HOOKS_APPROVAL_LABEL
    : APPROVAL_PRESENTATION[approval.requestKind].label;
}

export function RefurnishApproval({
  approval,
  respondingRequestIds,
  canOperateThread,
  onRespondToApproval,
  activeThreadEnvironmentId,
}: Pick<
  TimelineRowSharedState,
  "respondingRequestIds" | "canOperateThread" | "onRespondToApproval" | "activeThreadEnvironmentId"
> & { approval: PendingApproval }) {
  const m = useMessages();
  const presentation = APPROVAL_PRESENTATION[approval.requestKind];
  // T3 Code's own question reads as the app asking: a plain sentence, then what it names.
  const { pushHooks } = approval;
  const label = approvalTitle(approval);
  const canRespond = approval.responseCapability === "live";
  return (
    <div
      role="group"
      aria-label={m(label)}
      data-v2-item-type="approval_request"
      className="flex min-w-0 flex-col gap-2 px-1 pt-1 pb-0.5 text-xs"
    >
      {(approval.appName || approval.fullAccessOverride) && (
        <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
          {approval.appName ? (
            <span className="min-w-0 truncate text-muted-foreground">{approval.appName}</span>
          ) : null}
          {approval.fullAccessOverride ? (
            <span className="ms-auto">
              <Popover>
                <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
                  {m(FULL_ACCESS_OVERRIDE_QUESTION)}
                </PopoverTrigger>
                <PopoverPopup
                  aria-label={m(FULL_ACCESS_OVERRIDE_QUESTION)}
                  tooltipStyle
                  side="top"
                  className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
                >
                  {fullAccessOverrideExplanation(approval.fullAccessOverride, m)}
                </PopoverPopup>
              </Popover>
            </span>
          ) : null}
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-2 px-2 pt-1">
        {pushHooks ? (
          <>
            <span className="block min-w-0 text-foreground select-text! wrap-anywhere">
              {m(PUSH_HOOKS_APPROVAL_QUESTION)}
            </span>
            <PushHooksApprovalDetails pushHooks={pushHooks} />
          </>
        ) : (
          <ApprovalText
            text={approval.detail || m(presentation.label)}
            label={m(presentation.detailLabel)}
            {...(approval.requestKind === "command"
              ? {}
              : { className: "font-sans text-muted-foreground" })}
          />
        )}
      </div>
      {approval.reason ? (
        <p className="px-2 text-muted-foreground select-text wrap-anywhere">{approval.reason}</p>
      ) : null}
      {canRespond ? (
        onRespondToApproval ? (
          <div data-activity="choices">
            <ComposerPendingApprovalActions
              environmentId={activeThreadEnvironmentId}
              requestId={approval.requestId}
              disabled={!canOperateThread}
              isResponding={respondingRequestIds.includes(approval.requestId)}
              canRespond={canRespond}
              options={approval.options}
              onRespondToApproval={onRespondToApproval}
            />
          </div>
        ) : null
      ) : (
        <p className="text-warning-foreground">
          <T>Provider process is gone. Interrupt or restart the run to respond.</T>
        </p>
      )}
    </div>
  );
}
