import { expect, it } from "vite-plus/test";
import { startPageGroups, withMachines } from "./startPage";

const machine = { name: "MSI", address: "https://msi.local/" };
const file = (contents: string) => ({ contents, truncated: false });

it("keeps the file order and exact web addresses, including plain HTTP", () => {
  const site = { name: "Bug bounty", address: "http://bounty.local/path?q=1" };
  const groups = [
    { name: "Cloud", items: [] },
    { name: "Lab", items: [machine] },
    { name: "Sites", items: [site] },
  ];
  const invalid = ["file:///tmp", "example.test", "javascript:alert(1)", "http://"];
  const items = [site, ...invalid.map((address) => ({ name: "Skip", address }))];
  const contents = JSON.stringify({ groups: [...groups.slice(0, 2), { name: "Sites", items }] });
  expect(startPageGroups(file(contents))).toEqual(groups);
});

it("distinguishes missing, malformed and truncated lists", () => {
  expect(startPageGroups({ ...file(""), exists: false })).toEqual([]);
  for (const contents of ["{", "{}", '{"groups":[{"name":"Lab","items":[{}]}]}']) {
    expect(startPageGroups(file(contents))).toBeNull();
  }
  expect(startPageGroups({ ...file('{"groups":[]}'), truncated: true })).toBeNull();
});

it("keeps local edits and restores the file entry after a local removal", () => {
  const local = { ...machine, name: "Home" };
  const second = { name: "Work", address: "http://work.local/" };
  const groups = [{ name: "Machines", items: [{ ...machine, address: "https://msi.local" }] }];
  expect(withMachines(groups, [local, second])[0]?.items).toEqual([
    { ...local, editable: true },
    { ...second, editable: true },
  ]);
  expect(withMachines(groups, [])[0]?.items).toEqual([
    { name: "MSI", address: "https://msi.local", editable: false },
  ]);
});
