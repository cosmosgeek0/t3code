import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";
import { offerWorkFolderPicker, registerWorkFolderPicker } from "../../workFolderBus";
import { defaultFolder, validFolder, workFolders } from "./workFolder";

it("replaces the Mac list with only open MSI projects, even for identical titles", () => {
  const mac = { environmentId: "mac", title: "Work" };
  const msi = { environmentId: "msi", title: "Work" };
  const all = [mac, msi, { ...msi, isScratch: true }, { ...msi, archivedAt: "today" }];
  NodeAssert.deepStrictEqual(workFolders(all, "mac"), [mac]);
  NodeAssert.deepStrictEqual(workFolders(all, "msi"), [msi]);
  NodeAssert.deepStrictEqual(workFolders(all, "linux"), []);
});

it("builds a full path from the destination's home and operating system", () => {
  NodeAssert.equal(defaultFolder("darwin", "/Users/me/", " Notes "), "/Users/me/Work/Notes");
  NodeAssert.equal(
    defaultFolder("windows", "C:\\Users\\me", "Notes"),
    "C:\\Users\\me\\Desktop\\Notes",
  );
  NodeAssert.equal(defaultFolder("linux", "/home/me", "Notes"), "/home/me/work/Notes");
  NodeAssert.equal(defaultFolder("windows", undefined, "Notes"), "");
});

it("requires a single name and an absolute path on the chosen machine", () => {
  NodeAssert.equal(validFolder("windows", "Notes", "D:\\New notes"), true);
  NodeAssert.equal(validFolder("windows", "Notes", "/Users/me"), false);
  NodeAssert.equal(validFolder("darwin", "Notes", "D:\\New notes"), false);
  NodeAssert.equal(validFolder("linux", "../Notes", "/home/me/Notes"), false);
  NodeAssert.equal(validFolder("linux", "Notes", "/mnt/files/Notes"), true);
});

it("routes New thread to the mounted picker and leaves other palette actions alone", () => {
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
