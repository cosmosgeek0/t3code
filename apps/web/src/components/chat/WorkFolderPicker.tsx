import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { FolderIcon, CheckIcon, MonitorIcon, ArrowUpIcon, FolderOpenIcon } from "lucide-react";
import { useRef, useState } from "react";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { draftHasUnsentWork } from "~/lib/draftHasUnsentWork";
import { moveDraftToProject } from "~/lib/moveDraftToProject";
import { newProjectId } from "~/lib/utils";
import { useProjects, waitForProject } from "~/state/entities";
import { isLocalEnvironmentDisabled } from "~/localEnvironment";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import "./headlineFolder.css";
import { desktopLocalBackendId } from "~/connection/desktopLocal";
import { readLocalApi } from "~/localApi";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import {
  ensureBrowseDirectoryPath,
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { ComposerControl } from "./ComposerControl";
import { composerFloatingLayerProps } from "./composerEventScope";
import { workFolders, canPickNatively, parentFolder } from "./workFolder";
import { toastManager } from "../ui/toast";

export function stripIndicator(layout: string, draftId: DraftId | undefined) {
  return layout === "composer" && draftId
    ? { activeEnvironment: null, canPickEnvironment: false }
    : {};
}

export function draftMenus(
  draftId: DraftId | undefined,
  project: EnvironmentProject,
  locked: boolean,
) {
  return draftId ? (
    <DraftMenus key={draftId} project={project} draftId={draftId} locked={locked} />
  ) : null;
}

export function DraftMenus({
  project,
  draftId,
  locked,
}: {
  project: EnvironmentProject;
  draftId: DraftId;
  locked: boolean;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const projects = useProjects();
  const start = useNewThreadHandler();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const update = useAtomCommand(projectEnvironment.update, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [browse, setBrowse] = useState<string | null>(null);
  const id = project.environmentId;
  const host = environments.find((e) => e.environmentId === id);
  const local = host ? desktopLocalBackendId(host.entry.target) : null;
  const primary = usePrimaryEnvironmentId();
  const native = canPickNatively(
    id,
    primary,
    local,
    !!window.desktopBridge && !isLocalEnvironmentDisabled(),
  );
  const machineName = host?.label ?? gt`Machine`;
  const folderName = project.isScratch ? gt`No folder` : project.title;
  const blocked = locked
    ? gt`This workspace is locked or has a secret attached.`
    : busy
      ? gt`Opening folder…`
      : null;
  const setError = (title: string) => {
    toastManager.add({ type: "error", title });
  };
  const choose = async (
    machine: EnvironmentId,
    target: EnvironmentProject | "scratch" | "native" | { path: string },
  ) => {
    if (pending.current || locked || !readEnvironmentScope(machine, AuthOrchestrationOperateScope))
      return;
    pending.current = true;
    setBusy(true);
    try {
      let destination: EnvironmentProject;
      if (target === "native" || (typeof target === "object" && "path" in target)) {
        const path =
          target === "native"
            ? await readLocalApi()?.dialogs.pickFolder(
                local ? { targetEnvironmentId: local } : undefined,
              )
            : target.path;
        if (!path) return;
        const existing = findProjectByPath(
          projects.filter((p) => p.environmentId === machine),
          path,
        );
        if (existing) {
          if (existing.archivedAt != null) {
            const restored = await update({
              environmentId: machine,
              input: { projectId: existing.id, archived: false },
            });
            if (restored._tag === "Failure") {
              setError(gt`Could not reopen this folder.`);
              return;
            }
          }
          destination = existing;
        } else {
          const result = await create({
            environmentId: machine,
            input: {
              projectId: newProjectId(),
              title: inferProjectTitleFromPath(path),
              workspaceRoot: path,
              createWorkspaceRootIfMissing: false,
              defaultModelSelection: null,
            },
          });
          if (result._tag === "Failure") {
            setError(gt`Could not add this folder.`);
            return;
          }
          destination = await waitForProject(scopeProjectRef(machine, result.value.id), 3000).catch(
            () => ({ ...result.value, environmentId: machine }),
          );
        }
      } else if (target === "scratch") {
        const scratch = await openScratchProject(machine);
        if (!scratch) return;
        destination = scratch;
      } else destination = target;
      if (
        destination.environmentId !== machine ||
        !readEnvironmentScope(machine, AuthOrchestrationOperateScope)
      ) {
        setError(gt`Reconnect to this machine and try again.`);
        return;
      }
      const store = useComposerDraftStore.getState();
      const session = store.getDraftSession(draftId);
      if (!session || session.promotedTo) {
        setError(gt`This draft has already closed.`);
        return;
      }
      if (draftHasUnsentWork(draftId)) {
        if (!moveDraftToProject(draftId, destination)) {
          setError(gt`This draft cannot move. Check for attached secrets.`);
          return;
        }
        store.setDraftThreadContext(draftId, {
          environmentSelection: "manual",
          loadBalancedEnvironmentId: null,
        });
      } else {
        const opened = await start(scopeProjectRef(machine, destination.id), {
          environmentSelection: "manual",
          ...(session.group ? { group: session.group } : {}),
        });
        if (!opened) {
          setError(gt`Could not start a chat here.`);
          return;
        }
        store.setDraftThreadContext(opened.draftId, { runtimeMode: session.runtimeMode });
      }
    } catch {
      setError(gt`Could not open this folder. Check the connection and try again.`);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const machineLabel = gt`Machine · ${{ machineName }}`;
  const folderLabel = gt`Folder · ${{ folderName }}`;
  return (
    <>
      <Menu>
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              disabled={!!blocked}
              render={
                <ComposerControl
                  size="xs"
                  data-composer-context-control
                  aria-label={machineLabel}
                />
              }
            />
          }
          label={blocked ?? machineLabel}
        >
          <MonitorIcon aria-hidden className="size-3" />
          <ComposerContextLabel>{machineName}</ComposerContextLabel>
        </SharedTooltipTrigger>
        <MenuPopup align="start" {...composerFloatingLayerProps}>
          {environments.map((e) => (
            <MenuItem
              key={e.environmentId}
              disabled={
                e.connection.phase !== "connected" ||
                !readEnvironmentScope(e.environmentId, AuthOrchestrationOperateScope)
              }
              onClick={() => {
                if (e.environmentId === id) void choose(id, project);
                else void choose(e.environmentId, "scratch");
              }}
            >
              {e.environmentId === id ? <CheckIcon /> : <MonitorIcon />}
              {e.label}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
      <Menu
        onOpenChange={(open) => {
          if (!open) setBrowse(null);
        }}
      >
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              disabled={!!blocked}
              render={
                <ComposerControl
                  size="xs"
                  data-work-folder
                  data-composer-context-control
                  aria-label={folderLabel}
                />
              }
            />
          }
          label={blocked ?? folderLabel}
        >
          <FolderIcon aria-hidden className="size-3" />
          <ComposerContextLabel>{folderName}</ComposerContextLabel>
        </SharedTooltipTrigger>
        <MenuPopup align="start" {...composerFloatingLayerProps}>
          {browse === null ? (
            <>
              {workFolders(projects, id).map((p) => (
                <MenuItem key={p.id} onClick={() => void choose(id, p)}>
                  {p.id === project.id ? <CheckIcon /> : <FolderIcon />}
                  {p.title}
                </MenuItem>
              ))}
              <MenuItem
                closeOnClick={native}
                onClick={() => {
                  if (native) void choose(id, "native");
                  else setBrowse(host?.serverConfig?.homeDirectory ?? "~/");
                }}
              >
                <FolderOpenIcon />
                <T>Open a folder…</T>
              </MenuItem>
              <MenuItem
                disabled={!scratchWorkspaceRootFor(id)}
                onClick={() => void choose(id, "scratch")}
              >
                {project.isScratch ? <CheckIcon /> : <FolderIcon />}
                <T>No folder</T>
              </MenuItem>
            </>
          ) : (
            <Browse
              key={browse}
              machine={id}
              path={browse}
              go={setBrowse}
              select={(path) => void choose(id, { path })}
            />
          )}
        </MenuPopup>
      </Menu>
    </>
  );
}

function Browse({
  machine,
  path,
  go,
  select,
}: {
  machine: EnvironmentId;
  path: string;
  go: (path: string | null) => void;
  select: (path: string) => void;
}) {
  const gt = useGT();
  const access = useFilesystemReadAccess(machine);
  const query = useEnvironmentQuery(
    access.canReadFiles
      ? filesystemEnvironment.browse({
          environmentId: machine,
          input: { partialPath: ensureBrowseDirectoryPath(path) },
        })
      : null,
  );
  const here = query.data?.parentPath;
  const up = here ? parentFolder(here) : null;
  return (
    <>
      <MenuItem closeOnClick={false} onClick={() => go(null)}>
        <FolderIcon />
        <T>Back to projects</T>
      </MenuItem>
      {here && up && up !== here ? (
        <MenuItem closeOnClick={false} onClick={() => go(up)}>
          <ArrowUpIcon />
          <T>Up one folder</T>
        </MenuItem>
      ) : null}
      {here ? (
        <MenuItem onClick={() => select(here)}>
          <CheckIcon />
          {gt`Open ${{ here }}`}
        </MenuItem>
      ) : (
        <MenuItem disabled>{access.error ?? query.error ?? gt`Loading folders…`}</MenuItem>
      )}
      {query.data?.entries.map((e) => (
        <MenuItem key={e.fullPath} closeOnClick={false} onClick={() => go(e.fullPath)}>
          <FolderIcon />
          {e.name}
        </MenuItem>
      ))}
    </>
  );
}
