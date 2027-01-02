import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope, AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import { ProjectWriteFileError } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import { isElectron } from "~/env";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { projectEnvironment } from "~/state/projects";
import { environmentSession, sessionHasScope } from "~/state/session";

const isWriteError = Schema.is(ProjectWriteFileError);

export interface RulesFile {
  read: () => Promise<string | null>;
  write: (edit: {
    contents: string;
    ifRevisions: string[];
  }) => Promise<"saved" | "changed" | "unregistered" | "failed">;
}

// The home path stays stable across unrelated server configuration changes.
const homeAtom = Atom.make((get) => {
  const id = get(localEnvironmentIdAtom);
  if (!id) return null;
  return get(environmentPresentations.presentationAtom(id))?.serverConfig?.homeDirectory;
});

// Pin both operations to this computer, independent of the thread and its workspace.
const fileAtom = Atom.make((get): RulesFile | null => {
  const environmentId = get(localEnvironmentIdAtom);
  const home = get(homeAtom);
  if (!environmentId || !home) return null;
  const target = { cwd: `${home}/.agents`, relativePath: "AGENTS.md" };
  return {
    async read() {
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({ environmentId, input: { ...target, allowMissing: true } }),
        { refresh: true, reportFailure: false },
      );
      if (result._tag === "Failure") return null;
      const { truncated, exists, readOnly } = result.value;
      if (truncated || exists === false || readOnly) return null;
      return result.value.contents;
    },
    async write(edit) {
      const result = await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.writeFile,
        { environmentId, input: { ...target, ...edit } },
        { label: "Save agent rules", reportFailure: false },
      );
      if (result._tag === "Success") return "saved";
      const error = squashAtomCommandFailure(result);
      if (!isWriteError(error)) return "failed";
      if (error.failure === "workspace_path_outside_root") return "unregistered";
      return error.failure === "changed_on_disk" ? "changed" : "failed";
    },
  };
});

export const agentRulesFileAtom = Atom.make((get) => {
  if (!isElectron) return null;
  const id = get(localEnvironmentIdAtom);
  if (!id || get(environmentPresentations.connectionPhaseAtom(id)) !== "connected") return null;
  const session = get(environmentSession.sessionStateAtom(id));
  if (!sessionHasScope(session, AuthFilesystemReadScope)) return null;
  if (!sessionHasScope(session, AuthFilesystemWriteScope)) return null;
  return get(fileAtom);
});
