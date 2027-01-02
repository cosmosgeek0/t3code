import { useAtomValue } from "@effect/atom-react";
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
import { useEnvironmentConnected } from "~/state/environments";
import { environmentPresentations } from "~/state/presentation";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentScope } from "~/state/session";

export interface RulesFile {
  read: () => Promise<string | null>;
  write: (edit: {
    contents: string;
    ifRevisions: string[];
  }) => Promise<"saved" | "changed" | "failed">;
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
  const cwd = get(homeAtom);
  if (!environmentId || !cwd) return null;
  const target = { cwd, relativePath: ".agents/AGENTS.md" };
  return {
    async read() {
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({ environmentId, input: { ...target, allowMissing: true } }),
        { refresh: true, reportFailure: false },
      );
      if (result._tag === "Failure" || result.value.truncated || result.value.exists === false)
        return null;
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
      return Schema.is(ProjectWriteFileError)(error) && error.failure === "changed_on_disk"
        ? "changed"
        : "failed";
    },
  };
});

export function useAgentRulesFile(): RulesFile | null {
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const connected = useEnvironmentConnected(environmentId);
  const read = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const write = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const file = useAtomValue(fileAtom);
  return isElectron && connected && read && write ? file : null;
}
