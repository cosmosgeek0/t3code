import type { KeyPrompt, KeyRequest } from "./securityKeyClient";

// This modal is in the T3 document, outside the inspected webview. No HTML from the
// site is rendered, and no key event or PIN value is passed back to the webview.
export function securityKeyDialog(request: KeyRequest, signal: AbortSignal, cancel: () => void) {
  const dialog = document.createElement("dialog");
  dialog.className =
    "m-auto w-96 max-w-[90%] rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-lg backdrop:bg-black/40";
  const titleLabel = "USB security key";
  dialog.setAttribute("aria-label", titleLabel);
  const title = document.createElement("h2");
  title.className = "text-base font-semibold";
  title.textContent =
    request.operation === "create" ? "Register a security key" : "Sign in with a security key";
  const origin = document.createElement("p");
  origin.className = "mt-1 text-sm font-medium break-all";
  origin.textContent = request.origin;
  const status = document.createElement("p");
  status.className = "my-4 text-sm text-muted-foreground";
  status.setAttribute("role", "status");
  const input = document.createElement("input");
  input.type = "password";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.maxLength = 63;
  input.placeholder = "Security key PIN";
  input.setAttribute("aria-label", input.placeholder);
  input.className =
    "w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground";
  const actions = document.createElement("div");
  actions.className = "mt-4 flex flex-wrap justify-end gap-2";
  const message = (s: string) => {
    if (status.textContent !== s) status.textContent = s;
  };
  function button(label: string, action: () => void, primary = false) {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = label;
    el.className = primary
      ? "rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
      : "rounded-md px-3 py-2 text-sm hover:bg-accent";
    el.addEventListener("click", (e) => {
      if (e.isTrusted && !signal.aborted) action();
    });
    return el;
  }
  const dismiss = button("Cancel", cancel);
  function clear() {
    input.value = "";
    input.remove();
    actions.replaceChildren(dismiss);
  }
  function wait<T>(setup: (resolve: (v: T) => void) => void) {
    return new Promise<T>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const abort = () => {
        clear();
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      setup((value) => {
        signal.removeEventListener("abort", abort);
        clear();
        resolve(value);
      });
    });
  }
  const prompt: KeyPrompt = {
    message,
    pin: (tries) =>
      wait<string>((resolve) => {
        const info = `Security key PIN · ${tries} ${tries === 1 ? "try" : "tries"} left`;
        message(info);
        const submit = () => {
          if (
            Array.from(input.value).length < 4 ||
            new TextEncoder().encode(input.value).length > 63
          ) {
            message(`${info}. Enter at least four characters, up to 63 bytes.`);
            return;
          }
          resolve(input.value);
        };
        input.addEventListener("keydown", (event) => {
          if (event.isTrusted && event.key === "Enter" && !event.isComposing && !event.repeat) {
            event.preventDefault();
            submit();
          }
        });
        actions.before(input);
        actions.append(button("Continue", submit, true));
        input.focus();
      }),
  };
  dialog.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") cancel();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    cancel();
  });
  dialog.append(title, origin, status, actions);
  signal.addEventListener(
    "abort",
    () => {
      clear();
      dialog.close();
      dialog.remove();
    },
    { once: true },
  );
  return {
    prompt,
    choose: () =>
      wait<"browser" | "usb">((resolve) => {
        message("Check this address before continuing. Only use your key on a site you trust.");
        actions.append(
          dismiss,
          button("Use browser", () => resolve("browser")),
          button("Use YubiKey", () => resolve("usb"), true),
        );
        document.body.append(dialog);
        dialog.showModal();
        dismiss.focus();
      }),
    fail: (text: string) =>
      wait<void>((resolve) => {
        message(text);
        const close = button("Close", () => resolve());
        actions.replaceChildren(close);
        close.focus();
      }),
  };
}
