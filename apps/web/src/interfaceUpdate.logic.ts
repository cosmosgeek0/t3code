/** What the updater last wrote into the interface folder. See ember/interface_update.py. */
export interface InterfaceUpdateStatus {
  readonly version: string;
  readonly state: string;
  readonly message: string;
  /** Seconds since 1970 on this computer's clock. A run that is alive writes it again and again. */
  readonly time: number;
  /** The chat of the agent that is fitting the interface, when one was started. */
  readonly thread: string | null;
  /** The features the build was made without. */
  readonly off: ReadonlyArray<string>;
  /** Whether that agent is waiting for an answer in its chat. */
  readonly asking: boolean;
}

/**
 * What the Update control says about the interface, for the T3 version that is waiting to be
 * installed or, when `behind`, the one that already runs while the interface is an older build.
 */
export type InterfaceNotice = { readonly version: string; readonly behind: boolean } & (
  | { readonly kind: "preparing" }
  | { readonly kind: "ready"; readonly off: ReadonlyArray<string> }
  | { readonly kind: "fitting"; readonly thread: string | null; readonly asking: boolean }
  | { readonly kind: "unfit"; readonly thread: string | null; readonly message: string }
  | { readonly kind: "unreachable"; readonly message: string }
);

/** What to do next about the interface; `wait` is for a run of the updater that is alive. */
export type InterfaceUpdateAction = "none" | "wait" | "prepare" | "apply" | "reload";

export interface InterfaceUpdatePlan {
  /** The T3 version the interface should be had for, or null when it needs nothing. */
  readonly target: string | null;
  readonly action: InterfaceUpdateAction;
  readonly notice: InterfaceNotice | null;
}

// A live run writes at least every half minute; after this long without, it has died.
export const RUN_SILENT_AFTER_S = 120;
// A passing trouble, such as no network, is tried again this often.
export const RETRY_AFTER_S = 10 * 60;
// A build that does not fit is looked for again this often: someone may have fitted it. And a
// build that waits is compared with GitHub's newest this often: a fix may have been built.
export const RECHECK_AFTER_S = 30 * 60;

/**
 * Decides what to do and what to show. `built` is the version this interface was built for,
 * `running` the T3 it runs in, `pending` the update T3 has found or downloaded, `status` the
 * updater's last word and `now` the time in seconds. Nothing here depends on a launch of T3, so
 * a reload or a restart picks up exactly where things stood.
 */
export function interfaceUpdatePlan(input: {
  readonly built: string;
  readonly running: string;
  readonly pending: string | null;
  readonly status: InterfaceUpdateStatus | null;
  readonly now: number;
}): InterfaceUpdatePlan {
  const { built, running, pending, now } = input;
  const behind = built !== running;
  const version = behind ? running : pending !== null && pending !== built ? pending : null;
  if (version === null) return { target: null, action: "none", notice: null };
  const told = input.status?.version === version ? input.status : null;
  const plan = (action: InterfaceUpdateAction, notice: InterfaceNotice): InterfaceUpdatePlan => ({
    target: version,
    action,
    notice,
  });
  const preparing: InterfaceNotice = { kind: "preparing", version, behind };
  if (told === null) return plan("prepare", preparing);
  const age = now - told.time;
  const { message, thread, off, asking } = told;
  switch (told.state) {
    case "ready":
      // While it waits, a fix may reach the branch: the updater looks now and then for a newer build.
      return plan(behind ? "apply" : age > RECHECK_AFTER_S ? "prepare" : "none", {
        kind: "ready",
        version,
        behind,
        off,
      });
    // The folder holds the right build and only this page is the old one.
    case "current":
    case "applied":
      return plan(behind ? "reload" : "none", preparing);
    case "working":
      return plan(age > RUN_SILENT_AFTER_S ? "prepare" : "wait", preparing);
    case "repairing":
      return plan(age > RUN_SILENT_AFTER_S ? "prepare" : "wait", {
        kind: "fitting",
        version,
        behind,
        thread,
        asking,
      });
    case "unfit":
    case "repair-failed":
      return plan(age > RECHECK_AFTER_S ? "prepare" : "none", {
        kind: "unfit",
        version,
        behind,
        thread,
        message,
      });
    default:
      return plan(age > RETRY_AFTER_S ? "prepare" : "none", {
        kind: "unreachable",
        version,
        behind,
        message,
      });
  }
}

/** The update T3 itself has found or downloaded, or null. */
export function pendingAppUpdate(
  state: {
    readonly currentVersion: string;
    readonly availableVersion: string | null;
    readonly downloadedVersion: string | null;
  } | null,
): string | null {
  const version = state?.downloadedVersion ?? state?.availableVersion ?? null;
  return version !== null && version !== state?.currentVersion ? version : null;
}

/**
 * Whether T3 may be updated to `version` without asking again: the interface for it is staged,
 * or is the one in use. Anything else leaves T3 with an interface that was not built for it.
 */
export function interfaceReadyFor(
  version: string,
  built: string,
  notice: InterfaceNotice | null,
): boolean {
  return version === built || (notice?.kind === "ready" && notice.version === version);
}

/**
 * The agents to try, best first, for fitting a build that does not fit: Claude's Opus, then
 * Fable, then what else Claude has, then every other provider that is ready, each with the model
 * it starts with. T3's own default comes after these, in the updater.
 */
export function repairAgents(
  providers: ReadonlyArray<{
    readonly instanceId: string;
    readonly driver: string;
    readonly enabled: boolean;
    readonly installed: boolean;
    readonly status: string;
    readonly models: ReadonlyArray<{
      readonly slug: string;
      readonly name: string;
      readonly isDefault?: boolean | undefined;
      readonly isLegacy?: boolean | undefined;
    }>;
  }>,
): ReadonlyArray<readonly [provider: string, model: string]> {
  const agents: Array<readonly [string, string]> = [];
  // A warning still runs; an error or a switched-off provider does not.
  const ready = providers.filter(
    (p) => p.enabled && p.installed && (p.status === "ready" || p.status === "warning"),
  );
  const claude = ready.filter((provider) => provider.driver === "claudeAgent");
  for (const wanted of [/opus/i, /fable/i]) {
    for (const provider of claude) {
      const model = provider.models.find(
        ({ slug, name, isLegacy }) => !isLegacy && (wanted.test(slug) || wanted.test(name)),
      );
      if (model) agents.push([provider.instanceId, model.slug]);
    }
  }
  for (const provider of [...claude, ...ready.filter((p) => !claude.includes(p))]) {
    const model =
      provider.models.find((m) => m.isDefault) ?? provider.models.find((m) => !m.isLegacy);
    if (model && !agents.some(([id]) => id === provider.instanceId))
      agents.push([provider.instanceId, model.slug]);
  }
  return agents.slice(0, 6);
}

/** The updater's last word, or null when `text` is not that: nothing written yet, or a page. */
export function parseInterfaceUpdateStatus(text: string): InterfaceUpdateStatus | null {
  try {
    const told: unknown = JSON.parse(text);
    if (typeof told !== "object" || told === null) return null;
    const { version, state, message, time, thread, off, asking } = told as Record<string, unknown>;
    return typeof version === "string" &&
      typeof state === "string" &&
      typeof message === "string" &&
      typeof time === "number"
      ? {
          version,
          state,
          message,
          time,
          thread: typeof thread === "string" && thread !== "" ? thread : null,
          off: Array.isArray(off) ? off.filter((name) => typeof name === "string") : [],
          asking: asking === true,
        }
      : null;
  } catch {
    return null;
  }
}

/** Kept through the reload that puts a new interface in place, to say afterwards that it did. */
export interface InterfaceUpdated {
  readonly version: string;
  readonly from: string;
  readonly off: ReadonlyArray<string>;
}

export function parseInterfaceUpdated(stored: string | null): InterfaceUpdated | null {
  try {
    const kept: unknown = JSON.parse(stored ?? "null");
    if (typeof kept !== "object" || kept === null) return null;
    const { version, from, off } = kept as Record<string, unknown>;
    return typeof version === "string" && typeof from === "string"
      ? {
          version,
          from,
          off: Array.isArray(off) ? off.filter((name) => typeof name === "string") : [],
        }
      : null;
  } catch {
    return null;
  }
}

/** "Nightly 7124" for "0.1.19-nightly.20270101.7124": the part people say. */
const NIGHTLY = "Nightly";
export function shortAppVersion(version: string): string {
  const nightly = /-nightly\.\d+\.(\d+)$/.exec(version);
  return nightly ? [NIGHTLY, nightly[1]].join(" ") : version;
}

const WAIT = "Wait with the update until this says ready.";
const KEPT = "Nothing is broken: keep the update waiting and go on working.";
const ASKING = " It is waiting for an answer in its chat.";
const NEXT =
  "The repair chat shows how far it got. A person or a stronger agent can go on from there.";
const without = (off: ReadonlyArray<string>) =>
  off.length > 0 ? ` This build leaves out, until it is fitted: ${off.join("; ")}.` : "";

export interface InterfaceNoticeCopy {
  readonly tone: "working" | "good" | "bad";
  readonly head: string;
  readonly body: string;
  /** The updater's own account, for whoever wants all of it. */
  readonly detail?: string;
}

/**
 * The words of a notice: what stands and what is being done about it. English, like the
 * updater's own, and kept out of T3's translation files, which change with every official update.
 */
export function interfaceNoticeCopy(notice: InterfaceNotice, built: string): InterfaceNoticeCopy {
  const to = shortAppVersion(notice.version);
  const old = `the interface built for ${shortAppVersion(built)}, which may not work properly`;
  if (notice.behind) {
    const now = `T3 is now ${to}, and this is still ${old}.`;
    switch (notice.kind) {
      case "preparing":
      case "ready":
        return {
          tone: "working",
          head: `Fetching the interface for T3 ${to}`,
          body: `${now} The matching one is put in place by itself as soon as it is here.`,
        };
      case "fitting":
        return {
          tone: "bad",
          head: `Your interface does not fit T3 ${to} yet`,
          body: `${now} An official change collides with one of ours. A repair agent is fitting it; the interface changes by itself when it is done.${notice.asking ? ASKING : ""}`,
        };
      case "unfit":
        return {
          tone: "bad",
          head: `Your interface does not fit T3 ${to}`,
          body: `${now} It could not be fitted automatically. ${NEXT} In the menu bar, View > Restore Bundled Frontend gives T3's own plain interface meanwhile.`,
          detail: notice.message,
        };
      case "unreachable":
        return {
          tone: "bad",
          head: `The interface for T3 ${to} could not be fetched`,
          body: `${now} ${notice.message} This is tried again every 10 minutes.`,
        };
    }
  }
  switch (notice.kind) {
    case "preparing":
      return {
        tone: "working",
        head: `Preparing your interface for T3 ${to}`,
        body: `T3 has an update. The interface that matches it is being fetched, so both change together. ${WAIT}`,
      };
    case "ready":
      return {
        tone: "good",
        head: `Interface ready for T3 ${to}`,
        body: `Update T3 whenever you like. The matching interface is put in place right after.${without(notice.off)}`,
      };
    case "fitting":
      return {
        tone: "bad",
        head: `Not ready: your interface does not fit T3 ${to} yet`,
        body: `An official change collides with one of ours. A repair agent is fitting it now.${notice.asking ? ASKING : ""} ${WAIT}`,
      };
    case "unfit":
      return {
        tone: "bad",
        head: `Not ready: your interface does not fit T3 ${to}`,
        body: `It could not be fitted automatically. ${KEPT} ${NEXT}`,
        detail: notice.message,
      };
    case "unreachable":
      return {
        tone: "bad",
        head: `Not ready: the interface for T3 ${to} could not be fetched`,
        body: `${notice.message} This is tried again every 10 minutes. ${WAIT}`,
      };
  }
}

/** Said after a new interface was put in place, until it is dismissed. */
export function interfaceUpdatedCopy(updated: InterfaceUpdated): InterfaceNoticeCopy {
  return {
    tone: "good",
    head: `Interface updated to match T3 ${shortAppVersion(updated.version)}`,
    body: `It replaced the one built for ${shortAppVersion(updated.from)}, which is kept in case you want to go back.${without(updated.off)}`,
  };
}

/** The features this interface's own build.json says it was built without. */
export function parseBuiltWithout(text: string): ReadonlyArray<string> {
  try {
    const built: unknown = JSON.parse(text);
    const off = typeof built === "object" && built !== null && "off" in built ? built.off : null;
    return (Array.isArray(off) ? off : []).flatMap((entry: unknown) =>
      typeof entry === "object" &&
      entry !== null &&
      "feature" in entry &&
      typeof entry.feature === "string"
        ? [entry.feature]
        : [],
    );
  } catch {
    return [];
  }
}

/** Said for as long as the interface in use was built without something of ours. */
export function interfaceWithoutCopy(features: ReadonlyArray<string>): InterfaceNoticeCopy {
  return {
    tone: "bad",
    head:
      features.length === 1
        ? "One feature is off in this interface"
        : "Some features are off in this interface",
    body: `Left out of this build because it does not fit this T3 yet: ${features.join("; ")}. It comes back with an update once it has been fitted.`,
  };
}

/**
 * The question asked before T3 is updated while its interface is not ready. T3's dialog makes
 * the line that ends in a question mark its heading and the rest its text.
 */
export function interfaceNotReadyQuestion(version: string, built: string): string {
  const to = shortAppVersion(version);
  return [
    `Your interface is not ready for T3 ${to} yet.`,
    `If you update now, T3 opens with the interface built for ${shortAppVersion(built)}. It may work, or parts of it may be broken, until the matching one is ready.`,
    `Update to T3 ${to} anyway?`,
  ].join("\n\n");
}
