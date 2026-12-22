// One knowledge page: as deep as you want it, with where it came from, and a
// way to ask about, note or correct the very words you are looking at.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { ago, count, day, Do, Face, Fold, Form, ItemLink, kindName, PageRow, pageUrl, Trust, Waiting, type PageRef } from "../bits";
import { useApp, useWho } from "../ctx";
import { copyText } from "../format";
import { Markdown } from "../Markdown";
import { useAct, useBusy, useRead, useSteady, useTitle } from "../ops";
import { Icon } from "../ui";
import { Answer, VaultNav } from "./Vault";

type Depth = "overview" | "detailed" | "technical";
const DEPTH: Record<Depth, string> = { overview: "Overview", detailed: "Detailed", technical: "Technical" };
interface Note { id: string; by: string; quote: string; section?: string; text: string; shared: boolean; at: number; mine: boolean }
interface Page {
  page: PageRef & { path: string; article: boolean; by?: string; checkedBy?: string; checkedAt?: number; held: number; commit?: string; source?: string; projectId?: string };
  depth: Depth; depths: Array<{ depth: Depth; minutes: number }>; text: string; sections: Array<{ id: string; title: string; level: number }>;
  conflicts: Array<{ why: string; page: PageRef }>; replacedBy?: PageRef; cites: Array<PageRef & { changed: boolean }>; code: string[]; related: PageRef[];
  tasks: Array<{ id: string; title: string; n: number | null }>; notes: Note[]; me: { progress: number; finished: boolean; bookmarked: boolean; changedSince: boolean };
}
interface Picked { note?: Note; quote: string; section: string; x: number; y: number; below: boolean }
type Panel = { kind: "ask" | "note"; at: Picked } | null;

const saved = (): Depth => { try { const d = localStorage.getItem("lattice.depth"); return d && d in DEPTH ? (d as Depth) : "detailed"; } catch { return "detailed"; } };

export function ReaderPage() {
  const { id = "" } = useParams();
  return <Reader key={id} id={id} />;
}

function Reader({ id }: { id: string }) {
  const [depth, setDepth] = useState<Depth>(saved), r = useSteady(useRead<Page>("know.read", { page: id, depth })), act = useAct(), who = useWho();
  const body = useRef<HTMLDivElement>(null), [panel, setPanel] = useState<Panel>(null), [wrong, setWrong] = useState(false);
  const text = r?.ok ? r.text.replace(/^\s*#\s+.*\n+/, "") : "", ready = !!r?.ok;
  useTitle(r?.ok ? r.page.title : undefined);
  const { at: section, resume, dismiss, read } = useProgress(id, body, ready ? r.me : undefined, text, act, () => ready && r.depth === depth && setDepth("technical"));
  useMarks(body, ready ? r.notes : [], text);
  const pick = useSelection(body, !!panel);
  // Words selected on the page are what the question is about, whichever button opens it.
  const ask = () => { setPanel({ kind: "ask", at: pick.at ?? { quote: "", section: section ?? "", x: 0, y: 0, below: false } }); pick.clear(); };
  const go = useCallback((path: string) => (r?.ok && r.page.repo ? pageUrl(`${r.page.repo}:${path}`) : null), [r]);
  const doc = useMemo(() => <Markdown text={text} path={r?.ok ? r.page.path : ""} go={go} />, [text, r?.ok && r.page.path, go]);
  const keep = useRef<string>();
  useLayoutEffect(() => {
    if (!keep.current || !ready || r.depth !== depth) return;
    const el = document.getElementById(keep.current) ?? body.current?.closest("article"); keep.current = undefined;
    el?.scrollIntoView({ block: "start" });
  }, [text, ready, depth]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!r) return <main className="wide vault"><VaultNav /><Waiting rows={7} label="Opening the page" /></main>;
  if (!r.ok) return <main className="wide vault"><VaultNav /><div className="blank"><h1>This page cannot be shown</h1><p>{r.say}</p><Link className="btn" to="/knowledge">Knowledge</Link></div></main>;
  // Another version keeps the place: the same section, or the start when that version does not have it.
  const p = r.page, choose = (d: Depth) => { keep.current = scrollY > 300 ? section : undefined; setDepth(d); try { localStorage.setItem("lattice.depth", d); } catch { /* private window */ } };
  const minutes = r.depths.find((d) => d.depth === depth)!.minutes, contents = r.sections.length > 1;
  const toc = <ol>{r.sections.map((s) => <li key={s.id} className={`l${s.level}`}><a href={`#${s.id}`} aria-current={section === s.id ? "location" : undefined}>{s.title}</a></li>)}</ol>;
  return (
    <main className="wide vault reader">
      <VaultNav />
      <div className={`rcols${contents ? "" : " bare"}`}>
        {contents ? <nav className="toc" aria-label="On this page"><h2>On this page</h2>{toc}</nav> : null}
        <article>
          <header className="rhead">
            <h1>{p.title}</h1>
            <p className="rmeta"><span>{kindName(p.kind)}</span>{p.repo ? <span className="mono">{p.repo}</span> : null}<span>{minutes} min</span><Trust p={p} always /></p>
            <div className="rtools">
              <div className="filters" role="group" aria-label="How deep">{r.depths.map((d) => <button key={d.depth} aria-pressed={depth === d.depth} onClick={() => choose(d.depth)}>{DEPTH[d.depth]}<span className="quiet">{d.minutes} min{d.depth === "technical" ? ", with code" : ""}</span></button>)}</div>
              <button className="btn ghost keep asktop" aria-label="Ask about this page" onMouseDown={(e) => e.preventDefault()} onClick={ask}><Icon name="chat-round-line" size="sm" />Ask</button>
              <button className="btn ghost keep" aria-label="Keep for later" aria-pressed={r.me.bookmarked} onClick={() => void act("know.bookmark", { page: id, off: r.me.bookmarked || undefined }, { quiet: true })}><Icon name="bookmark" size="sm" /><span>{r.me.bookmarked ? "Kept" : "Keep"}</span></button>
              {r.notes.length ? <a className="btn ghost keep tonotes" href="#notes"><Icon name="notebook" size="sm" />{count(r.notes.length, "note")}</a> : null}
            </div>
          </header>
          {r.replacedBy ? <p className="flagline"><Icon name="refresh" size="sm" /><span>Replaced by <Link className="lnk" to={pageUrl(r.replacedBy.id)}>{r.replacedBy.title}</Link>. Read that one.</span></p>
            : p.status !== "verified" ? <p className={`flagline ${p.status === "stale" ? "warnish" : ""}`}><Icon name={p.status === "stale" ? "history" : "question-circle"} size="sm" /><span>{p.why}</span></p> : null}
          {r.conflicts.map((c) => <p key={c.page.id} className="flagline warnish"><Icon name="danger-triangle" size="sm" /><span>{c.why} <Link className="lnk" to={pageUrl(c.page.id)}>{c.page.title}</Link></span></p>)}
          {r.me.changedSince ? <p className="flagline"><Icon name="history" size="sm" /><span>This page changed since you read it.</span></p> : null}
          {contents ? <details className="toc-in"><summary><Icon name="list-check" size="sm" />On this page<span className="side-n">{r.sections.length}</span></summary>{toc}</details> : null}
          {resume ? <div className="resume"><button className="lnk0" onClick={resume}><Icon name="alt-arrow-down" size="sm" />Continue where you stopped</button><button className="btn ghost icon sm" aria-label="Hide this" onClick={dismiss}><Icon name="close" size="sm" /></button></div> : null}
          <div ref={body} className="rbody" onClick={(e) => { if ((e.target as Element).closest(".deeper")) return choose("technical"); const n = (e.target as Element).closest("a, button") || !getSelection()?.isCollapsed ? undefined : noteAt(body.current, r.notes, e.clientX, e.clientY); if (n) setPanel({ kind: "ask", at: { note: n, quote: n.quote, section: n.section ?? "", x: 0, y: 0, below: false } }); }}>{doc}</div>
          {p.held ? <p className="hint">{count(p.held, "line")} looked like a secret and {p.held === 1 ? "is" : "are"} not shown.</p> : null}
          <footer className="rfoot">
            {wrong ? <div className="modeform"><Form op="know.flag" args={{ page: id }} fields={[{ name: "why", label: "What is wrong?", kind: "text", max: 280, hint: "Everyone who opens the page sees this until someone fixes it." }]} submit="Mark it" onDone={() => setWrong(false)} onCancel={() => setWrong(false)} /></div>
              : <div className="btnrow"><Do op="know.check" args={{ page: id }}><Icon name="check-circle" size="sm" />This is right</Do><button className="btn ghost" onClick={() => setWrong(true)}>Something is wrong</button>{!r.me.finished && !read ? <button className="btn ghost" onClick={() => void act("know.progress", { page: id, progress: 1, finished: true }, { quiet: true })}>I have read it</button> : <span className="trust t-verified"><Icon name="check-read" size="sm" />You read this</span>}</div>}
            <p className="quiet small">{p.by ? <>Written by {who(p.by, "you")}{p.by.includes("/") && !p.by.endsWith("/web") ? ` with ${p.by.split("/")[1]}` : ""}. </> : null}{p.checkedBy && p.checkedAt ? <>Checked by {who(p.checkedBy, "you")}, {day(p.checkedAt)}. </> : null}{p.source ? <a className="lnk" href={p.source} target="_blank" rel="noreferrer">See it on GitHub</a> : null}{p.commit ? <span className="mono"> {p.commit.slice(0, 7)}</span> : null}</p>
          </footer>
        </article>
        <aside className="margin">
          {panel ? <SidePanel key={panel.at.quote + panel.kind} panel={panel} page={id} onClose={() => setPanel(null)} /> : <button className="askline slim" onMouseDown={(e) => e.preventDefault()} onClick={ask}><Icon name="chat-round-line" /><span><b>Ask about this page</b><span className="quiet d-only">Or select words first</span></span></button>}
          {r.notes.length ? <section id="notes"><h2>Notes</h2><ul className="mnotes">{r.notes.map((n) => <NoteRow key={n.id} n={n} />)}</ul></section> : null}
          {r.tasks.length ? <section><h2>Work it helps with</h2><ul className="plainlist">{r.tasks.map((t) => <li key={t.id}><ItemLink r={t} /></li>)}</ul></section> : null}
          {r.cites.length ? <section><h2>Drawn from</h2>{r.cites.map((c) => <PageRow key={c.id} p={c} extra={c.changed ? <span className="trust t-stale">Changed since</span> : null} />)}</section> : null}
          {r.code.length ? <Fold title="Files it describes" side={r.code.length}><ul className="flist mono">{r.code.map((f) => <li key={f}>{f}</li>)}</ul></Fold> : null}
          {r.related.length ? <section><h2>Read next</h2>{r.related.map((c) => <PageRow key={c.id} p={c} />)}</section> : null}
        </aside>
      </div>
      {pick.at ? <SelectBar at={pick.at} title={p.title} onPick={(kind) => { setPanel({ kind, at: pick.at! }); pick.clear(); }} onDone={pick.clear} /> : null}
    </main>
  );
}

function SelectBar({ at, title, onPick, onDone }: { at: Picked; title: string; onPick: (k: "ask" | "note") => void; onDone: () => void }) {
  const { toast } = useApp();
  const copy = async () => { const ok = await copyText(`“${at.quote}”\n${title}, ${location.origin}${location.pathname}${at.section ? `#${at.section}` : ""}`); toast(ok ? "Copied with its source." : "Could not copy."); onDone(); };
  // Pressing a button here must not drop the selection it is about.
  return <div className={`selbar${at.below ? " below" : ""}`} role="toolbar" aria-label="Selected words" style={{ ["--x" as string]: `${at.x}px`, ["--y" as string]: `${at.y}px` }} onPointerDown={(e) => e.preventDefault()}><button onClick={() => onPick("ask")}><Icon name="chat-round-line" size="sm" />Ask about this</button><button onClick={() => onPick("note")}><Icon name="notebook" size="sm" />Add a note</button><button onClick={() => void copy()} aria-label="Copy with its source"><Icon name="copy" size="sm" /><span className="d-only">Copy</span></button></div>;
}

function SidePanel({ panel, page, onClose }: { panel: NonNullable<Panel>; page: string; onClose: () => void }) {
  const act = useAct(), [busy, run] = useBusy(), [q, setQ] = useState(""), [done, setDone] = useState<Parameters<typeof Answer>[0] | null>(null), box = useRef<HTMLDivElement>(null);
  const { quote, section } = panel.at, who = useWho(), close = useRef(onClose); close.current = onClose;
  // The answer takes the place of the question, for the keyboard as well.
  useEffect(() => { box.current?.scrollIntoView({ block: "nearest" }); if (done) box.current?.focus({ preventScroll: true }); }, [done]);
  // Over the page on a small screen, the keyboard stays with what can be seen, and goes back afterwards.
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null, over = () => !!box.current && getComputedStyle(box.current).position === "fixed";
    const keep = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) { e.preventDefault(); e.stopPropagation(); close.current(); return; }
      if (e.key !== "Tab" || !box.current || !over()) return;
      const all = [...box.current.querySelectorAll<HTMLElement>("a[href], button, input, textarea, select")], at = all.indexOf(document.activeElement as HTMLElement), next = e.shiftKey ? at - 1 : at + 1;
      if (at < 0 || next < 0 || next >= all.length) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0]?.focus(); }
    };
    const outside = (e: PointerEvent) => { if (over() && !box.current!.contains(e.target as Node)) close.current(); };
    document.addEventListener("keydown", keep, true); document.addEventListener("pointerdown", outside);
    return () => { document.removeEventListener("keydown", keep, true); document.removeEventListener("pointerdown", outside); if (from?.isConnected) from.focus({ preventScroll: true }); else requestAnimationFrame(() => [...document.querySelectorAll<HTMLElement>(".asktop, .askline")].find((x) => x.offsetParent)?.focus({ preventScroll: true })); };
  }, []);
  const ask = (text: string) => run(async () => { const r = await act("know.ask", { text, page, quote: quote || undefined }, { quiet: true }); if (r.ok) setDone({ q: text, found: r.found, files: r.files }); });
  return (
    <div ref={box} className="spanel" tabIndex={-1} role="region" aria-label={panel.kind === "ask" ? "Ask" : "New note"} onClick={(e) => { if ((e.target as Element).closest("a[href]") && getComputedStyle(e.currentTarget).position === "fixed") onClose(); }}>
      <div className="yhead"><h2>{panel.kind === "ask" ? "Ask" : "New note"}</h2><button className="btn ghost icon" aria-label="Close" onClick={onClose}><Icon name="close" size="sm" /></button></div>
      {quote ? <blockquote className="picked" aria-label="About these words">{quote.length > 160 ? `${quote.slice(0, 157)}…` : quote}</blockquote> : null}
      {panel.at.note ? <p className="qwas"><b>{who(panel.at.note.by)}</b>: {panel.at.note.text}</p> : null}
      {panel.kind === "note" ? <Form op="know.note" args={{ page, quote, section: section || undefined }} fields={[{ name: "text", label: "Note", kind: "text", max: 1000 }, { name: "shared", label: "Teammates can see it", kind: "check", value: "yes" }]} submit="Save note" onDone={onClose} onCancel={onClose} />
        : done ? <><p className="qwas">{done.q}</p><Answer found={done.found} files={done.files} q={quote ? `${done.q} (“${quote.slice(0, 120)}”)` : done.q} /><button className="btn ghost" onClick={() => setDone(null)}>Ask something else</button></>
          : <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) void ask(q.trim()); }}>{quote ? null : <p className="hint">About this page. To ask about one sentence, select it on the page first.</p>}<label htmlFor="aq">Your question</label><textarea id="aq" className="field" rows={2} autoFocus maxLength={400} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (q.trim()) void ask(q.trim()); } }} />
            {quote ? <div className="chips">{["Why?", "What does this mean?", "Where is this in the code?"].map((s) => <button key={s} type="button" onClick={() => void ask(s)}>{s}</button>)}</div> : null}
            <div className="btnrow"><button className="btn primary" aria-disabled={busy || !q.trim()}>Ask</button></div></form>}
    </div>
  );
}

function NoteRow({ n }: { n: Note }) {
  const who = useWho();
  return <li><div className="chead"><Face login={n.by} /><span><b>{who(n.by)}</b>{n.shared ? "" : " · only you see this"}</span><time>{ago(n.at, Date.now())}</time></div><button className="picked" title="Show it on the page" onClick={() => showWords(n.quote)}>{n.quote.length > 90 ? `${n.quote.slice(0, 87)}…` : n.quote}</button><p>{n.text}</p>{n.mine ? <Do op="know.unnote" args={{ note: n.id }} kind="ghost sm">Delete</Do> : null}</li>;
}

// ---- where the reader is -------------------------------------------------------------

const heads = (el: HTMLElement | null) => [...(el?.querySelectorAll<HTMLElement>("h2[id],h3[id]") ?? [])];

function useProgress(id: string, body: RefObject<HTMLDivElement>, me: Page["me"] | undefined, text: string, act: ReturnType<typeof useAct>, deeper: () => void) {
  const [at, setAt] = useState<string>(), [offer, setOffer] = useState<number | null>(null), [read, setRead] = useState(false), asked = useRef(false), best = useRef(0), { hash } = useLocation();
  useLayoutEffect(() => {
    if (!me || asked.current) return;
    asked.current = true; best.current = me.progress;
    if (!hash && !me.finished && me.progress > 0.12 && me.progress < 0.95) setOffer(me.progress);
  }, [me, hash]);
  // A link to a section works even though the page arrives after the address.
  // When the section is only in the longer version, that version opens.
  useEffect(() => {
    if (!text || !hash) return;
    const el = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (el) el.scrollIntoView(); else deeper();
  }, [text, hash]);
  useEffect(() => {
    if (!text) return;
    let timer: number | undefined, moved = false;
    const look = () => {
      const el = body.current;
      if (!el) return;
      // Just under the top bar, where a link to a section puts it; at the very end, whatever is in the upper half.
      const end = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4, line = end ? window.innerHeight / 2 : Math.max(200, window.innerHeight * 0.3), hs = heads(el), top = (h: HTMLElement) => h.getBoundingClientRect().top;
      setAt(((end ? undefined : hs.find((h) => top(h) > 40 && top(h) < 120)) ?? hs.filter((h) => top(h) < line).at(-1) ?? hs[0])?.id);
      if (!moved) return;
      const box = el.getBoundingClientRect(), p = Math.min(1, Math.max(0, (window.innerHeight - box.top) / box.height));
      if (window.scrollY > 300) setOffer(null);
      if (p <= best.current + 0.02 && !(p >= 0.98 && best.current < 0.98)) return;
      best.current = p; if (p >= 0.98) setRead(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void act("know.progress", { page: id, progress: Math.round(p * 100) / 100 }, { quiet: true }), 900);
    };
    const onScroll = () => { moved = true; look(); };
    look();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); window.clearTimeout(timer); };
  }, [text, id, body, act]);
  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const resume = offer === null ? null : () => { const el = body.current!; window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY + el.offsetHeight * offer - window.innerHeight * 0.8, behavior: still() ? "auto" : "smooth" }); setOffer(null); };
  return { at, resume, dismiss: () => setOffer(null), read };
}

function useSelection(body: RefObject<HTMLDivElement>, off: boolean) {
  const [at, setAt] = useState<Picked | null>(null);
  useEffect(() => {
    if (off) { setAt(null); return; }
    let timer: number | undefined;
    const look = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const s = getSelection(), el = body.current;
        const quote = s?.toString().replace(/\s+/g, " ").trim() ?? "";
        if (!s || s.isCollapsed || !el || quote.length < 3 || !el.contains(s.anchorNode) || !el.contains(s.focusNode)) { setAt(null); return; }
        const range = s.getRangeAt(0), box = range.getBoundingClientRect(), above = heads(el).filter((h) => h.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
        const below = box.top < 120;
        setAt({ quote: quote.slice(0, 600), section: above?.id ?? "", x: Math.min(innerWidth - 170, Math.max(170, box.left + box.width / 2)), y: below ? box.bottom + 10 : box.top - 10, below });
      }, 120);
    };
    const gone = () => setAt(null);
    document.addEventListener("selectionchange", look);
    window.addEventListener("scroll", look, { passive: true });
    window.addEventListener("resize", gone);
    return () => { window.clearTimeout(timer); document.removeEventListener("selectionchange", look); window.removeEventListener("scroll", look); window.removeEventListener("resize", gone); };
  }, [body, off]);
  return { at, clear: () => { getSelection()?.removeAllRanges(); setAt(null); } };
}

/** Where each quote stands in the page, whatever elements it runs through. */
function findWords(within: Element, quotes: string[]): Range[] {
  const nodes: Array<{ node: Text; at: number }> = [], walk = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
  let all = "";
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) { nodes.push({ node: n, at: all.length }); all += n.data; }
  const place = (i: number) => { const n = nodes.filter((x) => x.at <= i).at(-1)!; return [n.node, Math.min(i - n.at, n.node.data.length)] as const; };
  return quotes.flatMap((q) => {
    const words = q.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const m = words.length ? new RegExp(words.join("\\s*")).exec(all) : null;
    if (!m) return [];
    const r = document.createRange(); r.setStart(...place(m.index)); r.setEnd(...place(m.index + m[0].length)); return [r];
  });
}
/** The note whose underlined words were pressed. */
function noteAt(body: Element | null, notes: Note[], x: number, y: number): Note | undefined {
  return body ? notes.find((n) => findWords(body, [n.quote]).some((r) => [...r.getClientRects()].some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom))) : undefined;
}
/** Brings noted words into view and marks their paragraph for a moment. */
function showWords(quote: string) {
  const body = document.querySelector(".rbody"), range = body && findWords(body, [quote])[0], at = range?.startContainer.parentElement?.closest<HTMLElement>("p, li, blockquote, h2, h3, td, pre");
  if (!at) return;
  at.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  at.tabIndex = -1; at.focus({ preventScroll: true }); at.classList.add("shown"); setTimeout(() => at.classList.remove("shown"), 1800);
}

/** Underlines noted words without touching the page's own elements. */
function useMarks(body: RefObject<HTMLDivElement>, notes: Note[], text: string) {
  const key = notes.map((n) => n.quote).join("\u0001");
  useEffect(() => {
    const css = globalThis.CSS as unknown as { highlights?: Map<string, unknown> }, Mark = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!css?.highlights || !Mark || !body.current) return;
    const ranges = findWords(body.current, key.split("\u0001"));
    css.highlights.set("lattice-note", new Mark(...ranges));
    return () => { css.highlights!.delete("lattice-note"); };
  }, [key, text, body]);
}
