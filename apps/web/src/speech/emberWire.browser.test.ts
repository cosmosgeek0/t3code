import { expect, it, vi } from "vite-plus/test";
import { askEmber, emberProves } from "./emberWire";

const HELPER = { url: "http://127.0.0.1:50123", key: "key-made-for-this-start-0123456789" };

/** What a helper holding `key` and listening on `port` answers to `nonce`. */
async function proof(key: string, port: number, nonce: string) {
  const text = new TextEncoder();
  const imported = await crypto.subtle.importKey(
    "raw",
    text.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    imported,
    text.encode(`ember-ready:${port}:${nonce}`),
  );
  return Array.from(new Uint8Array(signed), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

it("sends the key and a reply's text only to a helper that has just proved it holds the key", async () => {
  const seen: Array<{ path: string; authorization: string | null; body: unknown }> = [];
  // Whatever listens on the port answers everything it is sent, as a program that took it would.
  let answers: (nonce: string) => Promise<string> = async () => "0".repeat(64);
  using network = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    seen.push({
      path: url.pathname,
      authorization: new Headers(init?.headers).get("authorization"),
      body: init?.body ?? null,
    });
    return url.pathname === "/ready"
      ? Response.json({ ember: 1, proof: await answers(url.searchParams.get("nonce") ?? "") })
      : new Response("spoken");
  });
  const request = { method: "POST", body: JSON.stringify({ text: "A private reply." }) };

  expect(await askEmber(HELPER, "/speak", request)).toBeNull();
  // A helper started with another key, one asked through another port, and an answer Ember gave
  // to an earlier question.
  answers = (nonce) => proof("key-of-another-start-0123456789", 50123, nonce);
  expect(await askEmber(HELPER, "/speak", request)).toBeNull();
  answers = (nonce) => proof(HELPER.key, 50124, nonce);
  expect(await askEmber(HELPER, "/speak", request)).toBeNull();
  const earlier = await proof(HELPER.key, 50123, "00".repeat(16));
  answers = async () => earlier;
  expect(await askEmber(HELPER, "/speak", request)).toBeNull();
  expect(seen).toHaveLength(4);
  expect(seen.every((sent) => sent.path === "/ready" && !sent.authorization && !sent.body)).toBe(
    true,
  );

  answers = (nonce) => proof(HELPER.key, 50123, nonce);
  const response = await askEmber(HELPER, "/speak", request);
  expect(await response?.text()).toBe("spoken");
  expect(seen.at(-1)).toEqual({
    path: "/speak",
    authorization: `Bearer ${HELPER.key}`,
    body: request.body,
  });

  // Nothing listens: Ember has left.
  network.mockRejectedValue(new TypeError("Failed to fetch"));
  expect(await emberProves(HELPER)).toBe(false);
});
