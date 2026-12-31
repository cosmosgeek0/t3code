import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { SpeechSynthesisError } from "@t3tools/contracts/readAloud";
import {
  CodexSettings,
  resolveProviderInstanceEnabled,
  type ServerSettings,
  type ServerSettingsError,
} from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Headers from "effect/http/Headers";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";

const CODEX = ProviderDriverKind.make("codex");
const ACCOUNT_HEADER = "ChatGPT-Account-Id";
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);

// Codex keeps its ChatGPT sign-in in auth.json and renews it itself. The file is only ever read
// here: spending its refresh token or writing it back could sign Codex out.
const CodexLogin = Schema.Struct({
  auth_mode: Schema.optionalKey(Schema.NullOr(Schema.String)),
  tokens: Schema.Struct({
    access_token: Schema.RedactedFromValue(
      Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/^\S+$/)),
    ),
    account_id: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isPattern(/^\S+$/)))),
  }),
});
const decodeCodexLogin = Schema.decodeUnknownOption(Schema.fromJsonString(CodexLogin));

/**
 * Speaks through ChatGPT's read-aloud service with the ChatGPT sign-in of a Codex provider
 * instance on this machine, so it needs no API key. `execute` sends a request.
 */
export const make = Effect.fn("ChatGptSpeech.make")(function* (options: {
  readonly settings: Effect.Effect<ServerSettings, ServerSettingsError>;
  readonly execute: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  /** Where an instance's Codex keeps auth.json, or undefined when Codex holds no sign-in for it. */
  const authPath = Effect.fnUntraced(function* (
    id: string,
    instance: ProviderInstanceConfig,
    config: CodexSettings,
  ) {
    // A ChatGPT connection set up in T3 keeps its sign-in in T3 and ignores CODEX_HOME. Only the
    // default instance, or one given an account folder, runs in a home Codex may be signed in to.
    const managed = config.setupMode === "managed";
    if (managed && id !== CODEX && !config.shadowHomePath.trim()) return undefined;
    // As the Codex driver does: an empty config folder falls back to the instance's CODEX_HOME.
    let home = (yield* HostProcess.Environment).CODEX_HOME;
    const variable = instance.environment?.find((entry) => entry.name === "CODEX_HOME");
    if (variable) {
      // One saved as a secret cannot be read here, so its instance lends no sign-in.
      if (variable.sensitive || typeof variable.value !== "string") return undefined;
      home = variable.value;
    }
    const layout = yield* resolveCodexHomeLayout(
      !managed && !config.homePath.trim() && home?.trim()
        ? { ...config, homePath: home.trim() }
        : config,
    ).pipe(Effect.provideService(Path.Path, path));
    return path.join(layout.effectiveHomePath ?? layout.sharedHomePath, "auth.json");
  });

  /** The Codex instances that can lend a sign-in, in the order they are configured. */
  const listed = Effect.fn("ChatGptSpeech.listed")(function* () {
    const { providerInstances } = yield* options.settings;
    // Every environment has a default Codex instance, saved or not; unsaved, it comes last.
    const instances: Record<string, ProviderInstanceConfig> = { ...providerInstances };
    instances[defaultInstanceIdForDriver(CODEX)] ??= { driver: CODEX };
    const accounts: Array<{ id: string; name: string; authPath: string | undefined }> = [];
    for (const [id, instance] of Object.entries(instances)) {
      // An instance that is turned off, or whose sign-in T3 was told not to read, is left alone.
      if (
        instance.driver !== CODEX ||
        !resolveProviderInstanceEnabled(instance) ||
        instance.usageAccess === "denied"
      )
        continue;
      const config = decodeCodexSettings(instance.config ?? {});
      if (Option.isNone(config)) continue;
      accounts.push({
        id,
        name: instance.displayName ?? (id === CODEX ? "Codex" : id),
        authPath: yield* authPath(id, instance, config.value),
      });
    }
    return accounts;
  });

  /** The ChatGPT sign-in at `authPath`; none when it is missing, unreadable, or an API key. */
  const readLogin = (authPath: string | undefined) =>
    authPath === undefined
      ? Effect.succeed(Option.none<typeof CodexLogin.Type>())
      : fs.readFileString(authPath).pipe(
          Effect.option,
          Effect.map((text) => Option.flatMap(text, decodeCodexLogin)),
          Effect.map((login) => Option.filter(login, ({ auth_mode }) => auth_mode !== "apikey")),
        );

  const accounts = Effect.fn("ChatGptSpeech.accounts")(function* () {
    return yield* Effect.forEach(yield* listed(), ({ id, name, authPath }) =>
      readLogin(authPath).pipe(
        Effect.map((login) => ({ id, name, signedIn: Option.isSome(login) })),
      ),
    );
  });

  /**
   * Sends `request` with the sign-in of the `preferred` account, else of each other one in order,
   * and names the account that was used. `refused` holds the accounts already passed over, so
   * the later pieces of one reading skip them.
   */
  const send = Effect.fn("ChatGptSpeech.send")(function* (
    request: HttpClientRequest.HttpClientRequest,
    preferred: string | undefined,
    refused: Set<string>,
  ) {
    const all = yield* listed();
    const ordered = [
      ...all.filter((account) => account.id === preferred),
      ...all.filter((account) => account.id !== preferred),
    ];
    for (const account of ordered) {
      if (refused.has(account.id)) continue;
      // A sign-in ChatGPT refuses is read once more, as Codex may have renewed it meanwhile.
      for (let attempt = 0; attempt < 2; attempt++) {
        const login = yield* readLogin(account.authPath);
        if (Option.isNone(login)) break;
        const { access_token, account_id } = login.value.tokens;
        const authorized = HttpClientRequest.bearerToken(request, access_token);
        const response = yield* options
          .execute(
            account_id
              ? HttpClientRequest.setHeader(authorized, ACCOUNT_HEADER, account_id)
              : authorized,
          )
          .pipe(
            // Traces hide the token by default; this hides the account number beside it.
            Effect.updateService(Headers.CurrentRedactedNames, (names) => [
              ...names,
              ACCOUNT_HEADER.toLowerCase(),
            ]),
            // The failure holds the request and its sign-in, so only what went wrong is kept.
            Effect.mapError(
              (error) =>
                new SpeechSynthesisError({
                  provider: "chatgpt",
                  reason: "unavailable",
                  cause: error.cause,
                }),
            ),
          );
        if (response.status !== 401) return { response, account: account.name };
      }
      refused.add(account.id);
    }
    return yield* new SpeechSynthesisError({ provider: "chatgpt", reason: "signed-out" });
  });

  return { accounts, send };
});
