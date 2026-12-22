import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CLOSE, closeness } from "../../convex/lib/similar";
import { useAct, useBusy, useRead } from "./ops";
import type { ItemView } from "./bits";
import { useApp, useWho } from "./ctx";
import { Kbd } from "./ui";

export interface NewDefaults { title?: string; project?: string; milestone?: string; repo?: string }

/** Says what should exist. Everything else is optional, and similar work shows while typing. */
export function NewAssignment({ defaults, onClose, repos }: { defaults: NewDefaults; onClose: () => void; repos: string[] }) {
  const act = useAct(), nav = useNavigate(), who = useWho(), { viewer } = useApp(), [busy, run] = useBusy();
  const projects = useRead<{ projects: Array<{ id: string; name: string; status: string; repos?: string[] }> }>("project.list"), stack = useRead<{ items: ItemView[] }>("stack.list");
  const [v, setV] = useState({ title: defaults.title ?? "", project: defaults.project ?? "", size: "M", repo: defaults.repo ?? "", brief: "", after: "", mine: false });
  const [err, setErr] = useState<string | null>(null);
  const set = (x: Partial<typeof v>) => { setV((o) => ({ ...o, ...x })); setErr(null); };
  const open = (projects?.ok ? projects.projects : []).filter((p) => p.status === "active" || p.id === defaults.project), project = v.project || (open.length === 1 ? open[0]!.id : "");
  const items = stack?.ok ? stack.items : [];
  const like = useMemo(() => (v.title.trim().length < 6 ? [] : items.filter((i) => closeness({ title: v.title, repo: v.repo || undefined, labels: [] }, { title: i.title, repo: i.repo, labels: i.areas }) >= CLOSE).slice(0, 2)), [v.title, v.repo, items]);
  const submit = () => run(async () => {
    if (!v.title.trim()) { setErr("Say what should exist when it is done."); document.getElementById("n-title")?.focus(); return; }
    if (!project) { setErr(open.length ? "Choose a project." : "Start a project first."); document.getElementById("n-project")?.focus(); return; }
    const r = await act("item.add", { title: v.title.trim(), project, size: v.size, repo: v.repo.trim(), brief: v.brief.trim(), after: v.after ? [v.after] : undefined, milestone: project === defaults.project ? defaults.milestone : undefined, owner: v.mine ? viewer : undefined });
    if (!r.ok) { setErr(r.say ?? "It could not be added."); return; }
    onClose();
    nav(`/a/${r.id}`);
  });
  return (
    <form className="modal newitem" onSubmit={(e) => { e.preventDefault(); void submit(); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.repeat && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }}>
      <h2>New assignment</h2>
      <div className="fline"><label htmlFor="n-title">What should exist when it is done</label><input id="n-title" className="field" data-initial maxLength={160} autoComplete="off" value={v.title} onChange={(e) => set({ title: e.target.value })} /></div>
      {like.length ? <div className="alike" role="status"><p>This looks like work already on the list:</p>{like.map((i) => <button key={i.id} type="button" onClick={() => { onClose(); nav(`/a/${i.id}`); }}><b>#{i.n} {i.title}</b><span>{i.owner ? who(i.owner) : "Free"}</span></button>)}</div> : null}
      <div className="fpair">
        <div className="fline"><label htmlFor="n-project">Project</label><select id="n-project" className="field" value={project} onChange={(e) => set({ project: e.target.value })}><option value="">Choose a project</option>{open.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
        <div className="fline"><span className="flabel" id="n-size">Size</span><div className="sizepick" role="group" aria-labelledby="n-size">{([["S", "Hours"], ["M", "A day or two"], ["L", "Longer"]] as const).map(([s, name]) => <button key={s} type="button" aria-pressed={v.size === s} aria-label={name} title={name} onClick={() => set({ size: s })}>{s}</button>)}</div></div>
      </div>
      <details className="fold"><summary>More: repository, details, what comes first</summary><div className="fold-in form">
        <div className="fline"><label htmlFor="n-repo">Repository</label><input id="n-repo" className="field" list="n-repos" autoComplete="off" value={v.repo} onChange={(e) => set({ repo: e.target.value })} /><datalist id="n-repos">{[...new Set([...(open.find((p) => p.id === project)?.repos ?? []), ...repos])].map((r) => <option key={r} value={r} />)}</datalist></div>
        <div className="fline"><label htmlFor="n-brief">What done looks like</label><textarea id="n-brief" className="field" rows={3} maxLength={4000} value={v.brief} onChange={(e) => set({ brief: e.target.value })} /></div>
        <div className="fline"><label htmlFor="n-after">Starts after</label><select id="n-after" className="field" value={v.after} onChange={(e) => set({ after: e.target.value })}><option value="">It can start now</option>{items.map((i) => <option key={i.id} value={i.id}>#{i.n} {i.title}</option>)}</select></div>
        <label className="check"><input type="checkbox" checked={v.mine} onChange={(e) => set({ mine: e.target.checked })} />I am responsible for it</label>
      </div></details>
      {err ? <p className="errline" role="alert">{err}</p> : <p className="hint">It goes to the end of the list. {v.mine ? "Your agent takes it when it is free." : "Any agent can take it."}</p>}
      <div className="btnrow"><button className="btn primary" aria-disabled={busy}>Add it<Kbd k="⌘↵" /></button><button type="button" className="btn ghost" onClick={onClose}>Cancel<kbd>Esc</kbd></button></div>
    </form>
  );
}
