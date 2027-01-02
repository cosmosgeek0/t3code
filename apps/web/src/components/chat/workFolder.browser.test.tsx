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
import { ComposerContextPermissions } from "../ComposerContextPermissions";
import { ComposerSurface } from "./ComposerSurface";
import css from "../../index.css?inline";

it.each([260, 840])("shows one set of start screen controls at %i pixels", async (width) => {
  const environmentId = EnvironmentId.make("local");
  const projectId = ProjectId.make("scratch");
  const project: EnvironmentProject = {
    id: projectId,
    environmentId,
    title: "Scratch",
    workspaceRoot: "/scratch",
    isScratch: true,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
  const atom = environmentProjects.projectAtom(scopeProjectRef(environmentId, projectId));
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(atom, project),
      Atom.initialValue(environmentProjects.projectsAtom, [project]),
    ],
  });
  using cleanup = new DisposableStack();
  cleanup.defer(() => registry.dispose());
  cleanup.defer(registry.mount(atom));
  cleanup.defer(registry.mount(environmentProjects.projectsAtom));
  await using screen = await render(
    <RegistryContext value={registry}>
      <div style={{ width }}>
        <style>{css}</style>
        <ComposerSurface.Shell contextRow>
          <BranchToolbar
            environmentId={environmentId}
            projectId={projectId}
            threadId={ThreadId.make("new")}
            draftId={DraftId.make("new")}
            availableEnvironments={[
              { environmentId, projectId, label: "MSI", isPrimary: false, machine: "laptop" },
            ]}
            worktreePath={null}
            isServerThread={false}
            showGitControls={false}
            envMode="local"
            envLocked={false}
            startFromOrigin={false}
            onStartFromOriginChange={vi.fn()}
            onEnvModeChange={vi.fn()}
            trailing={
              <ComposerContextPermissions
                environmentId={null}
                runtimeMode="full-access"
                supportedRuntimeModes={undefined}
                instanceId={undefined}
                cwd={null}
                onRuntimeModeChange={vi.fn()}
              />
            }
          />
        </ComposerSurface.Shell>
      </div>
    </RegistryContext>,
    { router: "/" },
  );
  await expect.element(screen.getByRole("button", { name: /^Machine ·/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Permissions: Full access" }))
    .toBeVisible();
  expect(document.querySelectorAll("[data-composer-context-control]")).toHaveLength(3);
  await userEvent.click(screen.getByRole("button", { name: "Folder · No folder" }));
  await expect.element(page.getByRole("menuitem", { name: "Open a folder…" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "No folder" })).toBeVisible();
});
