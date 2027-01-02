import { APP_VERSION } from "./branding";
import { requestConfirmDialog } from "./confirmDialog";
import {
  type InterfaceNotice,
  type InterfaceUpdated,
  interfaceNotReadyQuestion,
  interfaceReadyFor,
  parseInterfaceUpdated,
} from "./interfaceUpdate.logic";

/**
 * What the sidebar shows about this interface and T3's updates, and the question asked before
 * an update the interface is not ready for. interfaceUpdate.ts keeps it up to date; until that
 * has found the interface's updater, nothing is shown and no update is held.
 */
const UPDATED_KEY = "t3code:interface-updated:v1";

export interface InterfaceStatus {
  readonly refresh: boolean;
  readonly notice: InterfaceNotice | null;
  /** Set once a new build was put in place, and shown until dismissed. */
  readonly updated: InterfaceUpdated | null;
  /** Whether this interface has an updater, and so a word to say about updates. */
  readonly guards: boolean;
  /** The features the build in use was made without, said for as long as it is in use. */
  readonly without: ReadonlyArray<string>;
}

function readUpdated(): InterfaceUpdated | null {
  try {
    const updated = parseInterfaceUpdated(window.localStorage.getItem(UPDATED_KEY));
    // Only the build it names may say so: anything else means the swap did not happen.
    return updated?.version === APP_VERSION ? updated : null;
  } catch {
    return null;
  }
}

let status: InterfaceStatus = {
  refresh: false,
  notice: null,
  updated: null,
  guards: false,
  without: [],
};
let loaded = false;
const listeners = new Set<() => void>();

function publish(next: InterfaceStatus) {
  status = next;
  for (const listener of listeners) listener();
}

export const interfaceStatus = {
  get(): InterfaceStatus {
    if (!loaded) {
      loaded = true;
      status = { ...status, updated: readUpdated() };
    }
    return status;
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  show(notice: InterfaceNotice | null) {
    const shown = interfaceStatus.get();
    if (shown.guards && JSON.stringify(shown.notice) === JSON.stringify(notice)) return;
    publish({ ...shown, notice, guards: true });
  },
  refreshReady(refresh: boolean) {
    const shown = interfaceStatus.get();
    if (shown.refresh !== refresh) publish({ ...shown, refresh });
  },
  builtWithout(without: ReadonlyArray<string>) {
    if (without.length > 0) publish({ ...interfaceStatus.get(), without });
  },
  /** Before the swap: the reload that follows forgets everything but this. */
  expectUpdated(updated: InterfaceUpdated) {
    try {
      window.localStorage.setItem(UPDATED_KEY, JSON.stringify(updated));
    } catch {
      // Without storage the new interface simply does not say that it is new.
    }
  },
  dismissUpdated() {
    try {
      window.localStorage.removeItem(UPDATED_KEY);
    } catch {
      // Nothing was kept, so nothing is left to remove.
    }
    publish({ ...interfaceStatus.get(), updated: null });
  },
};

/**
 * Asked before T3 is updated to `version`. True at once when the interface for it is ready;
 * otherwise the user is asked whether to update anyway, and this is their answer.
 */
export async function interfaceAllowsUpdate(version: string): Promise<boolean> {
  const { notice, guards } = interfaceStatus.get();
  if (!guards || interfaceReadyFor(version, APP_VERSION, notice)) return true;
  const question = interfaceNotReadyQuestion(version, APP_VERSION);
  // No dialog to ask in must not keep anyone from updating T3.
  return (await requestConfirmDialog(question, { variant: "destructive" })) ?? true;
}
