import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { APP_BASE_NAME, APP_VERSION } from "./branding";
import { toastManager } from "./components/ui/toast";
import {
  type LocalHost,
  localHost,
  programExists,
  startProgram,
  stopProgram,
} from "./hiddenProgram";
import {
  type InterfaceUpdateAttempt,
  type InterfaceUpdateStatus,
  interfaceUpdateStep,
  parseInterfaceUpdateAttempt,
  parseInterfaceUpdateStatus,
} from "./interfaceUpdate.logic";

/**
 * This interface is a folder outside T3, so a T3 update leaves it as it was: built for the
 * version before. When it finds itself in a T3 of another version it has its updater, a program
 * in the same folder, fetch the build for that version and swap the folder. See
 * ember/interface_update.py.
 */
const TERMINAL = { threadId: ThreadId.make("interface-update"), terminalId: "interface-update" };
const UPDATER = ".agents/t3-interface/ember/interface_update.py";
const STATUS_URL = "/interface-update.json";
// Kept for this launch of T3 only: a new launch may try again.
const ATTEMPT_KEY = "t3code:interface-update:v1";
const START_AFTER_MS = 10_000;
const LOOK_EVERY_MS = 30_000;
const STATUS_EVERY_MS = 3_000;
// GitHub may have to build the interface first, which takes minutes.
const FETCH_LIMIT_MS = 25 * 60_000;
const SWAP_LIMIT_MS = 60_000;
const QUIET_EVERY_MS = 5_000;
const RELOAD_AFTER_MS = 5_000;
// The updater's words are English, and so are these; they stay out of T3's translation files.
const NO_WORD = "The updater did not finish in time.";
const notMatched = (version: string, why: string) =>
  `This interface was built for version ${APP_VERSION} and could not be matched to ${version}. ${why}`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const remember = (attempt: InterfaceUpdateAttempt) =>
  window.sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));

async function status(version: string): Promise<InterfaceUpdateStatus | null> {
  try {
    const response = await fetch(`${STATUS_URL}?at=${Date.now()}`, { cache: "no-store" });
    return response.ok ? parseInterfaceUpdateStatus(await response.text(), version) : null;
  } catch {
    return null;
  }
}

/** Runs the updater in `mode` for `host`'s version; its last word, or null when none came in time. */
async function update(host: LocalHost, mode: "prepare" | "apply", limit: number) {
  const started = Date.now() / 1_000;
  await startProgram(host, TERMINAL, `${host.home}/${UPDATER}`, {
    T3_INTERFACE_MODE: mode,
    T3_INTERFACE_VERSION: host.version,
  });
  try {
    for (const deadline = Date.now() + limit; Date.now() < deadline;) {
      await sleep(STATUS_EVERY_MS);
      const told = await status(host.version);
      // The file may still hold what an earlier run said; only this run's last word counts.
      if (told && told.time >= started - 5 && told.state !== "working") return told;
    }
    return null;
  } finally {
    await stopProgram(host, TERMINAL).catch(() => {});
  }
}

function gaveUp(version: string, why: string) {
  remember({ version, state: "failed" });
  const description = notMatched(version, why);
  toastManager.add({ type: "warning", title: APP_BASE_NAME, description, timeout: 30_000 });
  return true;
}

/** Does the next thing about a mismatch; true once nothing more is to be done in this launch. */
async function match(host: LocalHost): Promise<boolean> {
  const version = host.version;
  const kept = parseInterfaceUpdateAttempt(window.sessionStorage.getItem(ATTEMPT_KEY));
  const step = interfaceUpdateStep(APP_VERSION, version, kept);
  if (step === "match" || step === "settled") return true;
  // An interface that came without its updater does not update itself.
  if (!(await programExists(host, `${host.home}/${UPDATER}`))) return true;
  let ready = step === "apply";
  if (!ready) {
    remember({ version, state: "working" });
    const told = await update(host, "prepare", FETCH_LIMIT_MS);
    // "current": the folder already holds the matching build, and only this page is old.
    if (told?.state !== "ready" && told?.state !== "current")
      return gaveUp(version, told?.message ?? NO_WORD);
    ready = told.state === "ready";
    remember({ version, state: ready ? "ready" : "applied" });
  }
  if (ready) {
    // The swap reloads the window. T3 keeps a typed draft through that, but not a reading.
    const { readAloudController } = await import("./speech/readAloud");
    const reading = () => {
      const { status } = readAloudController.getSnapshot();
      return status === "loading" || status === "playing" || status === "paused";
    };
    while (reading()) await sleep(QUIET_EVERY_MS);
    const told = await update(host, "apply", SWAP_LIMIT_MS);
    if (told?.state !== "applied") return gaveUp(version, told?.message ?? NO_WORD);
    remember({ version, state: "applied" });
  }
  // T3 reloads its window when the folder changes. Where nothing does, the page does it itself.
  setTimeout(() => window.location.reload(), RELOAD_AFTER_MS);
  return true;
}

/** Keeps this interface matching the T3 it runs in, without anyone asking. */
export function matchInterfaceToApp() {
  let busy = false;
  const look = async () => {
    const host = busy ? null : localHost();
    if (!host) return;
    busy = true;
    try {
      // Anything unforeseen ends this launch's attempt: it is never a loop.
      const settled = await match(host).catch(() => gaveUp(host.version, NO_WORD));
      if (settled) clearInterval(timer);
    } finally {
      busy = false;
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  // Long after startup, which it must not slow down.
  setTimeout(() => {
    timer = setInterval(() => void look(), LOOK_EVERY_MS);
    void look();
  }, START_AFTER_MS);
}
