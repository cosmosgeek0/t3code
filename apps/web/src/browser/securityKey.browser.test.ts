import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { installKeyScript, keyOrigin, watchKeyGuest } from "./securityKey";
import { makeExchange, runCeremony, type KeyRequest } from "./securityKeyClient";
import { securityKeyDialog } from "./securityKeyDialog";

const origin = "https://webauthn.io";
const request: KeyRequest = { origin, operation: "get", publicKey: { challenge: "AQID" } };
const wire = {
  id: "BAU",
  rawId: "BAU",
  type: "public-key",
  authenticatorAttachment: "cross-platform",
  clientExtensionResults: {},
  response: { signature: "Bgc", authenticatorData: "CAk", clientDataJSON: "Cgs", userHandle: null },
};

function guest(subframe = false) {
  const native = vi.fn(() => Promise.resolve(null));
  const credentials = { get: native, create: native } as unknown as CredentialsContainer;
  const fakeWindow = { origin, PublicKeyCredential };
  const doc = { hasFocus: () => true, visibilityState: "visible" };
  const location = { protocol: "https:", origin };
  const connect = new Function(
    "window",
    "navigator",
    "document",
    "location",
    "top",
    "isSecureContext",
    "addEventListener",
    `return ${installKeyScript("tab-1")}`,
  );
  const ready = connect(
    fakeWindow,
    { credentials },
    doc,
    location,
    subframe ? {} : fakeWindow,
    true,
    () => {},
  );
  const bridge = (
    fakeWindow as unknown as Record<
      symbol,
      {
        take: () => Promise<string>;
        current: (id: number) => boolean;
        respond: (id: number, action: string, raw?: unknown) => boolean;
      }
    >
  )[Symbol.for("t3.security-key")]!;
  return { credentials, native, bridge, ready, doc };
}
it("handles public keys only on a secure top-level document", async () => {
  expect(keyOrigin(origin + "/login")).toBe(origin);
  for (const address of [
    "http://webauthn.io",
    "file:///tmp",
    "https://user@webauthn.io",
    "data:text/html,x",
    "about:blank",
  ]) {
    expect(keyOrigin(address)).toBeNull();
  }
  expect(guest(true).ready).toBe(false);
  const { credentials, doc, native } = guest();
  const publicKey = { challenge: new Uint8Array([1, 2, 3]) };
  await credentials.get({});
  await credentials.get({ publicKey, mediation: "conditional" });
  doc.visibilityState = "hidden";
  await credentials.get({ publicKey });
  expect(native).toHaveBeenCalledTimes(3);
});
it("round trips an assertion, typed array slices, and nullable handles without exposing the local channel", async () => {
  const { credentials, bridge } = guest();
  const reply = credentials.get({
    publicKey: {
      challenge: new Uint8Array([0, 1, 2, 3]).subarray(1),
      rpId: "webauthn.io",
      userVerification: "required",
      allowCredentials: [{ type: "public-key", id: new Uint8Array([4, 5]) }],
    },
  });
  const msg = JSON.parse(await bridge.take());
  expect(msg).toMatchObject({
    id: 1,
    operation: "get",
    publicKey: {
      challenge: "AQID",
      allowCredentials: [{ id: "BAU" }],
      userVerification: "required",
    },
  });
  expect(msg.origin).toBeUndefined();
  expect(bridge.respond(2, "done", wire)).toBe(false);
  expect(bridge.respond(1, "done", wire)).toBe(true);
  const c = (await reply) as PublicKeyCredential;
  expect(c).toBeInstanceOf(PublicKeyCredential);
  expect(c.response).toBeInstanceOf(AuthenticatorAssertionResponse);
  expect([...new Uint8Array(c.rawId)]).toEqual([4, 5]);
  expect([...new Uint8Array((c.response as AuthenticatorAssertionResponse).signature)]).toEqual([
    6, 7,
  ]);
  expect(c.toJSON()).toEqual(wire);
  expect(c.getClientExtensionResults()).toEqual({});
  expect(bridge.current(1)).toBe(false);
});
it("returns a registration with the expected attestation methods", async () => {
  const { credentials, bridge } = guest();
  const reply = credentials.create({
    publicKey: {
      challenge: new Uint8Array([1, 2, 3]),
      rp: { name: "Demo" },
      user: { id: new Uint8Array([4, 5]), name: "Test", displayName: "Test" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      extensions: { credProps: true },
    },
  });
  expect(JSON.parse(await bridge.take())).toMatchObject({
    operation: "create",
    publicKey: { user: { id: "BAU" } },
  });
  bridge.respond(1, "done", {
    ...wire,
    response: {
      clientDataJSON: "Cgs",
      attestationObject: "DA0",
      authenticatorData: "CAk",
      publicKeyAlgorithm: -7,
      publicKey: null,
      transports: ["usb"],
    },
  });
  const response = ((await reply) as PublicKeyCredential)
    .response as AuthenticatorAttestationResponse;
  expect(response).toBeInstanceOf(AuthenticatorAttestationResponse);
  expect(response.getTransports()).toEqual(["usb"]);
  expect(response.getPublicKeyAlgorithm()).toBe(-7);
  expect(new Uint8Array(response.getAuthenticatorData())).toEqual(new Uint8Array([8, 9]));
});
it("releases aborted and cancelled requests, rejects overlap and permits a clean retry", async () => {
  const { credentials, native, bridge } = guest();
  const signal = new AbortController();
  const publicKey = { challenge: new Uint8Array([1, 2, 3]) };
  const first = credentials.get({ publicKey, signal: signal.signal });
  await bridge.take();
  await expect(credentials.get({ publicKey })).rejects.toMatchObject({ name: "NotAllowedError" });
  signal.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(bridge.current(1)).toBe(false);
  const second = credentials.get({ publicKey });
  await bridge.take();
  bridge.respond(2, "cancel");
  await expect(second).rejects.toMatchObject({ name: "NotAllowedError" });
  const fallback = credentials.get({ publicKey });
  await bridge.take();
  bridge.respond(3, "browser");
  expect(await fallback).toBeNull();
  expect(native).toHaveBeenCalledOnce();
});
it("renders retry count only at the host PIN step, masks it and clears it on abort", async () => {
  const c = new AbortController();
  const ui = securityKeyDialog(request, c.signal, () => c.abort());
  const opening = ui.choose();
  const d = document.querySelector<HTMLDialogElement>('dialog[aria-label="USB security key"]')!;
  expect(d.textContent).toContain(origin);
  expect(d.querySelector("input")).toBeNull();
  const reading = ui.prompt.pin(3);
  const field = d.querySelector("input")!;
  expect(field.type).toBe("password");
  expect(document.activeElement).toBe(field);
  expect(d.textContent).toContain("3 tries left");
  field.value = "stand-in";
  c.abort();
  await Promise.all([
    expect(opening).rejects.toMatchObject({ name: "AbortError" }),
    expect(reading).rejects.toMatchObject({ name: "AbortError" }),
  ]);
  expect(field.value).toBe("");
  expect(d.isConnected).toBe(false);
});
it("never submits a second PIN, even if a stand-in key asks twice", async () => {
  const pin = vi.fn(async () => "stand-in");
  const send = vi.fn(async () => ({ phase: "pin", tries: 5 }));
  await expect(
    runCeremony(request, { pin, message: () => {} }, new AbortController().signal, send),
  ).rejects.toThrow();
  expect(pin).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledTimes(2);
});
it("accepts one authenticated reply only with the correct request number", async () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["decrypt", "encrypt"]);
  const enc = new TextEncoder();
  const iv = new Uint8Array(12);
  iv[11] = 1;
  const additionalData = enc.encode("t3code://app");
  const packet = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    enc.encode('{"phase":"ready"}'),
  );
  using network = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(packet));
  const exchange = await makeExchange(
    "http://127.0.0.1:50123",
    bytes,
    new AbortController().signal,
  );
  expect(await exchange({ action: "ready" })).toEqual({ phase: "ready" });
  const body = network.mock.calls[0]![1]!.body;
  expect(body).toBeInstanceOf(ArrayBuffer);
  const result = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(12), additionalData },
    key,
    body as ArrayBuffer,
  );
  expect(JSON.parse(new TextDecoder().decode(result))).toEqual({ action: "ready" });
  await expect(exchange({ action: "poll" })).rejects.toThrow();
});

it("round trips through the trusted host dialog, cancels, retries and returns to the same guest", async () => {
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  using _visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const view = document.createElement("webview");
  view.tabIndex = 0;
  document.body.append(view);
  const win = { origin, PublicKeyCredential };
  const container = { create: vi.fn(), get: vi.fn() } as unknown as CredentialsContainer;
  const fakeNavigator = { credentials: container };
  const doc = { hasFocus: () => true, visibilityState: "visible" };
  const location = { origin, protocol: "https:" };
  const host = Object.assign(view, {
    getURL: () => origin + "/test",
    executeJavaScript: async (code: string) => {
      const evaluate = new Function(
        "window",
        "top",
        "location",
        "navigator",
        "document",
        "isSecureContext",
        "addEventListener",
        "return " + code,
      );
      return evaluate(win, win, location, fakeNavigator, doc, true, () => {}) as unknown;
    },
  });
  const requested: KeyRequest[] = [];
  const stop = watchKeyGuest(
    host,
    () => true,
    async () => true,
    async (r) => {
      requested.push(r);
      return wire;
    },
  );
  try {
    view.focus();
    view.dispatchEvent(new Event("dom-ready"));
    await vi.waitFor(() => expect(Object.hasOwn(win, Symbol.for("t3.security-key"))).toBe(true));
    const args = { publicKey: { challenge: new Uint8Array([1, 2, 3]) } };
    const first = container.get(args);
    const denied = expect(first).rejects.toMatchObject({ name: "NotAllowedError" });
    const dialog = page.getByRole("dialog", { name: "USB security key" });
    await expect.element(dialog).toBeVisible();
    expect(document.querySelector("dialog")?.textContent).toContain(origin);
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    await denied;
    expect(requested).toHaveLength(0);
    expect(document.activeElement).toBe(view);
    const retry = container.get(args);
    await expect.element(dialog).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Use YubiKey" }));
    const signed = (await retry) as PublicKeyCredential;
    expect(signed.toJSON()).toEqual(wire);
    expect(requested).toMatchObject([
      { origin, operation: "get", publicKey: { challenge: "AQID" } },
    ]);
    expect(document.activeElement).toBe(view);
    await expect.element(dialog).not.toBeInTheDocument();
  } finally {
    stop();
    view.remove();
  }
});
