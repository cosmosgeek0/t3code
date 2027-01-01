import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { HouseIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { isHomeDraftOpen } from "../../homeDraft";
import { useSidebarMobile } from "../ui/sidebar";

export function useThreadHome(startInProject: (event: MouseEvent) => void, disabled: boolean) {
  const gt = useGT();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const openHome = () => {
    if (isMobile) setOpenMobile(false);
    // Match the T3 wordmark, including its guard against duplicate Back entries.
    if (!isHomeDraftOpen(router)) void router.navigate({ to: "/" });
  };

  const newThread: {
    disabled?: boolean;
    onClick?: (event: MouseEvent) => void;
    tooltip?: string;
  } = {
    disabled: false,
    onClick: (event) => {
      if (event.shiftKey && !disabled) startInProject(event);
      else {
        if (isMobile) setOpenMobile(false);
        openCommandPalette({ open: "new-thread-in" });
      }
    },
    tooltip: disabled ? gt`New thread` : gt`New thread in… (Shift+click for current project)`,
  };

  return {
    button: { label: gt`Home`, onClick: openHome, children: <HouseIcon /> },
    newThread,
  };
}
