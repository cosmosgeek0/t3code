import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import {
  ComposerActivityPill,
  composerFooter,
  type ComposerActivity,
} from "./ComposerActivityPill";
import { ThreadNow } from "./ThreadNow";

const idle: ComposerActivity = {
  environmentId: EnvironmentId.make("local"),
  threadRef: null,
  runId: null,
  agents: null,
  working: false,
  compacting: false,
  work: null,
  attention: null,
  goal: null,
  checkpoints: [],
  startedAt: null,
  startup: null,
  workspaceRoot: undefined,
  onAgents: vi.fn(),
  onChanges: undefined,
  scroll: null,
};

it("shows the spinning pill while working and retires it on stop", async () => {
  const scroll = { summary: null, onClick: vi.fn() };
  await using screen = await render(
    <div style={{ position: "relative", marginTop: "50vh" }}>
      <ComposerActivityPill {...idle} working scroll={scroll} />
    </div>,
  );
  await expect.element(screen.getByRole("button", { name: "Working" })).toBeVisible();
  expect(screen.container.querySelectorAll('[data-activity="spark"] i')).toHaveLength(10);
  await screen.getByRole("button", { name: "Scroll to end" }).click();
  expect(scroll.onClick).toHaveBeenCalledOnce();
  await screen.rerender(<ComposerActivityPill {...idle} compacting />);
  await expect.element(screen.getByText("Compacting context")).toBeVisible();
  await screen.rerender(<ComposerActivityPill {...idle} />);
  expect(screen.container.querySelector("[data-composer-status]")).toBeNull();
});

it("moves work controls out of the timeline only while the composer is mounted", async () => {
  const stop = vi.fn();
  const work = {
    id: "background",
    icon: null,
    title: "Running",
    actions: <button onClick={stop}>Stop</button>,
  };
  const timeline = (mounted: boolean) => (
    <ThreadNow attention={null} work={work} goal={null} {...composerFooter(mounted)} />
  );
  await using screen = await render(
    <>
      {timeline(true)}
      <div style={{ position: "relative", marginTop: "50vh" }}>
        <ComposerActivityPill {...idle} work={work} />
      </div>
    </>,
  );
  await expect.element(screen.getByText("Stop")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Running" }).click();
  await screen.getByRole("button", { name: "Stop" }).click();
  expect(stop).toHaveBeenCalledOnce();
  await screen.rerender(timeline(false));
  await expect.element(screen.getByText("Stop")).toBeVisible();
});
