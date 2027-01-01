import { describe, expect, it } from "vite-plus/test";
import {
  type InterfaceUpdateStatus,
  interfaceNoticeCopy,
  interfaceNotReadyQuestion,
  interfaceReadyFor,
  interfaceUpdatePlan,
  interfaceWithoutCopy,
  parseBuiltWithout,
  parseInterfaceUpdated,
  parseInterfaceUpdateStatus,
  pendingAppUpdate,
  repairAgents,
  shortAppVersion,
} from "./interfaceUpdate.logic";

const BUILT = "0.1.19-nightly.20261231.7098";
const NEXT = "0.1.19-nightly.20270101.7124";
const NOW = 1_800_000_000;

const said = (state: string, age = 0, more: Partial<InterfaceUpdateStatus> = {}) =>
  ({
    version: NEXT,
    state,
    message: `The updater said ${state}.`,
    time: NOW - age,
    thread: null,
    off: [],
    asking: false,
    ...more,
  }) satisfies InterfaceUpdateStatus;

const plan = (status: InterfaceUpdateStatus | null, running = BUILT, pending = NEXT) =>
  interfaceUpdatePlan({ built: BUILT, running, pending, status, now: NOW });

describe("interfaceUpdatePlan", () => {
  it("does and shows nothing while T3 and the interface match and no update is waiting", () => {
    const none = { target: null, action: "none", notice: null };
    expect(
      interfaceUpdatePlan({ built: BUILT, running: BUILT, pending: null, status: null, now: NOW }),
    ).toEqual(none);
    // An update to the version the interface already is needs nothing either.
    expect(plan(said("ready"), BUILT, BUILT)).toEqual(none);
  });

  it("fetches the matching interface as soon as T3 has an update, and only says ready when it is", () => {
    expect(plan(null)).toMatchObject({ target: NEXT, action: "prepare" });
    expect(plan(null).notice).toEqual({ kind: "preparing", version: NEXT, behind: false });
    // What the updater said about another version says nothing about this one.
    expect(plan({ ...said("ready"), version: BUILT }).action).toBe("prepare");
    expect(plan(said("working", 20))).toMatchObject({ action: "wait" });
    expect(plan(said("working", 20)).notice?.kind).toBe("preparing");
    // Staged and waiting: nothing is put in place before T3 itself was updated. Now and then
    // the updater is asked whether GitHub has a newer build of it.
    expect(plan(said("ready", 9_000)).action).toBe("prepare");
    expect(plan(said("ready", 1_000, { off: ["Read aloud settings"] }))).toEqual({
      target: NEXT,
      action: "none",
      notice: { kind: "ready", version: NEXT, behind: false, off: ["Read aloud settings"] },
    });
  });

  it("starts the updater again when its run died, which a reload or a restart of T3 can do", () => {
    expect(plan(said("working", 119)).action).toBe("wait");
    expect(plan(said("working", 121)).action).toBe("prepare");
    expect(plan(said("repairing", 30, { thread: "mcp:1", asking: true }))).toMatchObject({
      action: "wait",
      notice: { kind: "fitting", thread: "mcp:1", asking: true },
    });
    expect(plan(said("repairing", 500, { thread: "mcp:1" }))).toMatchObject({
      action: "prepare",
      notice: { kind: "fitting", thread: "mcp:1" },
    });
  });

  it("keeps saying not ready, and looks again only now and then, when the build cannot be had", () => {
    for (const state of ["unfit", "repair-failed"]) {
      expect(plan(said(state, 60, { thread: "mcp:1" }))).toMatchObject({
        action: "none",
        notice: { kind: "unfit", thread: "mcp:1", message: `The updater said ${state}.` },
      });
      expect(plan(said(state, 29 * 60)).action).toBe("none");
      expect(plan(said(state, 31 * 60)).action).toBe("prepare");
    }
    expect(plan(said("failed", 9 * 60))).toMatchObject({
      action: "none",
      notice: { kind: "unreachable" },
    });
    expect(plan(said("failed", 11 * 60)).action).toBe("prepare");
  });

  it("puts a staged build in place at once when T3 was updated, whoever updated it", () => {
    // T3 is NEXT already; the interface is still the build for the version before.
    expect(plan(said("ready"), NEXT, "0.1.19-nightly.20270102.7137")).toMatchObject({
      target: NEXT,
      action: "apply",
      notice: { behind: true },
    });
    expect(plan(null, NEXT)).toMatchObject({ action: "prepare", notice: { kind: "preparing" } });
    // The folder already holds the right build, so only this page is old.
    expect(plan(said("applied"), NEXT).action).toBe("reload");
    expect(plan(said("current"), NEXT).action).toBe("reload");
    expect(plan(said("unfit", 5), NEXT)).toMatchObject({
      action: "none",
      notice: { kind: "unfit", behind: true },
    });
  });
});

describe("what the interface says and asks", () => {
  it("names the update T3 has found or downloaded", () => {
    const state = { currentVersion: BUILT, availableVersion: null, downloadedVersion: null };
    expect(pendingAppUpdate(null)).toBeNull();
    expect(pendingAppUpdate(state)).toBeNull();
    expect(pendingAppUpdate({ ...state, availableVersion: NEXT })).toBe(NEXT);
    expect(pendingAppUpdate({ ...state, availableVersion: BUILT, downloadedVersion: NEXT })).toBe(
      NEXT,
    );
    expect(pendingAppUpdate({ ...state, availableVersion: BUILT })).toBeNull();
  });

  it("lets T3 update without a question only when the interface for that version is ready", () => {
    const ready = { kind: "ready", version: NEXT, behind: false, off: [] } as const;
    expect(interfaceReadyFor(NEXT, BUILT, ready)).toBe(true);
    expect(interfaceReadyFor(BUILT, BUILT, null)).toBe(true);
    expect(interfaceReadyFor(NEXT, BUILT, null)).toBe(false);
    expect(interfaceReadyFor(NEXT, BUILT, { ...ready, version: "1.0.0" })).toBe(false);
    expect(
      interfaceReadyFor(NEXT, BUILT, { kind: "preparing", version: NEXT, behind: false }),
    ).toBe(false);
    expect(interfaceNotReadyQuestion(NEXT, BUILT).split("\n\n")).toEqual([
      "Your interface is not ready for T3 Nightly 7124 yet.",
      "If you update now, T3 opens with the interface built for Nightly 7098. It may work, or parts of it may be broken, until the matching one is ready.",
      "Update to T3 Nightly 7124 anyway?",
    ]);
  });

  it("says each state in plain words, with what is being done about it", () => {
    const at = { version: NEXT, behind: false };
    expect(shortAppVersion("1.2.3")).toBe("1.2.3");
    expect(interfaceNoticeCopy({ ...at, kind: "preparing" }, BUILT)).toMatchObject({
      tone: "working",
      head: "Preparing your interface for T3 Nightly 7124",
    });
    expect(interfaceNoticeCopy({ ...at, kind: "ready", off: ["Read aloud"] }, BUILT)).toEqual({
      tone: "good",
      head: "Interface ready for T3 Nightly 7124",
      body: "Update T3 whenever you like. The matching interface is put in place right after. This build leaves out, until it is fitted: Read aloud.",
    });
    const fitting = { ...at, kind: "fitting", thread: "mcp:1", asking: false } as const;
    expect(interfaceNoticeCopy(fitting, BUILT)).toMatchObject({
      head: "Not ready: your interface does not fit T3 Nightly 7124 yet",
      body: "An official change collides with one of ours. A repair agent is fitting it now. Wait with the update until this says ready.",
    });
    expect(interfaceNoticeCopy({ ...fitting, asking: true }, BUILT).body).toContain(
      "A repair agent is fitting it now. It is waiting for an answer in its chat.",
    );
    const unfit = { ...at, kind: "unfit", thread: null, message: "All the updater said." } as const;
    expect(interfaceNoticeCopy(unfit, BUILT)).toMatchObject({
      body: "It could not be fitted automatically. Nothing is broken: keep the update waiting and go on working. The repair chat shows how far it got. A person or a stronger agent can go on from there.",
      detail: "All the updater said.",
    });
    expect(interfaceNoticeCopy({ ...unfit, behind: true }, BUILT).body).toContain(
      "T3 is now Nightly 7124, and this is still the interface built for Nightly 7098",
    );
  });

  it("names the agents to try for a repair: Claude's Opus, then Fable, then what else is ready", () => {
    const model = (slug: string, more: object = {}) => ({ slug, name: slug, ...more });
    const provider = (instanceId: string, driver: string, models: ReturnType<typeof model>[]) => ({
      instanceId,
      driver,
      enabled: true,
      installed: true,
      status: "ready",
      models,
    });
    const claude = provider("claudeAgent", "claudeAgent", [
      model("claude-sonnet-5-6", { isDefault: true }),
      model("claude-opus-4-6", { isLegacy: true }),
      model("claude-opus-5-6"),
      model("claude-fable-5-2"),
    ]);
    const codex = provider("codex", "codex", [
      model("gpt-old", { isLegacy: true }),
      model("gpt-5.5"),
    ]);
    expect(
      repairAgents([codex, claude, { ...provider("cursor", "cursor", []), enabled: false }]),
    ).toEqual([
      ["claudeAgent", "claude-opus-5-6"],
      ["claudeAgent", "claude-fable-5-2"],
      ["codex", "gpt-5.5"],
    ]);
    // Claude without those two is still asked before another provider.
    const plain = { ...claude, models: [model("claude-sonnet-5-6", { isDefault: true })] };
    expect(repairAgents([codex, plain])).toEqual([
      ["claudeAgent", "claude-sonnet-5-6"],
      ["codex", "gpt-5.5"],
    ]);
    expect(repairAgents([{ ...claude, status: "error" }])).toEqual([]);
  });

  it("reads the updater's word and nothing else", () => {
    const status = said("ready", 0, { thread: "mcp:1", off: ["Read aloud"], asking: true });
    expect(parseInterfaceUpdateStatus(JSON.stringify(status))).toEqual(status);
    const { thread: _thread, off: _off, asking: _asking, ...plain } = status;
    expect(parseInterfaceUpdateStatus(JSON.stringify(plain))).toEqual(said("ready"));
    // Where no status file is, T3 serves the interface's own page in its place.
    expect(parseInterfaceUpdateStatus("<!doctype html><html></html>")).toBeNull();
    expect(
      parseInterfaceUpdateStatus(JSON.stringify({ version: NEXT, state: "ready" })),
    ).toBeNull();
    expect(parseInterfaceUpdated(JSON.stringify({ version: NEXT, from: BUILT }))).toEqual({
      version: NEXT,
      from: BUILT,
      off: [],
    });
    expect(parseInterfaceUpdated("{")).toBeNull();
    expect(parseInterfaceUpdated(null)).toBeNull();
    // What the build in use was made without, from its own build.json.
    const built = {
      version: NEXT,
      off: [{ file: "a.ts", feature: "Read aloud" }, { file: "b.ts" }],
    };
    expect(parseBuiltWithout(JSON.stringify(built))).toEqual(["Read aloud"]);
    expect(parseBuiltWithout(JSON.stringify({ version: NEXT }))).toEqual([]);
    expect(parseBuiltWithout("<!doctype html>")).toEqual([]);
    expect(interfaceWithoutCopy(["Read aloud"])).toMatchObject({
      head: "One feature is off in this interface",
      body: "Left out of this build because it does not fit this T3 yet: Read aloud. It comes back with an update once it has been fitted.",
    });
  });
});
