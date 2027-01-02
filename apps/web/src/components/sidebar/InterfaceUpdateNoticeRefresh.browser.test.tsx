import { expect, it } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { interfaceStatus } from "../../interfaceStatus";
import { InterfaceUpdateNotice } from "./InterfaceUpdateNotice";

it("shows T3 first and loads only on a click while audio is idle", async () => {
  let loads = 0;
  const audio = { voice: true, status: "idle" };
  const actions = {
    voiceActive: () => audio.voice,
    reading: () => audio.status,
    load: async () => {
      loads++;
      return false;
    },
  };
  interfaceStatus.show({ kind: "ready", version: "1.2.3", behind: false, off: [] });
  interfaceStatus.refreshReady(true);
  try {
    await using screen = await render(<InterfaceUpdateNotice actions={actions} />);
    const load = screen.getByRole("button", { name: "Load now" });
    await expect.element(screen.getByText("Loading it will reload this window.")).toBeVisible();
    const ready = screen.getByText("A newer interface is ready");
    const first = screen.getByText("Interface ready for T3 1.2.3");
    expect(
      first.element().compareDocumentPosition(ready.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect.element(load).toBeDisabled();
    await expect.element(screen.getByText(/Wait for voice input/)).toBeVisible();
    audio.status = "playing";
    audio.voice = false;
    await expect.element(screen.getByText(/Stop Read Aloud/)).toBeVisible();
    await expect.element(load).toBeDisabled();
    audio.status = "idle";
    interfaceStatus.show(null);
    await expect.element(load).toBeEnabled();
    expect(loads).toBe(0);
    await load.click();
    expect(loads).toBe(1);
    interfaceStatus.refreshReady(false);
    await expect.element(load).not.toBeInTheDocument();
  } finally {
    interfaceStatus.refreshReady(false);
    interfaceStatus.show(null);
  }
});
