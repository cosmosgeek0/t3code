import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AuthFilesystemReadScope, AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { isElectron } from "~/env";
import {
  nextFileRevealRequestId,
  rightPanelHostRef,
  type RightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentProjects, projectEnvironment } from "~/state/projects";
import { environmentSession, sessionHasScope } from "~/state/session";

interface RulesProject {
  environmentId: EnvironmentId;
  cwd: string;
  projectId: ProjectId;
  projectName: string;
}

const NAME = "AGENTS.md";

export const rulesProjectAtom = Atom.make((get): RulesProject | null => {
  if (!isElectron) return null;
  const id = get(localEnvironmentIdAtom);
  if (!id) return null;
  const home = get(environmentPresentations.presentationAtom(id))?.serverConfig?.homeDirectory;
  if (!home) return null;
  const cwd = `${home}/.agents`;
  const project = get(environmentProjects.projectsAtom).find(
    (entry) => entry.environmentId === id && entry.workspaceRoot === cwd,
  );
  if (!project) return null;
  return { environmentId: id, cwd, projectId: project.id, projectName: project.title };
});

export const agentRulesFileAtom = Atom.make((get) => {
  const project = get(rulesProjectAtom);
  if (!project) return null;
  const { environmentId, cwd } = project;
  if (get(environmentPresentations.connectionPhaseAtom(environmentId)) !== "connected") return null;
  const session = get(environmentSession.sessionStateAtom(environmentId));
  if (!sessionHasScope(session, AuthFilesystemReadScope)) return null;
  if (!sessionHasScope(session, AuthFilesystemWriteScope)) return null;
  const input = { cwd, relativePath: NAME };
  const file = get(projectEnvironment.readFile({ environmentId, input }));
  if (file._tag !== "Success" || file.value.readOnly || file.value.truncated) return null;
  return project;
});

// A remote chat can have its own file with the identical absolute path.
export function rulesTabPath(project: RulesProject, host: EnvironmentId) {
  const prefix = host === project.environmentId ? "" : "local:";
  return `${prefix}${project.cwd}/${NAME}`;
}

// Only change the file's workspace. Selection and comments still go to the hosting chat.
export function useRulesTabProps(
  surface: RightPanelSurface,
  host: EnvironmentId,
  pending: (path: string, value: boolean) => void,
) {
  const file = surface.kind === "file" && !surface.attachment ? surface : null;
  return useAgentDialog(file, host, pending);
}

export function useAgentDialog(
  file: { readonly relativePath: string } | null,
  host: EnvironmentId,
  pending: (path: string, value: boolean) => void,
) {
  const project = useAtomValue(rulesProjectAtom);
  if (!project || !file) return {};
  const path = file.relativePath;
  const local = host === project.environmentId && path.startsWith(`${project.cwd}/`);
  const relativePath = local ? path.slice(project.cwd.length + 1) : NAME;
  const notes = local && /^memory\/[A-Za-z0-9._-]+\.md$/.test(relativePath);
  if (!notes && path !== rulesTabPath(project, host)) return {};
  return {
    ...project,
    relativePath,
    onPendingChange: (_path: string, value: boolean) => pending(path, value),
  };
}

type FileDialog = {
  readonly threadKey: string;
  readonly value: {
    readonly relativePath: string;
    readonly line: number | undefined;
    readonly revealRequestId: number;
  };
};

// These explicit dialog actions are independent of the preference for ordinary chat links.
export function agentFileOpener(dialog: Atom.Writable<FileDialog | null>) {
  return (thread: ScopedThreadRef, relativePath: string) => {
    const host = rightPanelHostRef(thread);
    useRightPanelStore.getState().markUserAction(host);
    appAtomRegistry.set(dialog, {
      threadKey: scopedThreadKey(host),
      value: { relativePath, line: undefined, revealRequestId: nextFileRevealRequestId() },
    });
  };
}
