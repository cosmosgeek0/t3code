import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { DraftId } from "../../composerDraftStore";
import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { environmentProjects } from "../../state/projects";
import { BranchToolbar } from "../BranchToolbar";
import {
  PrimaryConnectionTarget,
  type EnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";
import { environmentPresentations } from "../../state/presentation";
import { accessFor, footerMenus, workMenu, workControls, workspaceOnly } from "./ComposerMachine";
import { ComposerAttachButton } from "./ComposerAttachmentStrip";
import { resolveRuntimeModeOption } from "./runtimeModeConfig";
import { ComposerSurface } from "./ComposerSurface";
import css from "../../index.css?inline";

it.each([
  { width: 260, draft: true },
  { width: 840, draft: true },
  { width: 260, draft: false },
  { width: 840, draft: false },
])("one set of footer controls at $width pixels, draft=$draft", async ({ width, draft }) => {
  const environmentId = EnvironmentId.make("local");
  const projectId = ProjectId.make("scratch");
  const project: EnvironmentProject = {
    id: projectId,
    environmentId,
    title: draft ? "Scratch" : "Reports",
    workspaceRoot: "/scratch",
    ...(draft ? { isScratch: true as const } : {}),
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
  const atom = environmentProjects.projectAtom(scopeProjectRef(environmentId, projectId));
  const presentation: EnvironmentPresentation = {
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Mac",
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    serverConfig: null,
    refusedRouteIds: [],
  };
  const hosts = environmentPresentations.presentationsAtom;
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(hosts, new Map([[environmentId, presentation]])),
      Atom.initialValue(atom, project),
      Atom.initialValue(environmentProjects.projectsAtom, [project]),
    ],
  });
  using cleanup = new DisposableStack();
  cleanup.defer(() => registry.dispose());
  cleanup.defer(registry.mount(atom));
  cleanup.defer(registry.mount(environmentProjects.projectsAtom));
  cleanup.defer(registry.mount(hosts));
  const draftId = draft ? DraftId.make("new") : null;
  const thread = { environmentId, threadId: ThreadId.make("chat") };
  const choice = footerMenus(workMenu(project, draftId, null, false, false));
  const access = accessFor("full-access", [resolveRuntimeModeOption("full-access")])(vi.fn(), null);
  const work = workControls(choice.machineChoice, thread, access);
  await using screen = await render(
    <RegistryContext value={registry}>
      <div style={{ width }}>
        <style>{css}</style>
        <ComposerSurface.Shell contextRow>
          <div data-chat-composer-footer="true" className="flex flex-nowrap items-center">
            {work(!draft, <ComposerAttachButton onOpenPicker={vi.fn()} />)}
            <button type="button">Model</button>
            <button type="button">Send</button>
          </div>
          <BranchToolbar
            environmentId={environmentId}
            projectId={projectId}
            threadId={ThreadId.make("new")}
            {...(draftId ? { draftId } : {})}
            availableEnvironments={[
              { environmentId, projectId, label: "MSI", isPrimary: false, machine: "laptop" },
            ]}
            worktreePath={null}
            isServerThread={!draft}
            showGitControls={false}
            envMode="local"
            envLocked={false}
            startFromOrigin={false}
            onStartFromOriginChange={vi.fn()}
            onEnvModeChange={vi.fn()}
            {...workspaceOnly()}
          />
        </ComposerSurface.Shell>
      </div>
    </RegistryContext>,
    { router: "/" },
  );
  const machine = screen.getByRole("button", { name: "Machine · Mac" });
  const folder = screen.getByRole("button", {
    name: draft ? "Folder · No folder" : "Folder · Reports",
  });
  await expect.element(machine).toBeEnabled();
  await expect.element(folder).toBeEnabled();
  await expect
    .element(screen.getByRole("button", { name: "Permissions: Full access" }))
    .toBeVisible();
  const row = screen.container.querySelector<HTMLElement>("[data-chat-composer-footer]")!;
  expect(row.querySelectorAll("[data-work-controls] button")).toHaveLength(3);
  expect(screen.container.querySelectorAll("button")).toHaveLength(5);
  expect(row.querySelector(".lucide-paperclip")).toBeNull();
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  const label = row.querySelector<HTMLElement>("[data-composer-label]")!;
  expect(label.offsetWidth > 0).toBe(width === 840);
  if (!draft) {
    await userEvent.click(machine);
    await expect
      .element(page.getByRole("menuitem", { name: /Continue on another machine/ }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(page.getByText("Wait for this chat and its tasks to finish."))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
  }
  await userEvent.click(folder);
  if (draft) {
    await expect.element(page.getByRole("menuitem", { name: "Open a folder…" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "No folder" })).toBeVisible();
  } else {
    await expect
      .element(page.getByRole("menuitem", { name: /Move to another folder/ }))
      .toHaveAttribute("aria-disabled", "true");
  }
});
