import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { GpuRow, LocalGpu, MachineGpu } from "./MachineGpu";

it("shows the GPU percentage only for a fresh reading on this Mac", async () => {
  const sample = { at: 100, percent: 33 };
  await using screen = await render(<GpuRow local sample={sample} now={200} />);
  const row = screen.getByRole("img", { name: "GPU: 33%" });
  await expect.element(row).toBeVisible();
  await expect.element(row.getByText("33%")).toBeVisible();

  await screen.rerender(<GpuRow local sample={sample} now={10_101} />);
  await expect.element(screen.getByText("GPU")).not.toBeInTheDocument();
  await screen.rerender(<GpuRow local={false} sample={sample} now={200} />);
  await expect.element(screen.getByText("GPU")).not.toBeInTheDocument();
});

const mac = EnvironmentId.make("local");
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const row = (active: boolean) => <LocalGpu environmentId={mac} pollingActive={active} />;

it("holds the last GPU sample without polling on blur and reads immediately on focus", async () => {
  await using screen = await render(row(false), { router: false });
  using _timers = fakeTimers({ now: 10_000 });
  let sample = { at: 10_000, percent: 38 };
  using read = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(sample));
  await screen.rerender(row(true));
  await tick(0);
  expect(screen.container.textContent).toContain("38%");
  await screen.rerender(row(false));
  await tick(60_000);
  expect(read).toHaveBeenCalledOnce();
  expect(screen.container.textContent).toContain("38%");

  sample = { at: 70_000, percent: 81 };
  await screen.rerender(row(true));
  await tick(0);
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.container.textContent).toContain("81%");
  await screen.rerender(<MachineGpu environmentId={EnvironmentId.make("remote")} pollingActive />);
  expect(screen.container.textContent).not.toContain("GPU");
});

it("counts only active time against the expiry when the sampler stops", async () => {
  await using screen = await render(row(false), { router: false });
  using _timers = fakeTimers({ now: 10_000 });
  using _read = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ at: 10_000, percent: 12 }));
  await screen.rerender(row(true));
  await tick(4_000);
  expect(screen.container.textContent).toContain("12%");
  await screen.rerender(row(false));
  await tick(30_000);
  await screen.rerender(row(true));
  await tick(5_999);
  expect(screen.container.textContent).toContain("12%");
  await tick(1);
  expect(screen.container.textContent).not.toContain("GPU");
});
