import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { FolderIcon, FolderPlusIcon, MonitorIcon, ClockIcon } from "lucide-react";
import { useRef, useState } from "react";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { draftHasUnsentWork } from "~/lib/draftHasUnsentWork";
import { moveDraftToProject } from "~/lib/moveDraftToProject";
import { newProjectId } from "~/lib/utils";
import { useProjects, waitForProject } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel } from "../ui/dialog";
import { Input } from "../ui/input";
import { composerFloatingLayerProps } from "./composerEventScope";
import { defaultFolder, validFolder, workFolders } from "./workFolder";

export function WorkFolderPicker({
  initialMachine = null,
  draftId,
  onClose,
}: {
  initialMachine?: EnvironmentId | null;
  draftId?: DraftId;
  onClose: (picked: boolean) => void;
}) {
  const gt = useGT();
  const [machine, setMachine] = useState(initialMachine);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [edited, setEdited] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const { environments } = useEnvironments();
  const projects = useProjects();
  const start = useNewThreadHandler();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const host = environments.find((e) => e.environmentId === machine);
  const label = host?.label ?? gt`this machine`;
  const allowed = useEnvironmentScope(machine, AuthOrchestrationOperateScope);
  const ready = allowed && host?.connection.phase === "connected";
  const config = host?.serverConfig;
  const os = config?.environment.platform.os ?? "unknown";
  const path = edited ?? defaultFolder(os, config?.homeDirectory, name);
  const changeMachine = (id: EnvironmentId | null) => {
    setMachine(id);
    setName("");
    setEdited(null);
    setError("");
    setCreating(false);
  };
  const choose = async (target: EnvironmentProject | "new" | "scratch") => {
    if (!machine || !ready || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      let project: EnvironmentProject;
      if (target === "new") {
        if (!validFolder(os, name, path)) return;
        const projectId = newProjectId();
        const result = await create({
          environmentId: machine,
          input: {
            projectId,
            title: name.trim(),
            workspaceRoot: path.trim(),
            createWorkspaceRootIfMissing: true,
            defaultModelSelection: null,
          },
        });
        if (result._tag === "Failure") {
          setError(
            gt`Could not add this folder. Check the path and your permission to write there.`,
          );
          return;
        }
        project = await waitForProject(scopeProjectRef(machine, result.value.id), 3000).catch(
          () => ({ ...result.value, environmentId: machine }),
        );
      } else if (target === "scratch") {
        const scratch = await openScratchProject(machine);
        if (!scratch) {
          setError(gt`Could not open a temporary folder here.`);
          return;
        }
        project = scratch;
      } else project = target;
      if (
        project.environmentId !== machine ||
        !readEnvironmentScope(machine, AuthOrchestrationOperateScope)
      ) {
        setError(gt`Reconnect to this machine and try again.`);
        return;
      }
      const store = useComposerDraftStore.getState();
      const session = draftId ? store.getDraftSession(draftId) : null;
      if (draftId && (!session || session.promotedTo)) {
        setError(gt`This draft has already closed.`);
        return;
      }
      if (draftId && draftHasUnsentWork(draftId)) {
        if (!moveDraftToProject(draftId, project)) {
          setError(gt`This draft cannot move. Check for attached secrets.`);
          return;
        }
        store.setDraftThreadContext(draftId, {
          environmentSelection: "manual",
          loadBalancedEnvironmentId: null,
        });
      } else {
        const opened = await start(scopeProjectRef(machine, project.id), {
          environmentSelection: "manual",
          ...(session?.group ? { group: session.group } : {}),
        });
        if (!opened) {
          setError(gt`Could not start a chat here.`);
          return;
        }
        if (session)
          store.setDraftThreadContext(opened.draftId, { runtimeMode: session.runtimeMode });
      }
      onClose(true);
    } catch {
      setError(gt`Could not open this folder. Check the connection and try again.`);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const row = "flex w-full items-center justify-start gap-2 text-left";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) onClose(false);
      }}
    >
      <DialogPopup {...composerFloatingLayerProps} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {machine === null
              ? gt`Choose a machine`
              : creating
                ? gt`New folder on ${{ label }}`
                : gt`Choose a folder on ${{ label }}`}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel className="grid gap-1">
          {machine === null ? (
            environments.map((e) => {
              const available =
                e.connection.phase === "connected" &&
                readEnvironmentScope(e.environmentId, AuthOrchestrationOperateScope);
              return (
                <Button
                  key={e.environmentId}
                  variant="ghost"
                  className={row}
                  disabled={!available}
                  onClick={() => changeMachine(e.environmentId)}
                >
                  <MonitorIcon />
                  {e.label}
                  {!available && gt` (unavailable)`}
                </Button>
              );
            })
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="justify-self-start"
                disabled={busy}
                onClick={() => {
                  if (creating) {
                    setCreating(false);
                    setError("");
                  } else changeMachine(null);
                }}
              >
                {creating ? gt`Back to folders` : gt`Change machine`}
              </Button>
              {!ready ? (
                <p>
                  <T>Reconnect to this machine to choose a folder.</T>
                </p>
              ) : creating ? (
                <form
                  className="grid gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    void choose("new");
                  }}
                >
                  <label className="grid gap-1 text-sm">
                    <T>Folder name</T>
                    <Input value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label className="grid gap-1 text-sm">
                    <T>Full path</T>
                    <Input
                      dir="ltr"
                      value={path}
                      disabled={busy}
                      onChange={(e) => setEdited(e.target.value)}
                    />
                  </label>
                  <p className="text-xs text-muted-foreground">
                    <T>If the folder already exists, this chat will use it.</T>
                  </p>
                  <Button type="submit" disabled={busy || !validFolder(os, name, path)}>
                    <T>Create and use folder</T>
                  </Button>
                </form>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    className={row}
                    disabled={busy}
                    onClick={() => setCreating(true)}
                  >
                    <FolderPlusIcon />
                    <T>New folder…</T>
                  </Button>
                  <Button
                    variant="ghost"
                    className={row}
                    disabled={busy || !scratchWorkspaceRootFor(machine)}
                    onClick={() => void choose("scratch")}
                  >
                    <ClockIcon />
                    <T>No folder (temporary)</T>
                  </Button>
                  {workFolders(projects, machine).map((project) => (
                    <Button
                      key={project.id}
                      variant="ghost"
                      className={row + " h-auto py-2"}
                      disabled={busy}
                      onClick={() => void choose(project)}
                    >
                      <FolderIcon />
                      <span className="grid min-w-0">
                        <span className="truncate">{project.title}</span>
                        <span className="whitespace-normal break-all text-xs text-muted-foreground">
                          {project.workspaceRoot}
                        </span>
                      </span>
                    </Button>
                  ))}
                </>
              )}
            </>
          )}
          {busy && (
            <p role="status">
              <T>Opening folder…</T>
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
