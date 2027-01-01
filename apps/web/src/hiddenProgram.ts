import {
  type AtomCommand,
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isElectron } from "./env";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { readEnvironment, readPrimaryEnvironmentId } from "./state/environments";
import { filesystemEnvironment } from "./state/filesystem";
import { readEnvironmentScope } from "./state/session";
import { terminalEnvironment } from "./state/terminal";

/**
 * Programs this interface keeps on the user's computer, outside T3 so that updates leave them
 * alone, are run by T3 as the program of a terminal no thread shows: no shell starts and nothing
 * is typed. Each has a terminal of its own, so starting it again replaces it, and T3 ends it.
 */
export interface HiddenTerminal {
  readonly threadId: ThreadId;
  readonly terminalId: string;
}

/** The T3 on this computer, when it is the one this interface talks to and may open terminals. */
export interface LocalHost {
  readonly environmentId: EnvironmentId;
  readonly home: string;
  readonly cwd: string;
  /** The version of T3 itself. */
  readonly version: string;
}

export function localHost(): LocalHost | null {
  const environmentId = readPrimaryEnvironmentId();
  const config = environmentId ? readEnvironment(environmentId)?.serverConfig : null;
  const here = isElectron || ["127.0.0.1", "localhost"].includes(window.location.hostname);
  const home = config?.homeDirectory?.replace(/\/+$/, "");
  if (!environmentId || !config || !home || !here) return null;
  if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return null;
  return { environmentId, home, cwd: config.cwd, version: config.environment.serverVersion };
}

async function run<W, A, E>(command: AtomCommand<W, A, E>, input: W) {
  const result = await runAtomCommand(appAtomRegistry, command, input, { reportFailure: false });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
}

/** Whether `path` is a file on `host`. T3 cannot say whether it may be run. */
export async function programExists(host: LocalHost, path: string): Promise<boolean> {
  const found = await executeAtomQuery(
    appAtomRegistry,
    filesystemEnvironment.getMetadata({
      environmentId: host.environmentId,
      input: { paths: [path] },
    }),
    { refresh: true, reportFailure: false, signal: AbortSignal.timeout(5_000) },
  );
  return found._tag === "Success" && found.value.entries[0]?.kind === "file";
}

/** Ends what runs in `terminal` and closes it. */
export function stopProgram(host: LocalHost, terminal: HiddenTerminal) {
  return run(terminalEnvironment.close, {
    environmentId: host.environmentId,
    input: { ...terminal, deleteHistory: true },
  });
}

/** Runs the file at `path` in `terminal` in place of whatever ran there, with `env` added. */
export async function startProgram(
  host: LocalHost,
  terminal: HiddenTerminal,
  path: string,
  env: Readonly<Record<string, string>>,
) {
  await stopProgram(host, terminal).catch(() => {});
  await run(terminalEnvironment.open, {
    environmentId: host.environmentId,
    input: {
      ...terminal,
      cwd: host.cwd,
      // T3 runs this file in place of a shell when it may be run.
      env: { ...env, T3CODE_TERMINAL_SHELL: path },
    },
  });
  // Given a file it may not run, T3 starts the user's shell in its place. This ends that shell;
  // the programs themselves read nothing from the terminal.
  await run(terminalEnvironment.write, {
    environmentId: host.environmentId,
    input: { ...terminal, data: " exit\r" },
  }).catch(() => {});
}
