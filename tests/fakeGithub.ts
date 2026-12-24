// A tiny GitHub: repositories with commits, files, and who may open them.
import { generateKeyPairSync } from "node:crypto";
import { vi } from "vitest";

const hex = (n: number, c = "0") => n.toString(16).padStart(40, c);
interface Commit { sha: string; files: Record<string, string>; at: string }
interface Repo { commits: Commit[]; can: Record<string, string>; required?: boolean; /** Rules of the repository for its main branch. Left out, GitHub does not say. */ rules?: unknown[] }

export function fakeGithub(repos: Record<string, Repo>) {
  const blobs = new Map<string, string>(), ids = new Map<string, string>();
  const blob = (text: string) => { if (!ids.has(text)) { const id = hex(ids.size + 1, "b"); ids.set(text, id); blobs.set(id, text); } return ids.get(text)!; };
  const calls: string[] = [];
  let down = false;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const stub = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input)), path = decodeURIComponent(url.pathname);
    calls.push(path);
    if (down) return json({}, 500);
    if (path.endsWith("/access_tokens")) return json({ token: "installation-token" });
    if (path === "/orgs/acme/installation") return json({ id: 1 });
    if (path === "/installation/repositories") return json({ repositories: Object.keys(repos).map((name) => ({ name, owner: { login: "acme" } })) });
    const m = /^\/repos\/acme\/([^/]+)(.*)$/.exec(path), r = m && repos[m[1]!], rest = m?.[2] ?? "";
    if (!r) return json({}, 404);
    const head = r.commits.at(-1)!;
    if (rest === "/installation") return json({ id: 1 });
    if (rest === "") return json({ default_branch: "main" });
    if (rest === "/branches/main") return json({ commit: { sha: head.sha }, protected: r.required !== undefined, protection: { required_status_checks: { contexts: r.required ? ["lattice-safeguards"] : [] } } });
    if (rest === "/rules/branches/main" && r.rules) return json(r.rules);
    const who = /^\/collaborators\/([^/]+)\/permission$/.exec(rest);
    if (who) return r.can[who[1]!] ? json({ permission: r.can[who[1]!] === "maintain" ? "write" : r.can[who[1]!], role_name: r.can[who[1]!] }) : json({}, 404);
    const tree = /^\/git\/trees\/(\w+)$/.exec(rest);
    if (tree) {
      const c = r.commits.find((x) => x.sha === tree[1])!;
      return json({ tree: Object.entries(c.files).map(([p, text]) => ({ path: p, type: "blob", sha: blob(text), size: text.length })) });
    }
    const b = /^\/git\/blobs\/(\w+)$/.exec(rest);
    if (b) return json({ content: Buffer.from(blobs.get(b[1]!)!).toString("base64") });
    if (rest === "/commits") {
      const p = url.searchParams.get("path")!;
      const at = [...r.commits].reverse().find((c, n, l) => c.files[p] !== l[n + 1]?.files[p])!;
      return json([{ sha: at.sha, commit: { committer: { date: at.at } } }]);
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", stub);
  return { calls, repos, fail: (on: boolean) => { down = on; }, commit: (repo: string, files: Record<string, string | null>, at = "2026-01-10T00:00:00Z") => {
    const r = repos[repo]!, next = { ...r.commits.at(-1)?.files };
    for (const [p, t] of Object.entries(files)) { if (t === null) delete next[p]; else next[p] = t; }
    r.commits.push({ sha: hex(r.commits.length + 1, "c"), files: next, at });
  } };
}

export function withApp() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  process.env.LATTICE_GITHUB_APP_ID = "1";
  process.env.LATTICE_GITHUB_APP_PRIVATE_KEY = privateKey;
}
export function withoutApp() { delete process.env.LATTICE_GITHUB_APP_ID; delete process.env.LATTICE_GITHUB_APP_PRIVATE_KEY; vi.unstubAllGlobals(); }
