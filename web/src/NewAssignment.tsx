import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CLOSE, closeness } from "../../convex/lib/similar";
import { useAct, useBusy, useRead } from "./ops";
import type { ItemView } from "./bits";
import { useApp, useWho } from "./ctx";
import { Icon, Kbd } from "./ui";

export interface NewDefaults { title?: string; project?: string; milestone?: string; repo?: string }

export const projectId = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "project";

/** Says what should exist. Everything else is optional, and similar work shows while typing. */
export function NewAssignment({ defaults, onClose, repos }: { defaults: NewDefaults; onClose: () => void; repos: string[] }) {
  const act = useAct(), nav = useNavigate(), who = useWho(), { viewer } = useApp(), [busy, run] = useBusy();
  const projects = useRead<{ projects: Array<{ id: string; name: string; status: string; repos?: string[] }> }>("project.list"), stack = useRead<{ items: ItemView[] }>("stack.list");
  const [v, setV] = useState({ title: defaults.title ?? "", project: defaults.project ?? "", size: "M", repo: defaults.repo ?? "", brief: "", after: "", mine: false, newProject: "" });
  const [err, setErr] = useState<string | null>(null), [at, setAt] = useState("");
  const set = (x: Partial<typeof v>) => { setV((o) => ({ ...o, ...x })); setErr(null); setAt(""); };
  // Said under the field it is about, and the field gets the focus.
  const miss = (field: string, say: string) => { setErr(say); setAt(field); document.getElementById(field)?.focus(); };
  const says = (field: string) => (at === field && err ? <p className="errline" id="n-err" role="alert">{err}</p> : null), told = (field: string) => (at === field ? { "aria-invalid": true, "aria-describedby": "n-err" } : {});
  const open = (projects?.ok ? projects.projects : []).filter((p) => p.status === "active" || p.id === defaults.project), own = v.project || (open.length === 1 ? open[0]!.id : "");
  const none = !!projects?.ok && !open.length;
  const items = stack?.ok ? stack.items : [];
  const close = useMemo(() => (v.title.trim().length < 6 ? [] : items.map((i) => ({ i, at: closeness({ title: v.title, repo: v.repo || undefined, labels: [] }, { title: i.title, repo: i.repo, labels: i.areas }) })).filter((x) => x.at > 0).sort((a, b) => b.at - a.at)), [v.title, v.repo, items]);
  const like = close.filter((x) => x.at >= CLOSE).slice(0, 2).map((x) => x.i), nearby = like.length ? [] : close.slice(0, 2).map((x) => x.i);
  const written = items.length > 0 && v.title.trim().split(/\s+/).length > 2;
  // Similar work is most likely in the same project; choosing another one always wins.
  const near = own ? undefined : like.find((i) => open.some((p) => p.id === i.projectId)), project = own || near?.projectId || "";
  const known = [...new Set([...(open.find((p) => p.id === project)?.repos ?? []), ...repos, ...(defaults.repo ? [defaults.repo] : [])])];
  const submit = () => run(async () => {
    if (!v.title.trim()) { miss("n-title", "Say what should exist when it is done."); return; }
    let into = project;
    if (none) {
      const name = v.newProject.trim();
      if (!name) { miss("n-project", "Name the project it belongs to."); return; }
      into = projectId(name);
      const p = await act("project.add", { id: into, name }, { quiet: true });
      if (!p.ok) { setErr(p.say ?? "The project could not be started."); return; }
    }
    if (!into) { miss("n-project", "Choose a project."); return; }
    const r = await act("item.add", { title: v.title.trim(), project: into, size: v.size, fresh: like.length ? true : undefined, repo: v.repo.trim(), brief: v.brief.trim(), after: v.after ? [v.after] : undefined, milestone: project === defaults.project ? defaults.milestone : undefined, owner: v.mine ? viewer : undefined });
    if (!r.ok) { setErr(r.say ?? "It could not be added."); return; }
    onClose();
    nav(`/a/${r.id}`);
  });
  return (
    <form className="modal newitem" onSubmit={(e) => { e.preventDefault(); void submit(); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.repeat && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }}>
      <div className="mhead"><h2>New assignment</h2><button type="button" className="btn ghost icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></div>
      <div className="mbody"><div className="fline"><label htmlFor="n-title">What should exist when it is done</label><textarea id="n-title" className="field grow" rows={1} data-initial maxLength={160} autoComplete="off" value={v.title} onChange={(e) => set({ title: e.target.value.replace(/\n/g, " ") })} onKeyDown={(e) => { if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} {...told("n-title")} />{says("n-title")}</div>
      {like.length ? <div className="alike" role="status"><p>This looks like work already on the list.</p>{like.map((i) => <button key={i.id} type="button" onClick={() => { onClose(); nav(`/a/${i.id}`); }}><span className="btn">Open #{i.n}</span><span className="atitle"><b>{i.title}</b><small>{[i.owner ? who(i.owner) : "Free", i.waitsOn.length ? `waits for ${i.waitsOn.map((w) => (w.n ? `#${w.n}` : w.title)).join(", ")}` : ""].filter(Boolean).join(" · ")}</small></span></button>)}</div>
        : written ? <div className="hint nearby" role="status"><p>Only words are compared, so the same work under another name is not found. {nearby.length ? "Nearest:" : "Nothing on the list shares a word with this."}</p>{nearby.map((i) => <button key={i.id} type="button" className="lnkbtn" onClick={() => { onClose(); nav(`/a/${i.id}`); }}>#{i.n} {i.title}</button>)}</div> : null}
      <div className="fpair">
        <div className="fline"><label htmlFor="n-project">{none ? "First project" : "Project"}</label>{none ? <input id="n-project" className="field" maxLength={120} autoComplete="off" value={v.newProject} onChange={(e) => set({ newProject: e.target.value })} {...told("n-project")} /> : <select id="n-project" className="field" value={project} onChange={(e) => set({ project: e.target.value })} {...told("n-project")}><option value="">Choose a project</option>{open.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}{says("n-project")}{near && at !== "n-project" ? <p className="hint">Same as #{near.n}</p> : null}</div>
        <div className="fline"><span className="flabel" id="n-size">Size</span><div className="sizepick" role="group" aria-labelledby="n-size">{([["S", "Hours"], ["M", "A day or two"], ["L", "Longer"]] as const).map(([s, name]) => <button key={s} type="button" aria-pressed={v.size === s} aria-label={name} title={name} onClick={() => set({ size: s })}>{s}</button>)}</div><p className="hint">{{ S: "Hours", M: "A day or two", L: "Longer" }[v.size]}</p></div>
      </div>
      <details className="fold" onToggle={(e) => { if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: "start" }); }}><summary>More: repository, details, what comes first</summary><div className="fold-in form">
        <div className="fline"><label htmlFor="n-repo">Repository</label>{known.length ? <select id="n-repo" className="field" value={v.repo} onChange={(e) => set({ repo: e.target.value })}><option value="">None, or not known yet</option>{known.map((r) => <option key={r} value={r}>{r}</option>)}</select> : <input id="n-repo" className="field" autoComplete="off" value={v.repo} onChange={(e) => set({ repo: e.target.value })} />}</div>
        <div className="fline"><label htmlFor="n-brief">What done looks like</label><textarea id="n-brief" className="field" rows={3} maxLength={4000} value={v.brief} onChange={(e) => set({ brief: e.target.value })} /></div>
        <div className="fline"><label htmlFor="n-after">Starts after</label><select id="n-after" className="field" value={v.after} onChange={(e) => set({ after: e.target.value })}><option value="">It can start now</option>{items.map((i) => <option key={i.id} value={i.id}>#{i.n} {i.title}</option>)}</select></div>
        <label className="check"><input type="checkbox" checked={v.mine} onChange={(e) => set({ mine: e.target.checked })} />I am responsible for it</label>
      </div></details>
      {none ? <p className="hint">A project gives assignments a goal and an order. You can change it later.</p> : null}</div>
      <div className="mfoot">{err && !at ? <p className="errline" role="alert">{err}</p> : <p className="hint">It goes to the end of the list. {v.mine ? "Your agent takes it when it is free." : "Any agent can take it."}</p>}<div className="btnrow"><button className={`btn${like.length ? "" : " primary"}`} aria-disabled={busy || !v.title.trim()}>{like.length ? "Add it anyway" : "Add it"}<Kbd k="⌘↵" /></button><button type="button" className="btn ghost" onClick={onClose}>Cancel<kbd>Esc</kbd></button></div></div>
    </form>
  );
}
