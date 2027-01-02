import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { isElectron } from "../../env";
import { type LocalHost, localHost, programExists, startProgram } from "../../hiddenProgram";
import { isMacPlatform } from "../../lib/utils";
import { GPU_MAX_AGE, type GpuSample, gpuReading, machineBar } from "./machineLoad.logic";
import { UsageRow } from "./ThreadDetailsUsage";

const terminal = { threadId: ThreadId.make("machine-gpu"), terminalId: "machine-gpu" };
let retryAt = 0;

async function startSampler(host: LocalHost) {
  if (Date.now() < retryAt) return;
  retryAt = Date.now() + 60_000;
  const path = `${host.home}/.agents/t3-interface/ember/gpu_sampler.py`;
  if (await programExists(host, path)) await startProgram(host, terminal, path, {});
}

async function readGpu(): Promise<GpuSample | null> {
  try {
    const response = await fetch(`/gpu.json?at=${Date.now()}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2_000),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

export function MachineGpu({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const host = isElectron && isMacPlatform(navigator.platform) ? localHost() : null;
  const local = host?.environmentId === environmentId;
  const [reading, setReading] = useState<{ sample: GpuSample; now: number } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the Mac sampler while the card is visible.
  useEffect(() => {
    if (!local) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    async function poll() {
      const next = await readGpu();
      if (disposed) return;
      const current = localHost();
      if (current?.environmentId !== environmentId) return;
      const now = Date.now();
      if (next && gpuReading(true, next, now) !== null) {
        clearTimeout(expiry);
        setReading({ sample: next, now });
        expiry = setTimeout(() => setReading(null), next.at + GPU_MAX_AGE - now);
      } else {
        void startSampler(current).catch(() => {});
      }
      timer = setTimeout(poll, 3_000);
    }
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(expiry);
    };
  }, [environmentId, local]);

  return reading ? <GpuRow local={local} {...reading} /> : null;
}

export function GpuRow({
  local,
  sample,
  now,
}: {
  readonly local: boolean;
  readonly sample: GpuSample | null;
  readonly now: number;
}) {
  const gt = useGT();
  const fill = gpuReading(local, sample, now);
  if (fill === null) return null;
  return (
    <UsageRow
      label="GPU"
      fill={fill}
      tone={null}
      barColor={machineBar}
      muted
      value={`${fill}%`}
      tooltip={gt`GPU use on this Mac`}
    />
  );
}
