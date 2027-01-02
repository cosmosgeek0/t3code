import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isElectron } from "./env";
import { APP_VERSION } from "./branding";
import {
  type LocalHost,
  localHost,
  programExists,
  startProgram,
  stopProgram,
} from "./hiddenProgram";
import { interfaceStatus } from "./interfaceStatus";
import {
  type InterfaceUpdateStatus,
  interfaceUpdatePlan,
  parseBuiltWithout,
  parseInterfaceUpdateStatus,
  pendingAppUpdate,
  repairAgents,
} from "./interfaceUpdate.logic";
import { readEnvironment, readEnvironmentProviders } from "./state/environments";

/**
 * A T3 update leaves this interface, a folder outside T3, built for the version before. So its
 * updater fetches the matching build as soon as T3 says an update is waiting, and puts it in
 * place once T3 was updated. All this follows is the file the updater writes into the folder, so
 * a reload or a restart of T3 loses nothing. See ember/README.md.
 */
const TERMINAL = { threadId: ThreadId.make("interface-update"), terminalId: "interface-update" };
const UPDATER = ".agents/t3-interface/ember/interface_update.py";
const REFRESH_TERMINAL = {
  threadId: ThreadId.make("interface-check"),
  terminalId: "interface-check",
};
const LOAD_TERMINAL = { threadId: ThreadId.make("interface-load"), terminalId: "interface-load" };
const CHECK_EVERY_MS = 30 * 60_000;
const STATUS_URL = "/interface-update.json";
// Shared by T3's windows: the one that holds it runs the updater, the others only show.
const LOCK = "t3code:interface-update";
// Until T3 is connected, while the updater is at work, and otherwise.
const CONNECT_EVERY_MS = 1_000;
const FOLLOW_EVERY_MS = 5_000;
const LOOK_EVERY_MS = 30_000;
// A run that was started gets this long to write its first word before another is started.
const FIRST_WORD_MS = 60_000;
// An updater that never says anything is not started again and again, only now and then.
const SILENT_STARTS = 3;
const SILENT_RETRY_MS = 10 * 60_000;
const NO_WORD = "The interface's updater did not answer.";
const QUIET_EVERY_MS = 5_000;
const RELOAD_AFTER_MS = 5_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function told(): Promise<InterfaceUpdateStatus | null> {
  try {
    const response = await fetch(`${STATUS_URL}?at=${Date.now()}`, { cache: "no-store" });
    return response.ok ? parseInterfaceUpdateStatus(await response.text()) : null;
  } catch {
    return null;
  }
}

/** The update T3 itself has found or downloaded; null where T3 is not the desktop app. */
async function pendingUpdate(): Promise<string | null> {
  try {
    return pendingAppUpdate((await window.desktopBridge?.getUpdateState()) ?? null);
  } catch {
    return null;
  }
}

/**
 * What the updater needs to start a repair agent in a T3 chat when a build does not fit: T3's
 * own command, the folder of chats without a project, and the agents this T3 has, best first.
 * Each is left out when unknown, and the updater then uses where they usually are.
 */
async function repairSettings(host: LocalHost): Promise<Record<string, string>> {
  const config = readEnvironment(host.environmentId)?.serverConfig;
  const agents = repairAgents(readEnvironmentProviders(host.environmentId) ?? []);
  // Only the desktop app has the command; a browser on this computer leaves it to the updater.
  const launcher = await Promise.resolve()
    .then(() => window.desktopBridge?.cliCommand.getState())
    .then((state) => state?.launcherPath ?? null)
    .catch(() => null);
  return {
    ...(launcher ? { T3_INTERFACE_T3: launcher } : {}),
    ...(config?.scratchWorkspaceRoot ? { T3_INTERFACE_CHATS: config.scratchWorkspaceRoot } : {}),
    ...(agents.length > 0 ? { T3_INTERFACE_AGENTS: JSON.stringify(agents) } : {}),
  };
}

async function reading() {
  const { readAloudController } = await import("./speech/readAloud");
  const { status } = readAloudController.getSnapshot();
  return status === "loading" || status === "playing" || status === "paused";
}

// Opt in by installing the private backup utility separately. Only the desktop
// window that owns the updater lock starts it. No preferences enter the bundle.
async function startInstalledSettingsBackup(host: LocalHost) {
  const path = `${host.home}/.agents/t3-settings/settings.py`;
  if (!(await programExists(host, path))) return;
  await startProgram(
    host,
    { threadId: ThreadId.make("private-settings-backup"), terminalId: "private-settings-backup" },
    path,
    { T3_PRIVATE_PREFERENCES: "watch" },
  );
}

/** Called only by Load now. Never queue a load for a later check. */
export async function loadInterface() {
  const host = localHost();
  if (!host || host.version !== APP_VERSION || !interfaceStatus.get().refresh) return false;
  await startProgram(host, LOAD_TERMINAL, `${host.home}/${UPDATER}`, {
    T3_INTERFACE_MODE: "load",
    T3_INTERFACE_VERSION: host.version,
  });
  return true;
}

/** Keeps this interface matching the T3 it runs in, and ready for the T3 that comes next. */
export function matchInterfaceToApp() {
  let runner = false;
  let nextCheck = 0;
  let checkedBackup = false;
  let hasUpdater: boolean | undefined;
  let started: { readonly version: string; readonly at: number; count: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;

  const run = async (host: LocalHost, mode: "prepare" | "apply", version: string) => {
    const count = started?.version === version ? started.count + 1 : 1;
    started = { version, at: Date.now(), count };
    await startProgram(host, TERMINAL, `${host.home}/${UPDATER}`, {
      ...(mode === "prepare" ? await repairSettings(host) : {}),
      T3_INTERFACE_MODE: mode,
      T3_INTERFACE_VERSION: version,
    });
  };

  /** Looks, shows, and does the next thing; the time to wait before looking again. */
  const look = async (): Promise<number> => {
    const host = localHost();
    if (!host) return CONNECT_EVERY_MS;
    // An interface that came without its updater says nothing and holds no update.
    hasUpdater ??= await programExists(host, `${host.home}/${UPDATER}`);
    if (!hasUpdater) return LOOK_EVERY_MS * 20;
    if (runner && isElectron && !checkedBackup) {
      checkedBackup = true;
      void startInstalledSettingsBackup(host).catch(() => {
        console.warn("Could not start the optional settings backup.");
      });
    }
    const pending = await pendingUpdate();
    const status = pending === null && host.version === APP_VERSION ? null : await told();
    const plan = interfaceUpdatePlan({
      built: APP_VERSION,
      running: host.version,
      pending,
      status,
      now: Date.now() / 1_000,
    });
    const version = plan.target;
    if (started && Date.now() - started.at > SILENT_RETRY_MS) started = undefined;
    const mine = started?.version === version ? started : undefined;
    const silent =
      mine !== undefined &&
      mine.count >= SILENT_STARTS &&
      status?.version !== version &&
      Date.now() - mine.at >= FIRST_WORD_MS;
    interfaceStatus.show(
      silent && plan.notice
        ? {
            kind: "unreachable",
            version: plan.notice.version,
            behind: plan.notice.behind,
            message: NO_WORD,
          }
        : plan.notice,
    );
    // Keep the next T3 update's status file and terminal independent of this check.
    const matching = host.version === APP_VERSION;
    const waiting =
      matching &&
      (await programExists(host, `${host.home}/.agents/t3-interface.refresh/index.html`).catch(
        () => false,
      ));
    interfaceStatus.refreshReady(waiting);
    if (!runner) return LOOK_EVERY_MS;
    if (matching && plan.action === "none" && Date.now() >= nextCheck) {
      nextCheck = Date.now() + CHECK_EVERY_MS;
      // Older updaters reject "check" safely. Their "refetch" would reload the window.
      await startProgram(host, REFRESH_TERMINAL, `${host.home}/${UPDATER}`, {
        T3_INTERFACE_MODE: "check",
        T3_INTERFACE_VERSION: host.version,
      });
      return FOLLOW_EVERY_MS;
    }
    if (version === null) return LOOK_EVERY_MS;
    switch (plan.action) {
      case "wait":
        return FOLLOW_EVERY_MS;
      case "none":
        // The updater has said its last word; its terminal is closed.
        if (mine) await stopProgram(host, TERMINAL).catch(() => {});
        started = undefined;
        return LOOK_EVERY_MS;
      case "reload":
        window.location.reload();
        return LOOK_EVERY_MS;
      case "prepare":
        if (mine && Date.now() - mine.at < FIRST_WORD_MS) return FOLLOW_EVERY_MS;
        if (silent) return LOOK_EVERY_MS;
        await run(host, "prepare", version);
        return FOLLOW_EVERY_MS;
      case "apply": {
        // The swap reloads the window. T3 keeps a typed draft through that, but not a reading.
        if (await reading()) return QUIET_EVERY_MS;
        if (mine && Date.now() - mine.at < FIRST_WORD_MS) return FOLLOW_EVERY_MS;
        interfaceStatus.expectUpdated({ version, from: APP_VERSION, off: status?.off ?? [] });
        await run(host, "apply", version);
        // T3 reloads its window when the folder changes. Where nothing does, "applied" does.
        await sleep(RELOAD_AFTER_MS);
        return FOLLOW_EVERY_MS;
      }
    }
  };

  const tick = async () => {
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    // Anything unforeseen is looked at again later, never in a tight loop.
    const wait = await look().catch(() => LOOK_EVERY_MS);
    busy = false;
    timer = setTimeout(() => void tick(), wait);
  };

  // What this build was made without does not change while it is in use.
  void fetch("/build.json", { cache: "no-store" })
    .then((response) => (response.ok ? response.text() : ""))
    .then((text) => interfaceStatus.builtWithout(parseBuiltWithout(text)))
    .catch(() => {});
  if (navigator.locks)
    void navigator.locks.request(LOCK, () => {
      runner = true;
      void tick();
      // Held for as long as this window lives; another window takes over when it closes.
      return new Promise(() => {});
    });
  else runner = true;
  // T3 says at once when it finds or downloads an update; the matching build is fetched then.
  // It also says every step of a download, which changes nothing here.
  let seen: string | null = null;
  window.desktopBridge?.onUpdateState((state) => {
    const pending = pendingAppUpdate(state);
    if (pending === seen) return;
    seen = pending;
    void tick();
  });
  void tick();
}
