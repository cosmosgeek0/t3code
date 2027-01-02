// T3's address bar opens a bare host over https, loopback aside. The home network's own
// sites (bug bounty, cloud) are served over plain http, and https on that machine reaches
// another service.
const HOME_NAMES = new Set([
  "bounty.local",
  "bug.local",
  "bugbounty.local",
  "bug.bounty.local",
  "cloud.local",
]);

/** The text to resolve for what was typed into the address bar. */
export function typedAddress(text: string): string {
  const typed = text.trim();
  const host = /^([a-z\d.-]+)(?::\d+)?(?:[/?#].*)?$/i.exec(typed)?.[1]?.toLowerCase();
  if (!host) return text;
  return HOME_NAMES.has(host) || /^(?:[a-z\d-]+\.)+bounty$/.test(host) ? `http://${typed}` : text;
}
