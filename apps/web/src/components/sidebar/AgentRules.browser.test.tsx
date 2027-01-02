import { RegistryProvider } from "@effect/atom-react";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { agentRulesFileAtom, type RulesFile } from "./AgentRulesFile";
import { SidebarChromeFooter } from "./SidebarChrome";

function footer(file: RulesFile | null) {
  return render(
    <RegistryProvider initialValues={[[agentRulesFileAtom, file]]}>
      <SidebarProvider>
        <SharedTooltipProvider>
          <Sidebar collapsible="none">
            <SidebarChromeFooter isElectron />
          </Sidebar>
        </SharedTooltipProvider>
      </SidebarProvider>
    </RegistryProvider>,
  );
}

const button = (name: string) => page.getByRole("button", { name, exact: true });
const editor = () => page.getByRole("textbox", { name: "Agent rules" });

it("opens the last footer icon and saves exactly the edited text", async () => {
  const write = vi.fn<RulesFile["write"]>().mockResolvedValue("saved");
  const read = vi.fn().mockResolvedValueOnce("probe").mockResolvedValue("# Rules\n");
  await using screen = await footer({ read, write });
  const trigger = screen.getByRole("button", { name: "Agent rules" });
  await expect.element(trigger).toBeVisible();
  const menu = trigger.element().closest('[data-slot="sidebar-menu"]');
  expect(menu?.closest('[data-slot="sidebar-footer"]')).toBeTruthy();
  const previous = trigger.element().closest("li")?.previousElementSibling;
  expect(previous?.querySelector("button")?.getAttribute("aria-label")).toBe("Wrapped 2026");
  await trigger.click();
  await expect.element(editor()).toHaveValue("# Rules\n");
  const edited = "  # Rules\n\nUse café ☕  \n";
  await editor().fill(edited);
  await button("Save").click();
  await expect.element(page.getByText(/^Last saved at/)).toBeVisible();
  expect(write).toHaveBeenCalledExactlyOnceWith({
    contents: edited,
    ifRevisions: [fileContentRevision("# Rules\n")],
  });
  await editor().fill("unsaved");
  await button("Close agent rules").click();
  await button("Keep editing").click();
  await expect.element(editor()).toHaveValue("unsaved");
});

it("keeps both versions until the user loads the newer one", async () => {
  let disk = "first";
  const file: RulesFile = {
    read: async () => disk,
    async write({ contents, ifRevisions }) {
      if (!ifRevisions.includes(fileContentRevision(disk))) return "changed";
      disk = contents;
      return "saved";
    },
  };
  await using screen = await footer(file);
  await screen.getByRole("button", { name: "Agent rules" }).click();
  await expect.element(editor()).toHaveValue("first");
  await editor().fill("mine");
  disk = "theirs";
  await button("Save").click();
  await expect.element(page.getByText(/The file changed on disk/)).toBeVisible();
  expect(disk).toBe("theirs");
  await expect.element(editor()).toHaveValue("mine");
  await button("Load newer text").click();
  await expect.element(editor()).toHaveValue("theirs");
});

it("explains a read failure after the file was available", async () => {
  const read = vi.fn().mockResolvedValueOnce("probe").mockResolvedValue(null);
  await using screen = await footer({ read, write: vi.fn() });
  await screen.getByRole("button", { name: "Agent rules" }).click();
  await expect.element(page.getByText("Could not read the agent rules.")).toBeVisible();
  await expect.element(button("Try again")).toBeVisible();
  await expect.element(button("Save")).toBeDisabled();
});

it("hides the button without local file access", async () => {
  await using screen = await footer(null);
  await expect.element(screen.getByRole("button", { name: "Agent rules" })).not.toBeInTheDocument();
});

it("keeps the draft after a failed save", async () => {
  const file: RulesFile = { read: async () => "original", write: async () => "failed" };
  await using screen = await footer(file);
  await screen.getByRole("button", { name: "Agent rules" }).click();
  await editor().fill("keep this");
  await button("Save").click();
  await expect.element(page.getByText(/Could not save the agent rules/)).toBeVisible();
  await expect.element(editor()).toHaveValue("keep this");
});
