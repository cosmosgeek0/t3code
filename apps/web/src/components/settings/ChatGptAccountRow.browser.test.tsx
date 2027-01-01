import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";
import { chatGptSpokeWith } from "../../speech/chatGptVoice";
import type { EmberAccount } from "../../speech/emberHelper";
import { ChatGptAccountRow } from "./ChatGptAccountRow";
import { SettingsScopeProvider } from "./SettingsScopeContext";

const CHOICE_KEY = "t3code:read-aloud-chatgpt-account:v1";
const ACCOUNTS: ReadonlyArray<EmberAccount> = [
  { id: "work", name: "Work", signedIn: false },
  { id: "personal", name: "Personal", signedIn: true },
  { id: "codex", name: "Codex", signedIn: true },
];

it("offers Auto and each Codex account with its sign-in, keeps the choice, and says which account reads", async () => {
  window.localStorage.removeItem(CHOICE_KEY);
  const load = vi.fn(async () => ACCOUNTS);
  try {
    // Settings rows render without a router.
    await using screen = await render(
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <ChatGptAccountRow load={load} />
      </SettingsScopeProvider>,
      { router: false },
    );
    const account = screen.getByRole("combobox", { name: "Codex account" });
    await expect.element(account).toHaveTextContent("Auto");
    // Auto takes the first account that is signed in.
    await expect.element(screen.getByText("Reads with Personal.")).toBeVisible();
    await account.click();
    for (const option of ["Auto", "Work · signed out", "Personal · signed in", "Codex · signed in"])
      await expect.element(page.getByRole("option", { name: option, exact: true })).toBeVisible();
    await page.getByRole("option", { name: "Codex · signed in" }).click();
    await expect.element(account).toHaveTextContent("Codex");
    expect(JSON.parse(window.localStorage.getItem(CHOICE_KEY) ?? "null")).toBe("codex");
    await expect.element(screen.getByText("Reads with Codex.")).toBeVisible();

    // An account that is signed out can be chosen; the row says which one reads in its place.
    await account.click();
    await page.getByRole("option", { name: "Work · signed out" }).click();
    await expect
      .element(screen.getByText("Work is not signed in, so readings use Personal."))
      .toBeVisible();

    // A reading spoke, with another account than the chosen one: the row names it, and looks
    // again at who is signed in.
    chatGptSpokeWith.set({ id: "personal", name: "Personal" });
    await expect
      .element(
        screen.getByText(
          "The last reading used Personal: Work was signed out or refused by ChatGPT.",
        ),
      )
      .toBeVisible();
    expect(load).toHaveBeenCalledTimes(2);
    await account.click();
    await page.getByRole("option", { name: "Auto", exact: true }).click();
    expect(JSON.parse(window.localStorage.getItem(CHOICE_KEY) ?? "null")).toBe("");
    await expect.element(screen.getByText("The last reading used Personal.")).toBeVisible();
  } finally {
    window.localStorage.removeItem(CHOICE_KEY);
    chatGptSpokeWith.set(null);
  }
});

it("asks for a sign-in when no account has one, and shows why accounts could not be listed", async () => {
  window.localStorage.removeItem(CHOICE_KEY);
  // Settings rows render without a router.
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <ChatGptAccountRow load={async () => [{ id: "codex", name: "Codex", signedIn: false }]} />
    </SettingsScopeProvider>,
    { router: false },
  );
  await expect
    .element(
      screen.getByText(
        "No Codex account is signed in with ChatGPT. Sign in to Codex to use this voice.",
      ),
    )
    .toBeVisible();
  await screen.rerender(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <ChatGptAccountRow
        load={() =>
          Promise.reject(new Error("ChatGPT read aloud needs T3 Code running on this Mac."))
        }
      />
    </SettingsScopeProvider>,
  );
  await expect
    .element(screen.getByText("ChatGPT read aloud needs T3 Code running on this Mac."))
    .toBeVisible();
});
