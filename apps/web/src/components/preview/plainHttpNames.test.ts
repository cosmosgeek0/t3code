import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";
import { typedAddress } from "./plainHttpNames";

it("opens the home bug bounty names over plain http and leaves everything else alone", () => {
  NodeAssert.equal(typedAddress("bounty.local"), "http://bounty.local");
  NodeAssert.equal(typedAddress("bug.local"), "http://bug.local");
  NodeAssert.equal(typedAddress("bugbounty.local"), "http://bugbounty.local");
  NodeAssert.equal(typedAddress("bug.bounty.local"), "http://bug.bounty.local");
  NodeAssert.equal(typedAddress("cloud.local"), "http://cloud.local");
  NodeAssert.equal(typedAddress("cloud.local/jobs"), "http://cloud.local/jobs");
  NodeAssert.equal(
    typedAddress(" Bounty.local/reports?open=1 "),
    "http://Bounty.local/reports?open=1",
  );
  NodeAssert.equal(typedAddress("bug.bounty"), "http://bug.bounty");
  NodeAssert.equal(typedAddress("bug.bounty:8080"), "http://bug.bounty:8080");
  for (const kept of [
    "https://bounty.local/",
    "http://bounty.local/",
    "msi.local",
    "mybounty.local",
    "bounty.local.example.com",
    "bounty",
    "bug.bounty.example.com",
    "what is a bug.bounty program",
    "localhost:5173",
  ]) {
    NodeAssert.equal(typedAddress(kept), kept);
  }
});
