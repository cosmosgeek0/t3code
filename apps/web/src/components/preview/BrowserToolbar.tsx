import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ChevronsRight, LayoutGrid, Star, MoreVertical, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { Popover, PopoverTrigger, PopoverPopup } from "~/components/ui/popover";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { type Bookmark, BookmarkIcon, ChromeBookmarks } from "./ChromeBookmarks";

import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

const labels = {
  bookmarks: "Bookmarks bar",
  profile: "T3 browser profile",
  overflow: "More bookmarks",
  showNames: "Show bookmark names",
  justIcons: "Show bookmark icons only",
  favorites: "Browse bookmarks",
  tools: "Page tools",
  settings: "Browser settings",
  options: "Browser menu",
  shortcuts: "Keyboard shortcuts",
};

interface Bookmarks {
  entries: readonly Bookmark[];
  thread: ScopedThreadRef;
  onOpen: (url: string) => void;
}

function BookmarkMenu({ entries, thread, onOpen }: Bookmarks) {
  const label = labels.overflow;
  return (
    <Menu>
      <MenuTrigger type="button" title={label} aria-label={label} data-browser-round>
        <ChevronsRight />
      </MenuTrigger>
      <MenuPopup align="end" className="max-h-80 max-w-72 overflow-auto">
        {entries.map((entry) => (
          <MenuItem
            key={entry.url}
            aria-label={entry.name}
            onClick={() => onOpen(entry.url)}
            title={entry.url}
          >
            <BookmarkIcon small thread={thread} entry={entry} />
            <span className="truncate" dir="auto">
              {entry.name}
            </span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function BrowserBookmarks({ entries, thread, onOpen }: Bookmarks) {
  const strip = useRef<HTMLDivElement>(null);
  const [iconsOnly, setIconsOnly] = useState(false);
  const [count, setCount] = useState(0);
  // Keep only whole bookmarks in the tab order. Reserve space for the overflow
  // button while measuring so it never toggles itself on and off at a breakpoint.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native widths change when resizing the side panel or loading fonts.
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node || !entries.length) return;
    const measure = () => {
      let room = node.clientWidth;
      let fit = 0;
      for (const item of node.children) {
        room -= item.getBoundingClientRect().width;
        if (room < 0) break;
        fit++;
      }
      setCount(fit);
    };
    measure();
    return observeResize([node, ...node.children], measure);
  }, [entries]);

  return (
    <div data-browser-bookmarks role="group" aria-label={labels.bookmarks}>
      {entries.length > 0 && (
        <>
          <SharedTooltipTrigger
            label={iconsOnly ? labels.showNames : labels.justIcons}
            render={
              <button
                type="button"
                data-browser-round
                aria-label={iconsOnly ? labels.showNames : labels.justIcons}
                aria-pressed={iconsOnly}
                onClick={() => setIconsOnly((value) => !value)}
              />
            }
          >
            <LayoutGrid />
          </SharedTooltipTrigger>
          <span data-browser-divider aria-hidden />
        </>
      )}
      <div ref={strip} data-browser-bookmark-strip>
        {entries.map((entry, index) => (
          <SharedTooltipTrigger
            key={entry.url}
            label={[entry.folder, entry.name, entry.host].filter(Boolean).join(" · ")}
            render={
              <button
                type="button"
                style={{ visibility: index < count ? "visible" : "hidden" }}
                aria-label={entry.name}
                onClick={() => onOpen(entry.url)}
              />
            }
          >
            <BookmarkIcon small thread={thread} entry={entry} />
            {!iconsOnly && !entry.iconOnly && (
              <span className="truncate" dir="auto">
                {entry.name}
              </span>
            )}
          </SharedTooltipTrigger>
        ))}
      </div>
      <div data-browser-overflow>
        {count < entries.length && (
          <BookmarkMenu thread={thread} entries={entries.slice(count)} onOpen={onOpen} />
        )}
      </div>
    </div>
  );
}

export function BrowserProfile({ name }: { name: string }) {
  const navigate = useNavigate();
  const label = `${labels.profile} · ${name}`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <button
          data-browser-profile
          type="button"
          aria-label={label}
          onClick={() => void navigate({ to: "/settings/browser", hash: "browser-profiles" })}
        />
      }
    >
      <span aria-hidden data-browser-initial>
        {Array.from(name.trim())[0]?.toUpperCase()}
      </span>
      <span className="truncate" data-browser-name dir="auto">
        {name}
      </span>
    </SharedTooltipTrigger>
  );
}

export function BookmarkSearch({ entries, thread, onOpen, url }: Bookmarks & { url: string }) {
  const [open, setOpen] = useState(false);
  if (!entries.length) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type="button"
        data-browser-round
        aria-label={labels.favorites}
        title={labels.favorites}
      >
        <Star fill={entries.some((entry) => entry.url === url) ? "currentColor" : "none"} />
      </PopoverTrigger>
      <PopoverPopup width="lg" align="end">
        <div className="max-h-80 overflow-auto">
          <ChromeBookmarks
            entries={entries}
            thread={thread}
            disabled={false}
            onOpen={(next) => {
              setOpen(false);
              onOpen(next);
            }}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function PageTools({
  url,
  children,
  active,
}: {
  url: string;
  children: ReactNode;
  active: boolean;
}) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  if (!url)
    return (
      <button
        type="button"
        data-browser-round
        data-page-tools
        aria-label={labels.settings}
        onClick={() => void navigate({ to: "/settings/browser" })}
      >
        <SlidersHorizontal />
      </button>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type="button"
        data-browser-round
        data-page-tools
        data-busy={active || undefined}
        aria-label={labels.tools}
        title={labels.tools}
      >
        <SlidersHorizontal />
      </PopoverTrigger>
      <PopoverPopup align="start" padding="compact">
        <p dir="ltr" className="max-w-64 truncate text-xs font-medium">
          {URL.parse(url)?.origin ?? url}
        </p>
        <div
          className="mt-1 flex items-center gap-1"
          onClickCapture={(event) => {
            if (event.target instanceof Element && event.target.closest("button:enabled"))
              setOpen(false);
          }}
        >
          {children}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function StartMenu() {
  const navigate = useNavigate();
  return (
    <Menu>
      <MenuTrigger type="button" data-browser-round aria-label={labels.options}>
        <MoreVertical />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => void navigate({ to: "/settings/browser" })}>
          {labels.settings}
        </MenuItem>
        <MenuItem onClick={() => void navigate({ to: "/settings/keybindings" })}>
          {labels.shortcuts}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
