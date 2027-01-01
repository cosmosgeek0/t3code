import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";

interface Machine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function draftChoices(
  environments: readonly (Machine & { connected: boolean })[],
  links: readonly Pick<PeerLinkSummary, "environmentId" | "label" | "status">[],
  available: readonly Machine[],
  addable: readonly Machine[],
) {
  const rows = environments.map(({ environmentId, label, connected }) => {
    const action = !connected
      ? "offline"
      : available.some((env) => env.environmentId === environmentId)
        ? "choose"
        : addable.some((env) => env.environmentId === environmentId)
          ? "add"
          : "missing";
    return { environmentId, label, action };
  });
  for (const link of links) {
    if (rows.some((row) => row.environmentId === link.environmentId)) continue;
    rows.push({
      environmentId: link.environmentId,
      label: link.label,
      action: link.status === "reachable" ? "connect" : link.status,
    });
  }
  return rows;
}

export function moveAction(
  thread: ScopedThreadRef,
  blocked: string | null,
  open: (ref: ScopedThreadRef) => void,
) {
  return blocked === null ? () => open(thread) : undefined;
}
