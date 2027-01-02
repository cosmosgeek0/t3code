import { msg, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadFamilies } from "~/state/threads";
import { cn } from "~/lib/utils";
import { shareChat, shareBranches, type ShareBranch, type ShareChat } from "./shareReferenceTree";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  Bot,
  Check,
  MessageSquare,
  Share2,
  GitFork,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Info,
  Search,
  X,
} from "lucide-react";
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { isElectron } from "~/env";
import { captureAssistantTextSelection } from "~/lib/assistantTextSelection";
import { observeSelectionActions, resolveSelectionToolbarPosition } from "~/lib/selectionActions";
import { useDestinationThreadShells, useProjects } from "~/state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useThreadSearch } from "~/state/queries";
import type { ChatMessage } from "~/types";
import { Button } from "../ui/button";
import { InputGroup, InputGroupInput, InputGroupAddon } from "../ui/input-group";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";

import { usePortalContainer } from "../ui/portal-container";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import {
  queueReference,
  quotationSize,
  SHARE_LIMIT,
  type Quotation,
  type ReferenceTarget,
  type ShareOutcome,
} from "./shareReference";

const labels = {
  action: "Share",
  reply: msg("Share reply"),
  message: msg("Share message"),
  part: "Share selection",
  search: "Search chats and subagents…",
  to: "Choose a chat",
  help: "Shares a quote when the Mac chat next runs. Unread quotes expire after 24 hours. The recipient may retain what it reads.",
  preview: "Preview",
  about: "About sharing",
  running: "Running",
  current: "This chat",
  expand: "Expand",
  collapse: "Collapse",
  clear: "Clear search",
  limit: "This is too long to share. Select a shorter passage.",
  missing: "The local reference reader or memory hook is missing. Nothing was shared.",
  unavailable: "The destination changed or can’t receive references on this Mac.",
  failed: "Couldn’t verify delivery. Check the recipient before sharing again.",
  none: "No matching local Codex or Claude chats.",
  waiting: "Looking for chats…",
  cancel: "Cancel",
  queued: "Quote queued",
};

const receivers = new WeakMap<HTMLElement, (quote: Quotation) => void>();

function share(viewport: HTMLElement | null, quote: Quotation) {
  if (!viewport || !quote.text.trim()) return false;
  const open = receivers.get(viewport);
  if (!open) return false;
  open(quote);
  return true;
}

export function replyText(
  message: Pick<ChatMessage, "text">,
  lead: readonly Pick<ChatMessage, "text">[] | undefined,
) {
  return [...(lead ?? []), message]
    .map((part) => part.text)
    .filter((text) => text.trim())
    .join("\n\n");
}

export function ShareReply(
  props: { message: ChatMessage; lead: readonly ChatMessage[] | undefined } | { text: string },
) {
  const m = useMessages();
  const sent = "text" in props;
  if (
    !isElectron ||
    (sent
      ? !props.text.trim()
      : props.message.streaming || (!props.message.text.trim() && !props.lead?.length))
  )
    return null;
  const label = m(sent ? labels.message : labels.reply);
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          aria-label={label}
          onClick={(event) => {
            share(event.currentTarget.closest<HTMLElement>("[data-assistant-citation-viewport]"), {
              kind: sent ? "message" : "answer",
              text: sent ? props.text : replyText(props.message, props.lead),
            });
          }}
        />
      }
    >
      <Share2 className="size-3" />
    </SharedTooltipTrigger>
  );
}

export function ShareSelection({
  viewport,
  text,
  dismiss,
}: {
  viewport: HTMLElement | null;
  text: string;
  dismiss: () => void;
}) {
  if (!isElectron || !text.trim()) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={labels.part}
      onClick={() => {
        if (share(viewport, { kind: "selection", text })) {
          viewport?.ownerDocument.getSelection()?.removeAllRanges();
          dismiss();
        }
      }}
    >
      <Share2 aria-hidden />
      {labels.action}
    </Button>
  );
}

// Read Aloud only offers a menu for completed messages. Sharing must also work mid-answer.
type NativeMenu = boolean | ((messageId: string) => boolean);

export function referenceSelection(viewport: HTMLElement, nativeMenu: NativeMenu) {
  const selection = viewport.ownerDocument.getSelection();
  if (
    !selection ||
    selection.isCollapsed ||
    !selection.rangeCount ||
    !viewport.contains(selection.anchorNode) ||
    !viewport.contains(selection.focusNode)
  )
    return null;
  if (nativeMenu) {
    const captured = captureAssistantTextSelection(viewport, selection);
    const id = captured?.source.dataset.assistantCitationSource;
    if (id && (nativeMenu === true || nativeMenu(id))) return null;
  }
  const text = selection.toString();
  if (!text.trim()) return null;
  return { text, range: selection.getRangeAt(0) };
}

// Native selection can span separate replies and expanded work rows. T3 already
// pins those rows while scrolling. Use its normal menu for single-answer quotes.
function CrossRowSelection({
  viewport,
  nativeMenu,
}: {
  viewport: HTMLElement;
  nativeMenu: NativeMenu;
}) {
  const portal = usePortalContainer();
  const toolbar = useRef<HTMLDivElement>(null);
  const readSelection = useEffectEvent(() => referenceSelection(viewport, nativeMenu));
  const [capture, setCapture] = useState<{ text: string; x: number; y: number } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the viewport's native selection, including in detached windows.
  useEffect(() => {
    const doc = viewport.ownerDocument;
    const view = doc.defaultView;
    if (!view) return;
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbar.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onDismiss: () => setCapture(null),
      onSelection: (releaseX, touchClearance) => {
        const selected = readSelection();
        if (!selected) {
          setCapture(null);
          return;
        }
        const { text, range } = selected;
        const bounds = viewport.getBoundingClientRect();
        const rect = range.getBoundingClientRect();
        if (!text.trim() || rect.bottom < bounds.top || rect.top > bounds.bottom) {
          setCapture(null);
          return;
        }
        const placement = resolveSelectionToolbarPosition({
          bounds,
          selection: rect,
          anchorLeft: rect.left,
          releaseX,
          touchClearance,
          viewport: { width: view.innerWidth, height: view.innerHeight },
          size: { width: 105, height: 40 },
        });
        setCapture({ text, ...placement });
      },
    });
    doc.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      doc.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
    };
  }, [viewport]);
  if (!capture) return null;
  return createPortal(
    <div
      ref={toolbar}
      role="toolbar"
      aria-label={labels.part}
      className="fixed z-50 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      style={{ left: capture.x, top: capture.y }}
      onPointerDown={(event) => event.preventDefault()}
    >
      <ShareSelection viewport={viewport} text={capture.text} dismiss={() => setCapture(null)} />
    </div>,
    portal ?? viewport.ownerDocument.body,
  );
}

export function ShareReferenceHost({
  viewport,
  source,
  nativeMenu,
}: {
  viewport: HTMLElement | null;
  source: ScopedThreadRef;
  nativeMenu: NativeMenu;
}) {
  const [quote, setQuote] = useState<Quotation | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The virtual list can unmount a reply before its share dialog closes.
  useLayoutEffect(() => {
    if (!viewport || !isElectron) return;
    receivers.set(viewport, setQuote);
    return () => {
      receivers.delete(viewport);
    };
  }, [viewport]);
  if (!isElectron || !viewport) return null;
  return (
    <>
      {quote ? (
        <ReferenceChooser source={source} quote={quote} onClose={() => setQuote(null)} />
      ) : (
        <CrossRowSelection viewport={viewport} nativeMenu={nativeMenu} />
      )}
    </>
  );
}

function ReferenceChooser({
  source,
  quote,
  onClose,
}: {
  source: ScopedThreadRef;
  quote: Quotation;
  onClose: () => void;
}) {
  const id = useAtomValue(localEnvironmentIdAtom);
  const [query, setQuery] = useState("");
  const threads = useDestinationThreadShells(id === source.environmentId);
  const projects = useProjects();
  const servers = useEnvironmentProvidersIgnoringCheckedAt();
  const providers = id ? servers.get(id) : null;
  const search = useThreadSearch(id === source.environmentId ? [id] : [], query, {
    titlesOnly: true,
  });
  const targets: ShareChat[] = [];
  for (const thread of threads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    if (thread.environmentId !== id) continue;
    const provider = providers?.find((p) => p.instanceId === thread.providerInstanceId);
    const project = projects.find(
      (p) => p.environmentId === id && p.id === thread.projectId,
    )?.title;
    const chat = shareChat(source, thread, provider?.driver, project);
    if (chat) targets.push(chat);
  }
  return (
    <ReferenceDialog
      quote={quote}
      targets={targets}
      pending={search.isPending}
      query={query}
      onSearch={setQuery}
      environmentId={id ?? undefined}
      deliver={(target, payload) => queueReference(source, target, payload)}
      onClose={onClose}
    />
  );
}

// Idle agents may be absent from the initial sidebar snapshot. Load each visible
// root's family once, using the same temporary read as the thread view.
function useVisibleFamilies(environmentId: ScopedThreadRef["environmentId"] | undefined) {
  // The dialog portal can attach after the component effect has run.
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the visible families when the dialog unmounts.
  useEffect(() => {
    const win = root?.ownerDocument.defaultView;
    if (!root || !win || !environmentId) return;
    const mounted = new Map<string, () => void>();
    const observer = new win.IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.getAttribute("data-share-root");
          if (!entry.isIntersecting || !id || mounted.has(id)) continue;
          mounted.set(id, threadFamilies.mount(appAtomRegistry, environmentId, ThreadId.make(id)));
        }
      },
      { root },
    );
    const observe = () =>
      root.querySelectorAll("[data-share-root]").forEach((item) => observer.observe(item));
    observe();
    const changes = new win.MutationObserver(observe);
    changes.observe(root, { childList: true });
    return () => {
      changes.disconnect();
      observer.disconnect();
      mounted.forEach((release) => release());
    };
  }, [environmentId, root]);
  return [root, setRoot] as const;
}

function moveInList(event: React.KeyboardEvent<HTMLElement>) {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  )
    return;
  const el = event.target as HTMLElement;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-share-chat]:not(:disabled)"),
  );
  if (!rows.length) return;
  const index = rows.findIndex((row) => row === el);
  const input = event.currentTarget.querySelector("input");
  if (index < 0 && el !== input) return;
  const active = rows[index];
  const toggle = active?.parentElement?.querySelector<HTMLButtonElement>("[aria-expanded]");
  if (event.key === "ArrowDown") rows[Math.min(index + 1, rows.length - 1)]?.focus();
  else if (event.key === "ArrowUp") (rows[index - 1] ?? input)?.focus();
  else if (event.key === "Enter" && el === input) rows[0]?.click();
  else if (event.key === "ArrowRight" && active) {
    if (toggle?.getAttribute("aria-expanded") === "false") toggle.click();
    else if (toggle) rows[index + 1]?.focus();
  } else if (event.key === "ArrowLeft" && active) {
    if (toggle?.getAttribute("aria-expanded") === "true") toggle.click();
    else
      (rows.find((row) => row.dataset.shareChat === active.dataset.shareParent) ?? input)?.focus();
  } else return;
  event.preventDefault();
}

export function ReferenceDialog({
  quote,
  targets,
  pending,
  environmentId,
  query,
  onSearch,
  deliver,
  onClose,
}: {
  quote: Quotation;
  targets: readonly ShareChat[];
  environmentId?: ScopedThreadRef["environmentId"] | undefined;
  pending: boolean;
  query: string;
  onSearch: (query: string) => void;
  deliver: (target: ReferenceTarget, quote: Quotation) => Promise<ShareOutcome>;
  onClose: () => void;
}) {
  const m = useMessages();
  const searchInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const uncertain = error === labels.failed;
  const lock = useRef(false);
  const size = quotationSize(quote);
  const [list, setList] = useVisibleFamilies(environmentId);
  const [preview, setPreview] = useState(false);
  const [fold, setFold] = useState<Map<ThreadId, boolean>>(() => new Map());
  const searching = !!query.trim();
  const branches = shareBranches(targets, query);
  const [selection, setSelection] = useState<Pick<ShareBranch, "chat" | "path"> | null>(null);
  const chosen = selection?.chat ?? null;
  const valid =
    chosen && targets.some((t) => !t.current && t.id === chosen.id && t.name === chosen.name);
  function renderBranch(node: ShareBranch, depth = 0): React.ReactNode {
    const { chat, children } = node;
    const selected = chosen?.id === chat.id;
    const expanded = searching || (fold.get(chat.id) ?? node.activePath);
    const Icon = chat.kind === "subagent" ? Bot : chat.kind === "fork" ? GitFork : MessageSquare;
    function toggle() {
      setFold((prev) => new Map(prev).set(chat.id, !expanded));
    }
    return (
      <Fragment key={chat.id}>
        <div
          className={cn(
            "relative flex shrink-0 items-center rounded-lg px-1 py-0.5 text-sm",
            selected && "bg-primary/10 hover:bg-primary/10",
          )}
          style={{ paddingInlineStart: 4 + Math.min(depth, 6) * 20 }}
          data-share-root={depth === 0 ? chat.id : undefined}
        >
          {depth > 0 && (
            <span
              aria-hidden
              className="absolute inset-y-0 w-px bg-border"
              style={{ insetInlineStart: 18 + (Math.min(depth, 6) - 1) * 20 }}
            />
          )}
          {children.length > 0 && !searching ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-sm"
              disabled={busy}
              aria-expanded={expanded}
              aria-label={(expanded ? labels.collapse : labels.expand) + " " + chat.name}
              onClick={toggle}
            >
              {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
            </Button>
          ) : (
            <span aria-hidden className="w-8 shrink-0 sm:w-7" />
          )}
          <Button
            type="button"
            variant="ghost"
            size="multiline"
            className="min-w-0 flex-1 justify-start text-start"
            data-share-chat={chat.id}
            data-share-parent={chat.parentId ?? undefined}
            aria-label={chat.current ? chat.name + " · " + labels.current : chat.name}
            aria-pressed={chat.current ? undefined : selected}
            disabled={busy || uncertain || (!node.matched && searching)}
            onClick={() => {
              if (chat.current) {
                toggle();
                return;
              }
              setSelection({ chat, path: node.path });
              setError("");
            }}
          >
            <Icon
              aria-hidden
              className={cn("size-4 shrink-0", selected ? "text-primary" : "text-muted-foreground")}
            />
            <span
              dir="auto"
              className={cn(
                "min-w-0 text-sm text-pretty wrap-anywhere",
                depth === 0 ? "font-semibold" : "font-normal",
              )}
            >
              {chat.name}
            </span>
            {chat.current && (
              <span className="shrink-0 text-xs font-normal text-muted-foreground">
                {labels.current}
              </span>
            )}
            {children.length > 0 && !searching && (
              <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-2xs leading-none font-medium tabular-nums text-muted-foreground">
                {children.length}
              </span>
            )}
            <span className="ms-auto flex shrink-0 items-center gap-2">
              {chat.working && (
                <span
                  className="size-1.5 rounded-full bg-success"
                  role="img"
                  aria-label={labels.running}
                />
              )}
              <span className="hidden max-w-52 truncate text-xs font-normal text-muted-foreground sm:inline">
                {node.subtitle}
              </span>
              <span className="flex size-4 justify-center">
                {selected && <Check className="size-4 text-primary" aria-hidden />}
              </span>
            </span>
          </Button>
        </div>
        {expanded && children.map((child) => renderBranch(child, depth + 1))}
      </Fragment>
    );
  }
  const submit = async () => {
    if (!chosen || !valid || lock.current || size > SHARE_LIMIT) return;
    lock.current = true;
    setBusy(true);
    setError("");
    const result = await Promise.resolve()
      .then(() => deliver(chosen, quote))
      .catch(() => "failed" as const);
    if (result === "queued") {
      onClose();
      toastManager.add({ type: "success", title: labels.queued, description: chosen.name });
      return;
    }
    // A lost acknowledgement can follow a completed write. Never issue an
    // automatic retry or generate a second file after an ambiguous outcome.
    lock.current = result === "failed";
    setBusy(false);
    setError(labels[result]);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup
        className="h-[min(84dvh,43rem)] max-w-3xl overflow-hidden"
        bottomStickOnMobile={false}
        initialFocus={searchInput}
      >
        <div className="flex shrink-0 items-center gap-2 px-5 pt-4 pb-3 pe-12">
          <DialogTitle className="min-w-0">
            {quote.kind === "answer"
              ? m(labels.reply)
              : quote.kind === "message"
                ? m(labels.message)
                : labels.part}
          </DialogTitle>
          <DialogDescription className="sr-only">{labels.help}</DialogDescription>
          <SharedTooltipTrigger
            label={labels.help}
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                type="button"
                aria-label={labels.about}
              />
            }
          >
            <Info className="size-3.5" />
          </SharedTooltipTrigger>
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            className="ms-auto"
            aria-expanded={preview}
            onClick={() => setPreview(!preview)}
          >
            {labels.preview}
            {preview ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          </Button>
        </div>
        {preview && (
          <blockquote
            dir="auto"
            className="mx-5 mb-3 max-h-[min(13rem,25dvh)] shrink-0 overflow-y-auto rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap wrap-anywhere select-text"
          >
            {quote.text}
          </blockquote>
        )}
        {size > SHARE_LIMIT ? (
          <p role="alert" className="flex-1 px-5 text-sm">
            {labels.limit}
          </p>
        ) : (
          <div
            role="group"
            aria-label={labels.to}
            onKeyDown={moveInList}
            className="flex min-h-0 flex-1 flex-col px-3"
          >
            <div className="mx-2 mb-2">
              <InputGroup>
                <InputGroupAddon>
                  <Search className="size-4" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  ref={searchInput}
                  size="lg"
                  value={query}
                  placeholder={labels.search}
                  aria-label={labels.search}
                  disabled={busy || uncertain}
                  onChange={(e) => {
                    setSelection(null);
                    setError("");
                    onSearch(e.currentTarget.value);
                    list?.scrollTo(0, 0);
                  }}
                />
                {query && (
                  <InputGroupAddon align="inline-end">
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={labels.clear}
                      disabled={busy || uncertain}
                      onClick={() => {
                        setSelection(null);
                        setError("");
                        onSearch("");
                        searchInput.current?.focus();
                      }}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </InputGroupAddon>
                )}
              </InputGroup>
            </div>
            <div
              ref={setList}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2"
              aria-label={labels.to}
            >
              {branches.length ? (
                branches.map((node) => renderBranch(node))
              ) : (
                <div role="status" className="p-6 text-center text-sm text-muted-foreground">
                  {pending ? labels.waiting : labels.none}
                </div>
              )}
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="px-5 pb-2 text-sm text-destructive-foreground">
            {error}
          </p>
        )}
        <div className="flex shrink-0 items-center gap-2 border-t px-4 py-3 max-sm:flex-wrap">
          {selection && (
            <SharedTooltipTrigger
              label={selection.path}
              render={
                <span className="min-w-0 text-sm font-medium sm:truncate max-sm:max-h-14 max-sm:w-full max-sm:overflow-auto max-sm:wrap-anywhere" />
              }
            >
              {selection.path}
            </SharedTooltipTrigger>
          )}
          <Button
            type="button"
            variant="outline"
            className="ms-auto shrink-0"
            disabled={busy}
            onClick={onClose}
          >
            {labels.cancel}
          </Button>
          <Button
            type="button"
            className="shrink-0"
            disabled={!valid || busy || uncertain || size > SHARE_LIMIT}
            onClick={() => void submit()}
          >
            {labels.action}
          </Button>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
