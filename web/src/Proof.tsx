// What was asked for and what has been shown of it. The ring around whoever has
// the work has one stretch for each part, so a list tells at a glance how much
// of each request is proved. It never says that anybody is at work right now.
import type { PartState } from "../../convex/lib/coverage";
import { ago, count, Face } from "./bits";
import { useWho, useWhose } from "./ctx";
import { Icon } from "./ui";

export interface ShownPart { n: number; text: string; where?: string; state: PartState; evidence?: { where: string; shows: string; ref?: string; left?: string; by: string; at: number; /** The commit it was seen on. */ sha?: string; /** Why nobody could check it. */ unchecked?: string; before?: string; after?: string } }
/** The only kind of link that is shown as one. Anything else an agent wrote is text. */
const PR = /^https:\/\/[a-z0-9.-]+\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)$/i;
/** Above this many parts, single stretches are too short to be told apart. */
const APART = 8;
const kind = (s: PartState) => (s === "shown" ? "is-shown" : s === "missing" ? "is-missing" : "is-unsure");
export const shownOf = (parts: PartState[]) => parts.filter((s) => s === "shown").length;
const inWords = (parts: PartState[]) => `${shownOf(parts)} of ${count(parts.length, "part")} shown`;

function Ring({ parts }: { parts: PartState[] }) {
  const R = 20, at = (deg: number) => { const a = ((deg - 90) * Math.PI) / 180; return `${(22 + R * Math.cos(a)).toFixed(2)} ${(22 + R * Math.sin(a)).toFixed(2)}`; };
  const arc = (from: number, to: number) => `M${at(from)}A${R} ${R} 0 ${to - from > 180 ? 1 : 0} 1 ${at(to)}`;
  if (parts.length > APART || parts.length === 1) {
    const part = shownOf(parts) / parts.length, unsure = parts.length === 1 && kind(parts[0]!) === "is-unsure";
    return <svg className="ring1" viewBox="0 0 44 44" aria-hidden="true"><circle className={unsure ? "is-unsure" : "is-missing"} cx="22" cy="22" r={R} />{part ? <circle className="is-shown" cx="22" cy="22" r={R} pathLength={1} strokeDasharray={`${part} 1`} transform="rotate(-90 22 22)" /> : null}</svg>;
  }
  const step = 360 / parts.length, gap = 11;
  return <svg className="ring1" viewBox="0 0 44 44" aria-hidden="true">{parts.map((s, n) => <path key={n} className={kind(s)} d={arc(n * step + gap, (n + 1) * step - gap)} />)}</svg>;
}

/** Who has it, and around them what is shown of what was asked for. An empty seat is free. */
export function Seat({ login, parts, big, there }: { login?: string; parts?: PartState[]; big?: boolean; /** Its agent checks in. The words beside it say so too. */ there?: boolean }) {
  return <span className={`seat${big ? " big" : ""}`} title={parts ? inWords(parts) : undefined}>{parts ? <Ring parts={parts} /> : null}<Face login={login} />{there ? <i className="there" aria-hidden="true" /> : null}{parts ? <span className="sr-only">{inWords(parts)}</span> : null}</span>;
}

const MARK: Record<PartState, [string, string]> = { shown: ["ok", "check"], missing: ["", ""], partial: ["warn", "hourglass"], wrong_place: ["warn", "map"], unclear: ["warn", "question-circle"], unchecked: ["warn", "eye-closed"] };
/** Every part of the request with what proves it, in the order it was asked for. */
export function Proof({ parts, now, closed, head }: { parts: ShownPart[]; now: number; closed: boolean; /** The newest commit that was reported. */ head?: string }) {
  const who = useWho(), whose = useWhose(), left = parts.length - shownOf(parts.map((p) => p.state)), gaps = parts.filter((p) => p.state === "unchecked").length;
  const by = (x: string) => { const agent = x.split("/")[1]; return agent && agent !== "web" ? `${whose(x)} ${agent}` : who(x); };
  return (
    <section className="proof" aria-labelledby="proof">
      <h3 id="proof">{left ? `${parts.length - left} of ${count(parts.length, "part")} shown${gaps ? `, ${gaps} not checked` : ""}` : parts.length === 1 ? "What was asked for is shown" : `All ${parts.length} parts shown`}</h3>
      {left && !closed ? <p className="proofsay">{gaps === left ? `Nobody could check ${gaps === 1 ? "one of them" : `${gaps} of them`}. That stays in sight here, also after a merge.` : "This stays open until each part you asked for is shown, in the place you asked for."}</p> : null}
      <ol>{parts.map((p) => {
        const e = p.evidence, [tone, icon] = MARK[p.state], pr = e?.ref ? PR.exec(e.ref) : null;
        return (
          <li key={p.n}>
            <span className={`pmark ${tone || "none"}`} aria-hidden="true">{icon ? <Icon name={icon} size="sm" /> : null}</span>
            <div>
              <b>{p.text}</b>{p.where && !p.text.startsWith(`${p.where}:`) ? <span className="pwhere">Asked for on {p.where}</span> : null}
              {e?.unchecked ? <p className="warnish">Not checked: {e.unchecked}</p> : e ? <p>{e.shows}</p> : <p className="quiet">Nothing shows this yet.</p>}
              {p.state === "partial" ? <p className="warnish">Still missing: {e?.left}</p> : p.state === "wrong_place" ? <p className="warnish">Shown on {e?.where}, which is not where it was asked for.</p> : p.state === "unclear" ? <p className="warnish">It is not clear that “{e?.where}” is the place that was meant.</p> : null}
              {e?.before && e.after ? <p className="pics"><a className="btn sm" href={e.before} target="_blank" rel="noreferrer" aria-label={`Before: ${p.text}`}>Before</a><a className="btn sm" href={e.after} target="_blank" rel="noreferrer" aria-label={`After: ${p.text}`}>After</a></p> : null}
              {e ? <small>{p.state === "wrong_place" || p.state === "unclear" || p.state === "unchecked" ? null : <>Seen on {e.where} · </>}{by(e.by)}, {ago(e.at, now)}{e.ref ? <> · {pr ? <a className="lnk" href={e.ref} target="_blank" rel="noreferrer">{pr[1]}#{pr[2]}</a> : <span className="mono">{e.ref}</span>}</> : null}{e.sha && head && e.sha !== head ? <> · at <span className="mono">{e.sha.slice(0, 7)}</span>, before the last commit</> : null}</small> : null}
            </div>
          </li>
        );
      })}</ol>
    </section>
  );
}
