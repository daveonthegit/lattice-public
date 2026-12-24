// What stands between finished work and its merge, and who may decide it. The
// lines come from the server word for word; an agent that asks gets the same.
import type { MergeLine, MergeView } from "../../convex/lib/merging";
import { ago, Do, Fold, type ItemView } from "./bits";
import { useApp, useNamed, useWho, useWhose } from "./ctx";
import { useAct, useBusy } from "./ops";
import { Icon } from "./ui";

const LINE: Record<MergeLine["state"], [tone: string, icon: string, says: string]> = { ok: ["ok", "check", "In order"], wait: ["none", "hourglass", "Not there yet"], failed: ["bad", "close", "Stops the merge"], person: ["warn", "user-circle", "A person decides"] };
function Lines({ lines }: { lines: MergeLine[] }) {
  const named = useNamed();
  return <ul>{lines.map((l) => { const [tone, icon, says] = LINE[l.state]; return <li key={l.id} data-line={l.id}><span className={`pmark ${tone}`} title={says}><Icon name={icon} size="sm" /><span className="sr-only">{says}: </span></span><div><b>{l.name}</b><p>{named(l.text)}</p></div></li>; })}</ul>;
}
/** The proof stands right above, and which version it is about is only news when something is wrong with it. */
const worth = (m: MergeView, parts: boolean) => m.lines.filter((l) => l.state !== "ok" || (l.id !== "version" && !(l.id === "proof" && parts)));

export function Merging({ m, i, now, parts }: { m: MergeView; i: ItemView; now: number; /** Each part has its own proof above this. */ parts: boolean }) {
  const { viewer } = useApp(), who = useWho(), whose = useWhose(), pr = <a className="lnk" href={m.url} target="_blank" rel="noreferrer">{m.ref}</a>, at = <span className="mono">{m.sha.slice(0, 7)}</span>;
  if ("merged" in m && m.merged) {
    const { by, at: when, under, allowedBy, agent } = m.merged;
    return <section className="proof merging" aria-labelledby="merging"><h3 id="merging">How it was merged</h3>
      <p className="proofsay">{pr} at {at}{by ? <>, by {who(by, "you")} on GitHub</> : null}, {ago(when, now)}. {under ? under === "rules" ? <>The rules of {m.project} allowed {agent ? `${whose(agent, true)} ${agent.split("/")[1]}` : "an agent"} to merge this version.</> : <>{who(allowedBy)} allowed {agent ? `${whose(agent, true)} ${agent.split("/")[1]}` : "an agent"} to merge this version.</> : "No agent asked Lattice about this version, so nothing was checked here before the merge."}</p>
      {m.lines.length ? <Fold title="What was in order then"><Lines lines={m.lines} /></Fold> : null}
      <p className="proofsay">To take it back, open {pr} on GitHub and choose Revert.</p></section>;
  }
  const verdict = "verdict" in m ? m.verdict : "wait", yes = "allowedBy" in m ? m.allowedBy : undefined, mine = i.owner === viewer, agent = i.agent ? `${mine ? "your" : `${who(i.owner, false)}’s`} ${i.agent}` : undefined;
  const [title, says] = verdict === "merge" ? ["Ready to merge", yes ? `${who(yes)} let ${agent ?? "the agent"} merge this version.` : `${agent ? agent[0]!.toUpperCase() + agent.slice(1) : "The agent"} may merge this version by itself.`]
    : verdict === "person" ? ["Waits for a person to merge it", "Everything that can be checked has passed. What is left is a decision."]
    : verdict === "wait" ? ["Before it can merge", "Something is still missing, so nobody should merge it yet."] : ["This version must not merge", "Something failed. A new version is checked again from the start."];
  return (
    <section className="proof merging" aria-labelledby="merging"><h3 id="merging">{title}</h3><p className="proofsay">{says} It is {pr} at {at}.</p>
      <Lines lines={worth(m, parts)} />
      {verdict === "person" ? <div className="btnrow">{agent ? <Do op="merge.allow" args={{ item: i.id, sha: m.sha, ...("shown" in m ? m.shown : {}) }} kind="primary">Let {agent} merge it</Do> : null}<a className="btn" href={m.url} target="_blank" rel="noreferrer">Merge it on GitHub</a></div>
        : yes ? <div className="btnrow"><Do op="merge.allow" args={{ item: i.id, sha: m.sha, off: true }}>Take that back</Do></div> : null}
    </section>
  );
}

export interface Rules { agents: boolean; visible: boolean; review: boolean; by?: string; at?: number; lead?: string; mayAllow: boolean; /** Repositories the project got after agents were allowed. */ without?: string[] }
/** How finished work gets merged in one project, and the switches for it. */
export function MergeRules({ r, project, name, now }: { r: Rules; project: string; name: string; now: number }) {
  const act = useAct(), [busy, run] = useBusy(), who = useWho(), lead = r.lead ? who(r.lead, false) : "";
  const only = r.lead ? `Only ${lead}, who leads this project, can allow it.` : "Nobody leads this project. Whoever does can allow it.";
  // More freedom for agents comes from the lead. Taking it away is open to everyone.
  const rows: Array<{ key: "agents" | "visible" | "review"; title: string; says: string; on: boolean; /** Pressing it gives agents more. */ frees: boolean; needs?: string }> = [
    { key: "agents", title: "Agents merge finished work", says: "When it is proven, reviewed, and every required check has passed.", on: r.agents, frees: !r.agents },
    { key: "visible", title: "Also changes people can see", says: "Only with pictures from before and after.", on: r.visible, frees: !r.visible, needs: r.agents ? undefined : "First let agents merge finished work." },
    { key: "review", title: "Someone else reads it first", says: "A person or an agent that wrote no part of it.", on: r.review, frees: r.review },
  ];
  return (
    <section className="rules" aria-labelledby="rules"><h2 className="sech" id="rules">How work gets merged</h2>
      <p className="hint lead1">{r.agents ? `Agents merge finished work in ${name} by themselves.` : `A person merges everything in ${name}.`} These rules are for {name} only.{r.by && r.at ? ` Last changed by ${who(r.by, "you")} ${ago(r.at, now)}.` : ""}</p>
      <ul className="autos">{rows.map((x) => { const off = x.needs ?? (x.frees && !r.mayAllow ? only : undefined); return (
        <li key={x.key}><div><b id={`mr-${x.key}`}>{x.title}</b><p>{x.says}</p>{off ? <span className="quiet small" id={`mw-${x.key}`}>{off}</span> : null}</div>
          <button role="switch" aria-checked={x.on} aria-labelledby={`mr-${x.key}`} aria-describedby={off ? `mw-${x.key}` : undefined} className="switch" disabled={!!off} aria-disabled={busy || !!off} onClick={() => void run(() => act("merge.rules", { project, [x.key]: !x.on }))}><i /></button></li>); })}</ul>
      {r.without?.length ? <p className="hint">Not in {r.without.map((x, n) => <span key={x}>{n ? ", " : ""}<span className="mono">{x}</span></span>)}, which {r.without.length === 1 ? "was" : "were"} not covered when this was allowed. {r.mayAllow ? <Do op="merge.rules" args={{ project, agents: true }} kind="sm">Allow it there too</Do> : null}</p> : null}
      <h3>Always needed</h3>
      <ul className="always">
        <li><Icon name="check" size="sm" /><span>Each thing that must work is shown on the version that merges. What nobody could check is named, and a person decides about it.</span></li>
        <li><Icon name="check" size="sm" /><span>Every check GitHub requires has passed on that version. A failed check or a newer version stops the merge for everyone.</span></li>
        <li><Icon name="user-circle" size="sm" /><span>Stored data, security, releases and everything marked as risky always ask a person.</span></li>
      </ul>
    </section>
  );
}
