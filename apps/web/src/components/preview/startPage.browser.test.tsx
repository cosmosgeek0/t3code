import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { StartPage } from "./BrowserMachines";

const groups = ["Machines", "Cloud", "Sites", "Lab"].map((name) => ({
  name,
  items: Array.from({ length: 12 }, (_, index) => ({
    name: name + " " + index + " with a long descriptive name",
    address: "http://example.test/" + name + "/" + index,
  })),
}));

it.each([340, 850])("fits a %i px panel and opens the saved address", async (width) => {
  const onOpen = vi.fn();
  await using screen = await render(
    <div style={{ width, height: 480 }}>
      <StartPage groups={groups} onOpen={onOpen} disabled={false} />
    </div>,
  );
  const panel = document.querySelector("[data-browser-machines]");
  if (!(panel instanceof HTMLElement)) throw new Error("Missing start page");
  expect(panel.getBoundingClientRect().width).toBe(width);
  expect(panel.scrollWidth).toBe(panel.clientWidth);
  expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight);
  expect(Array.from(panel.querySelectorAll("h2"), (title) => title.textContent)).toEqual([
    "Machines",
    "Cloud",
    "Sites",
    "Lab",
  ]);
  const rows = panel.querySelectorAll("li");
  expect(rows).toHaveLength(48);
  const first = rows[0]?.getBoundingClientRect();
  const second = rows[1]?.getBoundingClientRect();
  expect(first?.top === second?.top).toBe(width === 850);
  expect(screen.getByRole("button", { name: /^Edit / }).elements()).toHaveLength(0);
  await screen.getByRole("button", { name: "Sites 11 with a long descriptive name" }).click();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("http://example.test/Sites/11");
});

it("keeps machine controls available after a read error", async () => {
  await using screen = await render(<StartPage groups={null} onOpen={vi.fn()} disabled={false} />);
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("The start page list could not be read.");
  await screen.getByRole("button", { name: "Add machine" }).click();
  await expect.element(screen.getByLabelText("Address")).toBeVisible();
});
