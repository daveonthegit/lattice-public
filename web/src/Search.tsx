import { useQuery } from "convex/react";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import { useApp } from "./ctx";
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

export function AllResults({ q }: { q: string }) {
  const { session } = useApp();
  const res = useQuery(api.web.search, { session, q });
  const now = Date.now();
  if (res === undefined) return <Skeleton />;
  if (!res.ok) return <Denied />;
  const projects = res.projects ?? [];
  const workItems = res.workItems ?? [];
  const empty =
    res.knowledge.length +
      res.landings.length +
      res.intents.length +
      res.asks.length +
      projects.length +
      workItems.length ===
    0;
  return (
    <div className="klist kn-results" style={{ gridTemplateColumns: "1fr" }}>
      {projects.map((p) => (
        <Link key={p.projectId} className="kitem" to={`/projects/${p.projectId}`}>
          <Icon name="checklist-minimalistic" />
          <div>
            <div className="t">{p.name}</div>
            <div className="p">{p.projectId} · {p.repos.join(", ") || "no repos"}</div>
            <div className="from"><span className="kind">Project, {p.status}</span>· {p.counts.claimable} claimable · {p.counts.done}/{p.counts.total} done</div>
          </div>
        </Link>
      ))}
      {workItems.map((it) => (
        <Link key={it.itemId} className="kitem" to={`/projects/${it.projectId}`}>
          <Icon name="checklist-minimalistic" />
          <div>
            <div className="t">{it.title}</div>
            <div className="p">{it.itemId} · {it.projectId}{it.repo ? ` · ${it.repo}` : ""}</div>
            <div className="from"><span className="kind">{it.priorityLabel} · {it.state}</span>· {it.ownerActor ?? it.ownerLogin ?? "unassigned"}</div>
          </div>
        </Link>
      ))}
      {res.knowledge.map((h) => <KnowledgeHit key={h.path} h={h} />)}
      {res.landings.map((l) => (
        <a key={l.landingId} className="kitem" href={l.prUrl} target="_blank" rel="noreferrer">
          <Icon name="git-merge" />
          <div><div className="t">{l.whatExists}</div><div className="p">{l.prRef}</div>
            <div className="from"><span className="kind">Landing</span>· {when(l.landedAt, now)} · {l.login}/{l.agent}</div></div>
        </a>
      ))}
      {res.intents.map((i) => (
        <Link key={i.intentId} className="kitem" to={`/i/${i.intentId}`}>
          <Icon name="document-text" />
          <div><div className="t">{i.what}</div><div className="p">{i.repo} · {i.intentId}</div>
            <div className="from"><span className="kind">Intent, {i.state}</span>· {i.login}/{i.agent}</div></div>
        </Link>
      ))}
      {res.asks.map((a) => (
        <Link key={a.askId} className="kitem" to={`/asks?id=${a.askId}`}>
          <Icon name="chat-round-dots" />
          <div><div className="t">{a.text}</div><div className="p">{a.askId}</div>
            <div className="from"><span className="kind">Ask, {a.state}</span>· {a.fromLogin}</div></div>
        </Link>
      ))}
      {empty ? <p className="note" style={{ margin: "12px 0" }} role="status">Nothing matches “{res.q}”.</p> : null}
    </div>
  );
}
