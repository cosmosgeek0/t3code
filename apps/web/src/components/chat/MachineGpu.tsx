import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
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

interface GpuProps {
  readonly environmentId: EnvironmentId;
  readonly pollingActive: boolean;
}

export function MachineGpu(props: GpuProps) {
  const host = isElectron && isMacPlatform(navigator.platform) ? localHost() : null;
  if (host?.environmentId !== props.environmentId) return null;
  return <LocalGpu key={props.environmentId} {...props} />;
}

export function LocalGpu({ environmentId, pollingActive }: GpuProps) {
  const [reading, setReading] = useState<{ sample: GpuSample; now: number } | null>(null);
  const lifetime = useRef<{ at: number; remaining: number } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll and age the reading only while the other machine rows are refreshing.
  useEffect(() => {
    if (!pollingActive) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    let deadline = 0;
    function expireAfter(ms: number) {
      clearTimeout(expiry);
      deadline = Date.now() + ms;
      expiry = setTimeout(() => {
        lifetime.current = null;
        setReading(null);
      }, ms);
    }
    if (lifetime.current) expireAfter(lifetime.current.remaining);
    async function poll() {
      const next = await readGpu();
      if (disposed) return;
      const now = Date.now();
      if (next && gpuReading(true, next, now) !== null) {
        if (next.at !== lifetime.current?.at) {
          const remaining = next.at + GPU_MAX_AGE - now;
          lifetime.current = { at: next.at, remaining };
          setReading({ sample: next, now });
          expireAfter(remaining);
        }
      } else {
        const host = localHost();
        if (host?.environmentId === environmentId) void startSampler(host).catch(() => {});
      }
      timer = setTimeout(poll, 3_000);
    }
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(expiry);
      if (lifetime.current) lifetime.current.remaining = Math.max(0, deadline - Date.now());
    };
  }, [environmentId, pollingActive]);

  return reading ? <GpuRow local {...reading} /> : null;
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
