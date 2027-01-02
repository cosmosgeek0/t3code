// The sidebar owns the start screen shortcut. Without a mounted sidebar the
// command palette can still handle its own New thread in… request.
let show: (() => void) | undefined;

export function registerWorkFolderPicker(open: () => void) {
  show = open;
  return () => {
    if (show === open) show = undefined;
  };
}

export function offerWorkFolderPicker(intent: string | undefined) {
  if (intent !== "new-thread-in" || !show) return false;
  show();
  return true;
}
