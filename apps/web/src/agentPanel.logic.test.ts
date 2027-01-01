import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { agentPanelTarget } from "./agentPanel.logic";

const host = { environmentId: EnvironmentId.make("mac"), threadId: ThreadId.make("parent") };
const child = { ...host, threadId: ThreadId.make("agent") };
const remote = {
  ...child,
  environmentId: EnvironmentId.make("dbe1c3bd-968d-4a5b-99db-168e1d16b5cc"),
};

describe("opening a subagent", () => {
  it("keeps the environment on remote tabs, even with equal thread IDs", () => {
    expect(agentPanelTarget(host, child, "panel", "primary")).toBe("thread");
    expect(agentPanelTarget(host, remote, "panel", "primary")).toBe("linked-thread");
    expect(agentPanelTarget(child, remote, "panel", "primary")).toBe("linked-thread");
    expect(agentPanelTarget(host, host, "panel", "primary")).toBe("main");
  });

  it("honors the preference, modified clicks and explicit menu choices", () => {
    expect(agentPanelTarget(host, remote, "main", "primary")).toBe("main");
    expect(agentPanelTarget(host, remote, "panel", "alternate")).toBe("main");
    expect(agentPanelTarget(host, remote, "main", "alternate")).toBe("linked-thread");
    expect(agentPanelTarget(host, remote, "panel", "main")).toBe("main");
    expect(agentPanelTarget(host, remote, "main", "panel")).toBe("linked-thread");
  });
});
