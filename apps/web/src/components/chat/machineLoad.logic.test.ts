import { expect, it } from "vite-plus/test";
import { gpuReading, machineBar } from "./machineLoad.logic";

it("keeps T3's bar colour until half full, then warns, then alarms near full", () => {
  expect(machineBar(0, null)).toBeUndefined();
  expect(machineBar(10, null)).toBeUndefined();
  expect(machineBar(50, null)).toBeUndefined();
  expect(machineBar(51, null)).toBe("bg-warning");
  expect(machineBar(89, null)).toBe("bg-warning");
  expect(machineBar(90, null)).toBe("bg-error");
  expect(machineBar(100, null)).toBe("bg-error");
  expect(machineBar(10, "warning")).toBe("bg-warning");
  expect(machineBar(65, "error")).toBe("bg-error");
  expect(machineBar(95, "warning")).toBe("bg-error");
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
