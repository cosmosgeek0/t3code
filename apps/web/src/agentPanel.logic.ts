import {
  resolveSideThreadOpenTarget,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { SideThreadOpenTarget } from "@t3tools/contracts/settings";

export function agentPanelTarget(
  host: ScopedThreadRef,
  child: ScopedThreadRef,
  preference: SideThreadOpenTarget,
  intent: SideThreadOpenIntent,
) {
  const local = host.environmentId === child.environmentId;
  const target = resolveSideThreadOpenTarget({
    preference,
    intent,
    panelAvailable: !local || host.threadId !== child.threadId,
  });
  return target === "main" ? "main" : local ? "thread" : "linked-thread";
}
