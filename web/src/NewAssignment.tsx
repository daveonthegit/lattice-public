import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ItemPick, Pick } from "./lists";
import { useAct, useBusy, useRead, useSteady } from "./ops";
import type { ItemView } from "./bits";
import { useApp, useWho } from "./ctx";
import { Icon, Kbd } from "./ui";

export interface NewDefaults { title?: string; project?: string; milestone?: string; repo?: string }

export const projectId = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "project";

/** Says what should exist. Everything else is optional, and similar work shows while typing. */
export function NewAssignment({ defaults, onClose, repos, projects }: { defaults: NewDefaults; onClose: () => void; repos: string[]; projects?: Array<{ projectId: string; name: string; status: string; repos: string[] }> }) {
  const act = useAct(), nav = useNavigate(), who = useWho(), { viewer, workAt = "/a/" } = useApp(), [busy, run] = useBusy();
  const [v, setV] = useState({ title: defaults.title ?? "", project: defaults.project ?? "", size: "M", repo: defaults.repo ?? "", brief: "", after: "", mine: false, newProject: "" });
  const [err, setErr] = useState<string | null>(null), [at, setAt] = useState("");
  const set = (x: Partial<typeof v>) => { setV((o) => ({ ...o, ...x })); setErr(null); setAt(""); };
  // Said under the field it is about, and the field gets the focus.
  const miss = (field: string, say: string) => { setErr(say); setAt(field); document.getElementById(field)?.focus(); };
  const says = (field: string) => (at === field && err ? <p className="errline" id="n-err" role="alert">{err}</p> : null), told = (field: string) => (at === field ? { "aria-invalid": true, "aria-describedby": "n-err" } : {});
  const open = (projects ?? []).map((p) => ({ id: p.projectId, name: p.name, status: p.status, repos: p.repos })).filter((p) => p.status === "active" || p.id === defaults.project), own = v.project || (open.length === 1 ? open[0]!.id : "");
  const none = !!projects && !open.length;
  // The whole list is compared, not only the part of it some page has loaded.
  const [typed, setTyped] = useState({ title: v.title.trim(), repo: v.repo }), asks = v.title.trim().length >= 6;
  useEffect(() => { const t = setTimeout(() => setTyped({ title: v.title.trim(), repo: v.repo }), 180); return () => clearTimeout(t); }, [v.title, v.repo]);
  const found = useSteady(useRead<{ compared: number; near: Array<ItemView & { same: boolean }> }>("item.like", { title: typed.title, ...(typed.repo ? { repo: typed.repo } : {}) }, asks && typed.title.length >= 6));
  const close = asks && found?.ok ? found.near : [], like = close.filter((i) => i.same), nearby = like.length ? [] : close;
  const written = !!found?.ok && found.compared > 0 && v.title.trim().split(/\s+/).length > 2;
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
    nav(`${workAt}${r.id}`);
  });
  return (
    <form className="modal newitem" onSubmit={(e) => { e.preventDefault(); void submit(); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.repeat && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }}>
      <div className="mhead"><h2>New assignment</h2><button type="button" className="btn ghost icon" aria-label="Close" onClick={onClose}><Icon name="close" /></button></div>
      <div className="mbody"><div className="fline"><label htmlFor="n-title">What should exist when it is done</label><textarea id="n-title" className="field grow" rows={1} data-initial maxLength={160} autoComplete="off" value={v.title} onChange={(e) => set({ title: e.target.value.replace(/\n/g, " ") })} onKeyDown={(e) => { if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} {...told("n-title")} />{says("n-title")}</div>
      {like.length ? <div className="alike" role="status"><p>This looks like work already on the list.</p>{like.map((i) => <button key={i.id} type="button" onClick={() => { onClose(); nav(`${workAt}${i.id}`); }}><span className="btn">Open #{i.n}</span><span className="atitle"><b>{i.title}</b><small>{[i.owner ? who(i.owner) : "Free", i.waitsOn.length ? `waits for ${i.waitsOn.map((w) => (w.n ? `#${w.n}` : w.title)).join(", ")}` : ""].filter(Boolean).join(" · ")}</small></span></button>)}</div>
        : written ? <div className="hint nearby" role="status"><p>Only words are compared, so the same work under another name is not found. {nearby.length ? "Nearest:" : "Nothing on the list shares a word with this."}</p>{nearby.map((i) => <button key={i.id} type="button" className="lnkbtn" onClick={() => { onClose(); nav(`${workAt}${i.id}`); }}>#{i.n} {i.title}</button>)}</div> : null}
      <div className="fpair">
        <div className="fline"><label htmlFor="n-project">{none ? "First project" : "Project"}</label>{none ? <input id="n-project" className="field" maxLength={120} autoComplete="off" value={v.newProject} onChange={(e) => set({ newProject: e.target.value })} {...told("n-project")} /> : <Pick id="n-project" label="Project" value={project} options={[["", "Choose a project"], ...open.map((p): [string, string] => [p.id, p.name])]} onPick={(x) => set({ project: x })} invalid={told("n-project")} />}{says("n-project")}{near && at !== "n-project" ? <p className="hint">Same as #{near.n}</p> : null}</div>
        <div className="fline"><span className="flabel" id="n-size">Size</span><div className="sizepick" role="group" aria-labelledby="n-size">{([["S", "Hours"], ["M", "A day or two"], ["L", "Longer"]] as const).map(([s, name]) => <button key={s} type="button" aria-pressed={v.size === s} aria-label={name} title={name} onClick={() => set({ size: s })}>{s}</button>)}</div><p className="hint">{{ S: "Hours", M: "A day or two", L: "Longer" }[v.size]}</p></div>
      </div>
      <details className="fold" onToggle={(e) => { if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: "start" }); }}><summary>More: repository, details, what comes first</summary><div className="fold-in form">
        <div className="fline"><label htmlFor="n-repo">Repository</label>{known.length ? <Pick id="n-repo" label="Repository" value={v.repo} options={[["", "None, or not known yet"], ...known.map((r): [string, string] => [r, r])]} onPick={(x) => set({ repo: x })} /> : <input id="n-repo" className="field" autoComplete="off" value={v.repo} onChange={(e) => set({ repo: e.target.value })} />}</div>
        <div className="fline"><label htmlFor="n-brief">What done looks like</label><textarea id="n-brief" className="field" rows={3} maxLength={4000} value={v.brief} onChange={(e) => set({ brief: e.target.value })} /></div>
        <div className="fline"><label htmlFor="n-after">Starts after</label><ItemPick id="n-after" label="Starts after" empty="It can start now" value={v.after} repo={v.repo || undefined} onPick={(x) => set({ after: x })} /></div>
        <label className="check"><input type="checkbox" checked={v.mine} onChange={(e) => set({ mine: e.target.checked })} />I am responsible for it</label>
      </div></details>
      {none ? <p className="hint">A project gives assignments a goal and an order. You can change it later.</p> : null}</div>
      <div className="mfoot">{err && !at ? <p className="errline" role="alert">{err}</p> : <p className="hint">It goes to the end of the list. {v.mine ? "Your agent takes it when it is free." : "Any agent can take it."}</p>}<div className="btnrow"><button className={`btn${like.length ? "" : " primary"}`} aria-disabled={busy || !v.title.trim()}>{like.length ? "Add it anyway" : "Add it"}<Kbd k="⌘↵" /></button><button type="button" className="btn ghost" onClick={onClose}>Cancel<kbd>Esc</kbd></button></div></div>
    </form>
  );
}
