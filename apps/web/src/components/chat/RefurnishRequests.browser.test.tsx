import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { PendingApproval, PendingUserInput } from "../../session-logic";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { composerApprovals, RefurnishRequests } from "./RefurnishRequests";

const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat") };
const approval: PendingApproval = {
  requestId: RuntimeRequestId.make("command"),
  requestKind: "command",
  createdAt: "2026-10-31T00:00:00.000Z",
  detail: "echo hello",
  responseCapability: "live",
};
const question: PendingUserInput = {
  requestId: RuntimeRequestId.make("question"),
  createdAt: approval.createdAt,
  dismissible: true,
  responseCapability: "live",
  questions: [
    {
      id: "color",
      header: "Color",
      question: "Which color?",
      options: [
        { label: "Red", description: "Red" },
        { label: "Blue", description: "Blue" },
      ],
      multiSelect: false,
    },
  ],
};

function popup(props: Partial<ComponentProps<typeof RefurnishRequests>>) {
  return (
    <SharedTooltipProvider>
      <div style={{ paddingTop: "65vh" }}>
        <RefurnishRequests
          threadRef={threadRef}
          cwd={undefined}
          parked={false}
          approval={approval}
          onRespondToApproval={undefined}
          pendingUserInputs={[]}
          respondingRequestIds={[]}
          answers={{}}
          questionIndex={0}
          onToggleOption={() => true}
          onAdvance={() => {}}
          onDismiss={() => {}}
          {...props}
        />
      </div>
    </SharedTooltipProvider>
  );
}

it("moves only the displayed approval and keeps all its answers", async () => {
  const other = { ...approval, requestId: RuntimeRequestId.make("second") };
  expect(composerApprovals([approval, other], approval).pendingApprovals).toEqual([other]);
  const respond = vi.fn(async () => {});
  await using screen = await render(popup({ onRespondToApproval: respond }));
  await screen.getByRole("button", { name: "Command approval" }).click();
  await expect.element(screen.getByText("echo hello", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  expect(respond).toHaveBeenLastCalledWith(approval.requestId, "accept");
  await screen.getByRole("button", { name: "Decline", exact: true }).click();
  expect(respond).toHaveBeenLastCalledWith(approval.requestId, "decline");
  await screen.getByRole("button", { name: "More approval options" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Cancel" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow this session" }).click();
  expect(respond).toHaveBeenLastCalledWith(approval.requestId, "acceptForSession");
  expect(respond).toHaveBeenCalledTimes(3);
});

it("disables the approval controls during a response", async () => {
  await using screen = await render(
    popup({ onRespondToApproval: vi.fn(), respondingRequestIds: [approval.requestId] }),
  );
  await screen.getByRole("button", { name: "Command approval" }).click();
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
  const menu = screen.getByRole("button", { name: "More approval options" });
  await expect.element(menu).toBeDisabled();
});

it("opens a question first, answers it and keeps the dismissal action", async () => {
  const answer = vi.fn(() => true);
  const advance = vi.fn();
  const dismiss = vi.fn();
  await using screen = await render(
    popup({
      pendingUserInputs: [question],
      onToggleOption: answer,
      onAdvance: advance,
      onDismiss: dismiss,
    }),
  );
  const toggle = screen.getByRole("button", { name: "Question waiting" });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await screen.getByRole("button", { name: /Blue/ }).click();
  expect(answer).toHaveBeenCalledExactlyOnceWith("color", "Blue");
  await vi.waitFor(() => expect(advance).toHaveBeenCalledTimes(1));
  await screen.getByRole("button", { name: "Dismiss question without answering" }).click();
  expect(dismiss).toHaveBeenCalledExactlyOnceWith(question.requestId);
});

it("keeps provider labels, warnings and cancellation tied to the right request", async () => {
  const respond = vi.fn(async () => {});
  const custom: PendingApproval = {
    ...approval,
    requestId: RuntimeRequestId.make("provider"),
    options: [
      { decision: "accept", label: "Allow once", warning: "This changes a file" },
      { decision: "decline", label: "Do not run" },
      { decision: "cancel", label: "Cancel this turn" },
    ],
  };
  await using screen = await render(popup({ approval: custom, onRespondToApproval: respond }));
  await screen.getByRole("button", { name: "Command approval" }).click();
  const allow = screen.getByRole("button", { name: "Allow once" });
  await expect.element(allow).toHaveAttribute("aria-description", "This changes a file");
  await allow.click();
  expect(respond).toHaveBeenLastCalledWith(custom.requestId, "accept");
  await screen.getByRole("button", { name: "Do not run" }).click();
  expect(respond).toHaveBeenLastCalledWith(custom.requestId, "decline");
  await screen.getByRole("button", { name: "More approval options" }).click();
  await page.getByRole("menuitem", { name: "Cancel this turn" }).click();
  expect(respond).toHaveBeenLastCalledWith(custom.requestId, "cancel");
  expect(respond).toHaveBeenCalledTimes(3);
});

it("never exposes an approval action to a viewer without permission", async () => {
  const respond = vi.fn(async () => {});
  await using screen = await render(popup({ disabled: true, onRespondToApproval: respond }));
  await screen.getByRole("button", { name: "Command approval" }).click();
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
  expect(respond).not.toHaveBeenCalled();
});
