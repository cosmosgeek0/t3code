import {
  type AtomCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isElectron } from "../env";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readPrimaryEnvironmentId } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";

/**
 * Ember speaks for ChatGPT, which T3's own engine cannot. It lives outside T3, so updates leave
 * it alone. T3 runs it as the program of a terminal no thread shows: no shell starts and nothing
 * is typed. The terminal is always the same one, so a new start replaces the old, and T3 ends it.
 */
const TERMINAL = { threadId: ThreadId.make("ember-read-aloud"), terminalId: "ember-read-aloud" };
/** Where Ember is installed, under the home folder of the T3 that runs it. */
const HELPER = ".agents/t3-ember/ember_helper.py";
const START_TIMEOUT_MS = 10_000;
// Python takes about this long to start, and asking sooner only fills the console with refusals.
const FIRST_LOOK_MS = 400;

interface Ember {
  readonly url: string;
  readonly key: string;
}
let ember: Promise<Ember> | undefined;

async function run<W, A, E>(command: AtomCommand<W, A, E>, input: W) {
  const result = await runAtomCommand(appAtomRegistry, command, input, { reportFailure: false });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
}

const call = (helper: Ember, path: string, init: RequestInit) =>
  fetch(`${helper.url}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${helper.key}`, "content-type": "application/json" },
  });

/** T3's Codex provider instances, which Ember turns into accounts as T3's Codex driver would. */
function codexInstances() {
  const environmentId = readPrimaryEnvironmentId();
  const config = environmentId
    ? appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))
    : null;
  return Object.fromEntries(
    Object.entries(config?.settings.providerInstances ?? {}).filter(
      ([, instance]) => instance.driver === "codex",
    ),
  );
}

async function start(): Promise<Ember> {
  const environmentId = readPrimaryEnvironmentId();
  const config = environmentId
    ? appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))
    : null;
  // Ember answers on this computer only, so the T3 that starts it must run here too.
  const here = isElectron || ["127.0.0.1", "localhost"].includes(window.location.hostname);
  const home = config?.homeDirectory?.replace(/\/+$/, "");
  if (
    !environmentId ||
    !config ||
    !home ||
    !here ||
    !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
  )
    throw new Error("ChatGPT read aloud needs T3 Code running on this Mac.");
  // The port is chosen here, so nothing has to be read back from the terminal.
  const helper = {
    url: `http://127.0.0.1:${49_152 + (crypto.getRandomValues(new Uint16Array(1))[0]! % 16_000)}`,
    key: `${randomUUID()}${randomUUID()}`,
  };
  const close = () =>
    run(terminalEnvironment.close, { environmentId, input: { ...TERMINAL, deleteHistory: true } });
  await close().catch(() => {});
  try {
    await run(terminalEnvironment.open, {
      environmentId,
      input: {
        ...TERMINAL,
        cwd: config.cwd,
        env: {
          // T3 runs this file in place of a shell when it is there and may be run.
          T3CODE_TERMINAL_SHELL: `${home}/${HELPER}`,
          T3_EMBER_PORT: new URL(helper.url).port,
          T3_EMBER_KEY: helper.key,
          T3_EMBER_ORIGIN: window.location.origin,
        },
      },
    });
    const deadline = Date.now() + START_TIMEOUT_MS;
    await new Promise((resolve) => setTimeout(resolve, FIRST_LOOK_MS));
    while (Date.now() < deadline) {
      const ready = await call(helper, "/ready", { signal: AbortSignal.timeout(1_000) }).then(
        (response) => response.ok,
        () => false,
      );
      if (ready) return helper;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  } catch {
    // Reported below, as every other way of not starting is.
  }
  await close().catch(() => {});
  throw new Error("ChatGPT read aloud could not start its helper on this Mac.");
}

/** The reason Ember itself gave for not speaking, such as `signed-out`; undefined for other errors. */
export function emberRefusal(error: unknown) {
  return error instanceof Error && "ember" in error && typeof error.ember === "string"
    ? error.ember
    : undefined;
}

/**
 * Asks Ember to speak `text`, starting it when it is not running. Ember ends itself when it has
 * been idle, and T3 ends it when another window starts its own, so one lost answer starts it anew.
 */
export async function emberSpeak(
  input: { readonly text: string; readonly reading: string; readonly account?: string },
  signal: AbortSignal,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const starting = (ember ??= start());
    const forget = () => {
      if (ember === starting) ember = undefined;
    };
    const helper = await starting.catch((cause: unknown) => {
      forget();
      throw cause;
    });
    let response: Response;
    try {
      response = await call(helper, "/speak", {
        method: "POST",
        body: JSON.stringify({ ...input, instances: codexInstances() }),
        signal,
      });
    } catch (cause) {
      forget();
      if (signal.aborted || attempt > 0) throw cause;
      continue;
    }
    if (response.ok && response.body) return response;
    const problem: unknown = await response.json().catch(() => null);
    const told = (key: string) =>
      typeof problem === "object" && problem !== null && key in problem
        ? (problem as Record<string, unknown>)[key]
        : undefined;
    const message = told("message");
    const reason = told("error");
    throw Object.assign(
      new Error(
        typeof message === "string"
          ? message
          : "ChatGPT could not generate speech. Try again later.",
      ),
      { ember: typeof reason === "string" ? reason : "unavailable" },
    );
  }
}
