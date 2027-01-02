import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { FilePreviewDialogHost } from "../files/FilePreviewDialog";
import { notesSourceAtom, contextWithNotes } from "./ThreadNotes";

const local = EnvironmentId.make("local");
const thread = { environmentId: local, threadId: ThreadId.make("chat:a%2F-b.c") };
const cwd = "/Users/test/.agents";
const relative = "memory/chat_a_2F-b.c.md";

function card(exists: (path: string) => Promise<boolean>, ref = thread) {
  const source = { environmentId: local, cwd, exists };
  return (
    <RegistryProvider initialValues={[[notesSourceAtom, source]]}>
      {contextWithNotes(<div>Context</div>, ref.environmentId, ref.threadId)}
    </RegistryProvider>
  );
}

it("shows Notes below Context and opens this chat's file in the native dialog", async () => {
  await using _dialog = await render(
    <AppAtomRegistryProvider>
      <FilePreviewDialogHost
        threadRef={thread}
        workspaceRoot="/chat"
        projectName="Chat"
        projectId={undefined}
        composerDraftTarget={thread}
        keybindings={[]}
        availableEditors={[]}
        pendingSurfaceIds={new Set()}
        onPendingChange={() => {}}
        workspaceMutationId={null}
      />
    </AppAtomRegistryProvider>,
  );
  await using screen = await render(card(async (path) => path === relative));
  const row = screen.getByRole("button", { name: "Notes" });
  await expect.element(row).toBeVisible();
  expect(row.element().previousElementSibling?.textContent).toBe("Context");
  await row.click();
  const dialog = page.getByRole("dialog", { name: `${cwd}/${relative}` });
  await expect.element(dialog).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
});

it("drops the previous row when the next chat has no file", async () => {
  const exists = vi.fn(async (path: string) => path === relative);
  await using screen = await render(card(exists));
  const row = screen.getByRole("button", { name: "Notes" });
  await expect.element(row).toBeVisible();
  await screen.rerender(card(exists, { ...thread, threadId: ThreadId.make("other") }));
  await expect.element(row).not.toBeInTheDocument();
  expect(exists).toHaveBeenLastCalledWith("memory/other.md", expect.any(AbortSignal));
});

it("does not check the Mac for remote chats or a hidden Context block", async () => {
  const exists = vi.fn(async () => true);
  const remote = { ...thread, environmentId: EnvironmentId.make("remote") };
  await using screen = await render(card(exists, remote));
  await expect.element(screen.getByRole("button", { name: "Notes" })).not.toBeInTheDocument();
  expect(contextWithNotes(null, local, thread.threadId)).toBeNull();
  expect(exists).not.toHaveBeenCalled();
});
