import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { splitReadAloudSpans } from "@t3tools/shared/read-aloud";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "./CloudSpeech.ts";

const HOME = "/home/reader";
const DEFAULT_LOGIN = `${HOME}/.codex/auth.json`;
const SPEECH_URL = "https://chatgpt.com/backend-api/read-aloud/synthesize";
const REFRESH_TOKEN = "refresh-token-codex-owns";
// One ADTS frame as ChatGPT sends it: AAC LC, 24 kHz, mono, a 7-byte header and a byte of audio.
const AAC = Uint8Array.of(0xff, 0xf1, 0x58, 0x40, 0x01, 0x1f, 0xfc, 0x21);
const request = {
  text: "Read this sample.",
  model: "chatgpt-read-aloud",
  voice: "reader",
  speed: 1.25,
  language: "auto",
};

/** An auth.json as `codex login` leaves it after a ChatGPT sign-in. */
const login = (token: string, account = "account-1") =>
  JSON.stringify({
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: {
      id_token: "id-token",
      access_token: token,
      refresh_token: REFRESH_TOKEN,
      account_id: account,
    },
    last_refresh: "2026-12-30T00:00:00Z",
  });

const codex = (id: string, instance: Omit<ProviderInstanceConfig, "driver"> = {}) => ({
  [ProviderInstanceId.make(id)]: { driver: ProviderDriverKind.make("codex"), ...instance },
});

const sentToken = (init: RequestInit | undefined) =>
  new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "");

/**
 * A machine that holds only `files`, where ChatGPT speaks for the sign-ins in `accepted` and
 * refuses every other one. Nothing reaches the network or the real disk.
 */
function machine(options: {
  readonly files: Record<string, string>;
  readonly accepted?: ReadonlyArray<string>;
  readonly instances?: Record<ProviderInstanceId, ProviderInstanceConfig>;
  readonly environment?: NodeJS.ProcessEnv;
}) {
  const files = new Map(Object.entries(options.files));
  const read = vi.fn((path: string) =>
    files.has(path)
      ? Effect.succeed(files.get(path)!)
      : Effect.fail(
          PlatformError.systemError({
            _tag: "NotFound",
            module: "FileSystem",
            method: "readFileString",
            pathOrDescriptor: path,
          }),
        ),
  );
  const write = vi.fn(() => Effect.void);
  const upstream = vi.fn<typeof fetch>(async (_url, init) =>
    options.accepted?.includes(sentToken(init) ?? "")
      ? new Response(AAC, { headers: { "content-type": "audio/aac" } })
      : new Response("private diagnostic", { status: 401 }),
  );
  const layer = CloudSpeech.layer.pipe(
    // Speech is given this disk alone. The real one, provided after it, reaches only the secret
    // vaults, which ChatGPT never asks.
    Layer.provide(
      FileSystem.layerNoop({ readFileString: read, writeFileString: write, writeFile: write }),
    ),
    Layer.provide(Path.layer),
    Layer.provide(SecretResolverLayer.layer),
    Layer.provide(NodeCrypto.layerSecureRandom),
    Layer.provide(NodeServices.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        providerInstances: options.instances ?? {},
      }),
    ),
  );
  return {
    files,
    read,
    write,
    upstream,
    /** The sign-in each request carried, in the order they were sent. */
    sent: () => upstream.mock.calls.map(([, init]) => sentToken(init)),
    run: <A, E>(program: (service: CloudSpeech.CloudSpeech["Service"]) => Effect.Effect<A, E>) =>
      CloudSpeech.CloudSpeech.pipe(
        Effect.flatMap(program),
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, upstream),
        Effect.provideService(HostProcess.HomeDirectory, HOME),
        Effect.provideService(HostProcess.Environment, options.environment ?? {}),
      ),
  };
}

const speak = (service: CloudSpeech.CloudSpeech["Service"], account?: string) =>
  service
    .stream("chatgpt", account === undefined ? request : { ...request, account })
    .pipe(Stream.runCollect);

it.effect("speaks with the Codex sign-in on the machine, without an API key or a voice", () => {
  const { run, read, upstream } = machine({
    files: { [DEFAULT_LOGIN]: login("native-token", "native-account") },
    accepted: ["native-token"],
  });
  return run((service) =>
    Effect.gen(function* () {
      expect(yield* service.synthesisModels("chatgpt")).toEqual({
        defaultModel: "chatgpt-read-aloud",
        apiKeyProvider: null,
        supportsModelSelection: false,
        supportsVoiceSelection: false,
        speedAppliedByProvider: false,
        accounts: [{ id: "codex", name: "Codex", signedIn: true }],
        models: [{ id: "chatgpt-read-aloud", name: "ChatGPT read aloud", voices: [] }],
      });
      expect(upstream).not.toHaveBeenCalled();
      // The account is named before its audio, which passes through as the AAC it is.
      expect(yield* speak(service)).toEqual([{ account: "Codex" }, AAC]);
      expect(read).toHaveBeenLastCalledWith(DEFAULT_LOGIN);
      expect(upstream).toHaveBeenCalledOnce();
      const [url, init] = upstream.mock.calls[0]!;
      expect(String(url)).toBe(SPEECH_URL);
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer native-token");
      expect(headers.get("ChatGPT-Account-Id")).toBe("native-account");
      expect(init?.redirect).toBe("error");
      // ChatGPT speaks in the account's own voice and speed, so neither is sent.
      expect(JSON.parse(String(init?.body))).toEqual({ text: request.text });
      for (const [status, reason] of [
        [403, "unavailable"],
        [429, "rate-limit"],
        [500, "unavailable"],
      ] as const) {
        upstream.mockResolvedValueOnce(new Response("private diagnostic", { status }));
        const error = yield* Effect.flip(speak(service));
        expect(error).toMatchObject({ provider: "chatgpt", reason });
        expect(error.message).not.toContain("private");
      }
    }),
  );
});

it.effect.each([
  ["a missing auth.json", undefined],
  ["an empty auth.json", "{}"],
  ["an unreadable auth.json", "not-json"],
  ["an API key", JSON.stringify({ OPENAI_API_KEY: "api-key", tokens: null })],
  [
    "an API key beside an old sign-in",
    JSON.stringify({ auth_mode: "apikey", tokens: { access_token: "old-token" } }),
  ],
] as const)("treats %s as signed out and sends nothing", ([, contents]) => {
  const { run, upstream } = machine({
    files: contents === undefined ? {} : { [DEFAULT_LOGIN]: contents },
    accepted: ["old-token"],
  });
  return run((service) =>
    Effect.gen(function* () {
      const catalog = yield* service.synthesisModels("chatgpt");
      expect(catalog).toMatchObject({
        accounts: [{ id: "codex", name: "Codex", signedIn: false }],
        models: [],
      });
      const error = yield* Effect.flip(speak(service));
      expect(error).toMatchObject({ provider: "chatgpt", reason: "signed-out" });
      expect(error.message).toContain("Sign in to Codex");
      expect(catalog.error).toBe(error.message);
      expect(upstream).not.toHaveBeenCalled();
    }),
  );
});

it.effect("reads each Codex instance's own sign-in, in the order they are configured", () => {
  const { run, read } = machine({
    instances: {
      ...codex("personal", { displayName: "Personal", config: { homePath: "/homes/personal" } }),
      // An account folder holds the sign-in; the config folder beside it is shared.
      ...codex("work", {
        displayName: "Work",
        config: { homePath: "~/shared", shadowHomePath: "/homes/work-account" },
      }),
      ...codex("from_variable", {
        environment: [{ name: "CODEX_HOME", value: "~/variable-home", sensitive: false }],
      }),
      ...codex("vaulted", {
        environment: [{ name: "CODEX_HOME", value: "", sensitive: true, valueRedacted: true }],
      }),
      // T3 holds this one's sign-in, so Codex has none to lend.
      ...codex("connected", { config: { setupMode: "managed" } }),
      ...codex("off", { displayName: "Off", enabled: false }),
      ...codex("private", { displayName: "Private", usageAccess: "denied" }),
      [ProviderInstanceId.make("claude")]: { driver: ProviderDriverKind.make("claudeAgent") },
    },
    files: {
      "/homes/personal/auth.json": login("personal-token"),
      "/homes/work-account/auth.json": login("work-token"),
      [`${HOME}/variable-home/auth.json`]: login("variable-token"),
      "/host/codex/auth.json": login("default-token"),
      // Never looked at: the folders of instances that are off, private, or signed in elsewhere.
      [DEFAULT_LOGIN]: login("unused-token"),
      [`${HOME}/shared/auth.json`]: login("unused-token"),
    },
    environment: { CODEX_HOME: "/host/codex" },
  });
  return run((service) =>
    Effect.gen(function* () {
      expect((yield* service.synthesisModels("chatgpt")).accounts).toEqual([
        { id: "personal", name: "Personal", signedIn: true },
        { id: "work", name: "Work", signedIn: true },
        { id: "from_variable", name: "from_variable", signedIn: true },
        { id: "vaulted", name: "vaulted", signedIn: false },
        { id: "connected", name: "connected", signedIn: false },
        // The default instance is not saved, so it comes last.
        { id: "codex", name: "Codex", signedIn: true },
      ]);
      expect(read.mock.calls.map(([path]) => path)).toEqual([
        "/homes/personal/auth.json",
        "/homes/work-account/auth.json",
        `${HOME}/variable-home/auth.json`,
        "/host/codex/auth.json",
      ]);
    }),
  );
});

it.effect("speaks with the chosen account, and with the first one signed in when none is", () => {
  const { run, sent } = machine({
    instances: {
      ...codex("signed_out", { displayName: "Signed out", config: { homePath: "/homes/none" } }),
      ...codex("personal", { displayName: "Personal", config: { homePath: "/homes/personal" } }),
      ...codex("work", { displayName: "Work", config: { homePath: "/homes/work" } }),
    },
    files: {
      "/homes/personal/auth.json": login("personal-token"),
      "/homes/work/auth.json": login("work-token"),
    },
    accepted: ["personal-token", "work-token"],
  });
  return run((service) =>
    Effect.gen(function* () {
      expect((yield* speak(service))[0]).toEqual({ account: "Personal" });
      expect((yield* speak(service, ""))[0]).toEqual({ account: "Personal" });
      expect((yield* speak(service, "work"))[0]).toEqual({ account: "Work" });
      // A choice that is signed out or was removed falls back in order, and says so.
      expect((yield* speak(service, "signed_out"))[0]).toEqual({ account: "Personal" });
      expect((yield* speak(service, "removed"))[0]).toEqual({ account: "Personal" });
      expect(sent()).toEqual([
        "personal-token",
        "personal-token",
        "work-token",
        "personal-token",
        "personal-token",
      ]);
    }),
  );
});

it.effect("reads a refused sign-in once more, in case Codex renewed it, and sends that", () => {
  const { run, files, read, upstream, sent } = machine({
    instances: {
      ...codex("work", { displayName: "Work", config: { homePath: "/homes/work" } }),
      ...codex("personal", { displayName: "Personal", config: { homePath: "/homes/personal" } }),
    },
    files: {
      "/homes/work/auth.json": login("expired-token"),
      "/homes/personal/auth.json": login("personal-token"),
    },
    accepted: ["renewed-token", "personal-token"],
  });
  // Codex renews its own sign-in while the first request is on its way.
  upstream.mockImplementationOnce(async () => {
    files.set("/homes/work/auth.json", login("renewed-token"));
    return new Response("private diagnostic", { status: 401 });
  });
  return run((service) =>
    Effect.gen(function* () {
      expect(yield* speak(service)).toEqual([{ account: "Work" }, AAC]);
      expect(sent()).toEqual(["expired-token", "renewed-token"]);
      expect(read.mock.calls.map(([path]) => path)).toEqual([
        "/homes/work/auth.json",
        "/homes/work/auth.json",
      ]);
    }),
  );
});

it.effect("moves to the next account after a second refusal, and names the one that spoke", () => {
  const { run, upstream, sent } = machine({
    instances: {
      ...codex("work", { displayName: "Work", config: { homePath: "/homes/work" } }),
      ...codex("personal", { displayName: "Personal", config: { homePath: "/homes/personal" } }),
    },
    files: {
      "/homes/work/auth.json": login("expired-token"),
      "/homes/personal/auth.json": login("personal-token"),
    },
    accepted: ["personal-token"],
  });
  return run((service) =>
    Effect.gen(function* () {
      expect(yield* speak(service, "work")).toEqual([{ account: "Personal" }, AAC]);
      expect(sent()).toEqual(["expired-token", "expired-token", "personal-token"]);
      upstream.mockClear();
      // A long reply is spoken in pieces, two at a time. Once the account has been refused,
      // the pieces after them no longer try it.
      const text = "This sentence is one of many in a long reply. ".repeat(50);
      const pieces = splitReadAloudSpans(text, 1000).map((span) => span.text);
      expect(pieces).toHaveLength(3);
      const parts = yield* service
        .stream("chatgpt", { ...request, text, account: "work" })
        .pipe(Stream.runCollect);
      expect(parts.filter((part) => "account" in part)).toEqual(
        pieces.map(() => ({ account: "Personal" })),
      );
      const last = upstream.mock.calls.filter(
        ([, init]) => JSON.parse(String(init?.body)).text === pieces[2],
      );
      expect(last.map(([, init]) => sentToken(init))).toEqual(["personal-token"]);
    }),
  );
});

it.effect("asks for a Codex sign-in once ChatGPT has refused every account", () => {
  const { run, sent } = machine({
    instances: {
      ...codex("work", { displayName: "Work", config: { homePath: "/homes/work" } }),
      ...codex("personal", { displayName: "Personal", config: { homePath: "/homes/personal" } }),
    },
    files: {
      "/homes/work/auth.json": login("expired-token"),
      "/homes/personal/auth.json": login("revoked-token"),
    },
  });
  return run((service) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(speak(service));
      expect(error).toMatchObject({ provider: "chatgpt", reason: "signed-out" });
      expect(error.message).toContain("Sign in to Codex");
      expect(sent()).toEqual(["expired-token", "expired-token", "revoked-token", "revoked-token"]);
    }),
  );
});

it.effect("never renews, rewrites or reveals a sign-in", () => {
  const { run, read, write, upstream } = machine({
    files: { [DEFAULT_LOGIN]: login("native-token", "native-account") },
    accepted: ["native-token"],
  });
  return run((service) =>
    Effect.gen(function* () {
      yield* speak(service);
      upstream.mockResolvedValueOnce(new Response("private diagnostic", { status: 401 }));
      upstream.mockResolvedValueOnce(new Response("private diagnostic", { status: 401 }));
      const refused = yield* Effect.flip(speak(service));
      upstream.mockRejectedValueOnce(new Error("connection reset"));
      const failed = yield* Effect.flip(speak(service));
      expect(failed).toMatchObject({ provider: "chatgpt", reason: "unavailable" });
      // The failed request holds the sign-in, so an error keeps what went wrong without it.
      expect(refused).not.toHaveProperty("cause");
      expect(failed.cause).toMatchObject({ message: "connection reset" });
      expect(failed.cause).not.toHaveProperty("request");
      for (const error of [refused, failed, failed.cause])
        for (const secret of ["native-token", "native-account", REFRESH_TOKEN])
          expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain(secret);
      // Codex renews its own sign-in: only the speech is requested, and the file is only read.
      expect(upstream.mock.calls.map(([url]) => String(url))).toEqual(
        upstream.mock.calls.map(() => SPEECH_URL),
      );
      expect(JSON.stringify(upstream.mock.calls)).not.toContain(REFRESH_TOKEN);
      expect(read.mock.calls.every(([path]) => path === DEFAULT_LOGIN)).toBe(true);
      expect(write).not.toHaveBeenCalled();
    }),
  );
});
