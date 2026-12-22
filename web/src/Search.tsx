import { useQuery } from "convex/react";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import { kindName, pageUrl, stageName, type ItemView, type PageRef } from "./bits";
import { useApp, useWho } from "./ctx";
import { useRead } from "./ops";
import { when } from "./format";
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
      <p className="note" style={{ margin: "10px 0 0" }} role="status">{res.hits.length} page{res.hits.length === 1 ? "" : "s"}</p>
      <div className="klist kn-results" style={{ gridTemplateColumns: "1fr" }}>
        {res.hits.map((h) => <KnowledgeHit key={h.path} h={h} />)}
      </div>
    </>
  );
}

/** Work first, in the order and words of the team's list, then pages, then what was answered. */
export function AllResults({ q }: { q: string }) {
  const { session } = useApp(), who = useWho(), now = Date.now();
  const res = useQuery(api.web.search, { session, q }), stack = useRead<{ items: ItemView[] }>("stack.list"), pages = useRead<{ results: PageRef[] }>("know.search", { q });
  if (res === undefined || !stack || !pages) return <Skeleton />;
  if (!res.ok) return <Denied />;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), hit = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const items = stack.ok ? stack.items : [], open = items.filter((i) => hit([i.title, i.repo, i.project, i.owner, ...i.areas].join(" "))), seen = new Set(open.map((i) => i.id));
  const past = (res.workItems ?? []).filter((i) => !seen.has(i.itemId) && !items.some((x) => x.id === i.itemId));
  const found = pages.ok ? pages.results.slice(0, 6) : [], guides = found.length ? [] : res.knowledge;
  if (!open.length && !past.length && !found.length && !guides.length && !res.asks.length) return <p className="note" style={{ margin: "12px 0" }} role="status">Nothing matches “{q}”.</p>;
  return (
    <div className="klist kn-results" style={{ gridTemplateColumns: "1fr" }}>
      {open.slice(0, 8).map((i) => <Result key={i.id} to={`/a/${i.id}`} icon="checklist-minimalistic" title={i.title} from={`#${i.n} · ${stageName(i.state)} · ${i.owner ? who(i.owner) : "Free"}`} />)}
      {past.slice(0, 4).map((i) => <Result key={i.itemId} to={`/a/${i.itemId}`} icon="check-circle" title={i.title} from={stageName(i.state)} />)}
      {found.map((p) => <Result key={p.id} to={pageUrl(p.id)} icon="notebook" title={p.title} from={`${kindName(p.kind)}${p.repo ? ` · ${p.repo}` : ""} · ${p.minutes} min`} />)}
      {guides.map((h) => <KnowledgeHit key={h.path} h={h} />)}
      {res.asks.slice(0, 4).map((a) => <Result key={a.askId} to={`/asks?id=${a.askId}`} icon="chat-round-dots" title={a.text} from={`Question from ${who(a.fromLogin, "you")} · ${when(a.createdAt, now)}`} />)}
    </div>
  );
}
const Result = ({ to, icon, title, from }: { to: string; icon: string; title: string; from: string }) => <Link className="kitem" to={to}><Icon name={icon} /><div><div className="t">{title}</div><div className="from">{from}</div></div></Link>;
