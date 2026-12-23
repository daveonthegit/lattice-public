// Which project this person had open last, on this device. It only decides
// where the first page leads; it is never sent anywhere.
const key = (org: string, viewer: string) => `lattice.project.${org}.${viewer}`;
export function lastProject(org: string, viewer: string): string | null {
  try { return localStorage.getItem(key(org, viewer)); } catch { return null; }
}
export function keepLast(org: string, viewer: string, id: string | null) {
  try { if (id) localStorage.setItem(key(org, viewer), id); else localStorage.removeItem(key(org, viewer)); } catch { /* the choice is asked again */ }
}
/** The list of the whole team. The first page shows it until a project was opened. */
export const teamList = (org: string, viewer: string) => (lastProject(org, viewer) ? "/work" : "/");
