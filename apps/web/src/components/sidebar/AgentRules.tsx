import { useAtomValue } from "@effect/atom-react";
import { FileTextIcon } from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { useRightPanelStore } from "~/rightPanelStore";
import { agentRulesFileAtom, rulesTabPath } from "./AgentRulesFile";

const TITLE = "Agent rules";
type ItemProps = { icon: ReactNode; label: string; onClick: () => void };

export function AgentRules({ Item }: { Item: ComponentType<ItemProps> }) {
  const ref = useThreadRouteRef();
  const project = useAtomValue(agentRulesFileAtom);
  if (!ref || !project) return null;
  const open = () => {
    const path = rulesTabPath(project, ref.environmentId);
    useRightPanelStore.getState().openFile(ref, path, undefined, "kept");
  };
  return <Item icon={<FileTextIcon />} label={TITLE} onClick={open} />;
}
