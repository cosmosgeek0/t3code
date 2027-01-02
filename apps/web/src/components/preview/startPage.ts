import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const Machine = Schema.Struct({ name: Schema.String, address: Schema.String });
export type Machine = typeof Machine.Type;
const Group = Schema.Struct({ name: Schema.String, items: Schema.Array(Machine) });
type Group = typeof Group.Type;
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ groups: Schema.Array(Group) })),
);

export function machineAddress(input: string) {
  const text = input.trim();
  if (!text || /[\s\\]/.test(text) || text.startsWith("/")) return null;
  const url = URL.parse(text.includes("://") ? text : "https://" + text);
  if (
    !url ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password
  )
    return null;
  return url.href;
}

// null means the list could not be read. A missing file is an empty list.
export function startPageGroups(file: {
  readonly exists?: boolean | undefined;
  readonly truncated: boolean;
  readonly contents: string;
}): readonly Group[] | null {
  if (file.exists === false) return [];
  if (file.truncated) return null;
  const decoded = decode(file.contents);
  if (Option.isNone(decoded)) return null;
  const groups: Group[] = [];
  for (const group of decoded.value.groups) {
    if (!group.name.trim() || group.items.some((item) => !item.name.trim())) return null;
    const items = group.items.filter(
      ({ address }) => /^https?:\/\/[^/]/i.test(address) && machineAddress(address),
    );
    groups.push({ name: group.name, items });
  }
  return groups;
}

type Shortcut = Machine & { readonly editable: boolean };
export function withMachines(groups: readonly Group[], machines: readonly Machine[]) {
  const local = new Map<string, Machine>();
  for (const machine of machines) {
    const url = machineAddress(machine.address);
    if (url) local.set(url, machine);
  }
  const seen = new Set<string>();
  let included = false;
  const sections: { name: string; items: Shortcut[]; controls: boolean }[] = [];
  for (const group of groups) {
    const isMachines = group.name === "Machines";
    const controls = isMachines && !included;
    const items: Shortcut[] = [];
    for (const item of group.items) {
      const url = machineAddress(item.address);
      if (!url || (isMachines && seen.has(url))) continue;
      if (isMachines) seen.add(url);
      const saved = isMachines ? local.get(url) : undefined;
      items.push({ ...(saved ?? item), editable: saved !== undefined });
    }
    sections.push({ name: group.name, items, controls });
    if (isMachines) included = true;
  }
  const extra = Array.from(local, ([url, item]) => ({ url, item }))
    .filter(({ url }) => !seen.has(url))
    .map(({ item }) => ({ ...item, editable: true }));
  const section = sections.find((group) => group.controls);
  if (section) section.items.push(...extra);
  else sections.push({ name: "Machines", items: extra, controls: true });
  return sections;
}
