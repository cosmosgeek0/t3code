import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { localHost, programExists, startProgram, stopProgram } from "../hiddenProgram";

export interface KeyRequest {
  readonly operation: "create" | "get";
  readonly publicKey: Record<string, unknown>;
  readonly origin: string;
}

export interface KeyPrompt {
  message: (text: string) => void;
  pin: (tries: number) => Promise<string>;
}

export type Exchange = (body: Record<string, unknown>) => Promise<Record<string, unknown>>;

const messages: Record<string, string> = {
  absent: "Connect your YubiKey, then try again.",
  multiple: "Connect only the YubiKey you want to use.",
  accounts: "Enter your username on the site before using your key.",
  missing: "This key has no matching credential.",
  incorrect: "Incorrect PIN. No retry was made.",
  blocked: "The key is blocked or requires a PIN change. No PIN was sent.",
  origin: "The site and the security key request do not match.",
  exists: "This security key is already registered.",
  unsupported: "This request needs another sign-in method.",
  denied: "The key could not complete this request.",
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const terminal = {
  threadId: ThreadId.make("ember-security-key"),
  terminalId: "ember-security-key",
};
const pathFor = (home: string) => `${home}/.agents/security-key/security_key.py`;

export async function hasKeySupport() {
  const host = localHost();
  return !!host && (await programExists(host, pathFor(host.home)).catch(() => false));
}

// Only the outer desktop renderer has this per-process capability. Every packet is sealed,
// including server replies. A stale or occupied loopback port cannot read or alter a PIN.
export async function makeExchange(
  url: string,
  bytes: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
): Promise<Exchange> {
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  const encoder = new TextEncoder();
  const source = encoder.encode("t3code://app");
  function params(index: number) {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setUint32(8, index);
    return { name: "AES-GCM", iv, additionalData: source };
  }
  let next = 0;
  return async (packet) => {
    // A dismissed modal must be able to cancel a pending USB operation.
    const guard = packet.action === "cancel" ? AbortSignal.timeout(900) : signal;
    guard.throwIfAborted();
    const n = next;
    next += 2;
    const data = encoder.encode(JSON.stringify(packet));
    try {
      const sealed = await crypto.subtle.encrypt(params(n), key, data);
      guard.throwIfAborted();
      const response = await fetch(url + "/step", {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/octet-stream" },
        body: sealed,
        signal: AbortSignal.any([guard, AbortSignal.timeout(4000)]),
      });
      if (!response.ok) throw new Error("Unavailable");
      const result = await crypto.subtle.decrypt(params(n + 1), key, await response.arrayBuffer());
      const value: unknown = JSON.parse(new TextDecoder().decode(result));
      if (!value || typeof value !== "object" || !("phase" in value))
        throw new Error("Unavailable");
      return value as Record<string, unknown>;
    } finally {
      data.fill(0);
    }
  };
}

export async function runCeremony(
  request: KeyRequest,
  ui: KeyPrompt,
  signal: AbortSignal,
  send: Exchange,
) {
  let reply = await send({ action: "begin", request });
  let asked = false;
  for (;;) {
    signal.throwIfAborted();
    if (reply.phase === "done" && typeof reply.credential === "object" && reply.credential)
      return reply.credential;
    if (reply.phase === "error") {
      const reason = String(reply.reason);
      throw new DOMException(
        Object.hasOwn(messages, reason) ? messages[reason] : messages.denied,
        "NotAllowedError",
      );
    }
    if (
      reply.phase === "pin" &&
      !asked &&
      typeof reply.tries === "number" &&
      Number.isSafeInteger(reply.tries) &&
      reply.tries > 0
    ) {
      asked = true;
      const entry = await ui.pin(reply.tries);
      signal.throwIfAborted();
      ui.message("Checking PIN…");
      reply = await send({ action: "pin", pin: entry });
      continue;
    }
    if (reply.phase !== "working" && reply.phase !== "touch")
      throw new Error("Unexpected security key response");
    if (reply.phase === "touch") ui.message("Touch your security key");
    await wait(250);
    signal.throwIfAborted();
    reply = await send({ action: "poll" });
  }
}

export async function performWithUsbKey(request: KeyRequest, ui: KeyPrompt, signal: AbortSignal) {
  const host = localHost();
  if (!host || window.location.origin !== "t3code://app") throw new Error("No local helper");
  const path = pathFor(host.home);
  if (!(await programExists(host, path))) throw new Error("Helper missing");
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const port = 49152 + (crypto.getRandomValues(new Uint16Array(1))[0]! % 16000);
  const url = `http://127.0.0.1:${port}`;
  signal.throwIfAborted();
  try {
    await startProgram(host, terminal, path, {
      T3_KEY_SECRET: Array.from(seed, (x) => x.toString(16).padStart(2, "0")).join(""),
      T3_KEY_PORT: String(port),
    });
    const send = await makeExchange(url, seed, signal);
    seed.fill(0);
    // Only an empty health check may be repeated, never a request or a PIN.
    for (let attempt = 0; attempt < 24; attempt++) {
      await wait(200);
      signal.throwIfAborted();
      const available = await fetch(url + "/ready", {
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.any([signal, AbortSignal.timeout(800)]),
      }).then(
        (r) => r.status === 204,
        () => false,
      );
      if (!available) continue;
      if ((await send({ action: "ready" })).phase !== "ready") break;
      try {
        return await runCeremony(request, ui, signal, send);
      } finally {
        if (signal.aborted) await send({ action: "cancel" }).catch(() => {});
      }
    }
    throw new Error("Helper unavailable");
  } finally {
    seed.fill(0);
    await stopProgram(host, terminal).catch(() => {});
  }
}
