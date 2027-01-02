import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ComposerActivityPill } from "./ComposerActivityPill";
import { goalNowItem } from "./ThreadActivityBanners";

function pill(working: boolean, commands: string[]) {
  const objective = "Review the changes\nCheck the result with a second account.";
  const goal = goalNowItem({
    threadId: ThreadId.make("paused"),
    goal: { status: "paused", objective, tokensUsed: 123 },
    driver: ProviderDriverKind.make("codex"),
    isWorking: false,
    locale: "en",
    onSendCommand: async (text) => {
      commands.push(text);
    },
  });
  return (
    <div style={{ position: "relative", marginTop: "60vh" }}>
      <ComposerActivityPill
        environmentId={EnvironmentId.make("local")}
        agents={null}
        runId={null}
        work={null}
        attention={null}
        startup={null}
        working={working}
        compacting={false}
        startedAt={null}
        goal={goal}
        threadRef={null}
        workspaceRoot={undefined}
        checkpoints={[]}
        onAgents={() => {}}
        onChanges={undefined}
        scroll={null}
      />
      <div>Composer</div>
    </div>
  );
}

it("opens the goal inside the one working pill on hover", async () => {
  const commands: string[] = [];
  await using screen = await render(pill(true, commands));
  const trigger = screen.getByRole("button", { name: "Working" });
  await expect.element(trigger).toBeVisible();
  expect(screen.container.querySelectorAll('[data-activity="frame"]')).toHaveLength(1);
  expect(screen.container.textContent).not.toContain("123 tokens");
  await trigger.hover();
  await expect.element(screen.getByText(/Check the result with a second account/)).toBeVisible();
  await expect.element(screen.getByText("123 tokens")).toBeVisible();
  await expect.element(screen.getByText("Goal paused")).toBeVisible();
  expect(screen.container.querySelectorAll('[data-activity="frame"]')).toHaveLength(1);
  await screen.getByRole("button", { name: "Resume" }).click();
  await screen.getByRole("button", { name: "Clear" }).click();
  expect(commands).toEqual(["/goal resume", "/goal clear"]);
  await screen.getByText("Composer").hover();
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
});

it("uses the short goal state at rest and keeps the details open after a click", async () => {
  const commands: string[] = [];
  await using screen = await render(pill(false, commands));
  const trigger = screen.getByRole("button", { name: "Goal paused" });
  await expect.element(trigger).toBeVisible();
  expect(screen.container.querySelector('[data-activity="spark"]')).toBeNull();
  await trigger.click();
  await screen.getByText("Composer").hover();
  await expect.element(screen.getByText(/Review the changes/)).toBeVisible();
  await screen.getByRole("button", { name: "Resume" }).click();
  await screen.getByRole("button", { name: "Clear" }).click();
  expect(commands).toEqual(["/goal resume", "/goal clear"]);
  await trigger.click();
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
});
