import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { createLocalApi } from "../../localApi";
import { act, render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { threadFileDialog } from "./ThreadFileDialog";
import type { TrashSelection } from "./chatTrash";

const environmentId = EnvironmentId.make("mac");
const threadId = ThreadId.make("thread:abc-12");
const host = { environmentId, home: "/Users/test", cwd: "/Users/test", version: "1" };
const scratch = "/Users/test/.t3/scratch/only-this-thread";
const picture = "/Users/test/.t3/userdata/attachments/only-this-picture.png";

async function ask(shared = 0, remote = false) {
  const preview = {
    folder: { path: scratch, shared, bytes: 170, blocked: shared > 0 },
    attachments: [{ path: picture, bytes: 341 }],
  };
  const session = {
    preview,
    prepare: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    move: vi.fn(async (_selected: TrashSelection) => {}),
  };
  const open = vi.fn(async () => session);
  const ref = { environmentId: remote ? EnvironmentId.make("msi") : environmentId, threadId };
  const dialog = threadFileDialog(ref, createLocalApi(), host, open);
  let answer!: Promise<boolean>;
  await act(async () => {
    answer = dialog.dialogs.confirm("Delete thread?", { variant: "destructive" });
  });
  return { dialog, answer, session, open };
}
const folder = () => page.getByRole("checkbox", { name: "Move scratch folder to Trash" });
const uploads = () => page.getByRole("checkbox", { name: "Keep a copy of attachments in Trash" });
const confirm = () => page.getByRole("button", { name: "Confirm", exact: true }).click();

it("shows recoverable files with sizes, leaves both unchecked and preserves memory", async () => {
  await using _host = await render(<ConfirmDialogHost />);
  const { dialog, answer, session } = await ask();
  await expect.element(folder()).not.toBeChecked();
  await expect.element(uploads()).not.toBeChecked();
  await expect.element(page.getByText(scratch)).toBeVisible();
  await expect.element(page.getByText(/170 B/)).toBeVisible();
  await expect.element(page.getByText(/only-this-picture.png.*341 B/)).toBeVisible();
  await expect
    .element(page.getByText("Memory stays at ~/.agents/memory/thread_abc-12.md"))
    .toBeVisible();
  await confirm();
  expect(await answer).toBe(true);
  await dialog.finish({ _tag: "Success" });
  expect(session.move).not.toHaveBeenCalled();
  expect(session.close).toHaveBeenCalledOnce();
});

it("locks shared scratch folders and allows a separate attachment choice", async () => {
  await using _host = await render(<ConfirmDialogHost />);
  const { dialog, session, answer } = await ask(3);
  await expect.element(folder()).toBeDisabled();
  await expect.element(page.getByText("Shared with 3 other chats")).toBeVisible();
  await uploads().click();
  await confirm();
  expect(await answer).toBe(true);
  expect(session.move).not.toHaveBeenCalled();
  await dialog.finish({ _tag: "Success" });
  expect(session.move).toHaveBeenCalledExactlyOnceWith({ folder: false, uploads: true });
  expect(session.close).toHaveBeenCalledOnce();
});

it("moves only the selected folder after a successful deletion", async () => {
  await using _host = await render(<ConfirmDialogHost />);
  const { dialog, session, answer } = await ask();
  await folder().click();
  await confirm();
  expect(await answer).toBe(true);
  expect(session.prepare).toHaveBeenCalledOnce();
  expect(session.move).not.toHaveBeenCalled();
  await dialog.finish({ _tag: "Success" });
  expect(session.move).toHaveBeenCalledExactlyOnceWith({ folder: true, uploads: false });
});

it("moves nothing after cancellation or a failed deletion", async () => {
  await using _host = await render(<ConfirmDialogHost />);
  const cancelled = await ask();
  await folder().click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await cancelled.answer).toBe(false);
  expect(cancelled.session.move).not.toHaveBeenCalled();
  expect(cancelled.session.close).toHaveBeenCalledOnce();
  const failed = await ask();
  await expect.element(folder()).not.toBeChecked();
  await uploads().click();
  await confirm();
  expect(await failed.answer).toBe(true);
  await failed.dialog.finish({ _tag: "Failure" });
  expect(failed.session.move).not.toHaveBeenCalled();
  expect(failed.session.close).toHaveBeenCalledOnce();
});

it("leaves another machine's normal confirmation alone", async () => {
  await using _host = await render(<ConfirmDialogHost />);
  const { open, answer } = await ask(0, true);
  await expect.element(page.getByText("Delete thread?")).toBeVisible();
  await expect.element(page.getByRole("checkbox")).not.toBeInTheDocument();
  await expect.element(page.getByText(/Memory stays/)).not.toBeInTheDocument();
  await confirm();
  expect(await answer).toBe(true);
  expect(open).not.toHaveBeenCalled();
});
