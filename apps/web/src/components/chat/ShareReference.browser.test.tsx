import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";
import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { ReferenceDialog, replyText, referenceSelection } from "./ShareReferencePanel";
import { referenceFile, referenceDestination, SHARE_LIMIT } from "./shareReference";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

const local = EnvironmentId.make("local");
const from = { environmentId: local, threadId: ThreadId.make("a") };
const shell = (id: string, title: string, provider = "cx") =>
  ({
    id: ThreadId.make(id),
    title,
    environmentId: local,
    projectId: "project",
    providerInstanceId: provider,
    archivedAt: null,
    deletedAt: null,
    handoff: null,
    linkOrigin: null,
    delegatedFrom: null,
    lineage: { relationshipToParent: null },
    source: { lineage: { relationshipToParent: null }, creationSource: "web" },
  }) as unknown as EnvironmentThreadShell;
const sender = shell("a", "Source chat");
const claude = shell("b", "Research", "cc");
const codex = shell("c", "Implementation");
const remote = { ...shell("d", "Remote"), environmentId: EnvironmentId.make("other") };
const closed = { ...shell("e", "Archived"), archivedAt: "2027-01-01" };
const child = {
  ...shell("f", "Reviewer"),
  lineage: { relationshipToParent: "subagent" },
  source: { lineage: { relationshipToParent: "subagent" }, creationSource: "mcp" },
} as EnvironmentThreadShell;
const native = {
  ...child,
  id: ThreadId.make("g"),
  title: "Read only",
  source: { ...child.source, creationSource: "provider" as const },
};
const send = vi.fn();
function Host({ selection = false }: { selection?: boolean }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(true);
  const threads = [sender, claude, codex, child, remote, closed, native];
  const targets = threads
    .filter((t) =>
      referenceDestination(from, t, t.providerInstanceId === "cc" ? "claudeAgent" : "codex"),
    )
    .map((t) => ({
      id: t.id,
      name: t.title,
      description: "Demo project",
      child: t.lineage.relationshipToParent === "subagent",
    }));
  return (
    <ToastProvider>
      {open && (
        <ReferenceDialog
          targets={targets}
          query={q}
          onSearch={setQ}
          pending={false}
          quote={
            selection
              ? { kind: "selection", text: "Exact words" }
              : {
                  kind: "answer",
                  text: replyText({ text: "End of answer" }, [{ text: "First answer" }]),
                }
          }
          deliver={(target, quote) => send(from, target, quote)}
          onClose={() => setOpen(false)}
        />
      )}
    </ToastProvider>
  );
}

const click = (name: string) => userEvent.click(page.getByRole("button", { name, exact: true }));

describe("share references", () => {
  it("previews the complete reply, filters recipients and queues only after confirmation", async () => {
    send.mockReset().mockResolvedValue("queued");
    await using _screen = await render(<Host />);
    await expect.element(page.getByText("First answer End of answer")).toBeVisible();
    await expect.element(page.getByText("Reviewer")).toBeVisible();
    for (const name of ["Source chat", "Remote", "Archived", "Read only"]) {
      await expect.element(page.getByText(name)).not.toBeInTheDocument();
    }
    await page.getByPlaceholder("Search chats and subagents…").fill("Rese");
    await expect.element(page.getByText("Implementation")).not.toBeInTheDocument();
    await userEvent.click(page.getByText("Research"));
    expect(send).not.toHaveBeenCalled();
    await click("Share");
    expect(send).toHaveBeenCalledExactlyOnceWith(from, expect.objectContaining({ id: "b" }), {
      kind: "answer",
      text: "First answer\n\nEnd of answer",
    });
    await expect
      .element(page.getByRole("dialog", { name: "Share a reference" }))
      .not.toBeInTheDocument();
  });
  it("shares only a selection, lets the user change chat, and preserves a failed attempt", async () => {
    send.mockReset().mockResolvedValue("missing");
    await using _screen = await render(<Host selection />);
    await userEvent.click(page.getByText("Reviewer"));
    await click("Change chat");
    await userEvent.click(page.getByText("Implementation"));
    await click("Share");
    expect(send).toHaveBeenCalledExactlyOnceWith(from, expect.objectContaining({ id: "c" }), {
      kind: "selection",
      text: "Exact words",
    });
    await expect.element(page.getByRole("alert")).toBeVisible();
    await click("Cancel");
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("leaves no pending quote after cancel and disables oversized selections", async () => {
    send.mockReset();
    await using screen = await render(<Host selection />);
    await click("Cancel");
    expect(send).not.toHaveBeenCalled();
    await screen.rerender(
      <ReferenceDialog
        quote={{ kind: "selection", text: "x".repeat(SHARE_LIMIT + 1) }}
        targets={[]}
        query=""
        onSearch={() => {}}
        pending={false}
        deliver={send}
        onClose={() => {}}
      />,
    );
    await expect.element(page.getByRole("button", { name: "Share", exact: true })).toBeDisabled();
    expect(send).not.toHaveBeenCalled();
  });
  it("takes an exact selection across scrolled replies and expanded work, never a different viewport", async () => {
    await using screen = await render(
      <>
        <div data-testid="timeline" style={{ overflow: "auto", height: 50 }}>
          <div data-assistant-citation-source="first">Start here</div>
          <div style={{ height: 160 }} data-work-entry-id="tool">
            Visible work
          </div>
          <div data-assistant-citation-source="last">Stop here</div>
        </div>
        <div data-testid="other">Another chat</div>
      </>,
    );
    const viewport = screen.getByTestId("timeline").element() as HTMLElement;
    const selection = window.getSelection()!;
    const first = viewport.firstChild!.firstChild!;
    const last = viewport.lastChild!.firstChild!;
    selection.setBaseAndExtent(first, 6, first, 10);
    expect(referenceSelection(viewport, false)?.text).toBe("here");
    expect(referenceSelection(viewport, true)).toBeNull();
    viewport.scrollTop = 150;
    selection.extend(last, 4);
    const result = referenceSelection(viewport, true);
    expect(result?.text).toBe(selection.toString());
    expect(result?.text).toContain("Visible work");
    expect(result?.text.endsWith("Stop")).toBe(true);
    selection.extend(screen.getByTestId("other").element().firstChild!, 3);
    expect(referenceSelection(viewport, false)).toBeNull();
    selection.removeAllRanges();
  });

  it("does not write a second copy after a lost confirmation", async () => {
    send.mockReset().mockRejectedValue(new Error("Disconnected"));
    await using _screen = await render(<Host selection />);
    await userEvent.click(page.getByText("Reviewer"));
    await click("Share");
    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Share", exact: true })).toBeDisabled();
    expect(send).toHaveBeenCalledTimes(1);
    await click("Cancel");
  });

  it("keeps whole selections in JSON and never uses titles or thread ids as paths", async () => {
    const id = ThreadId.make("t/a:..");
    const file = await referenceFile({ kind: "selection", text: "A\n☀︎" }, id, "Review");
    expect(file?.relativePath).toMatch(/^[0-9a-f]{64}\.\d{13}\.[0-9a-f-]{36}\.json$/);
    expect(JSON.parse(file!.contents)).toEqual({
      version: 1,
      source: "Review",
      recipient: id,
      kind: "selection",
      text: "A\n☀︎",
    });
    expect(
      await referenceFile({ kind: "answer", text: "x".repeat(SHARE_LIMIT + 1) }, id, "source"),
    ).toBeNull();
    expect(referenceDestination(from, native, "codex")).toBe(false);
    expect(referenceDestination(from, child, "codex")).toBe(true);
    expect(referenceDestination(from, claude, "other")).toBe(false);
  });
});
