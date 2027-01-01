import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ChevronsRight, CircleUserRound } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { type Bookmark, BookmarkIcon } from "./ChromeBookmarks";

import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

const labels = {
  bookmarks: "Bookmarks bar",
  profile: "T3 browser profile",
  overflow: "More bookmarks",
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
            {!entry.iconOnly && (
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
      <CircleUserRound />
      <span className="truncate" dir="auto">
        {name}
      </span>
    </SharedTooltipTrigger>
  );
}
