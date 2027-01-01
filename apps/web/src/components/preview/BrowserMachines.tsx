import * as Schema from "effect/Schema";
import { T } from "gt-react";
import { Monitor, Pencil, Plus } from "lucide-react";
import { useId, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const Machine = Schema.Struct({ name: Schema.String, address: Schema.String });
type Machine = typeof Machine.Type;
const Machines = Schema.Array(Machine);
const labels = {
  add: "Add machine",
  edit: "Edit",
  name: "Name",
  address: "Address",
  save: "Save",
  remove: "Remove",
  cancel: "Cancel",
  invalid: "Enter a name and an HTTP or HTTPS address without login details.",
  duplicate: "That address is already in Machines.",
};

function machineAddress(input: string) {
  const text = input.trim();
  if (!text || /[\s\\]/.test(text) || text.startsWith("/")) return null;
  const url = URL.parse(text.includes("://") ? text : `https://${text}`);
  if (
    !url ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password
  )
    return null;
  return url.href;
}

interface Props {
  readonly onOpen: (url: string) => void;
  readonly disabled: boolean;
}

export function BrowserMachines({ onOpen, disabled }: Props) {
  const heading = useId();
  const [machines, save] = useLocalStorage("t3code:browser-machines:v1", [], Machines);
  const [editing, setEditing] = useState<Machine | null>(null);
  const [error, setError] = useState("");
  const edit = (machine: Machine | null) => {
    setError("");
    setEditing(machine);
  };
  const previous = editing?.address;
  const remove = () => {
    save((items) => items.filter((item) => item.address !== previous));
    edit(null);
  };
  const submit = (data: FormData) => {
    const name = String(data.get("name") ?? "").trim();
    const address = machineAddress(String(data.get("address") ?? ""));
    if (!address || !name) {
      setError(labels.invalid);
      return;
    }
    if (machines.some((machine) => machine.address === address && machine.address !== previous)) {
      setError(labels.duplicate);
      return;
    }
    const next = { name, address };
    save((items) =>
      previous ? items.map((item) => (item.address === previous ? next : item)) : [...items, next],
    );
    edit(null);
  };
  return (
    <div
      data-browser-machines
      className="scrollbar-gutter-both flex h-full min-h-0 flex-col overflow-auto px-5 py-8"
    >
      <section aria-labelledby={heading} className="mx-auto my-auto w-full max-w-sm">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id={heading} className="text-base font-semibold tracking-tight">
            <T>Machines</T>
          </h2>
          {!editing && (
            <Button size="sm" variant="ghost" onClick={() => edit({ name: "", address: "" })}>
              <Plus />
              {labels.add}
            </Button>
          )}
        </div>
        {editing ? (
          <form
            className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit(new FormData(event.currentTarget));
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                edit(null);
              }
            }}
          >
            <label className="flex flex-col gap-1.5 text-xs font-medium">
              {labels.name}
              <Input
                name="name"
                aria-label={labels.name}
                defaultValue={editing.name}
                autoComplete="off"
                required
              />
            </label>
            <label className="flex flex-col gap-1.5 text-xs font-medium">
              {labels.address}
              <Input
                name="address"
                aria-label={labels.address}
                defaultValue={editing.address}
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
              />
            </label>
            {error && (
              <p role="alert" className="text-xs text-destructive-foreground">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-1 pt-1">
              {previous && (
                <Button type="button" size="sm" variant="ghost-destructive" onClick={remove}>
                  {labels.remove}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                className="ms-auto"
                variant="ghost-muted"
                onClick={() => edit(null)}
              >
                {labels.cancel}
              </Button>
              <Button type="submit" size="sm">
                {labels.save}
              </Button>
            </div>
          </form>
        ) : (
          machines.length > 0 && (
            <ul className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/80 bg-card">
              {machines.map((machine) => {
                const url = machineAddress(machine.address);
                const label = `${labels.edit} ${machine.name}`;
                return (
                  <li
                    key={machine.address}
                    className="flex items-center gap-2 pe-3 transition-colors hover:bg-accent/40"
                  >
                    <button
                      type="button"
                      disabled={!url || disabled}
                      aria-label={machine.name}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-3.5 text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
                      onClick={() => {
                        if (url) onOpen(url);
                      }}
                    >
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-info/10 text-info-foreground">
                        <Monitor aria-hidden className="size-4.5" />
                      </span>
                      <span className="min-w-0">
                        <span dir="auto" className="block truncate text-sm font-medium">
                          {machine.name}
                        </span>
                        <span dir="ltr" className="block truncate text-xs text-muted-foreground">
                          {machine.address.replace(/^https:\/\//, "").replace(/\/$/, "")}
                        </span>
                      </span>
                    </button>
                    <SharedTooltipTrigger
                      label={label}
                      render={
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="icon-sm"
                          aria-label={label}
                          onClick={() => edit(machine)}
                        />
                      }
                    >
                      <Pencil />
                    </SharedTooltipTrigger>
                  </li>
                );
              })}
            </ul>
          )
        )}
      </section>
    </div>
  );
}
