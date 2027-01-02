import { useAtomValue } from "@effect/atom-react";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import {
  hostReportsMoveBlockers,
  threadCanMoveNow,
  threadCanChangeProject,
} from "@t3tools/client-runtime/state/peerLinks";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { FolderIcon, MonitorIcon } from "lucide-react";
import type { ComponentProps } from "react";
import type { DraftId } from "~/composerDraftStore";
import {
  RuntimeModeLimitsTargetContext,
  type RuntimeModeLimitsTarget,
} from "~/state/runtimeModeLimits";
import { useEnvironments } from "~/state/environments";
import { canMoveThreadsAtom, openThreadHandoffDialog } from "~/state/threadHandoff";
import { canMoveThreadWorkspaceAtom, openThreadWorkspaceDialog } from "~/state/threadWorkspace";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ComposerControl } from "./ComposerControl";
import { ComposerFooterModeControls } from "./ComposerFooterControls";
import { DraftMenus } from "./WorkFolderPicker";
import { moveAction } from "./machineChoice";

export interface MachineChoice {
  project: EnvironmentProject | null;
  draftId: DraftId | null;
  shell: EnvironmentThreadShell | null;
  hasActiveSubagents: boolean;
  locked: boolean;
}

export function workMenu(
  project: EnvironmentProject | null,
  draftId: DraftId | null,
  shell: EnvironmentThreadShell | null,
  hasActiveSubagents: boolean,
  locked: boolean,
): MachineChoice {
  return { project, draftId, shell, hasActiveSubagents, locked };
}

type Access = ComponentProps<typeof ComposerFooterModeControls>;

export function accessFor(
  runtimeMode: Access["runtimeMode"],
  runtimeModeOptions: Access["runtimeModeOptions"],
) {
  return (
    onRuntimeModeChange: Access["onRuntimeModeChange"],
    target: RuntimeModeLimitsTarget | null,
  ) => (
    <RuntimeModeLimitsTargetContext value={target}>
      <ComposerFooterModeControls
        size="xs"
        runtimeMode={runtimeMode}
        runtimeModeOptions={runtimeModeOptions}
        onRuntimeModeChange={onRuntimeModeChange}
      />
    </RuntimeModeLimitsTargetContext>
  );
}

export function workControls(
  choice: MachineChoice | undefined,
  thread: ScopedThreadRef,
  modes: React.ReactNode,
) {
  return (busy: boolean) =>
    choice ? (
      <WorkControls key={thread.threadId} choice={choice} thread={thread} busy={busy}>
        {modes}
      </WorkControls>
    ) : null;
}

function WorkControls({
  choice,
  thread,
  busy,
  children,
}: {
  choice: MachineChoice;
  thread: ScopedThreadRef;
  busy: boolean;
  children: React.ReactNode;
}) {
  const gt = useGT();

  const { environments } = useEnvironments();
  const current = environments.find((e) => e.environmentId === thread.environmentId);
  const allowed = useAtomValue(canMoveThreadsAtom(thread.environmentId));
  const movable = useAtomValue(canMoveThreadWorkspaceAtom(thread.environmentId));
  const { project, draftId, shell, hasActiveSubagents, locked } = choice;
  const reason =
    hasActiveSubagents ||
    threadRuntimeIsActive(shell?.runtime) ||
    shell?.source.handoffBlocked ||
    busy
      ? gt`Wait for this chat and its tasks to finish.`
      : draftId && locked
        ? gt`This workspace is locked or has a secret attached.`
        : !draftId && current?.connection.phase !== "connected"
          ? gt`Reconnect to this machine first.`
          : null;
  const machineReason =
    reason ??
    (!draftId &&
    (!allowed ||
      !current ||
      !hostReportsMoveBlockers(current.serverConfig) ||
      !shell ||
      !threadCanMoveNow(shell))
      ? gt`Check the machine link and permissions.`
      : null);
  const folderReason =
    reason ??
    (!draftId && (!movable || !shell || !threadCanChangeProject(shell))
      ? gt`This chat cannot move to another folder right now.`
      : null);
  const machine = current?.label ?? gt`Machine`;
  const folder =
    project?.environmentId !== thread.environmentId
      ? gt`Folder`
      : project.isScratch
        ? gt`No folder`
        : project.title;
  const machineLabel = gt`Machine · ${{ machine }}`;
  const folderLabel = gt`Folder · ${{ folder }}`;
  if (draftId && project)
    return (
      <div className="flex min-w-0 items-center gap-1">
        <DraftMenus project={project} draftId={draftId} locked={!!reason} />
        {children}
      </div>
    );
  const change = moveAction(thread, machineReason, openThreadHandoffDialog);
  return (
    <div className="@container flex min-w-0 items-center gap-1 px-2 pb-1 text-muted-foreground">
      <SharedTooltipTrigger
        render={<span className="inline-flex" />}
        label={machineReason ?? machineLabel}
      >
        <ComposerControl
          size="xs"
          aria-label={machineLabel}
          aria-description={machineReason ?? undefined}
          disabled={!!machineReason}
          onClick={change}
        >
          <MonitorIcon />
          <span className="hidden max-w-24 truncate @[25rem]:inline">{machine}</span>
        </ComposerControl>
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={<span className="inline-flex" />}
        label={folderReason ?? folderLabel}
      >
        <ComposerControl
          size="xs"
          aria-label={folderLabel}
          aria-description={folderReason ?? undefined}
          disabled={!!folderReason}
          onClick={() => openThreadWorkspaceDialog(thread, "project")}
        >
          <FolderIcon />
          <span className="hidden max-w-32 truncate @[25rem]:inline">{folder}</span>
        </ComposerControl>
      </SharedTooltipTrigger>
      <div className="flex @max-[25rem]:[&_[data-composer-control-label]]:sr-only">{children}</div>
    </div>
  );
}

export function OtherMachines({
  source,
  options,
}: {
  source: EnvironmentId;
  options: readonly { environmentId: EnvironmentId }[];
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  return (
    <>
      {environments.map(({ environmentId, label, connection }) => {
        if (source === environmentId) return null;
        if (options.some((item) => item.environmentId === environmentId)) return null;
        const connected = connection.phase === "connected";
        return (
          <p key={environmentId} className="text-muted-foreground text-xs">
            {label} · {connected ? gt`Link in Settings first` : gt`Disconnected`}
          </p>
        );
      })}
    </>
  );
}
