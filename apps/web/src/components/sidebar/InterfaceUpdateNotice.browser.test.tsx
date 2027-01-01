import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { APP_VERSION } from "../../branding";
import { interfaceStatus } from "../../interfaceStatus";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { InterfaceUpdateNotice } from "./InterfaceUpdateNotice";
import { installLocalUpdate } from "./SidebarUpdatePill";

const NEXT = "0.1.19-nightly.20270101.7124";
const UPDATED_KEY = "t3code:interface-updated:v1";

// T3's own install function, with the line that asks the interface first.
it("says where the interface stands until that changes, and asks again before an update it is not ready for", async () => {
  window.localStorage.setItem(
    UPDATED_KEY,
    JSON.stringify({ version: APP_VERSION, from: "0.1.19-nightly.20261231.7098" }),
  );
  const installed: Array<string | undefined> = [];
  const state = { status: "downloaded", downloadedVersion: NEXT } as DesktopUpdateState;
  const bridge = {
    installUpdate: async (version?: string) => {
      installed.push(version);
      return { accepted: true, completed: true, state };
    },
    onUpdateState: () => () => {},
  } as unknown as DesktopBridge;
  const question = page.getByRole("heading", { name: "Update to T3 Nightly 7124 anyway?" });
  try {
    await using screen = await render(
      <>
        <InterfaceUpdateNotice />
        <ConfirmDialogHost />
      </>,
    );
    // After an update: said until dismissed, not for some seconds.
    const updated = screen.getByText(/^Interface updated to match T3 /);
    await expect.element(updated).toBeVisible();
    await expect.element(screen.getByText(/built for Nightly 7098, which is kept/)).toBeVisible();
    // An interface without its updater holds no update.
    expect(await installLocalUpdate(bridge, NEXT)).toBe(true);
    await screen.getByRole("button", { name: "Dismiss" }).click();
    await expect.element(updated).not.toBeInTheDocument();
    expect(window.localStorage.getItem(UPDATED_KEY)).toBeNull();

    interfaceStatus.show({ kind: "preparing", version: NEXT, behind: false });
    await expect
      .element(screen.getByText("Preparing your interface for T3 Nightly 7124"))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    // Not ready: the update is one more question away, and No leaves T3 as it is.
    const refused = installLocalUpdate(bridge, NEXT);
    await expect.element(question).toBeVisible();
    await expect
      .element(page.getByText(/^Your interface is not ready for T3 Nightly 7124 yet\./))
      .toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect([await refused, installed.length]).toEqual([false, 1]);
    const accepted = installLocalUpdate(bridge, NEXT);
    await expect.element(question).toBeVisible();
    await page.getByRole("button", { name: "Confirm" }).click();
    expect([await accepted, installed.length]).toEqual([true, 2]);

    // The updater's whole account is one press away and does not push the rest out of reach.
    const account = "A repair agent did not get there. ".repeat(30).trim();
    interfaceStatus.show({
      kind: "unfit",
      version: NEXT,
      behind: false,
      thread: null,
      message: account,
    });
    await expect
      .element(screen.getByText("Not ready: your interface does not fit T3 Nightly 7124"))
      .toBeVisible();
    await expect.element(screen.getByText(account)).not.toBeVisible();
    await screen.getByText("Details").click();
    await expect.element(screen.getByText(account)).toBeVisible();
    const held = installLocalUpdate(bridge, NEXT);
    await expect.element(question).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect([await held, installed.length]).toEqual([false, 2]);

    // Ready: the update goes ahead as it always did.
    interfaceStatus.show({ kind: "ready", version: NEXT, behind: false, off: [] });
    await expect.element(screen.getByText("Interface ready for T3 Nightly 7124")).toBeVisible();
    expect([await installLocalUpdate(bridge, NEXT), installed.length]).toEqual([true, 3]);
    await expect.element(question).not.toBeInTheDocument();

    interfaceStatus.show(null);
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  } finally {
    window.localStorage.removeItem(UPDATED_KEY);
    interfaceStatus.show(null);
  }
});
