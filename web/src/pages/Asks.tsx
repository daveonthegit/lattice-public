import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { AnswerBar, AskRefs, stateLabel, whoLine } from "../AskParts";
import { useApp } from "../ctx";
import { agoLong, clock, when } from "../format";
import { Avatar, Icon, Kbd, Loading, type AskV } from "../ui";

type Tab = "open" | "you" | "mine" | "all" | "closed";

export function AsksPage() {
  const { session, viewer, toast } = useApp();
  const data = useQuery(api.web.asks, { session });
  const create = useMutation(api.web.createAsk);
  const [params, setParams] = useSearchParams();
  const filter = params.get("filter");
  const tab: Tab = filter === "you" || filter === "all" || filter === "mine" || filter === "closed" ? filter : "open";
  const setTab = (next: Tab) => setParams(prev => {
    prev.delete("id");
    prev.set("filter", next);
    return prev;
  });
  const [to, setTo] = useState(params.get("to") ?? "");
  const project = useLocation().state?.guideRepo;
  const [text, setText] = useState(() =>
    typeof project === "string" && /^[a-zA-Z0-9_.-]{1,100}$/.test(project)
      ? `What would be a good first change in ${project}, and how should I verify it?`
      : ""
  );
  const [ref, setRef] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const names = useMemo(() => {
    const m: Record<string, string> = {};
    if (data && data.ok) for (const p of data.people) m[p.login] = p.name;
    return m;
  }, [data]);

  const target = params.get("id");
  const composing = params.get("new") === "1";
  useEffect(() => {
    if (!data?.ok) return;
    if (composing) document.getElementById("q")?.focus();
    else if (target) document.getElementById("current-ask")?.focus();
  }, [target, composing, data?.ok]);

  if (!data || !data.ok) return <Loading />;
  const now = data.at;
  const forYou = (a: AskV) => a.viewerCan === "answer" || a.viewerCan === "settle";
  const lists: Record<Tab, AskV[]> = {
    open: data.active,
    you: data.active.filter(forYou),
    mine: data.active.filter((a) => a.fromLogin === viewer),
    all: data.active.filter((a) => a.to === "@all"),
    closed: data.closed,
  };
  const shown = lists[tab];
  const others = data.people.filter((p) => p.login !== viewer);

  const send = async () => {
    setErr(null);
    if (!to) { setErr("Pick who to ask."); return; }
    if (!text.trim()) { setErr("Write your question."); return; }
    setBusy(true);
    const r = await create({ session, to, text, ref: ref || undefined });
    setBusy(false);
    if (!r.ok) { setErr("Could not send that ask."); return; }
    setText(""); setRef("");
    toast(`${r.askId} sent`);
    if (params.get("new")) setParams({});
  };

  const termLine = `lattice ask ${to || "<login>"} \\\n  "${text.trim() || "…"}"${ref ? ` \\\n  --ref ${ref}` : ""}`;

  return (
    <main>
      <div className="sec-head"><h1>Asks</h1><span className="sub">yes, no or counter · a counter goes back to the asker for yes or no · never merge authority</span></div>
      <nav className="tabs" aria-label="Ask filters">
        {([["open", "All open"], ["you", "For you"], ["mine", "You asked"], ["all", "@all"], ["closed", "Closed"]] as Array<[Tab, string]>).map(([k, label]) => (
          <button key={k} aria-current={tab === k ? "page" : undefined} onClick={() => setTab(k)}>
            {label}{k !== "closed" ? <span className={`count${k === "you" && lists.you.length ? " ask" : ""}`}>{lists[k].length}</span> : null}
          </button>
        ))}
      </nav>

      <div className="grid2">
        <div className="stack">
          {target && !shown.some(a => a.askId === target) && <p role="status">This ask is no longer in this view.</p>}
          {shown.length === 0 ? (
            <div className="empty">
              <h3>{tab === "closed" ? "Nothing closed in the last 14 days" : "No open asks"}</h3>
              <p>Ask a person or @all for a yes, no or counter. Answers come back here and to the asker's agent.</p>
            </div>
          ) : null}
          {shown.map((a) => (
            <section className="card" key={a.askId} id={target === a.askId ? "current-ask" : undefined} tabIndex={-1} aria-label={`Ask ${a.askId}`}>
              <h3>
                <Icon name={a.to === "@all" ? "chat-round-line" : "chat-round-dots"} />
                {a.to === "@all" ? "@all" : forYou(a) ? "For you" : "You asked"}
                <span className={`state ${a.state}`} style={{ marginLeft: 4 }}>{stateLabel(a)}</span>
              </h3>
              <ol className="thread">
                <li>
                  <Avatar login={a.fromLogin} name={names[a.fromLogin]} />
                  <div>
                    <div className="who-l"><b>{a.fromLogin === viewer ? "you" : `${a.fromLogin}/${a.fromAgent}`}</b> to {a.to === viewer ? "you" : a.to === "@all" ? "@all" : names[a.to] ?? a.to} · {when(a.createdAt, now)} · <span className="mono">{a.askId}</span></div>
                    <div className="body big">{a.text}</div>
                    <div style={{ marginTop: 12 }}><AskRefs a={a} /></div>
                  </div>
                </li>
                {a.counterText ? (
                  <li>
                    <Avatar login={(a.repliedBy ?? "?").split("/")[0]!} name={names[(a.repliedBy ?? "").split("/")[0]!]} />
                    <div>
                      <div className="who-l"><b>{names[(a.repliedBy ?? "").split("/")[0]!] ?? a.repliedBy}</b> countered · {when(a.updatedAt, now)}</div>
                      <div className="body">{a.counterText}</div>
                    </div>
                  </li>
                ) : a.replyText || (a.state !== "open") ? (
                  <li>
                    <Avatar login={(a.repliedBy ?? "?").split("/")[0]!} name={names[(a.repliedBy ?? "").split("/")[0]!]} />
                    <div>
                      <div className="who-l"><b>{names[(a.repliedBy ?? "").split("/")[0]!] ?? a.repliedBy ?? "someone"}</b> answered {a.state} · {when(a.updatedAt, now)}</div>
                      {a.replyText ? <div className="body">{a.replyText}</div> : null}
                    </div>
                  </li>
                ) : null}
                {a.viewerCan !== "none" ? (
                  <li style={{ borderTop: 0, paddingTop: 4 }}><span /><div><AnswerBar a={a} /></div></li>
                ) : a.state === "open" || a.state === "counter" ? (
                  <li style={{ borderTop: 0, paddingTop: 4 }}><span /><div><span className="state counter">waiting on {a.state === "counter" ? (names[a.fromLogin] ?? a.fromLogin) : a.to === "@all" ? "anyone" : names[a.to] ?? a.to}</span></div></li>
                ) : null}
              </ol>
              <p className="caption">{whoLine(a, viewer, names)} · {agoLong(a.createdAt, now)} · {clock(a.createdAt)}</p>
            </section>
          ))}
        </div>

        <aside className="stack">
          <section className="card" aria-labelledby="h-new">
            <h3 id="h-new"><Icon name="chat-round-dots" />New ask</h3>
            <span className="label">To</span>
            <div className="pill-to" role="group" aria-label="To">
              {others.map((p) => (
                <button key={p.login} aria-pressed={to === p.login} onClick={() => setTo(p.login)}><Avatar login={p.login} name={p.name} />{p.name}</button>
              ))}
              <button aria-pressed={to === "@all"} onClick={() => setTo("@all")}>@all</button>
            </div>
            <label className="label" htmlFor="q" style={{ marginTop: 16 }}>Ask</label>
            <textarea className="field" id="q" maxLength={280} value={text}
              placeholder="Can your Claude hold chapter.ts changes until my PR is up?"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send(); }} />
            <div className="counter-n">{text.length} / 280</div>
            <label className="label" htmlFor="ref" style={{ marginTop: 8 }}>About (optional)</label>
            <select className="field" id="ref" value={ref} onChange={(e) => setRef(e.target.value)} style={{ marginBottom: 16 }}>
              <option value="">Nothing in particular</option>
              {data.myIntents.map((i) => <option key={i.intentId} value={i.intentId}>{i.intentId} · {i.what}</option>)}
            </select>
            <div className="btnrow">
              <button className="btn primary" disabled={busy} onClick={() => void send()}><Icon name="plain" size="sm" />Send ask<Kbd k="⌘↵" /></button>
            </div>
            {err ? <p className="errline" role="alert">{err}</p> : null}
            <p className="caption">"To" takes a person in this org or @all. A person's agents see the ask in <span className="mono">lattice look</span>.</p>
          </section>
          <section className="card">
            <h3><Icon name="code-square" />Same thing from a terminal</h3>
            <div className="textview scroll" tabIndex={0}>{termLine}</div>
          </section>
        </aside>
      </div>
    </main>
  );
}
