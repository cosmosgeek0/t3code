import { useAtomValue } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { FileTextIcon } from "lucide-react";
import { type ReactNode, use, useEffect, useState } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { isMacPlatform } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { projectEnvironment } from "~/state/projects";
import { environmentSession, sessionHasScope } from "~/state/session";
import { openAgentFile } from "../files/FilePreviewDialog";
import { rulesProjectAtom } from "../sidebar/AgentRulesFile";
import { HiddenThreadContext } from "./backgroundThread";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";

const LABEL = "Notes";

interface NotesSource {
  environmentId: EnvironmentId;
  cwd: string;
  exists: (relativePath: string, signal: AbortSignal) => Promise<boolean>;
}

export const notesSourceAtom = Atom.make((get): NotesSource | null => {
  const project = get(rulesProjectAtom);
  if (!project || !isMacPlatform(navigator.platform)) return null;
  const { environmentId, cwd } = project;
  if (get(environmentPresentations.connectionPhaseAtom(environmentId)) !== "connected") return null;
  const session = get(environmentSession.sessionStateAtom(environmentId));
  if (!sessionHasScope(session, AuthFilesystemReadScope)) return null;
  // Unrelated project updates must not restart the file check.
  const previous = Option.getOrNull(get.self<NotesSource | null>());
  if (previous?.environmentId === environmentId && previous.cwd === cwd) return previous;
  return {
    environmentId,
    cwd,
    async exists(relativePath: string, signal: AbortSignal) {
      const input = { cwd, relativePath, allowMissing: true };
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({ environmentId, input }),
        { refresh: true, reportFailure: false, signal },
      );
      return result._tag === "Success" && result.value.exists !== false;
    },
  };
});

export function contextWithNotes(
  context: ReactNode,
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  if (!context) return null;
  return (
    <>
      {context}
      <ThreadNotes key={threadId} thread={{ environmentId, threadId }} />
    </>
  );
}

function ThreadNotes({ thread }: { thread: ScopedThreadRef }) {
  const source = useAtomValue(notesSourceAtom);
  const hidden = use(HiddenThreadContext);
  const { document } = useOwnerWindow();
  const name = thread.threadId.replace(/[^A-Za-z0-9._-]/gu, "_");
  const relativePath = `memory/${name}.md`;
  const local = source?.environmentId === thread.environmentId;
  const [found, setFound] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watch for agent-created files only while the details card and its window are visible
  useEffect(() => {
    if (!source || !local || hidden) return;
    let timer: ReturnType<typeof setTimeout>;
    let request: AbortController | undefined;
    function stop() {
      clearTimeout(timer);
      request?.abort();
    }
    const check = () => {
      stop();
      if (document.hidden) return;
      request = new AbortController();
      const { signal } = request;
      void source.exists(relativePath, signal).then((exists) => {
        if (signal.aborted) return;
        setFound(exists);
        timer = setTimeout(check, 30_000);
      });
    };
    document.addEventListener("visibilitychange", check);
    check();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", check);
    };
  }, [document, hidden, local, relativePath, source]);

  if (!source || !local || !found || hidden) return null;
  const path = `${source.cwd}/${relativePath}`;
  return (
    <ThreadDetailsControl size="xs" variant="ghost" onClick={() => openAgentFile(thread, path)}>
      <FileTextIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
      <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>{LABEL}</span>
    </ThreadDetailsControl>
  );
}
