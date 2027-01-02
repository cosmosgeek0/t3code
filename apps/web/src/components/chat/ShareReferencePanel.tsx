import { useAtomValue } from "@effect/atom-react";
import { threadLinkMatcher } from "@t3tools/client-runtime/thread-link-picker";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Bot, Check, MessageSquare, Share2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { Command, CommandInput, CommandItem, CommandList } from "../ui/command";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { PickerRowContent } from "../ui/picker-row-content";
import { usePortalContainer } from "../ui/portal-container";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import {
  queueReference,
  referenceDestination,
  quotationSize,
  SHARE_LIMIT,
  type Quotation,
  type ReferenceTarget,
  type ShareOutcome,
} from "./shareReference";

const labels = {
  action: "Share",
  reply: "Share reply",
  part: "Share selection",
  shareReference: "Share a reference",
  search: "Search chats and subagents…",
  to: "Choose a chat",
  help: "Choose a Mac chat. The agent gets the quote at its next supported prompt or tool call. An idle chat stays idle.",
  retention:
    "Removed from the inbox when read. Unread quotes expire after 24 hours. The receiving AI may retain context.",
  long: "Long text arrives in parts over several activities.",
  limit: "This is too long to share. Select a shorter passage.",
  missing: "The local reference reader or memory hook is missing. Nothing was shared.",
  unavailable: "The destination changed or can’t receive references on this Mac.",
  failed: "Couldn’t verify delivery. Check the recipient before sharing again.",
  none: "No matching local Codex or Claude chats.",
  waiting: "Looking for chats…",
  cancel: "Cancel",
  back: "Change chat",
  queued: "Reference queued",
  untitled: "Untitled thread",
  subagent: "Subagent",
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

export function ShareReply({
  message,
  lead,
}: {
  message: ChatMessage;
  lead: readonly ChatMessage[] | undefined;
}) {
  if (!isElectron || message.streaming || (!message.text.trim() && !lead?.length)) return null;
  return (
    <SharedTooltipTrigger
      label={labels.reply}
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          aria-label={labels.reply}
          onClick={(event) => {
            share(event.currentTarget.closest<HTMLElement>("[data-assistant-citation-viewport]"), {
              kind: "answer",
              text: replyText(message, lead),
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

export function referenceSelection(viewport: HTMLElement, nativeMenu: boolean) {
  const selection = viewport.ownerDocument.getSelection();
  if (
    !selection ||
    selection.isCollapsed ||
    !selection.rangeCount ||
    !viewport.contains(selection.anchorNode) ||
    !viewport.contains(selection.focusNode) ||
    (nativeMenu && captureAssistantTextSelection(viewport, selection))
  )
    return null;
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
  nativeMenu: boolean;
}) {
  const portal = usePortalContainer();
  const toolbar = useRef<HTMLDivElement>(null);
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
        const selected = referenceSelection(viewport, nativeMenu);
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
  }, [viewport, nativeMenu]);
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
  nativeMenu: boolean;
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
  const targets: (ReferenceTarget & { child: boolean })[] = [];
  for (const thread of threads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    const provider = providers?.find((p) => p.instanceId === thread.providerInstanceId);
    if (!provider || !referenceDestination(source, thread, provider.driver)) continue;
    const project = projects.find(
      (p) => p.environmentId === id && p.id === thread.projectId,
    )?.title;
    const child = thread.lineage.relationshipToParent === "subagent";
    const name = thread.title.trim() || labels.untitled;
    const description = [
      child ? labels.subagent : null,
      provider.driver === "codex" ? "Codex" : "Claude",
      project,
      thread.id.slice(-6),
    ]
      .filter(Boolean)
      .join(" · ");
    targets.push({ name, description, child, id: thread.id });
  }
  return (
    <ReferenceDialog
      quote={quote}
      targets={targets}
      pending={search.isPending}
      query={query}
      onSearch={setQuery}
      deliver={(target, payload) => queueReference(source, target, payload)}
      onClose={onClose}
    />
  );
}

export function ReferenceDialog({
  quote,
  targets,
  pending,
  query,
  onSearch,
  deliver,
  onClose,
}: {
  quote: Quotation;
  targets: readonly (ReferenceTarget & { child: boolean })[];
  pending: boolean;
  query: string;
  onSearch: (query: string) => void;
  deliver: (target: ReferenceTarget, quote: Quotation) => Promise<ShareOutcome>;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<ReferenceTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const uncertain = error === labels.failed;
  const lock = useRef(false);
  const size = quotationSize(quote);
  const matches = threadLinkMatcher(query);
  const shown = targets.filter((t) => matches(`${t.name} ${t.description}`));
  const submit = async () => {
    if (!chosen || lock.current || size > SHARE_LIMIT) return;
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
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{labels.shareReference}</DialogTitle>
          <DialogDescription>{labels.help}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <blockquote
            dir="auto"
            className="max-h-40 overflow-y-auto rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap wrap-anywhere select-text"
          >
            {quote.text}
          </blockquote>
          {size > SHARE_LIMIT ? (
            <p role="alert">{labels.limit}</p>
          ) : chosen ? (
            <div className="flex min-w-0 items-center gap-2">
              <Check className="size-4 shrink-0 text-primary" aria-hidden />
              <PickerRowContent
                title={<span className="truncate">{chosen.name}</span>}
                description={chosen.description}
              />
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                disabled={busy || uncertain}
                onClick={() => {
                  setChosen(null);
                  setError("");
                }}
              >
                {labels.back}
              </Button>
            </div>
          ) : (
            <Command mode="none" value={query} onValueChange={onSearch} aria-label={labels.to}>
              <CommandInput placeholder={labels.search} />
              <CommandList className="max-h-60 overflow-y-auto">
                {shown.length ? (
                  shown.map((target) => (
                    <CommandItem
                      key={target.id}
                      value={target.id}
                      onClick={() => setChosen(target)}
                    >
                      <PickerRowContent
                        icon={target.child ? <Bot aria-hidden /> : <MessageSquare aria-hidden />}
                        title={
                          <span className="truncate" dir="auto">
                            {target.name}
                          </span>
                        }
                        description={
                          <span className="truncate text-xs text-muted-foreground">
                            {target.description}
                          </span>
                        }
                      />
                    </CommandItem>
                  ))
                ) : (
                  <div
                    role="status"
                    className="px-3 py-5 text-center text-sm text-muted-foreground"
                  >
                    {pending ? labels.waiting : labels.none}
                  </div>
                )}
              </CommandList>
            </Command>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {size > 6800 && labels.long + " "}
            {labels.retention}
          </p>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {labels.cancel}
          </Button>
          <Button
            type="button"
            disabled={!chosen || busy || uncertain || size > SHARE_LIMIT}
            onClick={() => void submit()}
          >
            {labels.action}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
