import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import { BY_NAME } from "./lists";
import { teamList } from "./lastProject";
import { Tile } from "./pages/Project";
import { AllResults, Guard, type Place } from "./Search";
import { Ctx, useWho } from "./ctx";
import { NewAssignment, type NewDefaults } from "./NewAssignment";
import { avClass, initial } from "./format";
import { GoalNews, type GoalsNews } from "./GoalNews";
import { ignoreShortcut } from "./keyboard";
import { Icon, Kbd, Mark } from "./ui";

const TITLES: Array<[RegExp, string]> = [
  [/^\/(a\/.+|work)?$/, "Now"],
  [/^\/p\//, "Projects"],
  [/^\/activity/, "Activity"],
  [/^\/backlogs/, "Projects"],
    [/^\/projects/, "Projects"],
  [/^\/asks/, "Questions"],
  [/^\/i\//, "Reported work"],
  [/^\/done/, "Finished work"],
  [/^\/people(\/|$)/, "People"],
  [/^\/repos(\/|$)/, "Repositories"],
  [/^\/unannounced/, "Unlinked branches"],
  [/^\/knowledge/, "Knowledge"],
  [/^\/(safeguards|changes)/, "Safeguards"],
  [/^\/automations/, "Automatic"],
  [/^\/approvals/, "Decisions"],
  [/^\/start/, "First steps"],
  [/^\/text/, "As text"],
  [/^\/signins/, "Your sign-ins"],
];
const ROOTS: Record<string, string> = { Projects: "/projects", Knowledge: "/knowledge", Safeguards: "/safeguards", People: "/people", Repositories: "/repos" };
/** A short group is listed in the sidebar. A longer one is a page with a search, and only what is open stands here. */
const few = <T,>(all: T[] | undefined, open: (x: T) => boolean) => { const rows = all ?? []; return { all: rows.length, long: rows.length > BY_NAME, rows: rows.length > BY_NAME ? rows.filter(open) : rows }; };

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
  const inbox = useQuery(api.ops.read, { session, op: "inbox.list", args: {} }) as { ok: boolean; count?: number; approvals?: Array<{ op: string; mine: boolean }>; exceptions?: unknown[]; goals?: GoalsNews } | undefined;
  const [toastMsg, setToast] = useState<{ text: string; at: number; act?: { label: string; run: () => void } } | null>(null);
  const [fresh, setFresh] = useState<NewDefaults | null>(null);
  const [more, setMore] = useState(false);
  const [palette, setPalette] = useState(false);
  const toastTimer = useRef<number | undefined>(undefined);

  const hideToast = useCallback((after: number) => {
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), after);
  }, []);
  // Long enough to read, and longer when there is something to press.
  const toast = useCallback((text: string, act?: { label: string; run: () => void }) => {
    setToast({ text, at: Date.now(), act });
    hideToast(act ? 20_000 : Math.max(5000, text.length * 70));
  }, [hideToast]);
  // On a phone the message lies over the page; writing needs that room.
  useEffect(() => {
    const on = (e: FocusEvent) => { if (matchMedia("(max-width: 760px)").matches && (e.target as Element).matches?.("textarea, input")) setToast(null); };
    document.addEventListener("focusin", on);
    return () => document.removeEventListener("focusin", on);
  }, []);
  const openNew = useCallback((d?: NewDefaults) => setFresh(d ?? {}), []);

  // The server refused the session mid-use: go back to sign-in.
  useEffect(() => {
    if (shell && shell.ok === false) onSignOut();
  }, [shell, onSignOut]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ignoreShortcut(e, { allowTyping: e.metaKey || e.ctrlKey })) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      if (e.key === "p") { e.preventDefault(); const at = /^\/p\/([^/]+)/.exec(window.location.pathname)?.[1]; setFresh(at ? { project: decodeURIComponent(at) } : {}); }
      else if (e.key === "a") { e.preventDefault(); nav("/asks?new=1"); }
      else if (e.key === "/") { e.preventDefault(); setPalette(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav]);

  // The page says its own name; the bar shows it as the end of the path.
  const [named, setNamed] = useState<{ at: string; title: string }>();
  const titled = useCallback((title: string) => setNamed({ at: window.location.pathname, title }), []);
  const own = named?.at === loc.pathname ? named.title : undefined;
  // An assignment closes to where it was opened.
  const last = useRef({ path: loc.pathname, to: "", name: "" }), from = useRef<{ to: string; name: string }>();
  const work = loc.pathname.startsWith("/a/"), inProject = /^\/p\/([^/]+)/.exec(loc.pathname)?.[1], list = teamList(org, viewer);
  if (!work) from.current = undefined;
  else if (last.current.path !== "/" && last.current.path !== "/work" && !last.current.path.startsWith("/a/")) from.current = { to: last.current.to, name: last.current.name };
  const title = TITLES.find(([re]) => re.test(loc.pathname))?.[1] ?? "Lattice";
  last.current = { path: loc.pathname, to: loc.pathname + loc.search, name: own ?? title };

  const cameFrom = useRef(loc.pathname);
  useLayoutEffect(() => {
    // On a wide screen an assignment opens beside the list, and the list stays where it is.
    const list = (p: string) => (p === "/" || p === "/work" || p.startsWith("/a/") ? "team" : /^\/p\/[^/]+(?=\/a\/|$)/.exec(p)?.[0]), beside = !!list(loc.pathname) && list(cameFrom.current) === list(loc.pathname) && matchMedia("(min-width: 1241px)").matches;
    cameFrom.current = loc.pathname;
    if (!beside) window.scrollTo(0, 0);
    // A message belongs to the page it was about, unless the action itself led here.
    setToast((t) => (t && Date.now() - t.at > 300 ? null : t));
  }, [loc.pathname]);

  const [sight, setSight] = useState<{ project: string; on: boolean } | null>(null);
  const goalInSight = useCallback((project: string, on: boolean | null) => setSight((was) => (on === null ? (was?.project === project ? null : was) : { project, on })), []);

  const s = shell && shell.ok ? shell : null;

  const names = useMemo(() => Object.fromEntries((s?.people ?? []).map((p) => [p.login, p.name])), [s?.people]);
  const [, area = "", opened = ""] = loc.pathname.split("/").map(decodeURIComponent);
  const people = few(s?.people, (p) => area === "people" && p.login === opened), projects = few(s?.projects, (p) => area === "projects" && p.projectId === opened), repos = few(s?.repos, (x) => area === "repos" && x.name === opened);
  // Where projects are many, only the nearest stand here: what needs this person first, then their own. The rest is one press away.
  const mine = useQuery(api.ops.read, { session, op: "project.mine", args: { limit: projects.long ? 4 : BY_NAME } }) as { ok: boolean; projects?: Array<{ id: string; name: string; needs: number }> } | undefined;
  // By name: a list to press on must not change its order while someone reaches for it.
  const listed = [...(mine?.ok ? mine.projects ?? [] : [])].sort((a, b) => a.name.localeCompare(b.name)), here = inProject && !listed.some((p) => p.id === inProject) ? s?.projects?.find((p) => p.projectId === inProject) : undefined, near = here ? [...listed, { id: here.projectId, name: here.name, needs: 0 }] : listed;
  const waiting = inbox?.ok ? inbox.count ?? 0 : 0;
  const rules = inbox?.ok ? (inbox.approvals ?? []).filter((a) => a.mine && a.op.startsWith("guard.")).length + (inbox.exceptions?.length ?? 0) : 0;

  const who = (l: string, you = true) => { const n = names[l] ?? l; return `${n.slice(0, 1).toUpperCase()}${n.slice(1)}${you && l === viewer ? " (you)" : ""}`; };

  const doSignOut = async () => {
    try { await signOut({ session }); } catch { /* already gone */ }
    onSignOut();
  };

  return (
    <Ctx.Provider value={{ session, org, viewer, toast, openNew, names, titled, goalInSight, from: from.current, ...(inProject ? { workAt: `/p/${inProject}/a/` } : {}) }}>
      <a className="skip" href="#content" onClick={(e) => { e.preventDefault(); const m = document.querySelector<HTMLElement>("main"); m?.setAttribute("tabindex", "-1"); m?.focus(); }}>Skip to the page</a>
      <div className="shell">
        <aside className="side" aria-label="Sidebar">
          <Link className="ws" to="/"><Mark />{org}</Link>
          <button className="search" onClick={() => setPalette(true)} aria-label="Search or jump to">
            <Icon name="magnifer" size="sm" />Search or jump to<kbd>⌘</kbd><kbd>K</kbd>
          </button>
          <Link className="it" to={list} aria-current={loc.pathname === "/" || loc.pathname === "/work" || loc.pathname.startsWith("/a/") ? "page" : undefined}><Icon name="widget-4" />Now{waiting ? <span className="n hot" aria-label={`${waiting} for you`}>{waiting}</span> : null}</Link>
          <NavLink className="it" to="/projects"><Icon name="checklist-minimalistic" />Projects{s && s.projectCount > 0 ? <span className="n">{s.projectCount}</span> : null}</NavLink>
          <NavLink className="it" to="/knowledge"><Icon name="notebook" />Knowledge</NavLink>
          <NavLink className="it" to="/safeguards"><Icon name="shield-check" />Safeguards{rules ? <span className="n hot" aria-label={`${rules} to decide`}>{rules}</span> : null}</NavLink>
          <div className="lbl">Team</div>
          <NavLink className="it" to="/asks"><Icon name="chat-round-line" />Questions{s && s.asksForYou > 0 ? <span className="n hot" aria-label={`${s.asksForYou} for you`}>{s.asksForYou}</span> : null}</NavLink>
          <NavLink className="it" to="/activity"><Icon name="history" />Activity</NavLink>
          {s && s.unannounced ? <NavLink className="it" to="/unannounced"><Icon name="git-branch" />Unlinked branches<span className="n">{s.unannounced}</span></NavLink> : null}
          {/* Everything above stays in reach. Only the lists of the team scroll, and they are short. */}
          <div className="sidescroll" role="group" aria-label="Projects, people and repositories">
            {near.length ? <div className="lbl">{projects.long ? "Your projects" : "Projects"}</div> : null}
            {near.map((p) => (
              <Link key={p.id} className="it" to={`/p/${p.id}`} title={p.name} aria-current={inProject === p.id ? "page" : undefined}>
                <Tile id={p.id} name={p.name} /><span className="cut">{p.name}</span>{p.needs ? <span className="n hot" aria-label={`${p.needs} for you`}>{p.needs}</span> : null}
              </Link>
            ))}
            {near.length ? <div className="lbl">People and repositories</div> : null}
            {people.long ? <NavLink className="it" to="/people" end><Icon name="users-group-rounded" />People<span className="n">{people.all}</span></NavLink> : null}
            {people.rows.map((p) => (
              <NavLink key={p.login} className={`it${people.long ? " sub" : ""}`} to={`/people/${p.login}`}>
                <span className={`av ${avClass(p.login)}`}>{initial(p.name)}</span><span className="cut">{who(p.login)}</span>
              </NavLink>
            ))}
            {repos.long ? <NavLink className="it" to="/repos" end><Icon name="folder-code" />Repositories<span className="n">{repos.all}</span></NavLink> : repos.rows.length ? <div className="lbl">Repositories</div> : null}
            {repos.rows.map((x) => (
              <NavLink key={x.name} className={`it${repos.long ? " sub" : ""}`} to={`/repos/${x.name}`} title={x.name}><Icon name="folder-code" /><span className="cut">{x.name}</span></NavLink>
            ))}
          </div>
          <Account viewer={viewer} name={who(viewer, false)} onSignOut={doSignOut} />
        </aside>
        <div className="mainwrap">
          <header className="bar">
            <span className="crumb"><span className="m-only"><Mark /></span>{own && own !== title && loc.pathname !== "/" && !work ? <><span className="up">{ROOTS[title] ? <Link to={ROOTS[title]!}>{title}</Link> : title}</span><span className="sep" aria-hidden="true">/</span><b>{own}</b></> : <b>{title}</b>}</span>
            <span className="spacer" />
            <button className="btn ghost icon m-only" aria-label="Search or jump to" onClick={() => setPalette(true)}><Icon name="magnifer" /></button>
            <button className={`btn barcta${inProject ? " inproj" : ""}`} onClick={() => setFresh(inProject ? { project: inProject } : {})}>
              <Icon name="plus" size="sm" /><span>New<span className="d-only"> assignment</span></span><kbd>P</kbd>
            </button>
          </header>
          <div className="toasts" role="status">{toastMsg ? <div className="toast" key={toastMsg.text} onPointerEnter={() => window.clearTimeout(toastTimer.current)} onPointerLeave={() => hideToast(8000)} onFocus={() => window.clearTimeout(toastTimer.current)} onBlur={() => hideToast(8000)}><span>{toastMsg.text}</span>{toastMsg.act ? <button onClick={() => { toastMsg.act!.run(); setToast(null); }}>{toastMsg.act.label}</button> : null}<button className="tx" aria-label="Hide this message" onClick={() => setToast(null)}><Icon name="close" size="sm" /></button></div> : null}</div>
          <GoalNews goals={inbox?.ok ? inbox.goals ?? [] : []} sight={sight} />
          {children}
        </div>
      </div>
      <nav className="tabbar" aria-label="Main">
        <NavLink to={list} end className={({ isActive }) => (isActive || loc.pathname === "/work" || loc.pathname.startsWith("/a/") ? "active" : "")}><Icon name="widget-4" />Now{waiting ? <span className="count ask" aria-label={`${waiting} for you`}>{waiting}</span> : null}</NavLink>
        <NavLink to="/projects" className={({ isActive }) => (isActive || inProject ? "active" : "")}><Icon name="checklist-minimalistic" />Projects</NavLink>
        <NavLink to="/knowledge"><Icon name="notebook" />Knowledge</NavLink>
        <NavLink to="/safeguards"><Icon name="shield-check" />Safeguards{rules ? <span className="count ask" aria-label={`${rules} to decide`}>{rules}</span> : null}</NavLink>
        <button aria-haspopup="dialog" onClick={() => setMore(true)}><Icon name="hamburger-menu" />More</button>
      </nav>
      {more ? (
        <Dialog label="More" onClose={() => setMore(false)}>
          <div className="modal sheet" onClick={(e) => { if ((e.target as Element).closest("a")) setMore(false); }}>
            <h2>{who(viewer, false)}, {org}</h2>
            <nav aria-label="More pages">
              {([["/asks", "chat-round-line", "Questions"], ["/activity", "history", "Activity"], ["/unannounced", "git-branch", "Unlinked branches"], ...(people.long ? [["/people", "users-group-rounded", "People"]] : []), ...(repos.long ? [["/repos", "folder-code", "Repositories"]] : []), ["/automations", "settings-minimalistic", "What happens by itself"], ["/start", "flag", "First steps"], ["/signins", "login-3", "Your sign-ins"]] as Array<[string, string, string]>).map(([to, icon, name]) => <Link key={to} to={to}><Icon name={icon} />{name}{to === "/asks" && s?.asksForYou ? <span className="n hot">{s.asksForYou}</span> : to === "/unannounced" && s?.unannounced ? <span className="n">{s.unannounced}</span> : to === "/people" ? <span className="n">{people.all}</span> : to === "/repos" ? <span className="n">{repos.all}</span> : null}</Link>)}
              <button onClick={doSignOut}><Icon name="logout-2" />Sign out</button>
            </nav>
            {s && people.rows.length && !people.long ? <><h3>People</h3><nav className="chipnav" aria-label="People">{s.people.map((p) => <Link key={p.login} to={`/people/${p.login}`}><span className={`av ${avClass(p.login)}`}>{initial(p.name)}</span>{who(p.login)}</Link>)}</nav></> : null}
            {s && repos.rows.length && !repos.long ? <><h3>Repositories</h3><nav className="chipnav" aria-label="Repositories">{s.repos.map((r) => <Link key={r.name} className="mono" to={`/repos/${r.name}`}>{r.name}</Link>)}</nav></> : null}
            <button className="btn" data-initial onClick={() => setMore(false)}>Close</button>
          </div>
        </Dialog>
      ) : null}
      {fresh ? <Dialog label="New assignment" onClose={() => setFresh(null)}><NewAssignment defaults={fresh} onClose={() => setFresh(null)} repos={s?.repos.map((r) => r.name) ?? []} projects={s?.projects} /></Dialog> : null}
      {palette ? <Palette onClose={() => setPalette(false)} shell={s} onNew={() => { setPalette(false); setFresh(inProject ? { project: inProject } : {}); }} /> : null}
    </Ctx.Provider>
  );
}

/** What belongs to the person, not to the team. */
function Account({ viewer, name, onSignOut }: { viewer: string; name: string; onSignOut: () => void }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); box.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="account" ref={box}>
      {open ? <nav className="menu" aria-label="Your account">
        <NavLink to="/automations"><Icon name="settings-minimalistic" size="sm" />What happens by itself</NavLink>
        <NavLink to="/start"><Icon name="flag" size="sm" />First steps</NavLink>
        <NavLink to="/signins"><Icon name="code-square" size="sm" />Your sign-ins</NavLink>
        <button onClick={onSignOut}><Icon name="logout-2" size="sm" />Sign out</button>
      </nav> : null}
      <button className="acct" aria-expanded={open} aria-label={`Your account, ${name}`} onClick={() => setOpen((o) => !o)}><span className={`av ${avClass(viewer)}`}>{initial(viewer)}</span><span className="who">{name}</span><Icon name="alt-arrow-down" size="sm" /></button>
    </div>
  );
}

function Dialog({ label, onClose, children }: {
  label: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!, from = document.activeElement as HTMLElement | null;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-initial]")?.focus();
    // The keyboard goes back to what opened it, unless the next page already took it.
    return () => { dialog.close(); requestAnimationFrame(() => { if (from?.isConnected && (document.activeElement ?? document.body) === document.body) from.focus({ preventScroll: true }); }); };
  }, []);

  return (
    <dialog ref={ref} aria-label={label} className="modal-bg"
      onCancel={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => {
        if (e.key !== "Tab") return;
        // Keep Tab in the form even in browsers that cycle through browser chrome.
        const stops = [...e.currentTarget.querySelectorAll<HTMLElement>("input:enabled, select:enabled, textarea:enabled, button:enabled, summary, a[href]")].filter((x) => x.checkVisibility());
        const first = stops[0]!, last = stops[stops.length - 1]!;
        if (document.activeElement === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }}>
      {children}
    </dialog>
  );
}

function Palette({
  onClose, shell, onNew,
}: {
  onClose: () => void;
  shell: ({
    people: Array<{ login: string; name: string }>;
    repos: Array<{ name: string }>;
    projects?: Array<{ projectId: string; name: string }>;
  }) | null;
  onNew: () => void;
}) {
  const nav = useNavigate(), who = useWho();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const term = q.trim();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(term), 180);
    return () => clearTimeout(timer);
  }, [term]);
  const places = useMemo((): Place[] => [
    { name: "Now", kind: "Page", icon: "widget-4", to: "/work", also: "home list work" },
    { name: "New assignment", kind: "Action", icon: "add-circle", go: onNew, also: "add create task" },
    { name: "Projects and roadmaps", kind: "Page", icon: "checklist-minimalistic", to: "/projects", also: "milestones" },
    { name: "Knowledge", kind: "Page", icon: "notebook", to: "/knowledge", also: "guides docs wiki" },
    { name: "Questions", kind: "Page", icon: "chat-round-line", to: "/asks" },
    { name: "Ask a question", kind: "Action", icon: "chat-round-dots", to: "/asks?new=1" },
    { name: "Safeguards", kind: "Page", icon: "shield-check", to: "/safeguards", also: "rules mistakes checks" },
    { name: "First steps", kind: "Page", icon: "flag", to: "/start", also: "setup install command line connect onboarding" },
    { name: "Unlinked branches", kind: "Page", icon: "git-branch", to: "/unannounced" },
    { name: "What happens by itself", kind: "Settings", icon: "settings-minimalistic", to: "/automations", also: "automatic automation automations settings" },
    { name: "Your sign-ins", kind: "Settings", icon: "login-3", to: "/signins", also: "settings account tokens machines" },
    { name: "Activity", kind: "Page", icon: "history", to: "/activity", also: "history" },
    { name: "What an agent reads", kind: "Page", icon: "code-square", to: "/text", also: "text" },
    { name: "Finished work", kind: "Page", icon: "check-circle", to: "/done", also: "done completed history dropped" },
    { name: "Repositories", kind: "Page", icon: "folder-code", to: "/repos", also: "all repos" },
    { name: "People", kind: "Page", icon: "users-group-rounded", to: "/people", also: "team everyone" },
    { name: "Every page", kind: "Page", icon: "notebook", to: "/knowledge/pages", also: "knowledge guides all" },
    ...(shell?.projects?.map((p) => ({ name: p.name, kind: "Project", icon: "checklist-minimalistic", to: `/projects/${p.projectId}`, also: p.projectId })) ?? []),
    ...(shell?.people.map((p) => ({ name: who(p.login, false), kind: "Person", icon: "chat-round-line", to: `/people/${p.login}`, also: `${p.login} ${p.name}` })) ?? []),
    ...(shell?.repos.map((r) => ({ name: r.name, kind: "Repository", icon: "folder-code", to: `/repos/${r.name}` })) ?? []),
  ], [shell, onNew, who]);
  const searching = term.length >= 2;
  return (
    <Dialog label="Search or jump to" onClose={onClose}>
      <div className="modal palette" onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("input, a[href], button:enabled"));
        const index = controls.indexOf(document.activeElement as HTMLElement);
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          controls[Math.max(0, Math.min(controls.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
        } else if (e.key === "Enter" && index === 0 && !e.repeat) {
          e.preventDefault();
          if (!searching || (term === query && !e.currentTarget.querySelector(".sk"))) controls[1]?.click();
        }
      }}>
        <input name="workspace-search" data-initial placeholder="Search work, guides, safeguards and people" value={q} aria-label="Search or jump to"
          onChange={e => setQ(e.target.value)} />
        <div className="palette-scroll" key={term} onClick={e => {
          if ((e.target as Element).closest("a[href], .shuts")) onClose();
        }}>
          {searching && (term === query
            ? <Guard label="search results"><AllResults q={query} places={places} /></Guard>
            : <p role="status" className="note">Searching…</p>)}
          {!term && (
            <ul aria-label="Jump to">
              {places.slice(0, 13).map((p) => (
                <li key={p.name}><button onClick={() => { onClose(); if (p.to) nav(p.to); else p.go?.(); }}>
                  <Icon name={p.icon} size="sm" />{p.name}
                </button></li>
              ))}
            </ul>
          )}
          {!searching && term && <p className="note">Type at least two letters to search.</p>}
        </div>
      </div>
    </Dialog>
  );
}
