import { useAtomValue } from "@effect/atom-react";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope, AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import { ProjectWriteFileError } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";
import { useMemo } from "react";

import { isElectron } from "~/env";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironment } from "~/state/environments";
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

// Pin both operations to this computer, independent of the thread and its workspace.
export function useAgentRulesFile(): RulesFile | null {
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const cwd = useEnvironment(environmentId)?.serverConfig?.homeDirectory;
  const read = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const write = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  return useMemo<RulesFile | null>(() => {
    if (!isElectron || !environmentId || !cwd || !read || !write) return null;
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
  }, [environmentId, cwd, read, write]);
}
