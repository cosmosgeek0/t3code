/** A running Ember helper: where it listens on this computer, and the secret it was started with. */
export interface Ember {
  readonly url: string;
  readonly key: string;
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Whether what answers at `helper.url` is the helper that holds `helper.key`. Ember leaves when it
 * is idle, and its port may then be any program's. It is asked without the key: only Ember can
 * answer, for this port and this question alone, and a stranger learns nothing.
 */
export async function emberProves(helper: Ember): Promise<boolean> {
  try {
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
    const response = await fetch(`${helper.url}/ready?nonce=${nonce}`, {
      signal: AbortSignal.timeout(1_000),
    });
    const answer: unknown = await response.json();
    const text = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      text.encode(helper.key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const expected = await crypto.subtle.sign(
      "HMAC",
      key,
      text.encode(`ember-ready:${new URL(helper.url).port}:${nonce}`),
    );
    return (
      response.ok &&
      typeof answer === "object" &&
      answer !== null &&
      "proof" in answer &&
      answer.proof === hex(new Uint8Array(expected))
    );
  } catch {
    return false;
  }
}

/**
 * Sends a request with the key to `helper`, once it has proved to be Ember just before. Null when
 * it did not: the key, and the text of a reply, go to nothing else that has taken its port.
 */
export async function askEmber(
  helper: Ember,
  path: string,
  init: RequestInit,
): Promise<Response | null> {
  if (!(await emberProves(helper))) return null;
  return fetch(`${helper.url}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${helper.key}`, "content-type": "application/json" },
  });
}

/** The Codex account that spoke `response`, which Ember names: it may not be the one asked for. */
export function emberSpokeWith(response: Response) {
  const id = response.headers.get("x-ember-account-id");
  const name = response.headers.get("x-ember-account");
  try {
    return id && name ? { id: decodeURIComponent(id), name: decodeURIComponent(name) } : null;
  } catch {
    return null;
  }
}
