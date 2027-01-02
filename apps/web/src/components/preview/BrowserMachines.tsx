import * as Schema from "effect/Schema";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Pencil, Plus } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useFaviconForThreadUrl } from "~/browserFaviconStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentScope } from "~/state/session";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { FaviconImage } from "./PreviewFaviconIcon";
import { Machine, machineAddress, startPageGroups, withMachines } from "./startPage";

const Machines = Schema.Array(Machine);
const labels = {
  unreadable: "The start page list could not be read.",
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

type Groups = ReturnType<typeof startPageGroups>;

function useStartPageGroups() {
  const local = usePrimaryEnvironmentId();
  const home = useEnvironment(local)?.serverConfig?.homeDirectory;
  const allowed = useEnvironmentScope(local, AuthFilesystemReadScope);
  const [groups, setGroups] = useState<Groups>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read a fresh local list whenever a desktop start tab is shown.
  useEffect(() => {
    if (!local || !home || !allowed) return;
    const abort = new AbortController();
    const load = async () => {
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({
          environmentId: local,
          input: { cwd: home, relativePath: ".agents/start-page.json", allowMissing: true },
        }),
        { refresh: true, signal: abort.signal, reportFailure: false },
      );
      if (!abort.signal.aborted) {
        setGroups(result._tag === "Failure" ? null : startPageGroups(result.value));
      }
    };
    void load().catch(() => {
      if (!abort.signal.aborted) setGroups(null);
    });
    return () => abort.abort();
  }, [local, home, allowed]);
  return local && home && allowed ? groups : null;
}

function SiteIcon({ thread, item }: { thread: ScopedThreadRef; item: Machine }) {
  const icon = useFaviconForThreadUrl(thread, item.address);
  return (
    <FaviconImage
      className="size-4"
      sources={[icon]}
      fallback={item.name.slice(0, 1).toUpperCase()}
    />
  );
}

interface Props {
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onOpen: (url: string) => void;
  readonly disabled: boolean;
}

export function BrowserMachines(props: Props) {
  const groups = useStartPageGroups();
  return <StartPage {...props} groups={groups} />;
}

export function StartPage({ onOpen, disabled, threadRef, groups }: Props & { groups: Groups }) {
  const heading = useId();
  const [machines, save] = useLocalStorage("t3code:browser-machines:v1", [], Machines);
  const [editing, setEditing] = useState<Machine | null>(null);
  const [error, setError] = useState("");
  const edit = (machine: Machine | null) => {
    setError("");
    setEditing(machine);
  };
  const sections = withMachines(groups ?? [], machines);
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
      <div className="mx-auto my-auto flex w-full max-w-3xl flex-col gap-6">
        {groups === null && (
          <p role="status" className="text-sm text-muted-foreground">
            {labels.unreadable}
          </p>
        )}
        {sections.map((section, index) => (
          <section key={section.name} aria-labelledby={heading + index}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 id={heading + index} className="truncate text-sm font-semibold">
                {section.name}
              </h2>
              {section.controls && !editing && (
                <Button size="sm" variant="ghost" onClick={() => edit({ name: "", address: "" })}>
                  <Plus />
                  {labels.add}
                </Button>
              )}
            </div>
            {section.controls && editing ? (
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
                  <span className="ms-auto" />
                  <Button type="button" size="sm" variant="ghost-muted" onClick={() => edit(null)}>
                    {labels.cancel}
                  </Button>
                  <Button type="submit" size="sm">
                    {labels.save}
                  </Button>
                </div>
              </form>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,12rem),1fr))] gap-2">
                {section.items.map((item) => (
                  <li
                    key={item.address}
                    className="flex min-w-0 items-center rounded-lg border border-border bg-card pe-1 hover:bg-accent/40"
                  >
                    <SharedTooltipTrigger
                      label={item.name + " · " + item.address}
                      render={
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label={item.name}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 p-2 text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
                          onClick={() => onOpen(item.address)}
                        />
                      }
                    >
                      <span
                        aria-hidden
                        className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-xs font-semibold"
                      >
                        {threadRef ? (
                          <SiteIcon thread={threadRef} item={item} />
                        ) : (
                          item.name.slice(0, 1).toUpperCase()
                        )}
                      </span>
                      <span dir="auto" className="truncate text-sm font-medium">
                        {item.name}
                      </span>
                    </SharedTooltipTrigger>
                    {item.editable && (
                      <SharedTooltipTrigger
                        label={labels.edit + " " + item.name}
                        render={
                          <Button
                            type="button"
                            variant="ghost-muted"
                            size="icon-sm"
                            aria-label={labels.edit + " " + item.name}
                            onClick={() => edit(item)}
                          />
                        }
                      >
                        <Pencil />
                      </SharedTooltipTrigger>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
