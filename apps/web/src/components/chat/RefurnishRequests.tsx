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
import { useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  MessageCircleQuestionIcon,
  ShieldIcon,
} from "lucide-react";
import { type ComponentProps, useState } from "react";

import type { PendingApproval } from "../../session-logic";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { measurePill } from "./ComposerActivityPillParts";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { approvalTitle, RefurnishApproval } from "./RefurnishApproval";
import "./RefurnishRequests.css";

type Question = ComponentProps<typeof ComposerPendingUserInputPanel>;
type Approval = ComponentProps<typeof RefurnishApproval>;
export type RespondToApproval = Approval["onRespondToApproval"];

// Keep any other pending approvals in the timeline, including when a question takes the pill.
export function composerApprovals(
  approvals: readonly PendingApproval[],
  shown: PendingApproval | null,
): { pendingApprovals?: readonly PendingApproval[] } {
  if (!shown) return {};
  return { pendingApprovals: approvals.filter((item) => item.requestId !== shown.requestId) };
}

type RequestProps = Question & {
  approval: PendingApproval | null;
  onRespondToApproval: RespondToApproval;
  parked: boolean;
};

export function RefurnishRequests({
  approval,
  onRespondToApproval,
  parked,
  ...question
}: RequestProps) {
  const gt = useGT();
  const m = useMessages();
  const request = question.pendingUserInputs[0];
  const prompt = request?.questions[question.questionIndex];
  const key = request ? request.requestId + "-" + question.questionIndex : approval?.requestId;
  const [toggle, setToggle] = useState<{ key: string; open: boolean } | null>(null);
  if (!key || (!request && !approval)) return null;
  const open = toggle?.key === key ? toggle.open : !!request;
  const compact =
    prompt &&
    prompt.question.length <= 94 &&
    prompt.options.every((o) => o.label.length <= 22 && !o.preview && !o.description);
  const choices =
    prompt &&
    !prompt.multiSelect &&
    prompt.options.length <= 3 &&
    prompt.options.every(
      (option) =>
        option.label.length <= (prompt.options.length === 2 ? 30 : 15) &&
        !option.preview &&
        (!option.description || option.description === option.label),
    );
  const width = compact ? "min(308px,100cqi)" : "min(460px,100cqi)";
  const label = !request && approval ? m(approvalTitle(approval)) : gt`Question waiting`;
  return (
    <div className="relative" hidden={parked}>
      <div data-activity="anchor" data-refurnish-request data-reserve-space>
        <div data-activity="frame" data-expanded={open}>
          <div
            ref={measurePill}
            data-activity="inner"
            style={{ width: open ? width : "max-content" }}
          >
            {open && (
              <div data-activity="question" data-compact-choices={choices || undefined}>
                {request ? (
                  <FileLinkOpenerContext value={openFileLinkFromChat}>
                    <div className="flex items-center justify-end gap-1">
                      <span className="sr-only">{prompt?.header}</span>
                      {request.questions.length > 1 && (
                        <ComposerBanner.Count>
                          {question.questionIndex + 1}/{request.questions.length}
                        </ComposerBanner.Count>
                      )}
                      {request.dismissible && (
                        <ComposerBanner.Dismiss
                          type="button"
                          aria-label={gt`Dismiss question without answering`}
                          disabled={question.respondingRequestIds.includes(request.requestId)}
                          data-pending-user-input-dismiss
                          onClick={() => question.onDismiss(request.requestId)}
                        />
                      )}
                    </div>
                    <ComposerPendingUserInputPanel {...question} showHeader={false} />
                  </FileLinkOpenerContext>
                ) : approval ? (
                  <RefurnishApproval
                    approval={approval}
                    activeThreadEnvironmentId={question.threadRef.environmentId}
                    respondingRequestIds={question.respondingRequestIds}
                    canOperateThread={!question.disabled}
                    onRespondToApproval={onRespondToApproval}
                  />
                ) : null}
              </div>
            )}
            <div data-activity="summary">
              <button
                type="button"
                data-activity="main"
                aria-expanded={open}
                data-pending-user-input-toggle={
                  request ? (open ? "expanded" : "collapsed") : undefined
                }
                onClick={() => setToggle({ key, open: !open })}
              >
                {request ? (
                  <MessageCircleQuestionIcon className="text-warning" />
                ) : (
                  <ShieldIcon className="text-warning" />
                )}
                <span aria-live="polite" className="max-w-72 truncate">
                  {label}
                </span>
                {open ? (
                  <ChevronDownIcon aria-hidden className="text-muted-foreground" />
                ) : (
                  <ChevronUpIcon aria-hidden className="text-muted-foreground" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
