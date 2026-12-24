import { useQuery } from "convex/react";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import { fit } from "../../convex/lib/similar";
import { kindName, pageUrl, stageName, type PageRef } from "./bits";
import { useApp, useWho } from "./ctx";
import { useRead } from "./ops";
import { when } from "./format";
import type { FactView } from "../../convex/lib/ops/fact";
import type { TalkView } from "../../convex/lib/ops/talk";
import { Icon } from "./ui";

/** A failed subscription (network, server error) shows a retryable message instead of a blank screen. */
export class Guard extends Component<{ children: ReactNode; label: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="empty" role="alert">
        <h3>Could not load {this.props.label}</h3>
        <p>Lattice could not be reached just now. Nothing was changed.</p>
        <button className="btn" onClick={() => this.setState({ failed: false })}>Try again</button>
      </div>
    );
  }
}

const KIND_LABEL: Record<string, string> = {
  decision: "Decision", howto: "How-to", fact: "Fact", project: "Project", person: "People", repo: "Repos",
};
export const kindLabel = (k: string) => KIND_LABEL[k] ?? k;

type Hit = { path: string; title: string; kind: string; snippet: string };

/** Snippets are raw Markdown lines: show them as plain text. */
const plainSnippet = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "");

export function KnowledgeHit({ h }: { h: Hit }) {
  return (
    <Link className="kitem" to={`/knowledge/${h.path}`}>
      <Icon name="notebook" />
      <div>
        <div className="t">{h.title}</div>
        {h.snippet ? <div className="snip">{plainSnippet(h.snippet)}</div> : null}
        <div className="from"><span className="kind">{kindLabel(h.kind)}</span>· <span className="mono">{h.path}</span></div>
      </div>
    </Link>
  );
}

function Skeleton() {
  return (
    <div className="klist kn-results sk" style={{ gridTemplateColumns: "1fr" }} role="status" aria-label="Searching">
      {[0, 1, 2].map((n) => <div key={n} className="kitem"><span /><div><div className="bar-sk w60" /><div className="bar-sk w90" /></div></div>)}
    </div>
  );
}

/** Ranked Knowledge search, including the CLI's kind: and in: filters. */
export function SearchPanel({ initial = "", autoFocus, onQuery }: {
  initial?: string; autoFocus?: boolean; onQuery?: (q: string) => void;
}) {
  const [q, setQ] = useState(initial);
  const [dq, setDq] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (initial !== dq) { setQ(initial); setDq(initial); } }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => { setDq(q); onQuery?.(q); }, 200); return () => clearTimeout(t); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);
  const active = dq.trim().length >= 2;
  return (
    <div className="kn">
      <label className="search">
        <Icon name="magnifer" size="lg" />
        <input ref={input} name="knowledge-search" type="search" enterKeyHint="search" autoComplete="off" spellCheck={false}
          placeholder="Search knowledge pages"
          aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {active ? (
        <Guard label="search results" key={dq}>
          <KnowledgeResults q={dq} />
        </Guard>
      ) : (
        <p className="note" style={{ margin: "10px 0 0" }}>
          Type two letters or more. Narrow with <span className="mono">kind:decision</span> or <span className="mono">in:runbooks</span>.
        </p>
      )}
    </div>
  );
}

function Denied() {
  return <p className="note errline" role="alert" style={{ margin: "12px 0" }}>Your session ended. Reload to sign in again.</p>;
}

function KnowledgeResults({ q }: { q: string }) {
  const { session } = useApp();
  const res = useQuery(api.web.knowledgeSearch, { session, q });
  if (res === undefined) return <Skeleton />;
  if (!res.ok) return <Denied />;
  if (res.hits.length === 0) {
    return <p className="note" style={{ margin: "12px 0" }} role="status">{res.note ? res.note : <>No knowledge page matches “{res.q}”. Every word has to appear on the page.</>}</p>;
  }
  return (
    <>
      <p className="note" style={{ margin: "10px 0 0" }} role="status">{res.hits.length === 20 ? "The 20 closest pages. More words find others." : `${res.hits.length} page${res.hits.length === 1 ? "" : "s"}`}</p>
      <div className="klist kn-results" style={{ gridTemplateColumns: "1fr" }}>
        {res.hits.map((h) => <KnowledgeHit key={h.path} h={h} />)}
      </div>
    </>
  );
}

/** A page, project, person or repository that can be opened by name. */
export interface Place { name: string; kind: string; icon: string; to?: string; go?: () => void; also?: string }

const best = <T,>(list: T[], name: (x: T) => string, q: string, most: number) =>
  list.map((x) => ({ x, at: fit(name(x), q) })).filter((r) => r.at < 9).sort((a, b) => a.at - b.at).slice(0, most);

interface Hits { items: Array<{ id: string; n: number | null; title: string; state: string; owner?: string; near: number }>; total: number }
interface AskHits { asks: Array<{ id: string; from: string; text: string; at: number }>; total: number }
/** Grouped by kind. The group that holds the closest name comes first. A group that is cut says how many there are, and leads to all of them. */
export function AllResults({ q, places }: { q: string; places: Place[] }) {
  const { session, openNew } = useApp(), who = useWho(), now = Date.now(), to = encodeURIComponent(q);
  const res = useQuery(api.web.search, { session, q }), work = useRead<Hits>("item.find", { q, limit: 6 }), closed = useRead<Hits>("item.find", { q, state: "closed", limit: 4 }), asks = useRead<AskHits>("ask.list", { q, limit: 4 }), answered = useRead<AskHits>("ask.list", { q, closed: true, days: 0, limit: 4 }), told = useRead<{ talks: TalkView[]; total: number }>("talk.list", { q, show: "all", limit: 4 }), facts = useRead<{ facts: FactView[]; disputes: Array<{ facts: FactView[] }>; counts: { all: number } }>("fact.list", { q, limit: 4 });
  const pages = useRead<{ results: PageRef[]; total: number }>("know.search", { q, limit: 6 }), rules = useRead<{ guards: Array<{ id: string; title: string; levelName: string }> }>("guard.list");
  if (res === undefined || !work || !closed || !asks || !answered || !pages || !rules || !told || !facts) return <Skeleton />;
  if (!res.ok) return <Denied />;
  const found = pages.ok ? pages.results : [], guides = found.length ? [] : res.knowledge;
  const known = facts.ok ? [...facts.disputes.flatMap((d) => d.facts), ...facts.facts].slice(0, 4) : [];
  const goAll = places.map((p) => ({ x: p, at: Math.min(fit(p.name, q), p.also && fit(p.also, q) < 9 ? 3 : 9) })).filter((r) => r.at < 9).sort((a, b) => a.at - b.at), goTo = goAll.slice(0, 6);
  const repos = goAll.filter((r) => r.x.kind === "Repository").length, people = goAll.filter((r) => r.x.kind === "Person").length;
  const safeAll = best(rules.ok ? rules.guards : [], (g) => g.title, q, Infinity), safe = safeAll.slice(0, 4);
  const talk = [...(asks.ok ? asks.asks : []), ...(answered.ok ? answered.asks : [])], talks = (asks.ok ? asks.total : 0) + (answered.ok ? answered.total : 0);
  const items = work.ok ? work.items : [], named = items.filter((i) => i.near < 8), about = items.filter((i) => i.near >= 8), row = (i: Hits["items"][number]) => <Result key={i.id} to={`/a/${i.id}`} icon="checklist-minimalistic" title={i.title} from={`#${i.n} · ${stageName(i.state)} · ${i.owner ? who(i.owner) : "Free"}`} />;
  // Work whose name says it, and further down work that only has the words somewhere.
  const all = (there: string, total: number, shown: number, what: string) => (total > shown ? <Link key="all" className="kall" to={there}>All {total} {what}</Link> : null), more = work.ok ? all(`/work?q=${to}`, work.total, items.length, "open assignments") : null;
  const groups = [
    { name: "Go to", at: goTo[0]?.at ?? 9, rows: goTo.map(({ x: p }) => p.to ? <Result key={p.kind + p.name} to={p.to} icon={p.icon} title={p.name} from={p.kind} /> : <button key={p.name} className="kitem" onClick={p.go}><Icon name={p.icon} /><div><div className="t">{p.name}</div><div className="from">{p.kind}</div></div></button>), rest: goAll.length > goTo.length ? repos >= people ? all(`/repos?q=${to}`, repos, 0, repos === 1 ? "repository" : "repositories") : all(`/people?q=${to}`, people, 0, people === 1 ? "person" : "people") : null },
    { name: "Work", at: named[0]?.near ?? 9, rows: named.map(row), rest: about.length ? null : more },
    { name: "Knowledge", at: Math.min(4, ...found.map((p) => fit(p.title, q))), rows: [...found.map((p) => <Result key={p.id} to={pageUrl(p.id)} icon="notebook" title={p.title} from={`${kindName(p.kind)}${p.repo ? ` · ${p.repo}` : ""} · ${p.minutes} min`} />), ...guides.map((h) => <KnowledgeHit key={h.path} h={h} />)], rest: pages.ok ? all(`/knowledge?q=${to}`, pages.total, found.length, "pages") : null },
    { name: "What we know", at: 4.5, rows: known.map((f) => <Result key={f.id} to={`${f.project ? `/p/${f.project}/knowledge` : "/knowledge/facts"}?fact=${f.id}`} icon="lightbulb-minimalistic" title={f.text} from={`${f.about} · from ${who(f.by, "you")}${f.standing === "disputed" ? " · two answers" : f.standing === "stale" ? " · may be out of date" : ""}`} />), rest: facts.ok ? all(`/knowledge/facts?fact.q=${to}`, facts.counts.all, known.length, "facts") : null },
    { name: "Conversations", at: Math.min(5, ...(told.ok ? told.talks.map((t) => fit(t.title, q)) : [])), rows: told.ok ? told.talks.map((t) => <Result key={t.id} to={`/p/${t.project}/talk/${t.id}`} icon="chat-round-line" title={t.title} from={`${t.work ? `Tracked as “${t.work.title}”` : t.state === "closed" ? "Closed" : "Open"} · ${when(t.lastAt, now)}`} />) : [], rest: null },
    { name: "Safeguards", at: safe[0]?.at ?? 9, rows: safe.map(({ x: g }) => <Result key={g.id} to={`/safeguards/${g.id}`} icon="shield-check" title={g.title} from={g.levelName} />), rest: all("/safeguards", safeAll.length, safe.length, "safeguards") },
    { name: "Questions", at: 5, rows: talk.slice(0, 4).map((a) => <Result key={a.id} to={`/asks?id=${a.id}`} icon="chat-round-dots" title={a.text} from={`Question from ${who(a.from, "you")} · ${when(a.at, now)}`} />), rest: all(`/asks?q=${to}`, talks, Math.min(4, talk.length), "questions") },
    { name: "Finished work", at: 6, rows: closed.ok ? closed.items.map((i) => <Result key={i.id} to={`/a/${i.id}`} icon="check-circle" title={i.title} from={stageName(i.state)} />) : [], rest: closed.ok && closed.total > closed.items.length ? <Link key="all" className="kall" to={`/done?q=${to}`}>Search everything finished</Link> : null },
    { name: "Related work", at: 7, rows: about.map(row), rest: more },
  ].filter((g) => g.rows.length).sort((a, b) => a.at - b.at);
  if (!groups.length) return <div className="found none"><p className="note" role="status">Nothing matches “{q}”. You can carry the words on:</p><div className="klist kn-results" style={{ gridTemplateColumns: "1fr" }}>
    <Result to={`/asks?new=1&text=${encodeURIComponent(q)}`} icon="chat-round-line" title="Ask a teammate" from="They get your words as a question" />
    <button className="kitem shuts" onClick={() => openNew?.({ title: q })}><Icon name="plus" /><div><div className="t">Add it as an assignment</div><div className="from">You can change it before it is added</div></div></button></div></div>;
  return <div className="found">{groups.map((g) => <section key={g.name} aria-label={g.name}><h3>{g.name}</h3><div className="klist kn-results" style={{ gridTemplateColumns: "1fr" }}>{g.rows}{g.rest}</div></section>)}</div>;
}
const Result = ({ to, icon, title, from }: { to: string; icon: string; title: string; from: string }) => <Link className="kitem" to={to}><Icon name={icon} /><div><div className="t">{title}</div><div className="from">{from}</div></div></Link>;
