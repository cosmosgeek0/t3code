import type { UsageTone } from "./ThreadDetailsUsage";

export function machineBar(fill: number, tone: UsageTone) {
  if (tone === "error" || fill > 75) return "bg-destructive";
  if (tone === "warning" || fill > 60) return "bg-warning";
  return fill < 30 ? "bg-success" : undefined;
}

export interface GpuSample {
  readonly percent: number;
  readonly at: number;
}

export const GPU_MAX_AGE = 10_000;

export function gpuReading(local: boolean, sample: GpuSample | null, now: number) {
  if (!local || !sample) return null;
  const { at, percent } = sample;
  if (!Number.isInteger(at) || at > now || now - at >= GPU_MAX_AGE) return null;
  return Number.isInteger(percent) && percent >= 0 && percent <= 100 ? percent : null;
}
