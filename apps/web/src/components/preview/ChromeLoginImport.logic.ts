/* oxlint-disable t3code/no-untranslated-copy -- This interface's own text is English and kept out of T3's translation files. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BrowserImportFailureReason,
  type BrowserImportResult,
  type BrowserImportSource,
} from "@t3tools/contracts/browserImport";
import { findBrowserProfile, resolveBrowserProfiles } from "@t3tools/contracts/browserProfile";
import type { DesktopPreviewBridge } from "@t3tools/contracts/ipc";
import { browserImportFailureMessage } from "@t3tools/client-runtime/contract-labels";
import * as Schema from "effect/Schema";

import { requestConfirmDialog } from "~/confirmDialog";
import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { formatSkippedDomains } from "../settings/browserImportWizard.logic";

/** Chrome's own name for the folder of its first profile. */
const CHROME_PROFILE = "Default";
export const CONSENT_KEY = "t3code:chrome-login-import-consent:v1";

const CONSENT_QUESTION = [
  "Import your Chrome logins into T3's browser?",
  "Agents that use T3's browser can then act on those sites as you. This copies the logins Chrome has now and changes nothing in Chrome. T3 asks this only once.",
].join("\n");

export type ImportBridge = Pick<
  DesktopPreviewBridge,
  "listBrowserImportSources" | "importBrowserCookies"
>;

export interface ImportStatus {
  readonly tone: "running" | "done" | "failed";
  readonly text: string;
  readonly profileId: string;
}

// Kept outside the start tab, which closes when a page opens, so the outcome is still there after.
let status: ImportStatus | null = null;
let busy = false;
const listeners = new Set<() => void>();

export const chromeLoginImport = {
  get: () => status,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

function show(next: ImportStatus | null) {
  status = next;
  for (const listener of listeners) listener();
}

function failureText(reason: BrowserImportFailureReason): string {
  switch (reason) {
    case "browserRunning":
      return "Nothing was imported: Chrome is open. Quit Chrome (⌘Q), then click again.";
    case "notInstalled":
      return "Nothing was imported: Chrome, or its saved logins, could not be found on this computer.";
    case "needsKeychainApproval":
      return "Nothing was imported: access to Chrome's key in the Keychain was refused. Click again and allow it when macOS asks.";
    case "unknownSourceProfile":
      return `Nothing was imported: Chrome's “${CHROME_PROFILE}” profile could not be found.`;
    case "readFailed":
      return "Nothing was imported: Chrome's saved logins could not be read.";
    default:
      return `Nothing was imported. ${browserImportFailureMessage(reason)}`;
  }
}

/** The bridge passes on only an error's message. Read as T3's import wizard reads it. */
export function importErrorText(cause: unknown): string {
  const message = String((cause as { message?: unknown } | undefined)?.message ?? "");
  const refusal =
    /The managed policy at .* importing browser cookies is not allowed\./u.exec(message)?.[0] ??
    /(?:^|: )([^:]*'s policy does not allow importing browser cookies\.)/u.exec(message)?.[1];
  if (refusal) return `Nothing was imported. ${refusal}`;
  return failureText(
    BrowserImportFailureReason.literals.find((reason) => message.includes(`failed: ${reason}.`)) ??
      "readFailed",
  );
}

export function importedText(result: BrowserImportResult, profileName: string): string {
  const cookies = (count: number) =>
    `${count.toLocaleString("en")} cookie${count === 1 ? "" : "s"}`;
  const domains = formatSkippedDomains(result.skippedDomains);
  const skipped =
    result.skipped > 0
      ? ` ${cookies(result.skipped)} could not be copied${domains ? ` (${domains})` : ""}.`
      : "";
  if (result.imported > 0)
    return `Imported Chrome's logins into the “${profileName}” browser profile: ${cookies(result.imported)}.${skipped}`;
  return `Nothing was imported.${skipped || " Chrome has no saved logins."}`;
}

const targetProfile = (profileId: string) =>
  findBrowserProfile(resolveBrowserProfiles(getClientSettings().browserProfiles), profileId);

/** T3's own import, for Chrome's default profile and the browser profile in use. */
export async function importChromeLogins(
  bridge: ImportBridge,
  environmentId: EnvironmentId,
  profileId: string,
): Promise<void> {
  if (busy) return;
  busy = true;
  const say = (tone: ImportStatus["tone"], text: string) => show({ tone, text, profileId });
  try {
    say("running", "Looking for Chrome…");
    let chrome: BrowserImportSource | undefined;
    try {
      await ensureClientSettingsHydrated();
      chrome = (await bridge.listBrowserImportSources()).find((source) => source.id === "chrome");
    } catch {
      return say("failed", "Nothing was imported: T3 could not look for Chrome. Try again.");
    }
    if (!chrome) return say("failed", failureText("notInstalled"));
    if (chrome.unavailable) return say("failed", failureText(chrome.unavailable));
    if (!chrome.profiles.some((profile) => profile.directory === CHROME_PROFILE))
      return say("failed", failureText("unknownSourceProfile"));
    if (!targetProfile(profileId)) return say("failed", failureText("sessionUnavailable"));

    if (!readLocalStorageValue(CONSENT_KEY, false, Schema.Boolean)) {
      if (!(await requestConfirmDialog(CONSENT_QUESTION))) return show(null);
      writeLocalStorageValue(CONSENT_KEY, true, false, Schema.Boolean);
    }
    say("running", "Importing Chrome's logins… Allow Keychain access if macOS asks.");
    try {
      const result = await bridge.importBrowserCookies({
        environmentId,
        sourceId: chrome.id,
        sourceProfileDirectory: CHROME_PROFILE,
        targetProfileId: profileId,
      });
      const target = targetProfile(profileId);
      if (!target)
        return say("failed", "The browser profile was removed while the logins were imported.");
      say(result.imported > 0 ? "done" : "failed", importedText(result, target.name));
    } catch (cause) {
      say("failed", importErrorText(cause));
    }
  } finally {
    busy = false;
  }
}
