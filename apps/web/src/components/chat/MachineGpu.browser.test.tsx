import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { GpuRow } from "./MachineGpu";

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
