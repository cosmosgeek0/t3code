import { RegistryProvider } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { FilePreviewDialogHost } from "../files/FilePreviewDialog";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { agentRulesFileAtom, rulesProjectAtom, useRulesTabProps } from "./AgentRulesFile";
import { SidebarChromeFooter } from "./SidebarChrome";

const project = {
  environmentId: EnvironmentId.make("local"),
  cwd: "/Users/test/.agents",
  projectId: ProjectId.make("agents"),
  projectName: "Agents",
};

function footer(path: string, available = true) {
  const root = createRootRoute({
    component: () => (
      <SidebarProvider>
        <SharedTooltipProvider>
          <Sidebar collapsible="none">
            <SidebarChromeFooter isElectron />
          </Sidebar>
        </SharedTooltipProvider>
      </SidebarProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/" }),
      createRoute({ getParentRoute: () => root, path: "/draft/$draftId" }),
      createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    disableGlobalCatchBoundary: true,
  });
  return render(
    <RegistryProvider initialValues={[[agentRulesFileAtom, available ? project : null]]}>
      <RouterProvider router={router} />
    </RegistryProvider>,
    { router: false },
  );
}

function fileDialog(ref: ScopedThreadRef, draftId?: DraftId) {
  return render(
    <AppAtomRegistryProvider>
      <FilePreviewDialogHost
        threadRef={ref}
        workspaceRoot="/chat"
        projectName="Chat"
        projectId={undefined}
        composerDraftTarget={draftId ?? ref}
        keybindings={[]}
        availableEditors={[]}
        pendingSurfaceIds={new Set()}
        onPendingChange={() => {}}
        workspaceMutationId={null}
      />
    </AppAtomRegistryProvider>,
  );
}

it.each(["local", "remote"])("opens a dialog then one kept tab in a %s chat", async (host) => {
  const ref = { environmentId: EnvironmentId.make(host), threadId: ThreadId.make("chat") };
  const state = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
  const path = (host === "local" ? "" : "local:") + "/Users/test/.agents/AGENTS.md";
  useRightPanelStore.getState().openBrowser(ref, "browser");
  await using screen = await footer(`/${host}/chat`);
  await using _dialog = await fileDialog(ref);
  const trigger = screen.getByRole("button", { name: "Agent rules" });
  await expect.element(trigger).toBeVisible();
  expect(trigger.element().closest('[data-slot="sidebar-footer"]')).toBeTruthy();
  const previous = trigger.element().closest("li")?.previousElementSibling;
  expect(previous?.querySelector("button")?.getAttribute("aria-label")).toBe("Wrapped 2026");
  await trigger.click();
  await expect.element(page.getByRole("dialog", { name: path })).toBeVisible();
  expect(document.querySelector('[data-slot="sheet-popup"]')).toBeNull();
  expect(state().surfaces.map((entry) => entry.kind)).toEqual(["preview"]);
  const panel = page.getByRole("button", { name: "Open in panel" });
  await panel.click();
  expect(state().isOpen).toBe(true);
  expect(state().activeSurfaceId).toBe(`file:${path}`);
  const file = state().surfaces.find((entry) => entry.kind === "file");
  if (!file) throw new Error("Missing file tab");
  expect(file.relativePath).toBe(path);
  expect(file.tabMode).not.toBe("preview");
  useRightPanelStore.getState().openBrowser(ref, "browser");
  expect(state().activeSurfaceId).not.toBe(file.id);
  await trigger.click();
  await panel.click();
  expect(state().activeSurfaceId).toBe(file.id);
  expect(state().surfaces).toHaveLength(2);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  function Target() {
    const props = useRulesTabProps(file!, ref.environmentId, () => {});
    return <output>{JSON.stringify(props)}</output>;
  }
  await using target = await render(
    <RegistryProvider initialValues={[[rulesProjectAtom, project]]}>
      <Target />
    </RegistryProvider>,
  );
  expect(JSON.parse(target.container.textContent ?? "")).toEqual({
    ...project,
    relativePath: "AGENTS.md",
  });
});

it.each(["local", "remote"])("uses the new draft’s dialog on a %s start screen", async (host) => {
  using reset = new DisposableStack();
  const drafts = useComposerDraftStore.getState();
  reset.defer(() => useComposerDraftStore.setState(drafts, true));
  const environmentId = EnvironmentId.make(host);
  const ref = { environmentId, threadId: ThreadId.make("unsent-thread") };
  const draftId = DraftId.make("home-draft");
  const workspace = scopeProjectRef(environmentId, ProjectId.make("no-project"));
  drafts.setProjectDraftThreadId(workspace, draftId, { threadId: ref.threadId });
  await using screen = await footer(`/draft/${draftId}`);
  await using _dialog = await fileDialog(ref, draftId);
  await screen.getByRole("button", { name: "Agent rules" }).click();
  const path = (host === "local" ? "" : "local:") + "/Users/test/.agents/AGENTS.md";
  await expect.element(page.getByRole("dialog", { name: path })).toBeVisible();
  await page.getByRole("button", { name: "Open in panel" }).click();
  const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
  expect(state.activeSurfaceId).toBe(`file:${path}`);
  expect(drafts.getDraftSession(draftId)?.threadId).toBe(ref.threadId);
  expect(drafts.getComposerDraft(draftId)?.prompt ?? "").toBe("");
});

it("hides Agent rules on the bare index before a dialog host exists", async () => {
  await using screen = await footer("/");
  await expect.element(screen.getByRole("button", { name: "Agent rules" })).not.toBeInTheDocument();
});

it("hides Agent rules without access to the local project", async () => {
  await using screen = await footer("/local/chat", false);
  await expect.element(screen.getByRole("button", { name: "Agent rules" })).not.toBeInTheDocument();
});
