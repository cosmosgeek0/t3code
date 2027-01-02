import { useEffect, useState, type MouseEvent } from "react";
import { useGT } from "gt-react";
import { HouseIcon } from "lucide-react";
import { openCommandPalette } from "../../commandPaletteBus";
import { registerWorkFolderPicker } from "../../workFolderBus";

import { WorkFolderPicker } from "../chat/WorkFolderPicker";
import { useSidebarMobile } from "../ui/sidebar";

export function useThreadHome(startInProject: (event: MouseEvent) => void, disabled: boolean) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const openHome = () => setOpen(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the sidebar picker with the command bus until unmount
  useEffect(() => registerWorkFolderPicker(() => setOpen(true)), []);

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
    picker: open ? (
      <WorkFolderPicker
        onClose={(picked) => {
          setOpen(false);
          if (picked && isMobile) setOpenMobile(false);
        }}
      />
    ) : null,
    button: { label: gt`Home`, onClick: openHome, children: <HouseIcon /> },
    newThread,
  };
}
