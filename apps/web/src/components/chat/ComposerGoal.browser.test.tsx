import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ComposerGoal } from "./ComposerGoal";
import { goalNowItem } from "./ThreadActivityBanners";

it("keeps the full goal and usage behind its status and sends the native actions", async () => {
  const objective = "Review the changes\nCheck the result with a second account.";
  const commands: string[] = [];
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
  await using screen = await render(<ComposerGoal goal={goal} />);
  expect(screen.container.textContent).not.toContain("123 tokens");
  await screen.getByRole("button", { name: "Resume" }).click();
  await screen.getByRole("button", { name: "Clear" }).click();
  expect(commands).toEqual(["/goal resume", "/goal clear"]);
  await screen.getByRole("button", { name: "Goal paused" }).click();
  await expect.element(page.getByText(/Check the result with a second account/)).toBeVisible();
  await expect.element(page.getByText("123 tokens")).toBeVisible();
  await screen.rerender(<ComposerGoal goal={null} />);
  expect(screen.container.querySelector("[data-composer-goal]")).toBeNull();
});
