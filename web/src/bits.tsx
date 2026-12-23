// Small parts the assignment, roadmap, knowledge and safeguard pages share.
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ItemView, Ref } from "../../convex/lib/ops/views";
import type { PageRef } from "../../convex/lib/ops/context";
import { useApp, useWho } from "./ctx";
import { age, avClass, initial } from "./format";
import { ItemPick, Pick } from "./lists";
import { useAct, useBusy, type Reply } from "./ops";
import { Icon } from "./ui";

export type { ItemView, PageRef, Ref };

export const pageUrl = (id: string) => `/knowledge/page/${encodeURIComponent(id)}`;
export const ago = (at: number, now: number) => { const a = age(at, now); return a === "now" ? "just now" : `${a} ago`; };
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const day = (at: number | string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
export const file = (path: string) => path.split("/").pop() ?? path;

export function Face({ login, size }: { login?: string; size?: "lg" }) {
  const { names = {} } = useApp();
  return login ? <span className={`avatar ${avClass(login)}${size ? " lg" : ""}`} aria-hidden="true">{initial(names[login] ?? login)}</span> : <span className="avatar nobody" aria-hidden="true" />;
}

const STAGE: Record<string, [string, number]> = { backlog: ["Not started", 0], ready: ["Not started", 0], in_progress: ["In progress", 2], blocked: ["Blocked", 2], in_review: ["In review", 3], done: ["Done", 4], dropped: ["Dropped", 0] };
export const stageName = (state: string) => STAGE[state]?.[0] ?? state;
export function Stage({ state, label = true }: { state: string; label?: boolean }) {
  const [name, n] = STAGE[state] ?? [state, 0];
  return <span className="stage"><span className="stagebar" aria-hidden="true">{[1, 2, 3, 4].map((k) => <i key={k} className={k < n || n === 4 ? "past" : k === n ? "now" : ""} />)}</span>{label ? <span>{name}</span> : <span className="sr-only">{name}</span>}</span>;
}

/** An agent and whether it was heard from lately. */
export function Agent({ i, now, long }: { i: ItemView; now: number; long?: boolean }) {
  if (!i.owner) return null;
  const word = { reporting: "reporting", away: "away", silent: "silent", none: "no agent yet" }[i.presence as string] ?? "";
  return (
    <span className="agent" title={i.presence === "away" ? "Away: no report in the last while, and nothing is wrong yet" : undefined}><span className={`dot d-${i.presence}`} aria-hidden="true" />
      <span className={i.agent ? "name" : ""}>{i.agent ?? "no agent yet"}</span>
      {long && i.agent && i.heardAt ? <span className="quiet">{i.presence === "silent" ? "silent for" : i.presence === "away" ? "away, reported" : "reported"} {age(i.heardAt, now) === "now" ? "just now" : `${age(i.heardAt, now)}${i.presence === "silent" ? "" : " ago"}`}</span> : i.agent ? <><span className="sr-only">, {word}{i.heardAt ? "," : ""}</span>{i.heardAt ? <span className="quiet heard" title="Last report">{age(i.heardAt, now)}</span> : null}</> : null}
    </span>
  );
}

export function ItemLink({ r, children }: { r: { id: string; n?: number | null; title: string }; children?: ReactNode }) {
  const { workAt = "/a/" } = useApp();
  return <Link className="ilink" to={`${workAt}${r.id}`}>{children ?? <>{r.n && workAt === "/a/" ? <span className="num">#{r.n}</span> : null} {r.title}</>}</Link>;
}

const STATUS: Record<PageRef["status"], [string, string]> = {
  verified: ["Verified", "check-circle"], inferred: ["Worked out", "lightbulb-minimalistic"], proposed: ["Not checked", "question-circle"], stale: ["May be out of date", "history"], superseded: ["Replaced", "refresh"],
};
export function Trust({ p, always }: { p: Pick<PageRef, "status" | "why">; always?: boolean }) {
  const [name, icon] = STATUS[p.status];
  if (p.status === "verified" && !always) return null;
  return <span className={`trust t-${p.status}`} title={p.why}><Icon name={icon} size="sm" />{name}</span>;
}
const KIND: Record<string, string> = { setup: "Setup", commands: "Commands", architecture: "How it fits", conventions: "Conventions", owners: "Who to ask", decision: "Decision", guide: "Guide", handbook: "Handbook", lesson: "Lesson", article: "Article" };
export const kindName = (k: string) => KIND[k] ?? k;

/** One page in a list: what it is, how long it takes, and whether to trust it. */
export function PageRow({ p, because, done, lead, extra }: { p: PageRef; because?: string; done?: boolean; lead?: boolean; extra?: ReactNode }) {
  return (
    <Link className="prow" to={pageUrl(p.id)}>
      <span className="pt">{p.title}</span>
      {lead && p.lead ? <span className="pl">{p.lead}</span> : null}
      <span className="pm">{because ? <span className="why">{because}</span> : <span>{kindName(p.kind)}{p.repo ? <> · <span className="mono">{p.repo}</span></> : null}</span>}<span>{p.minutes} min</span>{done ? <span className="trust t-verified"><Icon name="check-read" size="sm" />Read</span> : null}<Trust p={p} />{extra}</span>
    </Link>
  );
}

export function Fold({ title, side, open, children }: { title: ReactNode; side?: ReactNode; open?: boolean; children: ReactNode }) {
  return <details className="fold" open={open}><summary><Icon name="alt-arrow-right" size="sm" /><span>{title}</span>{side !== undefined ? <span className="side-n">{side}</span> : null}</summary><div className="fold-in">{children}</div></details>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="blank"><h2>{title}</h2>{children}</div>;
}
/** The shape of what is coming, so nothing jumps when it arrives. */
export function Waiting({ rows = 5, label = "Loading" }: { rows?: number; label?: string }) {
  return <div className="waiting" role="status" aria-label={label}>{Array.from({ length: rows }, (_, n) => <div key={n}><i style={{ width: `${58 - (n % 3) * 9}%` }} /><i style={{ width: `${34 + (n % 2) * 8}%` }} /></div>)}</div>;
}
export function Missing({ r, what, back = ["/", "Back to Now"] }: { r: Reply; what: string; back?: [to: string, label: string] }) {
  return <main className="wide"><div className="blank"><h1>This {what} cannot be shown</h1><p>{r.say ?? "It does not exist, or GitHub has not confirmed that you may open it."}</p><Link className="btn" to={back[0]}>{back[1]}</Link></div></main>;
}

// ---- forms -------------------------------------------------------------------

export interface Field {
  name: string; label: string; kind?: "line" | "text" | "person" | "item" | "pick" | "lines" | "date" | "check"; hint?: string; optional?: boolean; value?: string; options?: Array<[string, string]>; max?: number;
}

/** A short form for one action. It stays open, with what was typed, until the action worked. */
export function Form({ op, args = {}, fields, submit, onDone, onCancel, danger, people = [], not, map }: {
  op: string; args?: Record<string, unknown>; fields: Field[]; submit: string; onDone: (r: Reply) => void; onCancel?: () => void; danger?: boolean; people?: string[]; /** Never offered as an assignment to choose. */ not?: string; map?: (v: Record<string, unknown>) => Record<string, unknown>;
}) {
  const act = useAct(), who = useWho(), id = useId();
  const [busy, run] = useBusy();
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.name, f.value ?? ""])));
  const [err, setErr] = useState<{ name?: string; text: string } | null>(null);
  const set = (name: string, x: string) => { setV((o) => ({ ...o, [name]: x })); setErr(null); };
  const send = () => run(async () => {
    const empty = fields.find((f) => !f.optional && f.kind !== "check" && !v[f.name]?.trim());
    if (empty) { setErr({ name: empty.name, text: empty.kind === "person" ? "Choose a person." : empty.kind === "item" ? "Choose an assignment." : empty.kind === "pick" && empty.options?.[0] && !empty.options[0][0] ? `${empty.options[0][1]}.` : `Fill in “${empty.label}”.` }); document.getElementById(`${id}${empty.name}`)?.focus(); return; }
    const given: Record<string, unknown> = Object.fromEntries(fields.flatMap((f): Array<[string, unknown]> => {
      const x = v[f.name]?.trim() ?? "";
      if (f.kind === "check") return x ? [[f.name, true]] : [];
      if (f.kind === "lines") return x || f.value ? [[f.name, x.split("\n").map((l) => l.trim()).filter(Boolean)]] : [];
      return x ? [[f.name, x]] : [];
    }));
    const r = await act(op, { ...args, ...(map ? map(given) : given) });
    if (r.ok) onDone(r); else setErr({ text: r.say ?? "That did not work." });
  });
  // Grey until everything needed is there. Pressing it then says what is missing.
  const short = fields.some((f) => !f.optional && f.kind !== "check" && !v[f.name]?.trim());
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); void send(); }} onKeyDown={(e) => { if (e.key === "Escape" && onCancel) { e.stopPropagation(); onCancel(); } if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }}>
      {fields.map((f, n) => {
        const fid = `${id}${f.name}`, wrong = { "aria-invalid": err?.name === f.name || undefined, "aria-describedby": [err?.name === f.name && `${fid}e`, f.hint && `${fid}h`].filter(Boolean).join(" ") || undefined }, common = { id: fid, className: "field", value: v[f.name], autoFocus: n === 0, ...wrong, onChange: (e: { target: { value: string } }) => set(f.name, e.target.value) };
        if (f.kind === "check") return <label key={f.name} className="check"><input type="checkbox" checked={!!v[f.name]} onChange={(e) => set(f.name, e.target.checked ? "yes" : "")} />{f.label}</label>;
        return (
          <div key={f.name} className="fline">
            <label htmlFor={fid}>{f.label}{f.optional ? <span className="quiet"> (optional)</span> : null}</label>
            {f.kind === "text" || f.kind === "lines" ? <textarea {...common} rows={f.kind === "lines" ? 3 : 2} maxLength={f.max} />
              : f.kind === "person" ? <Pick id={fid} label={f.label} value={v[f.name]!} options={[["", "Choose a person"], ...people.map((p): [string, string] => [p, who(p, false)])]} onPick={(x) => set(f.name, x)} invalid={wrong} />
              : f.kind === "item" ? <ItemPick id={fid} label={f.label} empty="Choose an assignment" value={v[f.name]} not={not} onPick={(x) => set(f.name, x)} invalid={wrong} />
              : f.kind === "pick" ? <Pick id={fid} label={f.label} value={v[f.name]!} options={f.options!} onPick={(x) => set(f.name, x)} invalid={wrong} />
              : <input {...common} type={f.kind === "date" ? "date" : "text"} maxLength={f.max} autoComplete="off" />}
            {err?.name === f.name ? <p id={`${fid}e`} className="errline" role="alert">{err.text}</p> : null}
            {f.hint ? <p id={`${fid}h`} className="hint">{f.hint}</p> : null}
          </div>
        );
      })}
      {err && !err.name ? <p className="errline" role="alert">{err.text}</p> : null}
      <div className="btnrow"><button type="submit" className={`btn ${short ? "short" : danger ? "warnbtn" : "primary"}`} aria-disabled={busy}>{submit}</button>{onCancel ? <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button> : null}</div>
    </form>
  );
}

/** A button that runs one action. */
export function Do({ op, args, children, kind = "", undo, onDone, label }: { op: string; args?: Record<string, unknown>; children: ReactNode; kind?: string; undo?: { op: string; args: Record<string, unknown> }; onDone?: (r: Reply) => void; label?: string }) {
  const act = useAct(), [busy, run] = useBusy();
  return <button type="button" className={`btn ${kind}`} aria-label={label} aria-disabled={busy} onClick={(e) => { e.stopPropagation(); void run(async () => { const r = await act(op, args, { undo }); if (r.ok) onDone?.(r); }); }}>{children}</button>;
}
