import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { hostReportsMoveBlockers, threadCanMoveNow } from "@t3tools/client-runtime/state/peerLinks";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { CheckIcon, FileIcon, MonitorIcon, PaperclipIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useAddProjectTargets } from "~/hooks/useAddProjectTargets";
import { useEnvironments } from "~/state/environments";
import { offersLinkedEnvironmentsAtom, peerLinkEnvironment } from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import { canMoveThreadsAtom, openThreadHandoffDialog } from "~/state/threadHandoff";
import { openAddProjectToMachine } from "../AddProjectToMachineDialog";
import type { EnvironmentOption } from "../BranchToolbar.logic";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { composerFloatingLayerProps } from "./composerEventScope";
import { draftChoices, moveAction } from "./machineChoice";

interface DraftHosts {
  project: EnvironmentProject | null;
  options: readonly EnvironmentOption[];
  change: (id: EnvironmentId) => void;
}

export function draftHosts(
  project: EnvironmentProject | null,
  options: readonly EnvironmentOption[],
  change: (id: EnvironmentId) => void,
): DraftHosts {
  return { project, options, change };
}

export interface MachineChoice extends DraftHosts {
  shell: EnvironmentThreadShell | null;
  hasActiveSubagents: boolean;
  locked: boolean;
  draft: boolean;
}

export function machineMenu(
  hosts: DraftHosts,
  shell: EnvironmentThreadShell | null,
  hasActiveSubagents: boolean,
  locked: boolean,
  route: "draft" | "server",
): MachineChoice {
  return { ...hosts, shell, hasActiveSubagents, locked, draft: route === "draft" };
}

export function machineItem(
  choice: MachineChoice | undefined,
  thread: ScopedThreadRef,
  busy: boolean,
) {
  return choice ? <ComposerMachine choice={choice} thread={thread} busy={busy} /> : null;
}

function ComposerMachine({
  choice,
  thread,
  busy,
}: {
  choice: MachineChoice;
  thread: ScopedThreadRef;
  busy: boolean;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const current = environments.find((env) => env.environmentId === thread.environmentId);
  const allowed = useAtomValue(canMoveThreadsAtom(thread.environmentId));
  const { shell, draft, locked, hasActiveSubagents } = choice;
  const machine = current?.label ?? thread.environmentId;
  const waiting = shell?.source.handoffBlocked;
  const reason = (() => {
    if (current?.connection.phase !== "connected") return gt`Machine disconnected`;
    if (hasActiveSubagents) return gt`Finish or stop subagents first`;
    if (threadRuntimeIsActive(shell?.runtime) || waiting) {
      return gt`Wait for the thread and queued runs to finish`;
    }
    if (busy) return gt`Finish the current operation first`;
    if (draft) return locked ? gt`Workspace locked or secret attached` : null;
    if (!allowed || !hostReportsMoveBlockers(current.serverConfig)) {
      return gt`Check machine updates and link permissions`;
    }
    if (!shell || !threadCanMoveNow(shell)) return gt`This thread cannot move right now`;
    return null;
  })();
  if (draft && reason === null) {
    return (
      <MenuSub>
        <MenuSubTrigger>
          <MonitorIcon />
          <T>Machine</T>
        </MenuSubTrigger>
        <MenuSubPopup {...composerFloatingLayerProps}>
          <DraftMachines choice={choice} id={thread.environmentId} />
        </MenuSubPopup>
      </MenuSub>
    );
  }
  const open = moveAction(thread, reason, openThreadHandoffDialog);
  return (
    <MenuItem disabled={!open} onClick={open}>
      <MonitorIcon />
      <span className="flex max-w-64 flex-col">
        <T>Machine…</T>
        <span className="text-muted-foreground text-xs">
          {reason ?? gt`Move from ${{ machine }}, then send`}
        </span>
      </span>
    </MenuItem>
  );
}

function DraftMachines({ choice, id }: { choice: MachineChoice; id: EnvironmentId }) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const { project, options, change } = choice;
  const addable = useAddProjectTargets(project, options);
  const offered = useAtomValue(offersLinkedEnvironmentsAtom(id));
  const links = useEnvironmentQuery(
    offered ? peerLinkEnvironment.list({ environmentId: id, input: {} }) : null,
  );
  const rows = draftChoices(
    environments.map(({ environmentId, label, connection }) => ({
      environmentId,
      label,
      connected: connection.phase === "connected",
    })),
    links.data?.links ?? [],
    options,
    addable,
  );
  const hints: Record<string, string> = {
    add: gt`Add project…`,
    offline: gt`Disconnected`,
    missing: gt`Project unavailable`,
    connect: gt`Connect in Settings first`,
    unreachable: gt`Offline`,
    expired: gt`Link expired`,
  };
  return (
    <>
      {rows.map(({ environmentId, label, action }) => (
        <MenuItem
          key={environmentId}
          disabled={action !== "choose" && action !== "add"}
          onClick={() => {
            if (action === "choose") change(environmentId);
            if (action === "add" && project) {
              openAddProjectToMachine({
                projectRef: scopeProjectRef(project.environmentId, project.id),
                targetEnvironmentId: environmentId,
              });
            }
          }}
        >
          {environmentId === id ? <CheckIcon /> : <MonitorIcon />}
          <span className="max-w-48 truncate">{label}</span>
          <span className="text-muted-foreground text-xs">{hints[action]}</span>
        </MenuItem>
      ))}
      {links.error ? <MenuItem disabled>{links.error}</MenuItem> : null}
    </>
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

// T3 normally skips the menu entirely when only the file picker is available.
export function filesMenu(machine: ReactNode, pick: () => void, label: string) {
  return (
    <Menu>
      <MenuTrigger
        render={<Button type="button" variant="ghost" size="icon-sm" aria-label={label} />}
      >
        <PaperclipIcon />
      </MenuTrigger>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        <MenuItem onClick={pick}>
          <FileIcon />
          <T>Files…</T>
        </MenuItem>
        {machine}
      </MenuPopup>
    </Menu>
  );
}
