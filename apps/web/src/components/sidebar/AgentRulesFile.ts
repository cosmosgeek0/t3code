import { useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope, AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { isElectron } from "~/env";
import type { RightPanelSurface } from "~/rightPanelStore";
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
  const project = useAtomValue(rulesProjectAtom);
  if (!project || surface.kind !== "file" || surface.attachment) return {};
  const path = rulesTabPath(project, host);
  if (surface.relativePath !== path) return {};
  return {
    ...project,
    relativePath: NAME,
    onPendingChange: (_path: string, value: boolean) => pending(path, value),
  };
}
