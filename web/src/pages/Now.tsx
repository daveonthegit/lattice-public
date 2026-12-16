import { useQuery } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { AnswerBar, AskRefs, whoLine } from "../AskParts";
import { useApp } from "../ctx";
import { agoLong, clock, copyText, dayHeading, plural } from "../format";
import { SearchPanel } from "../Search";
import { Avatar, CmdCopy, Icon, IntentRow, Kbd, LandingRow, Loading, Node, SectionHead, UnannRow } from "../ui";

export function NowPage() {
  const { session, viewer, org, toast } = useApp();
  const data = useQuery(api.web.now, { session });
  const [filter, setFilter] = useState<"all" | "mine">("all");
  const [sel, setSel] = useState(-1);
  const rows = useRef<Array<HTMLElement | null>>([]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      const n = rows.current.filter(Boolean).length;
      if (e.key === "j") setSel((s) => Math.min(n - 1, s + 1));
      else if (e.key === "k") setSel((s) => Math.max(0, s - 1));
      else if (e.key === "Enter" && sel >= 0) {
        const live = rows.current.filter(Boolean)[sel];
        if (live && document.activeElement === document.body) (live as HTMLAnchorElement).click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sel]);

  const names = useMemo(() => {
    const m: Record<string, string> = {};
    if (data && data.ok) for (const p of data.people) m[p.login] = p.name;
    return m;
  }, [data]);

  if (!data || !data.ok) return <Loading />;
  const now = data.at;
  const people = filter === "mine" ? data.people.filter((p) => p.isYou) : data.people;
  let rowIndex = 0;
  rows.current = [];
  const firstAsk = data.asksForYou[0];

  return (
    <main>
      <section className="section" aria-labelledby="h-now">
        <div className="sec-head">
          <h1 id="h-now">Who's doing what</h1>
          <span className="sub">{dayHeading(now)}</span>
          <div className="right">
            <div className="seg" role="group" aria-label="Filter">
              <button aria-current={filter === "all" ? "true" : undefined} onClick={() => setFilter("all")}>Everyone</button>
              <button aria-current={filter === "mine" ? "true" : undefined} onClick={() => setFilter("mine")}>Mine</button>
            </div>
            <Link className="btn ghost sm" to="/text"><Icon name="code-square" size="sm" />As text</Link>
          </div>
        </div>
        <p className="status">
          <span><b>{data.counts.live}</b> live</span>
          <span><b>{data.counts.landed}</b> landed</span>
          <span className="warn"><b>{data.counts.overlaps}</b> {data.counts.overlaps === 1 ? "overlap" : "overlaps"}</span>
          <span className="askc"><b>{data.counts.asksForYou}</b> {data.counts.asksForYou === 1 ? "ask" : "asks"} for you</span>
          <span><b>{data.counts.unannounced}</b> unannounced</span>
        </p>

        {firstAsk ? (
          <Link className="askbar" to="/asks">
            <Icon name="chat-round-dots" size="lg" />
            <span className="t"><b>Ask for you · {firstAsk.askId}</b>{firstAsk.state === "counter" ? `Your ask was countered: ${firstAsk.counterText ?? ""}` : firstAsk.text}</span>
            <Icon name="alt-arrow-right" />
          </Link>
        ) : null}

        {data.empty ? (
          <div className="empty" style={{ marginBottom: 16 }}>
            <h3>Nobody has posted yet</h3>
            <p>When someone starts real work, a one-line intent shows here. Agents post one on their first commit if they forget.</p>
            <CmdCopy text='lattice post "…" --size S' onCopied={(ok) => toast(ok ? "Copied" : "Copy failed")} />
          </div>
        ) : null}
        {data.empty ? (
          <section className="card" style={{ marginBottom: 8 }}>
            <h3><Icon name="code-square" />Each member runs</h3>
            <div className="stack">
              <CmdCopy text={`claude plugin install lattice@${org}`} onCopied={(ok) => toast(ok ? "Copied" : "Copy failed")} />
              <CmdCopy text="lattice login" onCopied={(ok) => toast(ok ? "Copied" : "Copy failed")} />
              <CmdCopy text="lattice init" onCopied={(ok) => toast(ok ? "Copied" : "Copy failed")} />
            </div>
            <p className="caption">Codex users run <span className="mono">/hooks</span> once to trust the Lattice hooks.</p>
          </section>
        ) : (
          <div className="lat">
            {people.map((p) => {
              const tally = [
                p.live.length ? `${p.live.length} live` : "",
                p.quiet.length ? `${p.quiet.length} quiet` : "",
                p.landed.length ? `${p.landed.length} landed` : "",
              ].filter(Boolean).join(" · ");
              return (
                <div className="person" key={p.login}>
                  <div className="p-head">
                    <Avatar login={p.login} name={p.name} />
                    <span>
                      <Link className="name" to={`/people/${p.login}`}>{p.name}</Link>{" "}
                      <span className="login">{p.login}{p.isYou ? " · you" : ""}</span>
                    </span>
                    <span className="agents">
                      {p.agents.map((a) => (
                        <span key={a.agent} className={`chip agent${a.running ? " on" : ""}`} title={`${a.agent}: ${a.running ? "running" : "idle"}`}>{a.agent}</span>
                      ))}
                    </span>
                    <span className="tally">{tally}</span>
                  </div>
                  <div className="rows">
                    {p.live.length + p.quiet.length > 0 ? <div className="grp"><span>Working now</span></div> : null}
                    {[...p.live, ...p.quiet].map((i) => {
                      const idx = rowIndex++;
                      const pull = data.pulls[i.intentId];
                      return (
                        <div key={i.intentId} style={{ display: "contents" }}>
                          <IntentRow i={i} now={now} viewer={viewer} names={names} selected={sel === idx}
                            rowRef={(el) => { rows.current[idx] = el; }} />
                          {pull && i.state === "live" ? (
                            <div className="pull"><div className="box">
                              <Icon name="git-merge" />
                              <span><b>{names[pull.login] ?? pull.login} landed {pull.prRef} at {clock(pull.landedAt)}</b> · {pull.whatExists}</span>
                              <button className="btn sm" onClick={async () => toast((await copyText("git pull --rebase origin main")) ? "Copied git pull --rebase origin main" : "Copy failed")}>Pull it in</button>
                            </div></div>
                          ) : null}
                        </div>
                      );
                    })}
                    {p.landed.length ? <div className="grp"><span>Landed today</span></div> : null}
                    {p.landed.map((l) => <LandingRow key={l.landingId} l={l} now={now} />)}
                    {p.unannounced.length ? <div className="grp"><span>No intent yet</span></div> : null}
                    {p.unannounced.map((u) => (
                      <UnannRow key={u.id} u={u} now={now}>
                        {u.mine ? (
                          <Link className="btn sm" to="/unannounced">Post intent</Link>
                        ) : (
                          <Link className="btn sm" to={`/asks?new=1&to=${p.login}`}>Ask {p.name}</Link>
                        )}
                        <Link className="btn sm" to="/unannounced">Ignore</Link>
                      </UnannRow>
                    ))}
                  </div>
                </div>
              );
            })}
            {people.length === 0 ? <p className="note" style={{ padding: "12px var(--pad)" }}>Nothing from you yet. Press <kbd>P</kbd> to post an intent.</p> : null}
          </div>
        )}
      </section>

      <div className="keys"><span><kbd>J</kbd><kbd>K</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>P</kbd> post intent</span><span><kbd>A</kbd> ask</span><span><kbd>/</kbd> search</span><span><kbd>⌘</kbd><kbd>K</kbd> everything else</span></div>

      <section className="section" aria-labelledby="h-asks">
        <SectionHead
          sub="answer yes, no or counter · a reply is never merge authority"
          right={<Link className="btn sm" to="/asks?new=1"><Icon name="chat-round-dots" size="sm" />New ask<Kbd k="A" /></Link>}
        >
          <span id="h-asks">Open asks</span>
        </SectionHead>
        {data.asksForYou.length + data.asksWaiting.length === 0 ? (
          <div className="empty">
            <h3>No open asks</h3>
            <p>Ask a person or @all for a yes, no or counter. Answers come back here and to the asker's agent.</p>
            <Link className="btn sm" to="/asks?new=1"><Icon name="chat-round-dots" size="sm" />New ask</Link>
          </div>
        ) : (
          <div className="asks">
            <div className="col">
              <h3>For you</h3>
              {data.asksForYou.length === 0 ? <p className="note">Nothing waiting on you.</p> : null}
              {data.asksForYou.map((a, n) => (
                <article className="ask-card" key={a.askId} style={n ? { marginTop: 12 } : undefined}>
                  <div className="ask-from">
                    <Avatar login={a.fromLogin} name={names[a.fromLogin]} />
                    <span><b style={{ color: "var(--fg)", fontWeight: 600 }}>{a.fromLogin === viewer ? "you" : `${a.fromLogin}/${a.fromAgent}`}</b> {a.state === "counter" ? "asked, you were countered" : a.to === "@all" ? "to @all" : "to you"}</span>
                    <span className="nowrap">· {agoLong(a.createdAt, now)} · {a.askId}</span>
                  </div>
                  <p className="ask-text">{a.state === "counter" ? a.text : a.text}</p>
                  {a.state === "counter" && a.counterText ? <p className="note" style={{ margin: "0 0 10px" }}>Counter: “{a.counterText}”</p> : null}
                  <AskRefs a={a} />
                  <AnswerBar a={a} active={n === 0} />
                </article>
              ))}
            </div>
            <div className="col">
              <h3>Waiting on others</h3>
              {data.asksWaiting.length === 0 ? <p className="note">You have nothing outstanding.</p> : (
                <ul className="alist boxed">
                  {data.asksWaiting.map((a) => (
                    <li key={a.askId}>
                      <Avatar login={a.fromLogin} name={names[a.fromLogin]} />
                      <div><div className="t">{a.text}</div>
                        <div className="m">{whoLine(a, viewer, names)} · {agoLong(a.createdAt, now)} · {a.askId}{a.state === "counter" && a.counterText ? ` · countered: "${a.counterText}"` : ""}</div></div>
                      <span className={`state ${a.state}`}>{a.state === "counter" ? "countered" : a.state}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="h-know">
        <SectionHead sub={`${org} · knowledge, landings, intents and asks`}><span id="h-know">Search</span></SectionHead>
        <SearchPanel />
      </section>

      <div className="foot">
        <span className="legend">
          <span><Node kind="live" />live</span>
          <span><Node kind="quiet" />quiet</span>
          <span><Node kind="landed" />landed</span>
          <span><Node kind="unann" />no intent</span>
          <span className="dotlab">overlap: notifies, never blocks</span>
        </span>
        <span style={{ marginLeft: "auto" }}>
          Agents read this as <span className="mono">lattice look</span>
          {data.lastEventAt ? ` · last event ${clock(data.lastEventAt)}` : ""} · {plural(data.counts.quiet, "quiet intent")}
        </span>
      </div>
    </main>
  );
}
