import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { codexLaunchLimits } from "./codexCompaction";
import { CodexCompactionSetting, CodexLimitRow } from "./CodexCompactionSetting";
import { SettingsScopeProvider } from "./SettingsScopeContext";

const choose = async (name: string) => {
  await page.getByRole("combobox", { name: "Auto-compact after" }).click();
  await page.getByRole("option", { name, exact: true }).click();
};
const save = () => page.getByRole("button", { name: "Save", exact: true });

it("previews all four thresholds without changing the provider, then saves only a valid custom count", async () => {
  const onSave = vi.fn<(value: number | null) => Promise<boolean>>().mockResolvedValue(true);
  const row = (busy: boolean) => (
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <CodexLimitRow
        model="example"
        launch={codexLaunchLimits("")}
        source={{
          config: { window: 1_000_000, limit: 1_000_000 },
          model: { window: 272_000, maximum: 872_000, limit: null, percent: 95 },
        }}
        reportedWindow={828_400}
        busy={busy}
        onSave={onSave}
      />
    </SettingsScopeProvider>
  );
  await using screen = await render(row(false), { router: false });
  await expect.element(screen.getByText(/Model limit 872,000/)).toBeVisible();
  await expect.element(screen.getByText(/Requested 1,000,000.*784,800.*667,080/)).toBeVisible();
  await choose("400K");
  await expect.element(screen.getByText(/Requested 400,000.*340,000/)).toBeVisible();
  await choose("500K");
  await expect.element(screen.getByText(/Requested 500,000.*425,000/)).toBeVisible();
  await choose("800K");
  await expect.element(screen.getByText(/Requested 800,000.*784,800/)).toBeVisible();
  await choose("1M");
  await expect.element(screen.getByText(/Requested 1,000,000.*784,800/)).toBeVisible();
  await choose("Custom");
  const input = screen.getByRole("textbox", { name: "Custom token count" });
  await input.fill("not a count");
  await expect.element(save()).toBeDisabled();
  await input.fill("625000");
  await expect.element(screen.getByText(/Requested 625,000.*531,250/)).toBeVisible();
  await screen.rerender(row(true));
  await expect.element(save()).toBeDisabled();
  await screen.rerender(row(false));
  expect(onSave).not.toHaveBeenCalled();
  await save().click();
  expect(onSave).toHaveBeenCalledExactlyOnceWith(625_000);
});

it("saves on the selected Codex instance and can return to the existing Codex config", async () => {
  const onUpdate = vi
    .fn<(value: ProviderInstanceConfig) => Promise<boolean>>()
    .mockResolvedValue(true);
  const instance = {
    driver: ProviderDriverKind.make("codex"),
    displayName: "Second Codex",
    config: { homePath: "~/work", launchArgs: '--profile "daily work"' },
  };
  const view = (launchArgs: string) => (
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <CodexCompactionSetting
        environmentId={EnvironmentId.make("test")}
        instanceId={ProviderInstanceId.make("codex-second")}
        instance={{ ...instance, config: { ...instance.config, launchArgs } }}
        instanceLocks={undefined}
        onUpdate={onUpdate}
      />
    </SettingsScopeProvider>
  );
  await using screen = await render(view(instance.config.launchArgs), { router: false });
  await choose("500K");
  await save().click();
  const launchArgs = '-c model_auto_compact_token_limit=500000 --profile "daily work"';
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
    ...instance,
    config: { ...instance.config, launchArgs },
  });
  await screen.rerender(view(launchArgs));
  await choose("From Codex");
  await save().click();
  expect(onUpdate).toHaveBeenLastCalledWith(instance);
});
