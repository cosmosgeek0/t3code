/** T3's own bar colour until half full, its warning colour above half, its error colour near full. */
export function machineBar(fill: number, tone: "error" | "warning" | null) {
  if (tone === "error" || fill >= 90) return "bg-error";
  if (tone === "warning" || fill > 50) return "bg-warning";
  return undefined;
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
