import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BrowserImportResult, BrowserImportSource } from "@t3tools/contracts/browserImport";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { ChromeLoginImportControl } from "./ChromeLoginImport";
// A saved approval from an older build must be ignored.
const CONSENT_KEY = "t3code:chrome-login-import-consent:v1";

const LOCAL = EnvironmentId.make("local");

const CHROME: BrowserImportSource = {
  id: "chrome",
  name: "Chrome",
  profiles: [
    { directory: "Profile 1", name: "Work" },
    { directory: "Default", name: "Me" },
  ],
};
const button = page.getByRole("button", { name: "Import logins from Chrome" });

// The desktop app's side is always faked: no test reads a real browser.
function fakeDesktop(consented: boolean) {
  if (consented) window.localStorage.setItem(CONSENT_KEY, "true");
  else window.localStorage.removeItem(CONSENT_KEY);
  const list = vi.fn(async (): Promise<ReadonlyArray<BrowserImportSource>> => [CHROME]);
  const importCookies = vi.fn<(input: unknown) => Promise<BrowserImportResult>>();
  const control = (denial?: string) => (
    <>
      <ChromeLoginImportControl
        bridge={{ listBrowserImportSources: list, importBrowserCookies: importCookies }}
        environmentId={LOCAL}
        profileId="default"
        denial={denial}
      />
      <ConfirmDialogHost />
    </>
  );
  return { list, importCookies, control };
}

it("confirms each request for the active profile and keeps the outcome", async () => {
  const { importCookies, control } = fakeDesktop(false);
  await using screen = await render(control());
  await button.click();
  await expect.element(page.getByText(/^Agents that use T3's browser can then act/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.element(button).toBeEnabled();
  expect(importCookies).not.toHaveBeenCalled();

  const done = Promise.withResolvers<BrowserImportResult>();
  importCookies.mockReturnValueOnce(done.promise);
  await button.click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect.element(screen.getByText(/^Importing Chrome's logins…/)).toBeVisible();
  await expect.element(button).toBeDisabled();
  expect(importCookies).toHaveBeenCalledExactlyOnceWith({
    environmentId: LOCAL,
    sourceId: "chrome",
    sourceProfileDirectory: "Default",
    targetProfileId: "default",
  });
  done.resolve({ imported: 1234, skipped: 1, skippedDomains: ["a.test"] });
  const outcome =
    "Imported Chrome's logins into the “Default” browser profile: 1,234 cookies. 1 cookie could not be copied (a.test).";
  await expect.element(screen.getByText(outcome)).toBeVisible();
  // The outcome remains available after switching tabs.
  await screen.rerender(null);
  await screen.rerender(control());
  await expect.element(screen.getByText(outcome)).toBeVisible();

  importCookies.mockResolvedValueOnce({ imported: 0, skipped: 0, skippedDomains: [] });
  await button.click();
  await expect
    .element(page.getByText(/^Import Chrome logins into the “Default” T3 profile/))
    .toBeVisible();
  expect(importCookies).toHaveBeenCalledTimes(1);
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect
    .element(screen.getByText("Nothing was imported. Chrome has no saved logins."))
    .toBeVisible();
});

it("ignores old consent and leaves the browser alone on Cancel", async () => {
  const { importCookies, control } = fakeDesktop(true);
  await using screen = await render(control());
  await button.click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Import logins from Chrome", exact: true }))
    .toBeEnabled();
  expect(importCookies).not.toHaveBeenCalled();
});

it("says exactly why nothing was imported", async () => {
  const { list, importCookies, control } = fakeDesktop(true);
  await using screen = await render(control());
  for (const [sources, said] of [
    [[{ ...CHROME, profiles: [], unavailable: "browserRunning" }], /Chrome is open\. Quit Chrome/],
    [[{ ...CHROME, profiles: [], unavailable: "notInstalled" }], /could not be found on this/],
    [[{ ...CHROME, profiles: [CHROME.profiles[0]!] }], /“Default” profile could not be found/],
  ] as const) {
    list.mockResolvedValueOnce(sources);
    await button.click();
    await expect.element(screen.getByText(said)).toBeVisible();
  }
  expect(importCookies).not.toHaveBeenCalled();
  const ipc = "Error invoking remote method 'desktop:preview-import-cookies': ";
  for (const [message, said] of [
    // Chrome was opened between the look and the import.
    ["Importing cookies from chrome failed: browserRunning.", /Chrome is open\. Quit Chrome/],
    ["Importing cookies from chrome failed: needsKeychainApproval.", /Keychain was refused/],
    ["Importing cookies from chrome failed: readFailed.", /saved logins could not be read/],
    [
      "BrowserImportPolicyError: Acme's policy does not allow importing browser cookies.",
      "Nothing was imported. Acme's policy does not allow importing browser cookies.",
    ],
  ] as const) {
    importCookies.mockRejectedValueOnce(new Error(ipc + message));
    await button.click();
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect.element(screen.getByText(said)).toBeVisible();
  }
});

it("is off and says so under a policy that forbids it", async () => {
  const { control } = fakeDesktop(true);
  const denial = "Acme's policy does not allow importing browser cookies.";
  await using screen = await render(control(denial));
  await expect.element(button).toBeDisabled();
  await expect.element(screen.getByText(denial)).toBeVisible();
});
