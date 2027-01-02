export function workFolders<
  T extends { environmentId: string; archivedAt?: unknown; isScratch?: boolean },
>(projects: readonly T[], machine: string) {
  return projects.filter(
    (p) => p.environmentId === machine && !p.isScratch && p.archivedAt == null,
  );
}

export function defaultFolder(os: string, home: string | undefined, name: string) {
  if (!home) return "";
  const root = home.replace(/[\\/]+$/, "");
  if (os === "windows") return root + "\\Desktop\\" + name.trim();
  return root + (os === "darwin" ? "/Work/" : "/work/") + name.trim();
}

export function validFolder(os: string, name: string, path: string) {
  const title = name.trim();
  if (!title || title === "." || title === ".." || /[\\/]/.test(title)) return false;
  if (os === "windows" && /[<>:"|?*]|[.]$/.test(title)) return false;
  return os === "windows" ? /^[a-z]:[\\/].+/i.test(path.trim()) : /^\/.+/.test(path.trim());
}
