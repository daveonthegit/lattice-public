// Long lists, all in one way: the first part comes with the page, the rest a
// press at a time, and every list says how much of it is on the screen.
// Searching goes through all of it, not only through what is shown.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { fit } from "../../convex/lib/similar";
import type { Ref } from "./bits";
import { useRead, useSteady, type Reply } from "./ops";
import { Icon } from "./ui";

type Args = Record<string, unknown>;
/** How many rows one more press brings. */
const NEXT = 100;
/** A native select stays easy to use up to here. Above it, typing finds the entry. */
const FEW = 30;
/** So many people, projects or repositories stand in the sidebar by name. More have a page of their own. */
export const BY_NAME = 6;

export interface Parts<T> {
  rows: T[]; /** Undefined for a record nobody counted. */ total?: number; more: boolean; busy: boolean; show: () => void;
  /** The first answer, for what comes beside the rows. */ first?: Reply; /** The last answer: how far back it looked. */ last?: Reply;
  /** Has to be drawn somewhere: it asks for the parts after the first. */ loaders: ReactNode;
}

// Coming back to a page shows as much of its list as before.
const kept = new Map<string, { n: number; at: number }>();
const MINUTES = 10 * 60_000;

/** Reads a list that comes in parts. All parts stay current; each begins where the one before ends. */
export function useParts<T extends { id: string }>(op: string, args: Args, pick: (r: Reply) => T[], how: { first?: Reply; on?: boolean } = {}): Parts<T> {
  const key = JSON.stringify([op, args]), given = how.first;
  const read = useRead(op, args, how.on !== false && !given), first = useSteady(given ?? read);
  const was = kept.get(key), [state, set] = useState<{ key: string; n: number; got: Array<Reply | undefined> }>({ key, n: was && Date.now() - was.at < MINUTES ? was.n : 0, got: [] });
  // Other words or another filter begin at the top again.
  const mine = state.key === key ? state : { key, n: 0, got: [] };
  const hear = useCallback((k: string, at: number, r: Reply) => set((s) => { if (s.key !== k || s.got[at] === r) return s; const got = [...s.got]; got[at] = r; return { ...s, got }; }), []);
  const show = useCallback(() => set((s) => { const n = (s.key === key ? s.n : 0) + 1; kept.set(key, { n, at: Date.now() }); return s.key === key ? { ...s, n } : { key, n, got: [] }; }), [key]);
  const chain: Reply[] = [], loaders: ReactNode[] = [];
  if (first) chain.push(first);
  for (let n = 0; n < mine.n && chain.length === n + 1; n++) {
    const next = chain[n]!.ok ? chain[n]!.next : undefined;
    if (!next) break;
    loaders.push(<Loader key={`${key}${n}`} op={op} args={{ ...args, after: next, limit: NEXT }} k={key} at={n} hear={hear} />);
    if (mine.got[n]) chain.push(mine.got[n]!);
  }
  // While one part moves on by a row, the next may still begin with it.
  const seen = new Set<string>(), rows = chain.flatMap((r) => (r.ok ? pick(r) : [])).filter((x) => !seen.has(x.id) && !!seen.add(x.id));
  const last = chain.at(-1);
  return { rows, total: first?.ok ? (first.total as number | undefined) : undefined, more: !!last?.ok && !!last.next, busy: loaders.length >= chain.length || (!given && how.on !== false && !read && !!first), show, first, last, loaders: <>{loaders}</> };
}
function Loader({ op, args, k, at, hear }: { op: string; args: Args; k: string; at: number; hear: (k: string, at: number, r: Reply) => void }) {
  const r = useRead(op, args);
  useEffect(() => { if (r) hear(k, at, r); }, [r, k, at, hear]);
  return null;
}

/** Says how much of the list is here, and brings more. Nothing is said about a list that fits. */
export function More({ p, one, many = `${one}s`, older }: { p: Parts<unknown & { id: string }>; one: string; many?: string; /** For a record: “Load older”. */ older?: string }) {
  const [asked, setAsked] = useState(false), done = useRef<HTMLParagraphElement>(null), shown = p.rows.length, left = (p.total ?? shown) - shown;
  // The button goes away with the last part. The keyboard goes on from the line that says so.
  useEffect(() => { if (asked && !p.more && !p.busy && (document.activeElement ?? document.body) === document.body) done.current?.focus({ preventScroll: true }); }, [asked, p.more, p.busy]);
  const failed = p.last && !p.last.ok ? p.last.say : undefined;
  return (
    <>{p.loaders}{p.more || p.busy || asked || failed ? <div className="moreline">
      <p ref={done} tabIndex={-1} role="status">{failed ?? (p.total === undefined ? (p.more || p.busy ? `${shown} ${shown === 1 ? one : many} so far` : `All ${shown} ${shown === 1 ? one : many}`) : left > 0 ? `${shown} of ${p.total} ${p.total === 1 ? one : many}` : `All ${p.total} ${p.total === 1 ? one : many}`)}</p>
      {p.more || p.busy ? <button className="btn" aria-disabled={p.busy} onClick={() => { if (p.busy) return; setAsked(true); p.show(); }}>{p.busy ? "Loading…" : older ?? `Show ${Math.min(NEXT, left)} more`}</button> : null}
    </div> : null}</>
  );
}

/** The same for a list the page already has in full. */
export function useShown<T>(all: T[], n = 10, step = 50): [T[], ReactNode] {
  // What a link leads to may only be known once the rows are here, so more can be asked for later.
  const [asked, set] = useState(n), size = Math.max(asked, n), rows = all.length <= size + 2 ? all : all.slice(0, size), left = all.length - rows.length;
  return [rows, left > 0 ? <button className="more" onClick={() => set(size + step)}>{left > step ? `Show ${step} more of ${left}` : `Show ${left} more`}</button> : null];
}

/** The same, in the middle of a page that has many such lists. */
export function Some<T>({ all, n, step, children }: { all: T[]; n?: number; step?: number; children: (rows: T[]) => ReactNode }) {
  const [rows, rest] = useShown(all, n, step);
  return <>{children(rows)}{rest}</>;
}

/** Search words kept in the address, so that a link or the way back finds the same rows. */
export function useLook(name = "q"): { text: string; set: (x: string) => void; q: string } {
  const [params, setParams] = useSearchParams(), q = params.get(name) ?? "", [text, set] = useState(q), sent = useRef(q);
  useEffect(() => { if (q !== sent.current) { sent.current = q; set(q); } }, [q]);
  useEffect(() => {
    if (text.trim() === sent.current) return;
    const t = setTimeout(() => { sent.current = text.trim(); setParams((p) => { if (text.trim()) p.set(name, text.trim()); else p.delete(name); return p; }, { replace: true }); }, 180);
    return () => clearTimeout(t);
  }, [text, name, setParams]);
  return { text, set, q };
}
export function Look({ look, label }: { look: { text: string; set: (x: string) => void }; label: string }) {
  const box = useRef<HTMLInputElement>(null);
  return <div className="lookfor" role="search"><Icon name="magnifer" size="sm" /><input ref={box} type="search" className="field" aria-label={label} placeholder={label} autoComplete="off" value={look.text} onChange={(e) => look.set(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && look.text) { e.stopPropagation(); e.preventDefault(); look.set(""); } }} />{look.text ? <button type="button" className="btn ghost icon" aria-label="Clear the search" onClick={() => { look.set(""); box.current?.focus(); }}><Icon name="close" size="sm" /></button> : null}</div>;
}
export const NoMatch = ({ q, onClear }: { q: string; onClear: () => void }) => <div className="blank"><h2>Nothing matches “{q}”</h2><p>All of the list was searched, not only what was shown.</p><button className="btn" onClick={onClear}>Clear the search</button></div>;

// ---- choosing one out of many ------------------------------------------------------

interface Choice { value: string; name: string; side?: string }
/** A field that narrows a long list while typing. Arrow keys, Enter and Escape work as in a select. */
export function Picker({ id, label, name, placeholder, choices, total, q, setQ, onPick, waiting, open: start, onClose }: {
  id?: string; label: string; /** What is chosen now. */ name?: string; placeholder: string; choices: Choice[]; total: number; q: string; setQ: (x: string) => void; onPick: (v: string) => void; waiting?: boolean; /** Open it at once. */ open?: boolean; onClose?: () => void;
}) {
  const own = useId(), [open, setOpen] = useState(!!start), [at, setAt] = useState(0), box = useRef<HTMLDivElement>(null);
  useEffect(() => { setAt(0); }, [q]);
  useEffect(() => { box.current?.querySelector(`[id="${own}${at}"]`)?.scrollIntoView({ block: "nearest" }); }, [at, own]);
  const shut = () => { setOpen(false); setQ(""); onClose?.(); };
  const take = (c?: Choice) => { if (!c) return; shut(); onPick(c.value); };
  return (
    <div className="picker" ref={box} onBlur={(e) => { if (open && !e.currentTarget.contains(e.relatedTarget)) shut(); }}>
      <input id={id} className="field" role="combobox" aria-label={id ? undefined : label} aria-expanded={open} aria-controls={`${own}l`} aria-autocomplete="list" aria-activedescendant={open && choices[at] ? `${own}${at}` : undefined} autoComplete="off" autoFocus={start} placeholder={name || placeholder} value={open ? q : name ?? ""}
        onFocus={() => { if (start) setOpen(true); }} onClick={() => setOpen(true)} onChange={(e) => { setOpen(true); setQ(e.target.value); }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (!open) setOpen(true); else setAt((n) => Math.max(0, Math.min(choices.length - 1, n + (e.key === "ArrowDown" ? 1 : -1)))); }
          else if (e.key === "Enter" && open) { e.preventDefault(); e.stopPropagation(); if (!waiting) take(choices[at]); }
          else if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); shut(); }
        }} />
      <Icon name="alt-arrow-down" size="sm" />
      {open ? <div className="pickbox"><ul role="listbox" id={`${own}l`} aria-label={label}>{choices.map((c, n) => <li key={c.value} id={`${own}${n}`} role="option" aria-selected={n === at} onPointerDown={(e) => e.preventDefault()} onClick={() => take(c)}><span>{c.name}</span>{c.side ? <small>{c.side}</small> : null}</li>)}</ul>
        <p role="status">{waiting ? "Searching…" : !choices.length ? `Nothing matches “${q}”.` : total > choices.length ? `${choices.length} of ${total}. Type to find the others.` : ""}</p></div> : null}
    </div>
  );
}

/** Any fixed set of options: a select while it is short, a search when it is long. */
export function Pick({ id, label, value, options, onPick, invalid }: { id?: string; label: string; value: string; options: Array<[string, string]>; onPick: (v: string) => void; invalid?: Args }) {
  const [q, setQ] = useState("");
  if (options.length <= FEW) return <select id={id} className="field" aria-label={id ? undefined : label} value={value} onChange={(e) => onPick(e.target.value)} {...invalid}>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>;
  const hits = q.trim() ? options.map((o) => ({ o, at: Math.min(fit(o[1], q), fit(o[0], q)) })).filter((x) => x.at < 9).sort((a, b) => a.at - b.at).map((x) => x.o) : options;
  return <Picker id={id} label={label} name={value ? options.find(([k]) => k === value)?.[1] : undefined} placeholder={options[0]?.[0] === "" ? options[0][1] : label} choices={hits.slice(0, FEW).map(([k, l]) => ({ value: k, name: l }))} total={hits.length} q={q} setQ={setQ} onPick={onPick} />;
}

type FoundItem = Ref & { repo?: string };
export type FewItems = (Reply & { items: FoundItem[]; total: number }) | undefined;
/** Open work for a select, when there is little enough of it. Asked for once for many fields. */
export const useFewItems = (on = true, project?: string) => useRead<{ items: FoundItem[]; total: number }>("item.find", { limit: FEW, ...(project ? { project } : {}) }, on) as FewItems;
const named = (i: FoundItem) => `${i.n ? `#${i.n} ` : ""}${i.title}`;

/** One open assignment, out of three or out of three thousand. */
export function ItemPick({ id, label, empty, value = "", onPick, repo, project, not, few, also = [], invalid }: {
  id?: string; label: string; /** What stands there while nothing is chosen. */ empty: string; value?: string; onPick: (id: string, title?: string) => void; /** This repository first. */ repo?: string; /** Only from this project. */ project?: string; not?: string; few?: FewItems; also?: Array<[string, string]>; invalid?: Args;
}) {
  const own = useFewItems(!few, project), all = few ?? own, [q, setQ] = useState(""), [on, setOn] = useState(false), [name, setName] = useState(""), small = !!all?.ok && all.total <= FEW;
  const fresh = useRead<{ items: FoundItem[]; total: number }>("item.find", { q: q.trim(), limit: 20, ...(repo ? { repo } : {}), ...(project ? { project } : {}), ...(not ? { not } : {}) }, on && !small), hits = useSteady(fresh);
  // Closing the search gives the keyboard back to the field it opened from.
  const field = useRef<HTMLButtonElement>(null), was = useRef(false);
  useEffect(() => { if (was.current && !on && (document.activeElement ?? document.body) === document.body) field.current?.focus({ preventScroll: true }); was.current = on; }, [on]);
  const take = (v: string) => { const i = hits?.ok ? hits.items.find((x) => x.id === v) : undefined; setName(i ? named(i) : ""); setOn(false); onPick(v, i?.title); };
  if (!all) return <select id={id} className="field" aria-label={id ? undefined : label} disabled><option>Loading…</option></select>;
  if (small) {
    const items = all.items.filter((i) => i.id !== not), near = repo ? items.filter((i) => i.repo === repo) : [], rest = items.filter((i) => !near.includes(i)), row = (i: FoundItem) => <option key={i.id} value={i.id}>{named(i)}</option>;
    return <select id={id} className="field" aria-label={id ? undefined : label} value={value} onChange={(e) => onPick(e.target.value, items.find((i) => i.id === e.target.value)?.title)} {...invalid}><option value="">{empty}</option>{also.map(([k, l]) => <option key={k} value={k}>{l}</option>)}{near.length ? <><optgroup label={repo}>{near.map(row)}</optgroup>{rest.length ? <optgroup label="Other repositories">{rest.map(row)}</optgroup> : null}</> : rest.map(row)}</select>;
  }
  if (!on) return <button ref={field} type="button" id={id} className="field pickbtn" aria-label={id ? undefined : label} aria-haspopup="listbox" onClick={() => setOn(true)}><span>{(value && name) || empty}</span><Icon name="alt-arrow-down" size="sm" /></button>;
  const found = hits?.ok ? hits.items : [], extra = q.trim() ? [] : also;
  return <Picker label={label} placeholder="Type words or a number" open choices={[...extra.map(([k, l]) => ({ value: k, name: l })), ...found.map((i) => ({ value: i.id, name: named(i), side: i.repo }))]} total={(hits?.ok ? hits.total : 0) + extra.length} waiting={!fresh} q={q} setQ={setQ} onPick={take} onClose={() => setOn(false)} />;
}
