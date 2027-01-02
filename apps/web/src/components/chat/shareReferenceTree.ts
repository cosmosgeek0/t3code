import { threadLinkMatcher } from "@t3tools/client-runtime/thread-link-picker";
import {
  threadFollowsConnection,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { referenceDestination, type ReferenceTarget } from "./shareReference";

export type ShareChat = ReferenceTarget & {
  parentId: ThreadId | null;
  kind: "fork" | "subagent" | null;
  current: boolean;
  working: boolean;
  provider: string;
  pinnedKey?: string | null;
};

export function shareChat(
  source: ScopedThreadRef,
  thread: EnvironmentThreadShell,
  driver: string | undefined,
  project: string | undefined,
): ShareChat | null {
  const current = thread.id === source.threadId && thread.environmentId === source.environmentId;
  if (!current && !referenceDestination(source, thread, driver)) return null;
  const provider = driver === "codex" ? "Codex" : driver === "claudeAgent" ? "Claude" : "";
  const parentId =
    thread.forkedFrom?.type === "run" ? thread.forkedFrom.threadId : thread.lineage.parentThreadId;
  return {
    id: thread.id,
    name: thread.title.trim() || "Untitled thread",
    parentId: thread.parentMoved ? null : (parentId ?? null),
    kind: thread.lineage.relationshipToParent,
    current,
    working: threadFollowsConnection(thread) || thread.remoteWorking === true,
    pinnedKey: thread.pinnedAt ? (thread.pinOrderKey ?? "") : null,
    provider,
    description: [provider, project].filter(Boolean).join(" · "),
  };
}

export type ShareBranch = {
  chat: ShareChat;
  children: ShareBranch[];
  path: string;
  subtitle: string;
  activePath: boolean;
  matched: boolean;
};

function rank(chat: ShareChat) {
  if (chat.pinnedKey != null) return 0;
  if (chat.working && !chat.current) return 1;
  if (chat.current) return 2;
  if (chat.kind === "subagent") return 5;
  return /^\d+$/.test(chat.name) ? 3 : 4;
}

// Targets arrive newest first. Preserve that order within each group, with the
// active conversations and personal forks above background tasks.
export function shareBranches(chats: readonly ShareChat[], query: string) {
  const nodes = new Map<ThreadId, ShareBranch>();
  for (const chat of chats) {
    nodes.set(chat.id, {
      chat,
      children: [],
      matched: true,
      path: chat.name,
      subtitle: chat.provider,
      activePath: chat.current,
    });
  }
  const roots: ShareBranch[] = [];
  for (const node of nodes.values()) {
    const parent = node.chat.parentId && nodes.get(node.chat.parentId);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const matches = threadLinkMatcher(query);
  const seen = new Set<ThreadId>();
  function visit(siblings: ShareBranch[], prefix: string): ShareBranch[] {
    const counts = new Map<string, number>();
    for (const { chat } of siblings) counts.set(chat.name, (counts.get(chat.name) ?? 0) + 1);
    const visible: ShareBranch[] = [];
    for (const node of siblings) {
      const { chat } = node;
      if (seen.has(chat.id)) continue;
      seen.add(chat.id);
      const duplicate = (counts.get(chat.name) ?? 0) > 1;
      if (duplicate)
        node.subtitle = [chat.description, chat.id.slice(-6)].filter(Boolean).join(" · ");
      const label = duplicate ? chat.name + " (" + node.subtitle + ")" : chat.name;
      node.path = prefix ? prefix + " / " + label : label;
      node.children = visit(node.children, node.path);
      node.matched = !chat.current && !!matches(chat.name + " " + chat.description);
      if (node.children.length === 0 && !node.matched) continue;
      node.activePath ||= node.children.some((child) => child.activePath);
      visible.push(node);
    }
    return visible.sort((left, right) => {
      const a = left.chat,
        b = right.chat;
      return (
        rank(a) - rank(b) ||
        (a.pinnedKey ?? "").localeCompare(b.pinnedKey ?? "") ||
        (rank(a) === 3 ? Number(a.name) - Number(b.name) : 0)
      );
    });
  }
  const result = visit(roots, "");
  // A stale or cyclic parent link must not make an otherwise reachable chat vanish.
  for (const node of nodes.values()) if (!seen.has(node.chat.id)) result.push(...visit([node], ""));
  return result;
}
