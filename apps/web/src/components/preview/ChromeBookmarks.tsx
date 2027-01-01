import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import { Star } from "lucide-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";

import { useFaviconForThreadUrl } from "~/browserFaviconStore";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Input } from "~/components/ui/input";
import { isElectron } from "~/env";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentScope } from "~/state/session";
import { bookmarkIcons } from "./bookmarkIcons";
import { FaviconImage } from "./PreviewFaviconIcon";

export interface Bookmark {
  readonly iconOnly: boolean;
  readonly icon?: string | undefined;
  readonly name: string;
  readonly url: string;
  readonly host: string;
  readonly folder: string;
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Keep Chrome's folder order. Never run bookmarklets or open local files. */
export function chromeBookmarks(contents: string): Bookmark[] {
  let source: unknown;
  try {
    source = JSON.parse(contents);
  } catch {
    return [];
  }
  if (!object(source) || !object(source.roots)) return [];
  const entries: Bookmark[] = [];
  const seen = new Set<string>();
  function visit(node: unknown, folder: string, depth: number) {
    if (!object(node) || depth > 32) return;
    const name = typeof node.name === "string" ? node.name.trim() : "";
    if (Array.isArray(node.children)) {
      const path = depth === 0 ? "" : [folder, name].filter(Boolean).join(" / ");
      for (const child of node.children) visit(child, path, depth + 1);
      return;
    }
    if (node.type !== "url" || typeof node.url !== "string") return;
    const url = URL.parse(node.url);
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      seen.has(url.href)
    )
      return;
    seen.add(url.href);
    entries.push({
      iconOnly: !name,
      name: name || url.hostname,
      url: url.href,
      host: url.hostname,
      folder,
    });
  }
  for (const key of ["bookmark_bar", "other", "synced"]) visit(source.roots[key], "", 0);
  return entries;
}

export function useChromeBookmarks(thread: ScopedThreadRef, enabled: boolean) {
  const local = usePrimaryEnvironmentId();
  const canRead = useEnvironmentScope(thread.environmentId, AuthFilesystemReadScope);
  const [items, setItems] = useState<{ host: string; entries: Bookmark[] } | null>(null);
  const allowed =
    enabled && isElectron && canRead && local !== null && local === thread.environmentId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh Chrome's local bookmark list when a new desktop tab opens.
  useEffect(() => {
    if (!allowed) return;
    const home = readEnvironment(local)?.serverConfig?.homeDirectory;
    if (!home) return;
    const abort = new AbortController();
    const load = async () => {
      const seen = new Set<string>();
      const entries: Bookmark[] = [];
      for (const file of ["AccountBookmarks", "Bookmarks"]) {
        if (abort.signal.aborted) return;
        const result = await executeAtomQuery(
          appAtomRegistry,
          projectEnvironment.readFile({
            environmentId: local,
            input: {
              cwd: home,
              relativePath: "Library/Application Support/Google/Chrome/Default/" + file,
              allowMissing: true,
            },
          }),
          { refresh: true, signal: abort.signal, reportFailure: false },
        );
        if (result._tag === "Failure" || result.value.truncated || result.value.exists === false)
          continue;
        for (const entry of chromeBookmarks(result.value.contents)) {
          if (seen.has(entry.url)) continue;
          seen.add(entry.url);
          entries.push(entry);
        }
      }
      if (abort.signal.aborted) return;
      setItems({ host: local, entries });
      if (!entries.length) return;
      // The icon file is optional. Keep the bar usable while it loads and if
      // Chrome is writing it, it is too large, or its schema changes.
      const cache = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({
          environmentId: local,
          input: {
            cwd: home,
            relativePath: "Library/Application Support/Google/Chrome/Default/Favicons",
            allowMissing: true,
            encoding: "base64",
          },
        }),
        { signal: abort.signal, reportFailure: false },
      );
      if (
        abort.signal.aborted ||
        cache._tag === "Failure" ||
        cache.value.truncated ||
        !cache.value.contents
      )
        return;
      const icons = await bookmarkIcons(
        cache.value.contents,
        entries.map((item) => item.url),
      );
      if (!abort.signal.aborted && icons.size) {
        setItems({
          host: local,
          entries: entries.map((item) => ({ ...item, icon: icons.get(item.url) })),
        });
      }
    };
    void load().catch(() => {});
    return () => abort.abort();
  }, [allowed, local]);
  return allowed && items?.host === local ? items.entries : [];
}

const tileTints = [
  "bg-blue-500/15",
  "bg-teal-500/15",
  "bg-amber-500/15",
  "bg-violet-500/15",
  "bg-rose-500/15",
];

export function BookmarkIcon({
  thread,
  entry,
  small = false,
}: {
  thread: ScopedThreadRef;
  entry: Bookmark;
  small?: boolean;
}) {
  const icon = useFaviconForThreadUrl(thread, entry.url);
  const letter = entry.host
    .replace(/^www\./, "")
    .slice(0, 1)
    .toUpperCase();
  const tint = tileTints[entry.host.charCodeAt(0) % tileTints.length];
  return (
    <span
      data-browser-favicon={small || undefined}
      aria-hidden
      className={
        small
          ? tint
          : `flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${tint}`
      }
    >
      <FaviconImage
        className={small ? "size-4" : "size-5"}
        sources={[entry.icon, icon?.startsWith("data:image/") ? icon : null]}
        fallback={letter}
      />
    </span>
  );
}

export function ChromeBookmarks({
  entries,
  thread,
  onOpen,
  disabled,
}: {
  entries: readonly Bookmark[];
  thread: ScopedThreadRef;
  onOpen: (url: string) => void;
  disabled: boolean;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const visible = term
    ? entries.filter((entry) =>
        [entry.name, entry.host, entry.folder].some((s) => s.toLowerCase().includes(term)),
      )
    : entries;
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <Star aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="truncate text-sm font-medium">Chrome · {gt`Favorites`}</h2>
        {entries.length > 8 && (
          <div className="ms-auto min-w-0 w-36">
            <Input
              type="search"
              aria-label={gt`Search`}
              placeholder={gt`Search`}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  visible.length === 1 &&
                  !disabled
                )
                  onOpen(visible[0]!.url);
              }}
              size="sm"
            />
          </div>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(5rem,1fr))] gap-1">
        {visible.map((entry) => (
          <SharedTooltipTrigger
            key={entry.url}
            label={[entry.folder, entry.name, entry.host].filter(Boolean).join(" · ")}
            render={
              <button
                type="button"
                disabled={disabled}
                onClick={() => onOpen(entry.url)}
                className="flex min-w-0 flex-col items-center gap-2 rounded-lg px-1.5 py-2 text-xs hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
              />
            }
          >
            <span aria-hidden>
              <BookmarkIcon thread={thread} entry={entry} />
            </span>
            <span className="w-full truncate" dir="auto">
              {entry.name}
            </span>
          </SharedTooltipTrigger>
        ))}
      </div>
    </section>
  );
}
