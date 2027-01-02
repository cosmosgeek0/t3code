export function workFolders<
  T extends { environmentId: string; archivedAt?: unknown; isScratch?: boolean },
>(projects: readonly T[], machine: string) {
  return projects.filter(
    (p) => p.environmentId === machine && !p.isScratch && p.archivedAt == null,
  );
}

export function canPickNatively(
  machine: string,
  primary: string | null,
  backend: string | null,
  desktop: boolean,
) {
  return desktop && (machine === primary || backend !== null);
}

export function parentFolder(path: string) {
  return path.replace(/[^\\/]+[\\/]*$/, "") || null;
}
