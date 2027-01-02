import { randomUUID } from "../lib/utils";
import { isElectron } from "../env";
import { hasKeySupport, performWithUsbKey, type KeyRequest } from "./securityKeyClient";
import { securityKeyDialog } from "./securityKeyDialog";
import source from "./securityKeyPage.js.template?raw";

type Guest = HTMLElementTagNameMap["webview"] & { getURL?: () => string };
interface Pending extends KeyRequest {
  readonly id: number;
}

export function keyOrigin(address: string) {
  try {
    const url = new URL(address);
    if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
  } catch {
    // Tabs start on about:blank and may close before their first navigation.
  }
  return null;
}

function unpack(payload: unknown, origin: string): Pending | null {
  if (typeof payload !== "string" || payload.length > 90000) return null;
  const msg: unknown = JSON.parse(payload);
  if (
    !msg ||
    typeof msg !== "object" ||
    !("id" in msg) ||
    typeof msg.id !== "number" ||
    !Number.isSafeInteger(msg.id) ||
    !("operation" in msg) ||
    (msg.operation !== "get" && msg.operation !== "create") ||
    !("publicKey" in msg) ||
    typeof msg.publicKey !== "object" ||
    !msg.publicKey
  )
    return null;
  // The page only contributes WebAuthn options. The origin always comes from Electron.
  return {
    origin,
    id: msg.id,
    operation: msg.operation,
    publicKey: msg.publicKey as Record<string, unknown>,
  };
}

export function installKeyScript(channel: string) {
  return `(()=>{${source}\nreturn connectSecurityKey(${JSON.stringify(channel)})})()`;
}

function inGuest(origin: string, channel: string, expr: string) {
  // A navigation can commit between checking the guest and executing JavaScript.
  return `(()=>{if(location.origin!==${JSON.stringify(origin)}||window!==top)return null;
    const api=window[Symbol.for("t3.security-key")];
    if(api?.channel!==${JSON.stringify(channel)})return null;
    return api.${expr}})()`;
}

async function promptForKey(
  request: Pending,
  isCurrent: () => boolean,
  evaluate: (expr: string) => Promise<unknown>,
  life: AbortSignal,
  perform: typeof performWithUsbKey,
) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const signal = AbortSignal.any([controller.signal, life, AbortSignal.timeout(120000)]);
  const ui = securityKeyDialog(request, signal, cancel);
  let checking = false;
  const timer = setInterval(() => {
    if (!isCurrent() || !document.hasFocus()) {
      cancel();
      return;
    }
    if (checking) return;
    checking = true;
    void evaluate(`current(${request.id})`)
      .then((active) => {
        if (active !== true) cancel();
      }, cancel)
      .finally(() => {
        checking = false;
      });
  }, 200);
  try {
    if ((await ui.choose()) === "browser") return { action: "browser" };
    if (!isCurrent()) return { action: "cancel" };
    ui.prompt.message("Waiting for your security key…");
    const { origin, operation, publicKey } = request;
    const credential = await perform({ origin, operation, publicKey }, ui.prompt, signal);
    signal.throwIfAborted();
    return { action: "done", credential };
  } catch (error) {
    if (!signal.aborted) {
      const problem =
        error instanceof DOMException && error.name === "NotAllowedError"
          ? error.message
          : "The security key helper did not respond. Try again or choose Use browser.";
      await ui.fail(problem).catch(() => {});
    }
    return { action: "cancel" };
  } finally {
    clearInterval(timer);
    cancel();
  }
}

// Run in the trusted renderer only. A guest can ask for a dialog but can neither
// reach the helper nor approve an operation. The pending promise costs no idle polling.
export function attachSecurityKey(guest: Guest, isVisible: () => boolean) {
  if (
    !isElectron ||
    location.origin !== "t3code://app" ||
    !navigator.platform.startsWith("Mac") ||
    typeof guest.getURL !== "function" ||
    !navigator.locks
  )
    return () => {};
  return watchKeyGuest(guest, isVisible, hasKeySupport, performWithUsbKey);
}

export function watchKeyGuest(
  guest: Guest,
  isVisible: () => boolean,
  supportedHere: typeof hasKeySupport,
  perform: typeof performWithUsbKey,
) {
  let current: AbortController | undefined;
  let detached = false;
  let supported: Promise<boolean> | undefined;
  function read() {
    try {
      return keyOrigin(guest.getURL?.() ?? "");
    } catch {
      return null;
    }
  }
  function stop() {
    current?.abort();
    current = undefined;
  }
  async function connect() {
    stop();
    const origin = read();
    if (detached || !origin) return;
    const controller = new AbortController();
    current = controller;
    const alive = () =>
      !detached && !controller.signal.aborted && guest.isConnected && read() === origin;
    if (!(await (supported ??= supportedHere())) || !alive()) return;
    const channel = randomUUID();
    if ((await guest.executeJavaScript(installKeyScript(channel))) !== true) return;
    const evaluate = (expr: string) => guest.executeJavaScript(inGuest(origin, channel, expr));
    while (alive()) {
      const raw = await evaluate("take()");
      if (!alive()) return;
      const req = unpack(raw, origin);
      if (!req) return;
      const eligible = () =>
        alive() &&
        isVisible() &&
        document.visibilityState === "visible" &&
        !document.fullscreenElement;
      let reply: { action: string; credential?: unknown } = { action: "cancel" };
      const focused = eligible() && document.hasFocus() && document.activeElement === guest;
      if (focused) {
        reply = await navigator.locks.request(
          "t3.usb-security-key",
          { ifAvailable: true },
          async (lock) => {
            if (!lock || !eligible()) return { action: "cancel" };
            return promptForKey(req, eligible, evaluate, controller.signal, perform);
          },
        );
      }
      if (!alive()) return;
      if (focused && eligible() && document.hasFocus()) guest.focus();
      if (!eligible()) reply = { action: "cancel" };
      await evaluate(
        `respond(${req.id},${JSON.stringify(reply.action)},${JSON.stringify(reply.credential ?? null)})`,
      );
    }
  }
  function ready() {
    void connect().catch(() => {});
  }
  function navigate(e: Event) {
    const event = e as Event & {
      isMainFrame?: boolean;
      isInPlace?: boolean;
      isSameDocument?: boolean;
    };
    if (event.isMainFrame !== false && !event.isInPlace && !event.isSameDocument) stop();
  }
  guest.addEventListener("dom-ready", ready);
  guest.addEventListener("did-start-navigation", navigate);
  guest.addEventListener("destroyed", stop);
  guest.addEventListener("render-process-gone", stop);
  return () => {
    detached = true;
    stop();
    guest.removeEventListener("dom-ready", ready);
    guest.removeEventListener("did-start-navigation", navigate);
    guest.removeEventListener("destroyed", stop);
    guest.removeEventListener("render-process-gone", stop);
  };
}
