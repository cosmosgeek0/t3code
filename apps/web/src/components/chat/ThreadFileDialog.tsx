import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ConfirmDialogOptions, LocalApi } from "@t3tools/contracts/ipc";
import { useState } from "react";
import { formatBytes } from "../../lib/formatBytes";
import { Checkbox } from "../ui/checkbox";
import { toastManager } from "../ui/toast";
import {
  localTrashHost,
  openChatTrash,
  type TrashSelection,
  type TrashSession,
  type TrashPreview,
} from "./chatTrash";

const FOLDER = "Move scratch folder to Trash";
const ATTACHMENTS = "Keep a copy of attachments in Trash";
const BLOCKED = "Protected folder. It will stay where it is.";
const UNKNOWN = "Size unavailable";
const FAILED = "Cleanup could not be verified. The chat was not deleted.";
const NOT_MOVED = "Chat deleted. Some items could not be moved to Trash.";
const UNAVAILABLE = "Local files could not be checked. No folder will be moved.";
const STAYS =
  "Generated files move with the selected folder. Files elsewhere and provider history stay.";
const AUTOMATIC = "T3 removes unshared attachments when you delete a chat.";
const SAFE = "T3 clears unshared attachments. No uploads were verified for recovery here.";

function Choices({
  preview,
  threadId,
  change,
}: {
  preview: TrashPreview | null;
  threadId: string;
  change: (value: TrashSelection) => void;
}) {
  const [selection, setSelection] = useState({ folder: false, uploads: false });
  const folder = preview?.folder;
  const uploads = preview?.attachments ?? [];
  const memory = `Memory stays at ~/.agents/memory/${threadId.replace(/[^A-Za-z0-9._-]/gu, "_")}.md`;
  const shared = folder?.shared
    ? `Shared with ${folder.shared} other ${folder.shared === 1 ? "chat" : "chats"}`
    : null;
  const uploadSize = formatBytes(uploads.reduce((n, file) => n + file.bytes, 0));
  const toggle = (key: keyof TrashSelection, checked: boolean) => {
    const next = { ...selection, [key]: checked };
    setSelection(next);
    change(next);
  };
  return (
    <div className="space-y-3 text-sm">
      {preview === null ? <p>{UNAVAILABLE}</p> : null}
      {folder ? (
        <label className="flex items-start gap-2">
          <Checkbox
            aria-label={FOLDER}
            checked={selection.folder}
            disabled={folder.blocked || folder.shared > 0}
            onCheckedChange={(checked) => toggle("folder", checked)}
          />
          <span className="min-w-0">
            <span>
              {FOLDER} · {folder.bytes === null ? UNKNOWN : formatBytes(folder.bytes)}
            </span>
            <span className="block text-xs break-all text-muted-foreground" dir="ltr">
              {folder.path}
            </span>
            {folder.blocked || shared ? (
              <span className="block text-xs text-muted-foreground">{shared ?? BLOCKED}</span>
            ) : null}
          </span>
        </label>
      ) : null}
      {uploads.length > 0 ? (
        <div>
          <label className="flex items-start gap-2">
            <Checkbox
              aria-label={ATTACHMENTS}
              checked={selection.uploads}
              onCheckedChange={(checked) => toggle("uploads", checked)}
            />
            <span>
              {ATTACHMENTS} · {uploadSize}
            </span>
          </label>
          <ul className="mt-1 max-h-32 space-y-1 overflow-auto ps-6 text-xs break-all text-muted-foreground">
            {uploads.map((file) => (
              <li key={file.path} dir="ltr">
                {file.path} · {formatBytes(file.bytes)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="space-y-1 text-xs text-muted-foreground">
        <p>{uploads.length ? AUTOMATIC : SAFE}</p>
        <p>{STAYS}</p>
        <p dir="ltr" className="break-all">
          {memory}
        </p>
      </div>
    </div>
  );
}

type ConfirmationApi = { dialogs: Pick<LocalApi["dialogs"], "confirm"> };

// Scope the choices to this one confirmation, including when several windows are open.
export function threadFileDialog(
  ref: ScopedThreadRef,
  api: ConfirmationApi | undefined,
  host = localTrashHost(ref),
  open = openChatTrash,
) {
  let session: TrashSession | null = null;
  let chosen: TrashSelection = { folder: false, uploads: false };

  async function release() {
    const current = session;
    session = null;
    if (current) await current.close();
  }

  async function confirm(message: string, options?: ConfirmDialogOptions) {
    if (!api) return false;
    if (!host || host.environmentId !== ref.environmentId)
      return api.dialogs.confirm(message, options);
    session = await open(host, ref).catch(() => null);
    const preview = session?.preview ?? null;
    const extended = {
      ...options,
      details: (
        <Choices
          key={ref.threadId}
          threadId={ref.threadId}
          preview={preview}
          change={(next) => {
            chosen = next;
          }}
        />
      ),
    };
    let keep = false;
    try {
      const answer = await api.dialogs.confirm(message, extended);
      if (!answer || !session || (!chosen.folder && !chosen.uploads)) return answer;
      await session.prepare();
      keep = true;
      return true;
    } catch {
      toastManager.add({ type: "error", title: FAILED });
      return false;
    } finally {
      if (!keep) await release();
    }
  }

  async function finish<T extends { readonly _tag: string }>(result: T): Promise<T> {
    try {
      if (session && result._tag === "Success" && (chosen.folder || chosen.uploads))
        await session.move(chosen);
    } catch {
      toastManager.add({ type: "error", title: NOT_MOVED });
    } finally {
      await release();
    }
    return result;
  }
  return {
    dialogs: { confirm },
    finish,
    get selected() {
      return session !== null;
    },
  };
}
