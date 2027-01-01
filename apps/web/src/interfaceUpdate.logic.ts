/** What this launch of T3 has done about matching the interface to one T3 version. */
export interface InterfaceUpdateAttempt {
  readonly version: string;
  readonly state: "working" | "ready" | "applied" | "failed";
}

/** What the updater last wrote into the interface folder. */
export interface InterfaceUpdateStatus {
  readonly version: string;
  readonly state: string;
  readonly message: string;
  /** Seconds since 1970 on this computer's clock. */
  readonly time: number;
}

/**
 * What to do about an interface built for `built` inside a T3 that is `app`. A version is tried
 * once in a launch and what came of it is kept, so a build that cannot be had, or that does not
 * end the mismatch, is not fetched again and again.
 */
export function interfaceUpdateStep(
  built: string,
  app: string,
  attempt: InterfaceUpdateAttempt | null,
): "match" | "prepare" | "resume" | "apply" | "settled" {
  if (built === app) return "match";
  if (attempt?.version !== app) return "prepare";
  if (attempt.state === "working") return "resume";
  return attempt.state === "ready" ? "apply" : "settled";
}

const STATES: ReadonlyArray<string> = ["working", "ready", "applied", "failed"];

export function parseInterfaceUpdateAttempt(stored: string | null): InterfaceUpdateAttempt | null {
  try {
    const kept: unknown = JSON.parse(stored ?? "null");
    if (typeof kept !== "object" || kept === null || !("version" in kept) || !("state" in kept))
      return null;
    const { version, state } = kept;
    return typeof version === "string" && typeof state === "string" && STATES.includes(state)
      ? { version, state: state as InterfaceUpdateAttempt["state"] }
      : null;
  } catch {
    return null;
  }
}

/**
 * The updater's word about `version`, or null when `text` is not that: nothing written yet, an
 * older version's, or the interface's own page served where no such file is.
 */
export function parseInterfaceUpdateStatus(
  text: string,
  version: string,
): InterfaceUpdateStatus | null {
  try {
    const told: unknown = JSON.parse(text);
    if (typeof told !== "object" || told === null) return null;
    const { state, message, time } = told as Record<string, unknown>;
    return "version" in told &&
      told.version === version &&
      typeof state === "string" &&
      typeof message === "string" &&
      typeof time === "number"
      ? { version, state, message, time }
      : null;
  } catch {
    return null;
  }
}
