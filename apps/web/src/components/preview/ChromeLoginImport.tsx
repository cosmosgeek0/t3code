import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { useMessages } from "gt-react";
import { createContext, useContext, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { usePrimaryManagedPolicy } from "~/state/managedPolicy";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import {
  chromeLoginImport,
  importChromeLogins,
  type ImportBridge,
} from "./ChromeLoginImport.logic";
import { previewBridge } from "./previewBridge";

// The active tab owns the profile and policy. The panel supplies only a place for its button.
export const BrowserImportTarget = createContext<HTMLDivElement | null>(null);

/** Only in the desktop app, for a browser on this computer that keeps its logins. */
export function ChromeLoginImport({
  environmentId,
  profileId,
}: {
  readonly environmentId: EnvironmentId;
  /** The browser profile to import into, or null where the browser is not this computer's. */
  readonly profileId: string | null;
}) {
  const target = useContext(BrowserImportTarget);
  const local = usePrimaryEnvironmentId();
  const denial = managedCapabilityDenial(
    usePrimaryManagedPolicy(),
    "browserCookieImport",
    useMessages(),
  );
  if (
    !target ||
    !previewBridge ||
    local !== environmentId ||
    profileId === null ||
    profileId === INCOGNITO_BROWSER_PROFILE_ID
  )
    return null;
  return createPortal(
    <ChromeLoginImportControl
      bridge={previewBridge}
      environmentId={environmentId}
      profileId={profileId}
      denial={denial}
    />,
    target,
  );
}

// English, and kept out of T3's translation files, like the rest of this interface's own text.
const LABEL = "Import";

export function ChromeLoginImportControl({
  bridge,
  environmentId,
  profileId,
  denial,
}: {
  readonly bridge: ImportBridge;
  readonly environmentId: EnvironmentId;
  readonly profileId: string;
  /** Why a managed policy forbids the import, when one does. */
  readonly denial: string | undefined;
}) {
  const status = useSyncExternalStore(chromeLoginImport.subscribe, chromeLoginImport.get);
  const running = status?.tone === "running";
  const text = denial ?? (status?.profileId === profileId ? status.text : null);
  return (
    <section data-browser-import>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={running || denial !== undefined}
        onClick={() => void importChromeLogins(bridge, environmentId, profileId)}
      >
        {running && <Spinner aria-hidden />}
        {LABEL}
      </Button>
      {text && (
        <p
          key={text}
          data-running={running || undefined}
          role="status"
          className={`min-w-0 text-xs wrap-anywhere ${
            denial === undefined && status?.tone === "failed"
              ? "text-warning-foreground"
              : "text-muted-foreground"
          }`}
        >
          {text}
        </p>
      )}
    </section>
  );
}
