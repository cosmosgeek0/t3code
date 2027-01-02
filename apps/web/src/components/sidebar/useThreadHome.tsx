import { useRouter } from "@tanstack/react-router";
import { useEffect, type MouseEvent } from "react";
import { useGT } from "gt-react";
import { HouseIcon } from "lucide-react";
import { openCommandPalette } from "../../commandPaletteBus";
import { isHomeDraftOpen } from "../../homeDraft";
import { registerWorkFolderPicker } from "../../workFolderBus";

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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- route the New thread command to this sidebar while mounted
  useEffect(() => registerWorkFolderPicker(openHome), [router, isMobile, setOpenMobile]);

  const newThread: {
    disabled?: boolean;
    onClick?: (event: MouseEvent) => void;
    tooltip?: string;
  } = {
    disabled: false,
    onClick: (event) => {
      if (event.shiftKey && !disabled) startInProject(event);
      else openCommandPalette({ open: "new-thread-in" });
    },
    tooltip: disabled ? gt`New thread` : gt`New thread in… (Shift+click for current project)`,
  };

  return {
    button: { label: gt`Home`, onClick: openHome, children: <HouseIcon /> },
    newThread,
  };
}
