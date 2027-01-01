import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { draftChoices, moveAction } from "./machineChoice";

const mac = { environmentId: EnvironmentId.make("mac"), label: "Mac", connected: true };
const msi = { environmentId: EnvironmentId.make("msi"), label: "MSI", connected: true };
const cloud = { environmentId: EnvironmentId.make("cloud"), label: "Cloud", connected: true };

it("offers a project once per machine and distinguishes a missing project from a link", () => {
  const rows = draftChoices(
    [mac, msi],
    [
      { ...msi, status: "reachable" },
      { ...cloud, status: "reachable" },
    ],
    [mac],
    [msi],
  );
  expect(rows.map((row) => row.action)).toEqual(["choose", "add", "connect"]);
});

it("does not route an unsent prompt to a cached offline project or an unreachable link", () => {
  const rows = draftChoices(
    [mac, { ...msi, connected: false }],
    [{ ...cloud, status: "unreachable" }],
    [mac, msi],
    [],
  );
  expect(rows.map((row) => row.action)).toEqual(["choose", "offline", "unreachable"]);
});

it("opens confirmation only for an unblocked thread and never sends a prompt", () => {
  const thread = { environmentId: mac.environmentId, threadId: ThreadId.make("chat") };
  const open = vi.fn();
  expect(moveAction(thread, "subagents running", open)).toBeUndefined();
  const confirm = moveAction(thread, null, open);
  expect(open).not.toHaveBeenCalled();
  confirm?.();
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(thread);
});
