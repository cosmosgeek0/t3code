import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import { expect, it } from "vite-plus/test";
import {
  codexConfig,
  codexLaunchLimits,
  codexLimits,
  codexModel,
  tokenCount,
} from "./codexCompaction";

const catalog = JSON.stringify({
  models: [
    { slug: "other", context_window: 8000 },
    {
      slug: "example",
      context_window: 272_000,
      max_context_window: 872_000,
      effective_context_window_percent: 95,
    },
  ],
});

it("caps compaction against the real window, before headroom, and checkpoints at 85%", () => {
  const config = codexConfig(
    "model_context_window = 1000000\nmodel_auto_compact_token_limit = 1_000_000 # requested\n",
  );
  expect(config).toEqual({ window: 1_000_000, limit: 1_000_000 });
  const model = codexModel(catalog, "example");
  expect(codexLimits(config.limit, config.window, model, null)).toEqual({
    maximum: 872_000,
    usable: 828_400,
    compactAt: 784_800,
    checkpoint: 667_080,
  });
  expect(codexLimits(500_000, config.window, model, 828_400)).toMatchObject({
    compactAt: 500_000,
    checkpoint: 425_000,
  });
  expect(codexLimits(null, null, model, null).compactAt).toBe(244_800);
  expect(codexLimits(800_000, config.window, model, 380_000)).toEqual({
    maximum: 872_000,
    usable: 380_000,
    compactAt: 360_000,
    checkpoint: 306_000,
  });
});

it("prefers a live report and never invents a model limit from the request", () => {
  expect(codexConfig("[profiles.example]\nmodel_auto_compact_token_limit = 123456")).toEqual({
    window: null,
    limit: null,
  });
  expect(codexModel("invalid", "example")).toBeNull();
  expect(codexModel(catalog, "absent")).toBeNull();
  expect(codexLimits(1_000_000, 1_000_000, null, 270_000)).toEqual({
    maximum: null,
    usable: 270_000,
    compactAt: null,
    checkpoint: null,
  });
  expect(codexLimits(1_000_000, 1_000_000, null, 270_000, 240_000)).toMatchObject({
    compactAt: 240_000,
    checkpoint: 204_000,
  });
});

it("keeps launch arguments intact through edit and reset", () => {
  const original = '--profile "work account" -c model_context_window=1000000 --strict-config';
  const first = codexLaunchLimits(original);
  expect(first.window).toBe(1_000_000);
  const edited = codexLaunchLimits(first.withLimit(400_000));
  expect(edited.limit).toBe(400_000);
  expect(edited.withLimit(800_000)).toBe(`-c model_auto_compact_token_limit=800000 ${original}`);
  expect(edited.withLimit(null)).toBe(original);
});

it("replaces manually quoted and repeated overrides, keeping unrelated values and positionals", () => {
  const base = `-c 'note="two words"' --enable example`;
  const limits = codexLaunchLimits(
    `${base} --config "model_auto_compact_token_limit=450_000" -cmodel_auto_compact_token_limit=501234 -- -c model_auto_compact_token_limit=3`,
  );
  expect(limits.limit).toBe(501234);
  expect(tokenizeCliArgs(limits.withLimit(590_000))).toEqual([
    "-c",
    "model_auto_compact_token_limit=590000",
    ...tokenizeCliArgs(base),
    "--",
    "-c",
    "model_auto_compact_token_limit=3",
  ]);
});

it("rejects invalid custom counts", () => {
  expect(["", "0", "-5", "3e5", "1.5", "NaN", "9007199254740992"].map(tokenCount)).toEqual(
    Array(7).fill(null),
  );
  expect(tokenCount("241987")).toBe(241987);
});
