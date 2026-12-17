import { useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import { useApp } from "./ctx";
import { when } from "./format";
import { Icon } from "./ui";

/** Search over landings, intents and asks. Knowledge pages arrive with indexing (phase 6). */
export function SearchPanel({ initial = "", autoFocus }: { initial?: string; autoFocus?: boolean }) {
  const { session } = useApp();
  const [q, setQ] = useState(initial);
  const [dq, setDq] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { const t = setTimeout(() => setDq(q), 150); return () => clearTimeout(t); }, [q]);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);
  const res = useQuery(api.web.search, { session, q: dq });
  const r = res && res.ok ? res : null;
  const empty = r && r.landings.length + r.intents.length + r.asks.length === 0;
  const now = Date.now();
  return (
    <div className="kn">
      <label className="search">
        <Icon name="magnifer" size="lg" />
        <input ref={input} placeholder="Search landings, intents and asks" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        <kbd>/</kbd>
      </label>
      {dq.trim().length >= 2 && r ? (
        <div className="klist kn-results" style={{ gridTemplateColumns: "1fr" }}>
          {r.landings.map((l) => (
            <a key={l.landingId} className="kitem" href={l.prUrl} target="_blank" rel="noreferrer">
              <Icon name="git-merge" />
              <div><div className="t">{l.whatExists}</div><div className="p">{l.prRef}</div>
                <div className="from"><span className="kind">Landing</span>· {when(l.landedAt, now)} · {l.login}/{l.agent}</div></div>
            </a>
          ))}
          {r.intents.map((i) => (
            <Link key={i.intentId} className="kitem" to={`/i/${i.intentId}`}>
              <Icon name="document-text" />
              <div><div className="t">{i.what}</div><div className="p">{i.repo} · {i.intentId}</div>
                <div className="from"><span className="kind">Intent, {i.state}</span>· {i.login}/{i.agent}</div></div>
            </Link>
          ))}
          {r.asks.map((a) => (
            <Link key={a.askId} className="kitem" to="/asks">
              <Icon name="chat-round-dots" />
              <div><div className="t">{a.text}</div><div className="p">{a.askId}</div>
                <div className="from"><span className="kind">Ask, {a.state}</span>· {a.fromLogin}</div></div>
            </Link>
          ))}
          {empty ? <p className="note" style={{ margin: "12px 0" }}>Nothing matches “{dq.trim()}”.</p> : null}
        </div>
      ) : (
        <p className="note" style={{ margin: "10px 0 0" }}>
          Type two letters or more. Pages from the instance's <span className="mono">knowledge/</span> folder will appear here once indexing is switched on.
        </p>
      )}
    </div>
  );
}
