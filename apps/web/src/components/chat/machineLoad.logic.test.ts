import { expect, it } from "vite-plus/test";
import { gpuReading, machineBar } from "./machineLoad.logic";

it("colours machine bars without hiding T3 warnings", () => {
  expect(machineBar(10, null)).toBe("bg-success");
  expect(machineBar(30, null)).toBeUndefined();
  expect(machineBar(45, null)).toBeUndefined();
  expect(machineBar(60, null)).toBeUndefined();
  expect(machineBar(65, null)).toBe("bg-warning");
  expect(machineBar(75, null)).toBe("bg-warning");
  expect(machineBar(90, null)).toBe("bg-destructive");
  expect(machineBar(10, "warning")).toBe("bg-warning");
  expect(machineBar(65, "error")).toBe("bg-destructive");
  expect(machineBar(90, "warning")).toBe("bg-destructive");
});

it("shows only a fresh local GPU reading, including zero", () => {
  const sample = { at: 100, percent: 33 };
  expect(gpuReading(true, sample, 200)).toBe(33);
  expect(gpuReading(true, { ...sample, percent: 0 }, 200)).toBe(0);
  expect(gpuReading(true, sample, 10_100)).toBeNull();
  expect(gpuReading(false, sample, 200)).toBeNull();
  expect(gpuReading(true, null, 200)).toBeNull();
  expect(gpuReading(true, { ...sample, percent: 101 }, 200)).toBeNull();
});
