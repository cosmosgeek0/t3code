import { useAtomValue } from "@effect/atom-react";
import { FileTextIcon } from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { openAgentFile } from "../files/FilePreviewDialog";
import { agentRulesFileAtom, rulesTabPath } from "./AgentRulesFile";

const TITLE = "Agent rules";
type ItemProps = { icon: ReactNode; label: string; onClick: () => void };

export function AgentRules({ Item }: { Item: ComponentType<ItemProps> }) {
  const target = useThreadRouteTarget();
  // Home renders a draft ChatView. Its dialog belongs to the draft's thread, not its URL id.
  const draft = useComposerDraftStore((store) => {
    if (target?.kind !== "draft") return null;
    return store.getDraftSession(target.draftId) ?? store.getPromotedDraftRedirect(target.draftId);
  });
  const ref = target?.kind === "server" ? target.threadRef : draft;
  const project = useAtomValue(agentRulesFileAtom);
  if (!ref || !project) return null;
  const open = () => {
    const path = rulesTabPath(project, ref.environmentId);
    openAgentFile(ref, path);
  };
  return <Item icon={<FileTextIcon />} label={TITLE} onClick={open} />;
}
