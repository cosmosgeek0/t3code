import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, type ReactNode } from "react";

import { remoteAgentHosts } from "./agentPanel";
import WorkflowThreadPane from "./components/workflows/WorkflowThreadPane";
import type { LinkedThreadSurface } from "./linkedThreadSurface";
import { useQuietThreadShell } from "./state/entities";
import { useEnvironmentConnected } from "./state/environments";

export function useConnectedAgentPane(
  props: { panelRef: ScopedThreadRef; surface: LinkedThreadSurface },
  header?: (title: string) => ReactNode,
) {
  const { panelRef, surface } = props;
  const connected = useEnvironmentConnected(surface.environmentId);
  const ref = scopeThreadRef(surface.environmentId, surface.threadId);
  const shell = useQuietThreadShell(connected ? ref : null);
  const key = scopedThreadKey(ref);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the owning panel for nested agent clicks while this tab is mounted
  useEffect(() => {
    if (!connected) return;
    remoteAgentHosts.set(key, panelRef);
    return () => {
      if (remoteAgentHosts.get(key) === panelRef) remoteAgentHosts.delete(key);
    };
  }, [connected, key, panelRef]);
  if (!connected) return null;
  return (
    <>
      {header?.(shell?.title ?? surface.title ?? surface.label)}
      <WorkflowThreadPane viaEnvironmentId={surface.viaEnvironmentId} threadRef={ref} />
    </>
  );
}
