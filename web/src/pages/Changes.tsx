// The checks for one exact revision. "Verified" is only said when GitHub ran
// them on that same revision; everything else is a report, and says so.
import { Link, useParams } from "react-router-dom";
import { ago, Empty, Fold, Form, Waiting } from "../bits";
import { useWho } from "../ctx";
import { useRead, useTitle } from "../ops";
import { Icon } from "../ui";
import { useState } from "react";

interface Need { id: string; name: string; state: "ok" | "open" | "failed" | "note"; text: string }
export interface Change {
  repo: string; sha: string; base: string; itemId?: string; title?: string; risk: "low" | "normal" | "high"; blocked: boolean; by: string; at: number; old: boolean; newest?: string;
  pr?: { ref: string; url: string; state: string }; verified: { state: string; text: string }; needs: Need[]; rows: Array<Need & { level: string }>;
  reviews: Array<{ by: string; login: string; person: boolean; verdict: string; note: string; at: number }>; githubReviews: Array<{ by: string; state: string; at: number }>;
}
const MARK: Record<Need["state"], [string, string]> = { ok: ["check-circle", "Passed"], failed: ["danger-triangle", "Problem"], open: ["question-circle", "Open"], note: ["document-text", "Note"] };
const RISK = { low: "Small risk", normal: "Ordinary change", high: "High risk" };

export function CheckRow({ n }: { n: Need }) {
  const [icon, word] = MARK[n.state];
  return <li className={`ck ck-${n.state}`}><Icon name={icon} /><span><b>{n.name}</b><span className="sr-only">: {word}.</span><small>{n.text}</small></span></li>;
}

export function ChangeCheck({ c, brief }: { c: Change; brief?: boolean }) {
  const who = useWho(), bad = c.needs.filter((n) => n.state === "failed"), open = c.needs.filter((n) => n.state === "open"), ok = c.needs.filter((n) => n.state === "ok" || n.state === "note");
  const [review, setReview] = useState(false);
  return (
    <div className="changecheck">
      <p className={`verdict ${c.verified.state === "passed" ? "good" : bad.length ? "bad" : ""}`}><Icon name={c.verified.state === "passed" ? "shield-check" : bad.length ? "danger-triangle" : "question-circle"} /><span><b>{bad.length ? `${bad.length === 1 ? "One problem" : `${bad.length} problems`}` : open.length ? `${ok.length} of ${c.needs.length} done` : "Everything it needs is done"}</b><small>{c.verified.text}</small></span></p>
      {c.old ? <p className="hint">There are newer commits. These checks do not count for {c.newest?.slice(0, 7)}.</p> : null}
      <ul className="cks">{[...bad, ...open].map((n) => <CheckRow key={n.id} n={n} />)}</ul>
      {ok.length ? <Fold title={`${ok.length} passed`} open={!brief && !bad.length && !open.length}><ul className="cks">{ok.map((n) => <CheckRow key={n.id} n={n} />)}</ul></Fold> : null}
      {brief ? <Link className="lnk small" to={`/changes/${c.repo}/${c.sha}`}>See every check</Link> : (
        <>
          <Fold title="Everything that was looked at" side={c.rows.length}><ul className="cks">{c.rows.map((n) => <CheckRow key={n.id} n={n} />)}</ul></Fold>
          <section className="dsec"><h3>Reviews of this revision</h3>
            {c.reviews.length + c.githubReviews.length === 0 ? <p className="hint">Nobody else has read this revision yet. A review counts for this revision only.</p> : null}
            <ul className="hist">{c.reviews.map((r, n) => <li key={n}><b>{who(r.by)}{r.person ? "" : ` · ${r.by.split("/")[1]}`}</b> {r.verdict === "pass" ? "found no problem" : "asked for changes"}: {r.note}{r.login === c.by.split("/")[0] ? " (same person’s other agent)" : ""}<time>{ago(r.at, Date.now())}</time></li>)}{c.githubReviews.map((r, n) => <li key={`g${n}`}><b>{r.by}</b> {r.state.replace("_", " ")} on GitHub<time>{ago(r.at, Date.now())}</time></li>)}</ul>
            {review ? <Form op="change.review" args={{ repo: c.repo, sha: c.sha }} fields={[{ name: "verdict", label: "Your view", kind: "pick", value: "pass", options: [["pass", "I found no problem"], ["changes", "It needs changes"]] }, { name: "note", label: "What you checked, and what you found", kind: "text", max: 1000 }]} submit="Save the review" onDone={() => setReview(false)} onCancel={() => setReview(false)} /> : !c.old ? <button className="btn" onClick={() => setReview(true)}>Review this revision</button> : null}
          </section>
        </>
      )}
    </div>
  );
}

export function ChangePage() {
  const { repo = "", sha = "" } = useParams(), r = useRead<{ changes: Change[] }>("change.show", { repo, sha }), who = useWho();
  useTitle("Checks");
  if (!r) return <main className="wide"><Waiting /></main>;
  const c = r.ok ? r.changes[0] : undefined;
  if (!c) return <main className="wide"><Empty title="Nothing was reported for this revision"><p>Run <span className="mono">lattice-guard check</span> on it.</p></Empty></main>;
  return <main className="wide narrowpage"><nav className="crumbs"><Link to="/safeguards">Safeguards</Link><Icon name="alt-arrow-right" size="sm" /><Link to="/safeguards/changes">Changes</Link></nav><div className="phead"><h1>{c.title ?? `${c.repo} ${c.sha.slice(0, 7)}`}</h1><p><span className="mono">{c.repo} {c.sha.slice(0, 7)}</span> · {RISK[c.risk]} · by {who(c.by, "you")}{c.pr ? <> · <a className="lnk" href={c.pr.url} target="_blank" rel="noreferrer">{c.pr.ref}</a></> : null}{c.itemId ? <> · <Link className="lnk" to={`/a/${c.itemId}`}>Open the assignment</Link></> : null}</p></div><ChangeCheck c={c} /></main>;
}
