import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { ReadAloudSettingsSection } from "./ReadAloudSettingsSection";
import { SettingsScopeProvider } from "./SettingsScopeContext";

// T3's own settings page, with the lines that hook ChatGPT into it.
it("keeps a ChatGPT choice in this interface's own storage, on top of a system voice", async () => {
  const storageKey = "t3code:read-aloud-chatgpt:v1";
  const previous = getClientSettings().readAloud;
  await updateClientSettings({ readAloud: DEFAULT_READ_ALOUD_SETTINGS });
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <ReadAloudSettingsSection />
      </SettingsScopeProvider>,
      { router: false },
    );
    const provider = screen.getByRole("combobox", { name: "Read-aloud provider" });
    await provider.click();
    await page.getByRole("option", { name: "System voices" }).click();
    await expect.element(screen.getByLabelText("Read-aloud voice")).toBeVisible();
    await provider.click();
    await page.getByRole("option", { name: "ChatGPT", exact: true }).click();
    // The closed picker shows ChatGPT alone, and the list marks it as the chosen entry.
    await expect.element(provider.getByText("ChatGPT")).toBeVisible();
    await expect.element(provider.getByText("System voices")).not.toBeVisible();
    await provider.click();
    await expect
      .element(page.getByRole("option", { name: "ChatGPT", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(page.getByRole("option", { name: "System voices" }))
      .toHaveAttribute("aria-selected", "false");
    await page.getByRole("option", { name: "ChatGPT", exact: true }).click();
    // T3's own settings get a provider the desktop app saves as it is; it would reset another.
    expect(getClientSettings().readAloud.provider).toBe("system");
    expect(window.localStorage.getItem(storageKey)).toBe("true");
    // ChatGPT speaks in its account's voice, so no system voice is offered; its account is.
    await expect.element(screen.getByLabelText("Read-aloud voice")).not.toBeVisible();
    await expect.element(screen.getByRole("combobox", { name: "Codex account" })).toBeVisible();
    await expect.element(screen.getByRole("combobox", { name: "Read-aloud speed" })).toBeVisible();
    // Its helper is started through T3 on this Mac; with no T3 to start it, a reading ends
    // at once with a plain message.
    await screen.getByRole("button", { name: "Play preview" }).click();
    // Said under Preview, and by the account row when it cannot list the accounts either.
    await expect
      .element(screen.getByText("ChatGPT read aloud needs T3 Code running on this Mac.").first())
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Play preview" })).toBeVisible();
    // Any other provider replaces it.
    await provider.click();
    await page.getByRole("option", { name: "System voices" }).click();
    await expect.element(provider.getByText("System voices")).toBeVisible();
    await expect.element(provider.getByText("ChatGPT")).not.toBeInTheDocument();
    expect(window.localStorage.getItem(storageKey)).toBe("false");
    await expect.element(screen.getByLabelText("Read-aloud voice")).toBeVisible();
    await expect
      .element(screen.getByRole("combobox", { name: "Codex account" }))
      .not.toBeInTheDocument();
  } finally {
    window.localStorage.removeItem(storageKey);
    await updateClientSettings({ readAloud: previous });
  }
});
