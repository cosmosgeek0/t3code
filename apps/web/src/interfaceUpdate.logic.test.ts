import { describe, expect, it } from "vite-plus/test";
import {
  interfaceUpdateStep,
  parseInterfaceUpdateAttempt,
  parseInterfaceUpdateStatus,
} from "./interfaceUpdate.logic";

const BUILT = "0.1.19-nightly.20261231.7098";
const APP = "0.1.19-nightly.20270101.7111";

describe("interfaceUpdateStep", () => {
  it("fetches the matching build once for a T3 version and never loops on it", () => {
    expect(interfaceUpdateStep(APP, APP, null)).toBe("match");
    expect(interfaceUpdateStep(BUILT, APP, null)).toBe("prepare");
    // After a reload in the middle of fetching, the same attempt goes on.
    expect(interfaceUpdateStep(BUILT, APP, { version: APP, state: "working" })).toBe("resume");
    expect(interfaceUpdateStep(BUILT, APP, { version: APP, state: "ready" })).toBe("apply");
    // A failed attempt is remembered, and so is one that was put in place without ending the
    // mismatch: neither is tried again in this launch.
    expect(interfaceUpdateStep(BUILT, APP, { version: APP, state: "failed" })).toBe("settled");
    expect(interfaceUpdateStep(BUILT, APP, { version: APP, state: "applied" })).toBe("settled");
    // What was done about another T3 version says nothing about this one.
    expect(interfaceUpdateStep(BUILT, APP, { version: BUILT, state: "failed" })).toBe("prepare");
    // Once the interface matches, what is remembered no longer matters.
    expect(interfaceUpdateStep(APP, APP, { version: APP, state: "failed" })).toBe("match");
  });
});

describe("what is kept and what the updater writes", () => {
  it("reads only what is whole and about this version", () => {
    const attempt = { version: APP, state: "ready" };
    expect(parseInterfaceUpdateAttempt(JSON.stringify(attempt))).toEqual(attempt);
    for (const kept of [null, "", "not json", "{}", JSON.stringify({ version: APP, state: "odd" })])
      expect(parseInterfaceUpdateAttempt(kept)).toBeNull();

    const status = { version: APP, state: "ready", message: "Ready.", time: 1_800_000_000 };
    expect(parseInterfaceUpdateStatus(JSON.stringify(status), APP)).toEqual(status);
    expect(parseInterfaceUpdateStatus(JSON.stringify(status), BUILT)).toBeNull();
    // Where no status file is, T3 serves the interface's own page in its place.
    expect(parseInterfaceUpdateStatus("<!doctype html><html></html>", APP)).toBeNull();
    expect(
      parseInterfaceUpdateStatus(JSON.stringify({ version: APP, state: "ready" }), APP),
    ).toBeNull();
  });
});
