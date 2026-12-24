// Who has the work while nobody is watching: what will start it, whether its
// agent can be reached, and who had it before. An agent that is kept ready
// checks in, so for that one the page knows; of any other it only knows the
// last report. Nothing here says that work started before it did.
import { ago, day, Do, Fold, type ItemView } from "./bits";
import { useApp, useWho, useWhose } from "./ctx";
import { clock, copyText } from "./format";
import { Icon } from "./ui";

export interface Attempt { by: string; runner?: string; from: number; to: number; how: "finished" | "handed" | "stopped" | "quiet" | "moved"; why?: string; next?: string; movedAt?: number; branch?: string; sha?: string; last?: string }

/** "Jordan’s codex", "Your claude", or the person when they did it without an agent. */
export function useAgent() {
  const who = useWho(), whose = useWhose();
  return (actor: string, small?: boolean): string => { const agent = actor.split("/")[1]; return agent && agent !== "web" ? `${whose(actor, small)} ${agent}` : who(actor, small ? "you" : "You"); };
}

/** What will start work that no agent is on, for a row and for the work itself. Nothing when nobody keeps an agent ready. */
export function useStart() {
  const whose = useWhose();
  return (i: ItemView, now: number): { there: boolean; name: string; agent: string; seen: string; line: string } | null => {
    const s = i.start;
    if (!s?.agent || (s.how !== "soon" && s.how !== "waiting")) return null;
    const agent = `${whose(s.login, true)} ${s.agent}`, name = `${whose(s.login)} ${s.agent}`, seen = ago(s.at!, now);
    return { there: s.how === "soon", name, agent, seen, line: s.how === "waiting" ? `for ${agent}, last seen ${seen}` : `${name} starts it${s.busy ? " after its present work" : " by itself"}` };
  };
}

const today = (at: number, now: number) => new Date(at).toDateString() === new Date(now).toDateString();
/** One plain line about the last change of hands. It stays for as long as the one who took it has it. */
export function Moved({ i, attempts, now }: { i: ItemView; attempts: Attempt[]; now: number }) {
  const agent = useAgent(), last = attempts[0], at = last?.movedAt ?? last?.to, holder = i.owner && `${i.owner}/${i.agent ?? "web"}`;
  if (!last || !at || !last.next || last.next !== holder || last.next === last.by || !["quiet", "moved", "handed"].includes(last.how)) return null;
  const from = last.next.split("/")[0] === last.by.split("/")[0], before = agent(last.by, true), time = today(at, now) ? `at ${clock(at)}` : `on ${day(at)}`;
  return <p className="tookover"><Icon name="refresh" size="sm" /><span>{agent(last.next)} {last.how === "handed" ? `got this from ${before}` : `took this over from ${before}`} {time}.{last.how === "quiet" ? ` ${agent(last.by)} was not reachable.` : last.why && !from ? ` Reason: ${last.why}` : ""}{i.earlier?.alone ? " It stops when it checks in next." : ""}</span></p>;
}

const ENDED: Record<Attempt["how"], string> = { finished: "Finished its part", handed: "Handed it over", stopped: "Stopped before the end", quiet: "Could not be reached any more", moved: "Someone else took it" };
/** Everyone who had it before and what each left. Nothing of it is lost when work changes hands. */
export function Attempts({ rows, now }: { rows: Attempt[]; now: number }) {
  const agent = useAgent();
  if (!rows.length) return null;
  return <Fold title="Who had it before" side={rows.length}><ol className="tries">{rows.map((t, n) => <li key={n}><b>{agent(t.by)}</b><time>{today(t.from, now) ? "" : `${day(t.from)}, `}{clock(t.from)} to {today(t.to, t.from) ? "" : `${day(t.to)}, `}{clock(t.to)}</time>
    <p>{ENDED[t.how]}{t.how !== "moved" && t.why && t.how !== "quiet" ? `. ${t.why}` : ""}</p>{t.last ? <p className="leftby">Last: {t.last}</p> : null}
    {t.branch ? <small><span className="mono">{t.branch}</span>{t.sha ? <> at <span className="mono">{t.sha.slice(0, 7)}</span></> : null}</small> : null}</li>)}</ol></Fold>;
}

/** The command that keeps an agent ready on one machine. */
export function KeepReady({ project }: { project: string }) {
  const { toast } = useApp(), text = `lattice watch --work "claude -p" --project ${project}`;
  return <div className="keepready"><p>Leave this running on the computer your agent works on. It takes what is ready, one thing at a time, and gives it back if it stops. It gets no access you do not have, and never merges.</p>
    <div className="copyline"><code>{text}</code><button className="btn" onClick={() => void copyText(text).then((ok) => toast(ok ? "Copied. Run it where your agent works." : "Could not copy it."))}><Icon name="copy" size="sm" />Copy</button></div>
    <p className="hint">With another agent, put its own command between the quotes.</p></div>;
}

/** Several agents began and none finished. More of the same only costs, so a person decides. */
export function Stuck({ i }: { i: ItemView }) {
  const { viewer } = useApp();
  return <div className="note-card hot"><p className="nt"><Icon name="danger-triangle" />Agents tried {i.tries} times and none finished it</p><p>None starts again until someone decides. What each one left is below, under “Who had it before”. Often the request needs one more sentence.</p>
    <div className="btnrow"><Do op="item.unwait" args={{ id: i.id }} kind="primary">Let an agent try again</Do>{!i.owner || i.owner === viewer ? <Do op="item.byhand" args={{ id: i.id }}>I do it myself</Do> : null}</div></div>;
}
