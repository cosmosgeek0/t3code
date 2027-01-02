import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthFilesystemReadScope, AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isProviderNativeSubagentThread } from "@t3tools/contracts/orchestrationV2";

import { isElectron } from "~/env";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { readEnvironment, readEnvironmentProviders } from "~/state/environments";
import { filesystemEnvironment } from "~/state/filesystem";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope } from "~/state/session";

export type Quotation = { kind: "answer" | "selection" | "message"; text: string };
export type ReferenceTarget = { id: ThreadId; name: string; description: string };
const encoder = new TextEncoder();

// Do not dispatch a message. Web dispatch belongs to the user and retains a transcript.
// The local provider hook takes only its own file on the next supported activity.
export function referenceDestination(
  source: ScopedThreadRef,
  thread: EnvironmentThreadShell,
  driver: string | undefined,
) {
  return (
    thread.environmentId === source.environmentId &&
    thread.id !== source.threadId &&
    thread.id.length <= 252 &&
    !thread.archivedAt &&
    !thread.deletedAt &&
    !thread.handoff &&
    !thread.linkOrigin &&
    !thread.delegatedFrom &&
    !isProviderNativeSubagentThread(thread.source) &&
    (driver === "codex" || driver === "claudeAgent")
  );
}

export function quotationSize(quote: Quotation) {
  return encoder.encode(JSON.stringify(quote.text)).length;
}
export const SHARE_LIMIT = 128 * 1024;

export async function referenceFile(quote: Quotation, recipient: ThreadId, sourceName: string) {
  if (
    !recipient ||
    recipient.length > 252 ||
    !quote.text.trim() ||
    quotationSize(quote) > SHARE_LIMIT
  )
    return null;
  const title = Array.from(sourceName.trim()).slice(0, 110).join("") || "T3";
  const contents = JSON.stringify({
    version: 1,
    recipient,
    // Keep the installed reader protocol. A sent message is a quotation too.
    kind: quote.kind === "message" ? "selection" : quote.kind,
    source: quote.kind === "message" ? "Sent message · " + title : title,
    text: quote.text,
  });
  if (encoder.encode(contents).length > 160 * 1024) return null;
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(recipient));
  const key = Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
  return { relativePath: `${key}.${Date.now()}.${randomUUID()}.json`, contents };
}

export type ShareOutcome = "queued" | "unavailable" | "missing" | "failed";

export async function queueReference(
  from: ScopedThreadRef,
  target: ReferenceTarget,
  quote: Quotation,
): Promise<ShareOutcome> {
  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  if (
    !isElectron ||
    !environmentId ||
    environmentId !== from.environmentId ||
    !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
    !readEnvironmentScope(environmentId, AuthFilesystemWriteScope)
  )
    return "unavailable";
  const home = readEnvironment(environmentId)?.serverConfig?.homeDirectory;
  if (!home) return "unavailable";
  const folder = `${home}/.agents/memory-hooks`;
  const cwd = `${folder}/references`;
  const check = await executeAtomQuery(
    appAtomRegistry,
    filesystemEnvironment.getMetadata({
      environmentId,
      input: { paths: [cwd, `${folder}/reference.py`, `${folder}/memory.py`] },
    }),
    { refresh: true, reportFailure: false, signal: AbortSignal.timeout(5000) },
  );
  if (
    check._tag === "Failure" ||
    check.value.entries[0]?.kind !== "directory" ||
    check.value.entries[1]?.kind !== "file" ||
    check.value.entries[2]?.kind !== "file"
  )
    return "missing";

  const sender = readThreadShell(from);
  const dest = readThreadShell({ environmentId, threadId: target.id });
  const driver = readEnvironmentProviders(environmentId)?.find(
    (p) => p.instanceId === dest?.providerInstanceId,
  )?.driver;
  if (
    !sender ||
    !dest ||
    !referenceDestination(from, dest, driver) ||
    target.name !== (dest.title.trim() || "Untitled thread")
  )
    return "unavailable";
  const file = await referenceFile(quote, target.id, sender.title);
  if (!file) return "failed";
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.writeFile,
    { environmentId, input: { cwd, ...file } },
    { label: "Share reference", reportFailure: false },
  );
  return result._tag === "Success" ? "queued" : "failed";
}
