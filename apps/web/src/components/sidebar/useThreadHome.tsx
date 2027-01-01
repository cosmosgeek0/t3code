import { useGT } from "gt-react";
import { HouseIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { useSidebarMobile } from "../ui/sidebar";

// The index route automatically opens a recent draft. The picker waits for confirmation.
export function useThreadHome(startInProject: (event: MouseEvent) => void, disabled: boolean) {
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const openHome = () => {
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };

  const newThread: {
    disabled?: boolean;
    onClick?: (event: MouseEvent) => void;
    tooltip?: string;
  } = {
    disabled: false,
    onClick: (event) => {
      if (event.shiftKey && !disabled) startInProject(event);
      else openHome();
    },
    tooltip: disabled ? gt`New thread` : gt`New thread in… (Shift+click for current project)`,
  };

  return {
    button: { label: gt`Home`, onClick: openHome, children: <HouseIcon /> },
    newThread,
  };
}
