import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";

const LIMIT = "model_auto_compact_token_limit";
const WINDOW = "model_context_window";

export function tokenCount(text: string): number | null {
  const value = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

// Read only top-level integers. Project and profile tables need resolution by Codex itself.
export function codexConfig(text: string) {
  const root = text.split(/^\s*\[/m, 1)[0] ?? "";
  function setting(key: string) {
    const match = new RegExp(`^\\s*${key}\\s*=\\s*([\\d_]+)\\s*(?:#.*)?$`, "m").exec(root);
    return match?.[1] ? tokenCount(match[1].replaceAll("_", "")) : null;
  }
  return { window: setting(WINDOW), limit: setting(LIMIT) };
}

export function codexModel(text: string, slug: string) {
  try {
    const catalog: unknown = JSON.parse(text);
    if (!catalog || typeof catalog !== "object" || !("models" in catalog)) return null;
    const models: unknown[] = Array.isArray(catalog.models) ? catalog.models : [];
    for (const item of models) {
      if (!item || typeof item !== "object" || !("slug" in item) || item.slug !== slug) continue;
      const model = item as Record<string, unknown>;
      return {
        window: positive(model.context_window),
        maximum: positive(model.max_context_window),
        percent: positive(model.effective_context_window_percent),
        limit: positive(model.auto_compact_token_limit),
      };
    }
  } catch {
    // The model catalog may still be updating.
  }
  return null;
}

function quoteArgument(value: string) {
  return value && !/[\s"'\\]/.test(value) ? value : `"${value.replace(/["\\]/g, "\\$&")}"`;
}

// Use the same argument boundaries as T3's app-server launcher. Leave unrelated flags alone.
export function codexLaunchLimits(raw: string) {
  const tokens = tokenizeCliArgs(raw);
  const kept: string[] = [];
  let limit: number | null = null;
  let window: number | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const arg = tokens[i]!;
    if (arg === "--") {
      kept.push(...tokens.slice(i));
      break;
    }
    const separate = arg === "-c" || arg === "--config";
    const assignment = separate ? tokens[i + 1] : arg.match(/^(?:--config=|-c=?)(.+)$/)?.[1];
    const match = assignment?.match(
      /^(model_auto_compact_token_limit|model_context_window)\s*=\s*([\d_]+)$/,
    );
    if (match) {
      const value = tokenCount(match[2]!.replaceAll("_", ""));
      if (match[1] === LIMIT) {
        limit = value;
        if (separate) i++;
        continue;
      }
      window = value;
    }
    kept.push(arg);
  }

  // Normal edits add or replace a prefix without changing the user's spelling or quoting.
  const rest = raw.replace(/^-c model_auto_compact_token_limit=\d+(?: |$)/, "");
  const clean =
    kept.length === tokens.length || (rest !== raw && kept.length === tokens.length - 2)
      ? rest
      : kept.map(quoteArgument).join(" ");
  return {
    limit,
    window,
    withLimit: (value: number | null) =>
      value === null ? clean : [`-c ${LIMIT}=${value}`, clean].filter(Boolean).join(" "),
  };
}

// Codex caps the configured window at the model maximum. Its 90% threshold uses the
// whole window, whereas tokenUsage.modelContextWindow has already reserved headroom.
export function codexLimits(
  request: number | null,
  context: number | null,
  model: ReturnType<typeof codexModel>,
  reportedWindow: number | null,
  reportedThreshold?: number | null,
) {
  const maximum = model?.maximum ?? null;
  const percent = model?.percent && model.percent <= 100 ? model.percent : null;
  const live = positive(reportedWindow);
  // Project overrides can make this thread smaller than the provider's default.
  const desired =
    live && percent ? Math.ceil((live * 100) / percent) : (context ?? model?.window ?? maximum);
  const window = desired === null ? null : Math.min(desired, maximum ?? desired);
  const usable = live ?? (window && percent ? Math.floor((window * percent) / 100) : null);
  const limit = request ?? model?.limit;
  const compactAt =
    positive(reportedThreshold) ??
    (model && window ? Math.min(limit ?? Infinity, Math.floor((window * 9) / 10)) : null);
  return {
    maximum,
    usable,
    compactAt,
    checkpoint: compactAt === null ? null : Math.floor((compactAt * 85) / 100),
  };
}
