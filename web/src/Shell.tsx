import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import { Ctx } from "./ctx";
import { avClass, initial } from "./format";
import { Icon, Kbd, Mark } from "./ui";

const TITLES: Array<[RegExp, string]> = [
  [/^\/$/, "Now"],
  [/^\/asks/, "Asks"],
  [/^\/i\//, "Intent"],
  [/^\/people\//, "Person"],
  [/^\/repos\//, "Repo"],
  [/^\/unannounced/, "Unannounced"],
  [/^\/knowledge/, "Knowledge"],
  [/^\/text/, "As text"],
];

function isTyping(el: EventTarget | null) {
  const n = el as HTMLElement | null;
  return !!n && (n.tagName === "INPUT" || n.tagName === "TEXTAREA" || n.tagName === "SELECT" || n.isContentEditable);
}

export function Shell({
  session,
  org,
  viewer,
  onSignOut,
  children,
}: {
  session: string;
  org: string;
  viewer: string;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const shell = useQuery(api.web.shell, { session });
  const signOut = useMutation(api.sessions.signOut);
  const nav = useNavigate();
  const loc = useLocation();
  const [toastMsg, setToast] = useState<string | null>(null);
  const [post, setPost] = useState<{ repo?: string; what?: string; branch?: string } | null>(null);
  const [palette, setPalette] = useState(false);
  const toastTimer = useRef<number | undefined>(undefined);

  const toast = useCallback((m: string) => {
    setToast(m);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  }, []);
  const openPost = useCallback((d?: { repo?: string; what?: string; branch?: string }) => setPost(d ?? {}), []);

  // The server refused the session mid-use: go back to sign-in.
  useEffect(() => {
    if (shell && shell.ok === false) onSignOut();
  }, [shell, onSignOut]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === "p") { e.preventDefault(); setPost({}); }
      else if (e.key === "a") { e.preventDefault(); nav("/asks?new=1"); }
      else if (e.key === "/") { e.preventDefault(); nav("/knowledge?focus=1"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav]);

  const title = TITLES.find(([re]) => re.test(loc.pathname))?.[1] ?? "Lattice";
  const s = shell && shell.ok ? shell : null;

  const doSignOut = async () => {
    try { await signOut({ session }); } catch { /* already gone */ }
    onSignOut();
  };

  return (
    <Ctx.Provider value={{ session, org, viewer, toast, openPost }}>
      <div className="shell">
        <aside className="side" aria-label="Sidebar">
          <Link className="ws" to="/"><Mark />{org}</Link>
          <button className="search" onClick={() => setPalette(true)} aria-label="Search or jump to">
            <Icon name="magnifer" size="sm" />Search or jump to<kbd>⌘</kbd><kbd>K</kbd>
          </button>
          <NavLink className="it" to="/" end><Icon name="widget-4" />Now<span className="n">{s ? `${s.liveCount} live` : ""}</span></NavLink>
          <NavLink className="it" to="/asks"><Icon name="inbox" />Asks{s && s.asksForYou > 0 ? <span className="n hot">{s.asksForYou}</span> : null}</NavLink>
          <NavLink className="it" to="/unannounced"><Icon name="git-branch" />Unannounced{s ? <span className="n">{s.unannounced}</span> : null}</NavLink>
          <NavLink className="it" to="/knowledge"><Icon name="notebook" />Knowledge</NavLink>
          <div className="lbl">People</div>
          {s?.people.map((p) => (
            <NavLink key={p.login} className="it" to={`/people/${p.login}`}>
              <span className={`av ${avClass(p.login)}`}>{initial(p.name)}</span>{p.name}<span className="n">{p.live}</span>
            </NavLink>
          ))}
          <div className="lbl">Repos</div>
          {s?.repos.map((r) => (
            <NavLink key={r.name} className="it" to={`/repos/${r.name}`}><Icon name="folder-code" />{r.name}<span className="n">{r.live}</span></NavLink>
          ))}
          <div className="foot-s">
            <span className={`av ${avClass(viewer)}`}>{initial(viewer)}</span>
            <span className="who">{viewer}</span>
            <button onClick={doSignOut} aria-label="Sign out" title="Sign out"><Icon name="logout-2" size="sm" /></button>
          </div>
        </aside>
        <div className="mainwrap">
          <header className="bar">
            <span className="crumb"><span className="m-only"><Mark /></span><b>{title}</b></span>
            <span className="spacer" />
            <button className="btn ghost icon m-only" aria-label="Search or jump to" onClick={() => setPalette(true)}><Icon name="magnifer" /></button>
            <button className="btn barcta" aria-label="Post intent" onClick={() => setPost({})}>
              <Icon name="add-circle" size="sm" /><span className="d-only">Post intent</span><kbd>P</kbd>
            </button>
          </header>
          {children}
        </div>
      </div>
      <nav className="tabbar" aria-label="Main">
        <NavLink to="/" end><Icon name="widget-4" />Now</NavLink>
        <NavLink to="/asks"><Icon name="inbox" />Asks{s && s.asksForYou > 0 ? <span className="count ask">{s.asksForYou}</span> : null}</NavLink>
        <NavLink to="/knowledge"><Icon name="notebook" />Knowledge</NavLink>
        <NavLink to="/unannounced"><Icon name="git-branch" />Unannounced{s && s.unannounced > 0 ? <span className="count">{s.unannounced}</span> : null}</NavLink>
      </nav>
      {post ? <PostDialog defaults={post} onClose={() => setPost(null)} session={session} toast={toast} repos={s?.repos.map((r) => r.name) ?? []} /> : null}
      {palette ? <Palette onClose={() => setPalette(false)} shell={s} onPost={() => { setPalette(false); setPost({}); }} /> : null}
      {toastMsg ? <div className="toast" role="status">{toastMsg}</div> : null}
    </Ctx.Provider>
  );
}

function useDialog(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
}

function PostDialog({
  defaults, onClose, session, toast, repos,
}: {
  defaults: { repo?: string; what?: string; branch?: string };
  onClose: () => void;
  session: string;
  toast: (m: string) => void;
  repos: string[];
}) {
  useDialog(onClose);
  const post = useMutation(api.web.postIntent);
  const nav = useNavigate();
  const [repo, setRepo] = useState(defaults.repo ?? "");
  const [what, setWhat] = useState(defaults.what ?? "");
  const [size, setSize] = useState<"S" | "M" | "L">("M");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!repo.trim() || !what.trim()) { setErr("Add a repo and one line."); return; }
    setBusy(true);
    const r = await post({ session, repo: repo.trim(), what, size, branch: defaults.branch });
    setBusy(false);
    if (!r.ok) { setErr("Could not post that intent."); return; }
    toast(`Posted ${r.intentId ?? "intent"}`);
    onClose();
    if (r.intentId) nav(`/i/${r.intentId}`);
  };
  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="post-h">
        <h2 id="post-h">Post an intent</h2>
        <label className="label" htmlFor="p-repo">Repo</label>
        <input id="p-repo" className="field" list="p-repos" value={repo} onChange={(e) => setRepo(e.target.value)} autoFocus={!defaults.repo} />
        <datalist id="p-repos">{repos.map((r) => <option key={r} value={r} />)}</datalist>
        <label className="label" htmlFor="p-what" style={{ marginTop: 12 }}>One line: what you're doing</label>
        <input id="p-what" className="field" maxLength={120} value={what} onChange={(e) => setWhat(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit(); }} autoFocus={!!defaults.repo} />
        <div className="counter-n">{what.length} / 120</div>
        <span className="label" style={{ marginTop: 8 }}>Size: S hours · M a day or two · L longer</span>
        <div className="sizepick" role="group" aria-label="Size">
          {(["S", "M", "L"] as const).map((s) => (
            <button key={s} aria-pressed={size === s} onClick={() => setSize(s)}>{s}</button>
          ))}
        </div>
        {err ? <p className="errline" role="alert">{err}</p> : null}
        <div className="btnrow" style={{ marginTop: 18 }}>
          <button className="btn primary" disabled={busy} onClick={() => void submit()}>Post intent<Kbd k="⌘↵" /></button>
          <button className="btn ghost" onClick={onClose}>Cancel<kbd>Esc</kbd></button>
        </div>
      </div>
    </div>
  );
}

function Palette({
  onClose, shell, onPost,
}: {
  onClose: () => void;
  shell: ({ people: Array<{ login: string; name: string }>; repos: Array<{ name: string }> }) | null;
  onPost: () => void;
}) {
  useDialog(onClose);
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const items = useMemo(() => {
    const base: Array<{ label: string; icon: string; go: () => void }> = [
      { label: "Now", icon: "widget-4", go: () => nav("/") },
      { label: "Asks", icon: "inbox", go: () => nav("/asks") },
      { label: "New ask", icon: "chat-round-dots", go: () => nav("/asks?new=1") },
      { label: "Post an intent", icon: "add-circle", go: onPost },
      { label: "Unannounced work", icon: "git-branch", go: () => nav("/unannounced") },
      { label: "Knowledge", icon: "notebook", go: () => nav("/knowledge") },
      { label: "Now, as agent text", icon: "code-square", go: () => nav("/text") },
      ...(shell?.people.map((p) => ({ label: `Person: ${p.name}`, icon: "chat-round-line", go: () => nav(`/people/${p.login}`) })) ?? []),
      ...(shell?.repos.map((r) => ({ label: `Repo: ${r.name}`, icon: "folder-code", go: () => nav(`/repos/${r.name}`) })) ?? []),
    ];
    const t = q.trim().toLowerCase();
    const hits = t ? base.filter((b) => b.label.toLowerCase().includes(t)) : base;
    return hits.slice(0, 12);
  }, [q, shell, nav, onPost]);
  const run = (n: number) => { const it = items[n]; if (it) { onClose(); it.go(); } };
  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal palette" role="dialog" aria-modal="true" aria-label="Search or jump to">
        <input autoFocus placeholder="Search or jump to" value={q} aria-label="Search or jump to"
          onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
            else if (e.key === "Enter") run(sel);
          }} />
        <ul>
          {items.map((it, n) => (
            <li key={it.label}><button aria-selected={n === sel} onClick={() => run(n)}><Icon name={it.icon} size="sm" />{it.label}</button></li>
          ))}
          {items.length === 0 ? <li className="loading">Nothing matches.</li> : null}
        </ul>
      </div>
    </div>
  );
}
