import type { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { agentPanelTarget } from "./agentPanel.logic";
import { getClientSettings } from "./hooks/useSettings";
import { rightPanelHostRef, useRightPanelStore } from "./rightPanelStore";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { readThreadShell } from "./state/entities";
import { readEnvironment } from "./state/environments";
import { environmentThreadDetails } from "./state/threads";
import { buildThreadRouteParams } from "./threadRoutes";
import { isThreadPoppedOut } from "./threadPopoutStore";

// Only route thread clicks back to this host. Terminal and file actions belong to the remote machine.
export const remoteAgentHosts = new Map<string, ScopedThreadRef>();

export function isAgentLink(panel: ScopedThreadRef | null, ref: ScopedThreadRef) {
  const shell = readThreadShell(ref);
  if (shell?.delegatedFrom || shell?.lineage.relationshipToParent === "subagent") return true;
  if (!panel) return false;
  // Idle children can be missing from the shell. The parent still knows its delegates.
  const detail = appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(panel))?.projection;
  if (!detail) return false;
  return detail.subagents.some((agent) =>
    agent.remoteChild
      ? scopedThreadKey(agent.remoteChild) === scopedThreadKey(ref)
      : panel.environmentId === ref.environmentId && agent.childThreadId === ref.threadId,
  );
}

export function openAgentPanel(
  panel: Partial<ScopedThreadRef> | null,
  ref: ScopedThreadRef,
  intent: SideThreadOpenIntent = "primary",
  known = false,
  title?: string | null,
) {
  if (!panel?.environmentId || !panel.threadId) return false;
  const source = { environmentId: panel.environmentId, threadId: panel.threadId };
  if (!known && !isAgentLink(source, ref)) return false;
  const host = remoteAgentHosts.get(scopedThreadKey(source)) ?? rightPanelHostRef(source);
  if (isThreadPoppedOut(host)) return false;
  const target = agentPanelTarget(host, ref, getClientSettings().sideThreadOpenTarget, intent);
  if (target === "main") return false;
  const store = useRightPanelStore.getState();
  if (target === "thread") {
    store.openThread(host, ref.threadId);
  } else {
    store.openLinkedThread(host, {
      viaEnvironmentId: source.environmentId,
      environmentId: ref.environmentId,
      threadId: ref.threadId,
      label: readEnvironment(ref.environmentId)?.label ?? ref.environmentId,
      title: title ?? readThreadShell(ref)?.title ?? null,
    });
  }
  return true;
}

export function openAgentChip(
  event: React.MouseEvent,
  panel: ScopedThreadRef | null,
  ref: ScopedThreadRef,
  navigate: ReturnType<typeof useNavigate>,
) {
  if (event.button !== 0 || event.shiftKey || event.altKey) return false;
  if (!isAgentLink(panel, ref)) return false;
  event.preventDefault();
  const intent = event.metaKey || event.ctrlKey ? "alternate" : "primary";
  if (!openAgentPanel(panel, ref, intent, true)) {
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  }
  return true;
}

export function handleAgentRow(
  event: React.MouseEvent,
  panel: ScopedThreadRef | null,
  ref: ScopedThreadRef,
  main: (ref: ScopedThreadRef) => void,
) {
  if (event.shiftKey || !isAgentLink(panel, ref)) return false;
  event.preventDefault();
  if (event.metaKey || event.ctrlKey || !openAgentPanel(panel, ref, "primary", true)) main(ref);
  return true;
}
