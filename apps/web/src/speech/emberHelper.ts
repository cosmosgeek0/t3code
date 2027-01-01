import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { localHost, programExists, startProgram, stopProgram } from "../hiddenProgram";
import { randomUUID } from "../lib/utils";
import { readEnvironment, readPrimaryEnvironmentId } from "../state/environments";
import { askEmber, emberProves, type Ember } from "./emberWire";

/**
 * Ember speaks for ChatGPT, which T3's own engine cannot. It is a program in this interface's
 * folder, which T3 runs in a terminal of its own: see `hiddenProgram`.
 */
const TERMINAL = { threadId: ThreadId.make("ember-read-aloud"), terminalId: "ember-read-aloud" };
/** Where Ember lies, under the home folder of the T3 that runs it: inside the interface folder. */
const HELPER = ".agents/t3-interface/ember/ember_helper.py";
const START_TIMEOUT_MS = 10_000;
// Python takes about this long to start, and asking sooner only fills the console with refusals.
const FIRST_LOOK_MS = 400;
const SHARE_WAIT_MS = 250;
const NOT_STARTED = "ChatGPT read aloud could not start its helper on this Mac.";

let ember: Promise<Ember> | undefined;
// The helper this window last saw prove itself, which it lends to the interface's other windows.
let proven: Ember | undefined;

// Every window of this interface starts Ember in the same terminal, so a second start would end
// the helper a first window is reading with. A window asks the others for theirs first.
const channel =
  typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("t3code:ember");
const isEmber = (value: unknown): value is Ember =>
  typeof value === "object" &&
  value !== null &&
  "url" in value &&
  typeof value.url === "string" &&
  /^http:\/\/127\.0\.0\.1:\d+$/.test(value.url) &&
  "key" in value &&
  typeof value.key === "string";
channel?.addEventListener("message", (event: MessageEvent<unknown>) => {
  const asked = event.data;
  if (proven && typeof asked === "object" && asked !== null && "wanted" in asked) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is scoped to the origin
    channel.postMessage({ lent: asked.wanted, ember: proven });
  }
});

/** The helper another window runs, when one answers in time and its helper proves itself. */
async function borrowed(): Promise<Ember | undefined> {
  if (!channel) return undefined;
  const wanted = randomUUID();
  const offer = await new Promise<Ember | undefined>((resolve) => {
    const settle = (lent?: Ember) => {
      channel.removeEventListener("message", hear);
      clearTimeout(timer);
      resolve(lent);
    };
    const hear = (event: MessageEvent<unknown>) => {
      const answer = event.data;
      if (typeof answer !== "object" || answer === null || !("lent" in answer)) return;
      if (answer.lent === wanted && "ember" in answer && isEmber(answer.ember))
        settle({ url: answer.ember.url, key: answer.ember.key });
    };
    const timer = setTimeout(settle, SHARE_WAIT_MS);
    channel.addEventListener("message", hear);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is scoped to the origin
    channel.postMessage({ wanted });
  });
  return offer && (await emberProves(offer)) ? offer : undefined;
}

/** T3's Codex provider instances, which Ember turns into accounts as T3's Codex driver would. */
function codexInstances() {
  const environmentId = readPrimaryEnvironmentId();
  const config = environmentId ? readEnvironment(environmentId)?.serverConfig : null;
  return Object.fromEntries(
    Object.entries(config?.settings.providerInstances ?? {}).filter(
      ([, instance]) => instance.driver === "codex",
    ),
  );
}

async function start(): Promise<Ember> {
  // Ember answers on this computer only, so the T3 that starts it must run here too.
  const host = localHost();
  if (!host) throw new Error("ChatGPT read aloud needs T3 Code running on this Mac.");
  const lent = await borrowed();
  if (lent) return lent;
  // A missing helper is found before any terminal opens.
  const path = `${host.home}/${HELPER}`;
  if (!(await programExists(host, path)))
    throw new Error("ChatGPT read aloud's helper is not installed on this Mac.");
  // The port is chosen here, so nothing has to be read back from the terminal.
  const helper = {
    url: `http://127.0.0.1:${49_152 + (crypto.getRandomValues(new Uint16Array(1))[0]! % 16_000)}`,
    key: `${randomUUID()}${randomUUID()}`,
  };
  try {
    await startProgram(host, TERMINAL, path, {
      T3_EMBER_PORT: new URL(helper.url).port,
      T3_EMBER_KEY: helper.key,
      T3_EMBER_ORIGIN: window.location.origin,
    });
    const deadline = Date.now() + START_TIMEOUT_MS;
    await new Promise((resolve) => setTimeout(resolve, FIRST_LOOK_MS));
    while (Date.now() < deadline) {
      if (await emberProves(helper)) return helper;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  } catch {
    // Reported below, as every other way of not starting is.
  }
  // Nothing is left running in the terminal, and T3 is not trusted to have closed it unasked.
  const closed = await stopProgram(host, TERMINAL).then(
    () => true,
    () => false,
  );
  throw new Error(
    closed ? NOT_STARTED : `${NOT_STARTED} T3 could not close the terminal it opened for it.`,
  );
}

/**
 * Sends `init` to the running helper, starting it when there is none. One that has left, as Ember
 * does when idle, or that lost its terminal to another window, is started anew once.
 */
async function ask(path: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const starting = (ember ??= start());
    const forget = () => {
      if (ember === starting) ember = undefined;
      proven = undefined;
    };
    const helper = await starting.catch((cause: unknown) => {
      forget();
      throw cause;
    });
    const response = await askEmber(helper, path, init).catch((cause: unknown) => {
      forget();
      throw cause;
    });
    if (response) {
      proven = helper;
      return response;
    }
    forget();
    if (attempt > 0) throw new Error(NOT_STARTED);
  }
}

/** The reason Ember itself gave for not speaking, such as `signed-out`; undefined for other errors. */
export function emberRefusal(error: unknown) {
  return error instanceof Error && "ember" in error && typeof error.ember === "string"
    ? error.ember
    : undefined;
}

/** Ember's refusal to answer, as an error with its own words and reason. */
async function refusal(response: Response) {
  const problem: unknown = await response.json().catch(() => null);
  const told = (key: string) =>
    typeof problem === "object" && problem !== null && key in problem
      ? (problem as Record<string, unknown>)[key]
      : undefined;
  const message = told("message");
  const reason = told("error");
  return Object.assign(
    new Error(
      typeof message === "string" ? message : "ChatGPT could not generate speech. Try again later.",
    ),
    { ember: typeof reason === "string" ? reason : "unavailable" },
  );
}

/** Asks Ember to speak `text`, starting it when it is not running. */
export async function emberSpeak(
  input: { readonly text: string; readonly reading: string; readonly account?: string },
  signal: AbortSignal,
): Promise<Response> {
  const response = await ask("/speak", {
    method: "POST",
    body: JSON.stringify({ ...input, instances: codexInstances() }),
    signal,
  });
  if (response.ok && response.body) return response;
  throw await refusal(response);
}

/** One of T3's Codex accounts, and whether Codex is signed in to it with ChatGPT. */
export interface EmberAccount {
  readonly id: string;
  readonly name: string;
  readonly signedIn: boolean;
}

/** T3's Codex accounts in the order Ember tries them, starting Ember when it is not running. */
export async function emberAccounts(): Promise<ReadonlyArray<EmberAccount>> {
  const response = await ask("/accounts", {
    method: "POST",
    body: JSON.stringify({ instances: codexInstances() }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw await refusal(response);
  const answer: unknown = await response.json();
  const listed =
    typeof answer === "object" && answer !== null && "accounts" in answer ? answer.accounts : [];
  return (Array.isArray(listed) ? listed : []).flatMap((account: unknown) =>
    typeof account === "object" &&
    account !== null &&
    "id" in account &&
    typeof account.id === "string" &&
    "name" in account &&
    typeof account.name === "string" &&
    "signedIn" in account
      ? [{ id: account.id, name: account.name, signedIn: account.signedIn === true }]
      : [],
  );
}
