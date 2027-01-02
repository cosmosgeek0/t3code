import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";
import { offerWorkFolderPicker, registerWorkFolderPicker } from "../../workFolderBus";
import { canPickNatively, parentFolder, workFolders } from "./workFolder";

it("replaces the Mac list with only open MSI projects, even for identical titles", () => {
  const mac = { environmentId: "mac", title: "Work" };
  const msi = { environmentId: "msi", title: "Work" };
  const all = [mac, msi, { ...msi, isScratch: true }, { ...msi, archivedAt: "today" }];
  NodeAssert.deepStrictEqual(workFolders(all, "mac"), [mac]);
  NodeAssert.deepStrictEqual(workFolders(all, "msi"), [msi]);
  NodeAssert.deepStrictEqual(workFolders(all, "linux"), []);
});

it("opens the native picker only for a local desktop machine", () => {
  NodeAssert.equal(canPickNatively("Mac", "Mac", null, true), true);
  NodeAssert.equal(canPickNatively("MSI", "Mac", null, true), false);
  NodeAssert.equal(canPickNatively("Mac", "Mac", null, false), false);
  NodeAssert.equal(canPickNatively("local", "Mac", "pool", true), true);
});

it("steps up through Windows and Unix folders without leaving the drive", () => {
  NodeAssert.equal(parentFolder("C:\\Users\\me"), "C:\\Users\\");
  NodeAssert.equal(parentFolder("C:\\"), null);
  NodeAssert.equal(parentFolder("/home/me/"), "/home/");
});

it("routes New thread to the start screen and leaves other palette actions alone", () => {
  let calls = 0;
  const close = registerWorkFolderPicker(() => {
    calls += 1;
  });
  try {
    NodeAssert.equal(offerWorkFolderPicker("add-project"), false);
    NodeAssert.equal(offerWorkFolderPicker("new-thread-in"), true);
    NodeAssert.equal(calls, 1);
  } finally {
    close();
  }
  NodeAssert.equal(offerWorkFolderPicker("new-thread-in"), false);
});
