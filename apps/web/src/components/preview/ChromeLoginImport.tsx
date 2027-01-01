import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { useMessages } from "gt-react";
import { KeyRoundIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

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

/** Only in the desktop app, for a browser on this computer that keeps its logins. */
export function ChromeLoginImport({
  environmentId,
  profileId,
}: {
  readonly environmentId: EnvironmentId;
  /** The browser profile to import into, or null where the browser is not this computer's. */
  readonly profileId: string | null;
}) {
  const local = usePrimaryEnvironmentId();
  const denial = managedCapabilityDenial(
    usePrimaryManagedPolicy(),
    "browserCookieImport",
    useMessages(),
  );
  if (
    !previewBridge ||
    local !== environmentId ||
    profileId === null ||
    profileId === INCOGNITO_BROWSER_PROFILE_ID
  )
    return null;
  return (
    <ChromeLoginImportControl
      bridge={previewBridge}
      environmentId={environmentId}
      profileId={profileId}
      denial={denial}
    />
  );
}

// English, and kept out of T3's translation files, like the rest of this interface's own text.
const LABEL = "Import logins from Chrome";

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
    <section className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <Button
        size="sm"
        variant="outline"
        disabled={running || denial !== undefined}
        onClick={() => void importChromeLogins(bridge, environmentId, profileId)}
      >
        {running ? <Spinner aria-hidden /> : <KeyRoundIcon />}
        {LABEL}
      </Button>
      <p
        role="status"
        className={`min-w-0 text-xs wrap-anywhere ${
          denial === undefined && status?.tone === "failed"
            ? "text-warning-foreground"
            : "text-muted-foreground"
        }`}
      >
        {text}
      </p>
    </section>
  );
}
