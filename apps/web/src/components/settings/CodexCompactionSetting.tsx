import { useAtomValue } from "@effect/atom-react";
import {
  type ManagedInstanceLocks,
  withProviderConfig,
} from "@t3tools/client-runtime/provider-instance-settings";
import { readProviderConfigString } from "@t3tools/client-runtime/provider-settings-form";
import {
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isLiveSubagentShell } from "@t3tools/contracts/orchestrationV2";
import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveLiteralFilePath } from "@t3tools/shared/fileLinks";
import { useEffect, useState } from "react";

import { isElectron } from "~/env";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useThreadOutline } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { getAppModalReturnThreadTarget } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  codexConfig,
  codexLaunchLimits,
  codexLimits,
  codexModel,
  tokenCount,
} from "./codexCompaction";
import { SaveMark, useSaveFeedback } from "./SaveFeedback";
import { SettingsRow } from "./settingsLayout";

const TITLE = "Auto-compact after";
const CUSTOM = "Custom";
const DEFAULT = "From Codex";
const INPUT = "Custom token count";
const SAVE = "Save";
const INVALID = "Enter a positive whole number of tokens.";
const BUSY = "Save when this provider finishes its work.";
const APPLY = "Saving can restart this provider.";
const EXTERNAL = "T3CODE_CODEX_LAUNCH_ARGS sets this provider’s launch arguments.";
const NO_ESTIMATE = "Compaction and checkpoint estimates need Codex model data.";
const OPTIONS = [
  ["", DEFAULT],
  ["400000", "400K"],
  ["500000", "500K"],
  ["800000", "800K"],
  ["1000000", "1M"],
  [CUSTOM, CUSTOM],
] as const;

type Source = {
  config: ReturnType<typeof codexConfig> | null;
  model: ReturnType<typeof codexModel>;
};

// Keep file reads on the local desktop. The shadow home shares config but has its own model list.
async function readLimits(
  environmentId: EnvironmentId,
  home: string,
  account: string,
  model: string,
): Promise<Source> {
  async function read(cwd: string, relativePath: string) {
    const result = await executeAtomQuery(
      appAtomRegistry,
      projectEnvironment.readFile({
        environmentId,
        input: { cwd, relativePath, allowMissing: true },
      }),
      { refresh: true, reportFailure: false },
    );
    if (result._tag === "Failure" || result.value.truncated) return null;
    return result.value.contents;
  }

  const [config, catalog] = await Promise.all([
    read(home, "config.toml"),
    model ? read(account, "models_cache.json") : null,
  ]);
  return {
    config: config === null ? null : codexConfig(config),
    model: catalog === null ? null : codexModel(catalog, model),
  };
}

export function CodexCompactionSetting({
  environmentId,
  instanceId,
  instance,
  provider,
  instanceLocks,
  onUpdate,
}: {
  environmentId: EnvironmentId;
  instanceId: ProviderInstanceId;
  instance: ProviderInstanceConfig;
  provider?: ServerProvider | undefined;
  instanceLocks: ManagedInstanceLocks | undefined;
  onUpdate: (next: ProviderInstanceConfig) => Promise<boolean>;
}) {
  const local = useAtomValue(localEnvironmentIdAtom);
  const mayRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const server = useEnvironment(environmentId)?.serverConfig;
  const defaults = server?.settings.defaultModelSelection;
  const target = getAppModalReturnThreadTarget();
  const ref = target?.kind === "server" ? target.threadRef : null;
  const thread = useThreadOutline(ref?.environmentId === environmentId ? ref : null)?.projection;
  const selected = thread?.thread.modelSelection;
  const active = selected?.instanceId === instanceId;
  const model = active
    ? selected.model
    : defaults?.instanceId === instanceId
      ? defaults.model
      : (provider?.models.find((item) => item.isDefault)?.slug ?? "");
  const live = thread?.providerThreads.find(
    (item) =>
      item.id === thread.thread.activeProviderThreadId && item.providerInstanceId === instanceId,
  );
  const usage =
    active && thread && live
      ? (latestProviderTurnTokenUsage(keptProviderTurns(thread), thread, live) ?? live.contextUsage)
      : null;
  const busy = useAtomValue(environmentThreadShells.environmentThreadsAtom(environmentId), (rows) =>
    rows.some(
      (row) =>
        row.providerInstanceId === instanceId &&
        (row.activeRunId != null || isLiveSubagentShell(row)),
    ),
  );

  const field = (key: string) => readProviderConfigString(instance.config, key);
  const configured = instance.environment?.find((entry) => entry.name === "CODEX_HOME");
  const envHome = configured?.sensitive || configured?.valueRedacted ? null : configured?.value;
  const folder =
    field("homePath").trim() ||
    (typeof envHome === "string" && envHome.trim()) ||
    (!configured ? "~/.codex" : null);
  const canRead =
    isElectron && local === environmentId && mayRead && instance.usageAccess === "allowed";
  const home =
    canRead && server && folder
      ? resolveLiteralFilePath(folder, server.cwd, server.homeDirectory)
      : null;
  const account =
    home && server
      ? resolveLiteralFilePath(
          field("shadowHomePath").trim() || home,
          server.cwd,
          server.homeDirectory,
        )
      : null;
  const key = JSON.stringify([environmentId, instanceId, home, account, model]);
  const [source, setSource] = useState<{ key: string; data: Source } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- These files can change outside T3. Read them once on opening this account.
  useEffect(() => {
    if (!home || !account) return;
    let current = true;
    void readLimits(environmentId, home, account, model).then(
      (data) => {
        if (current) setSource({ key, data });
      },
      () => {
        if (current) setSource(null);
      },
    );
    return () => {
      current = false;
    };
  }, [key, environmentId, home, account, model]);

  const launch = codexLaunchLimits(field("launchArgs"));
  const external = instance.environment?.some(
    (entry) =>
      entry.name === "T3CODE_CODEX_LAUNCH_ARGS" && (entry.valueRedacted || entry.value !== ""),
  );
  const managed = instanceLocks?.configKeys.has("launchArgs")
    ? instanceLocks.reason
    : external
      ? EXTERNAL
      : undefined;
  return (
    <CodexLimitRow
      key={key + String(launch.limit)}
      managed={managed}
      busy={busy}
      model={model}
      source={source?.key === key ? source.data : null}
      reportedWindow={usage?.maxTokens ?? null}
      reportedThreshold={usage?.autoCompactThreshold ?? null}
      launch={launch}
      onSave={(value) => {
        const config = { ...(instance.config as Record<string, unknown> | undefined) };
        const args = launch.withLimit(value);
        if (args) config.launchArgs = args;
        else delete config.launchArgs;
        return onUpdate(
          withProviderConfig(instance, Object.keys(config).length ? config : undefined),
        );
      }}
    />
  );
}

const count = (n: number | null) => n?.toLocaleString("en-US") ?? "unknown";

export function CodexLimitRow({
  launch,
  source,
  model,
  reportedWindow,
  reportedThreshold,
  managed,
  busy,
  onSave,
}: {
  launch: ReturnType<typeof codexLaunchLimits>;
  source: Source | null;
  model: string;
  reportedWindow: number | null;
  reportedThreshold?: number | null;
  managed?: string | undefined;
  busy: boolean;
  onSave: (value: number | null) => Promise<boolean>;
}) {
  const saved = String(launch.limit ?? "");
  const [choice, setChoice] = useState(OPTIONS.some(([id]) => id === saved) ? saved : CUSTOM);
  const [custom, setCustom] = useState(saved);
  const save = useSaveFeedback();
  const next = tokenCount(choice === CUSTOM ? custom.trim() : choice);
  const invalid = choice !== "" && next === null;
  const changed = next !== launch.limit;
  const disabled = managed !== undefined || save.status === "saving";
  const requested = next ?? source?.config?.limit ?? null;
  const context = launch.window ?? source?.config?.window ?? null;
  const limits = codexLimits(
    requested,
    context,
    source?.model ?? null,
    reportedWindow,
    changed ? null : reportedThreshold,
  );
  const description = [
    model || "Codex",
    `Model limit ${count(limits.maximum)}`,
    `Usable ${count(limits.usable)}`,
  ].join(" · ");
  const request = requested === null && source?.config ? DEFAULT : count(requested);
  const timing =
    limits.compactAt === null
      ? NO_ESTIMATE
      : `Compaction ≈ ${count(limits.compactAt)} · Next checkpoint (85%) ≈ ${count(limits.checkpoint)}`;
  const summary = invalid ? INVALID : `Requested ${request} · ${timing}`;
  const canSave = !invalid && changed && !disabled && !busy;

  return (
    <SettingsRow
      title={
        <>
          {TITLE}
          <SaveMark status={save.status} />
        </>
      }
      managed={managed}
      description={description}
      status={
        <div aria-live="polite" className="space-y-1">
          <div>{summary}</div>
          {changed && !invalid ? <div>{busy ? BUSY : APPLY}</div> : null}
        </div>
      }
      control={
        <div className="flex min-w-0 flex-col items-end gap-2">
          <Select
            value={choice}
            disabled={disabled}
            onValueChange={(value) => {
              if (value !== null) setChoice(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={TITLE}>
              <SelectValue>{OPTIONS.find(([id]) => id === choice)?.[1]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {OPTIONS.map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {choice === CUSTOM ? (
            <Input
              dir="ltr"
              size="sm"
              inputMode="numeric"
              className="w-40"
              aria-label={INPUT}
              aria-invalid={invalid}
              disabled={disabled}
              value={custom}
              placeholder={INPUT}
              onChange={(event) => setCustom(event.target.value)}
            />
          ) : null}
          {changed || invalid ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canSave}
              onClick={() => save.track(onSave(next))}
            >
              {SAVE}
            </Button>
          ) : null}
        </div>
      }
    />
  );
}
