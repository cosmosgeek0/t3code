import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthTerminalReadScope,
} from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { isElectron } from "../../env";
import {
  localHost,
  programExists,
  startProgram,
  stopProgram,
  type LocalHost,
} from "../../hiddenProgram";
import { isMacPlatform, randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironment } from "../../state/environments";
import { readEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";

interface LocalFile {
  path: string;
  bytes: number;
}

export interface TrashPreview {
  folder: { path: string; bytes: number | null; shared: number; blocked: boolean } | null;
  attachments: readonly LocalFile[];
}

export interface TrashSelection {
  folder: boolean;
  uploads: boolean;
}

export interface TrashSession {
  preview: TrashPreview;
  prepare: () => Promise<void>;
  move: (selected: TrashSelection) => Promise<void>;
  close: () => Promise<void>;
}

export function localTrashHost(ref: ScopedThreadRef): LocalHost | null {
  if (!isElectron || !isMacPlatform(navigator.platform)) return null;
  const host = localHost();
  if (!host || host.environmentId !== ref.environmentId) return null;
  const config = readEnvironment(host.environmentId)?.serverConfig;
  if (
    config?.environment.platform.os !== "darwin" ||
    config.scratchWorkspaceRoot !== `${host.home}/.t3/scratch`
  )
    return null;
  return readEnvironmentScope(host.environmentId, AuthFilesystemReadScope) &&
    readEnvironmentScope(host.environmentId, AuthFilesystemWriteScope) &&
    readEnvironmentScope(host.environmentId, AuthTerminalReadScope)
    ? host
    : null;
}

// One private, short-lived terminal per dialog. All paths come from the helper, never from the page.
export async function openChatTrash(host: LocalHost, ref: ScopedThreadRef): Promise<TrashSession> {
  const path = `${host.home}/.agents/t3-interface/ember/chat_trash.py`;
  if (!(await programExists(host, path))) throw new Error("Missing cleanup helper");
  const terminal = {
    threadId: ThreadId.make("chat-trash-" + randomUUID()),
    terminalId: "trash",
  };
  const { environmentId } = host;
  const stream = terminalEnvironment.observe({ environmentId, input: terminal });
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    clearTimeout(expiry);
    return stopProgram(host, terminal).catch(() => {});
  };

  async function reply(marker: string, timeout: number) {
    let unsubscribe: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Cleanup timed out")), timeout);
        unsubscribe = appAtomRegistry.subscribe(
          stream,
          (result) => {
            if (!AsyncResult.isSuccess(result)) return;
            const text = result.value.output.chunks.map((chunk) => chunk.data).join("");
            const line = text
              .split("\n")
              .slice(0, -1)
              .find((row) => row.startsWith(marker));
            if (line) resolve(line.slice(marker.length).trim());
            else if (text.includes("T3_REFUSED")) reject(new Error("Cleanup refused"));
          },
          { immediate: true },
        );
      });
    } finally {
      clearTimeout(timer);
      unsubscribe?.();
    }
  }

  async function send(action: string, marker: string) {
    if (localTrashHost(ref)?.home !== host.home) throw new Error("Local permissions changed");
    const result = await runAtomCommand(
      appAtomRegistry,
      terminalEnvironment.write,
      {
        environmentId,
        input: { ...terminal, data: `#${action}\r` },
      },
      { reportFailure: false },
    );
    if (result._tag === "Failure" || (await reply(marker, 60_000)) !== "true")
      throw new Error("Cleanup did not finish");
  }

  try {
    await startProgram(host, terminal, path, { T3_CLEAN_THREAD: ref.threadId });
    const preview: TrashPreview = JSON.parse(await reply("T3_PREVIEW ", 13_000));
    // A window can navigate away in the middle of the delete operation.
    expiry = setTimeout(() => void close(), 305_000);
    return {
      preview,
      prepare: async () => {
        await send("prepare", "T3_READY ");
        clearTimeout(expiry);
        expiry = setTimeout(() => void close(), 305_000);
      },
      move: ({ folder, uploads }) =>
        send(folder ? (uploads ? "trash-both" : "trash-folder") : "trash-uploads", "T3_DONE "),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
