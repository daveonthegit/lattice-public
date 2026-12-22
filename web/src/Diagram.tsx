import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { describe, half, parseDiagram, place, wrap, type Flow, type Sequence } from "./diagramLayout";

/** Draws a diagram that fits: sideways when there is room, downwards when there is not. */
export function Diagram({ source }: { source: string }) {
  const box = useRef<HTMLElement>(null), [room, setRoom] = useState(640), parsed = useMemo(() => parseDiagram(source), [source]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => setRoom(el.clientWidth);
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  if (!parsed) return <pre className="textview scroll" tabIndex={0}>{source}</pre>;
  return <figure className="diagram" ref={box} role="img" aria-label={`Diagram. ${describe(parsed)}`}>{parsed.kind === "flow" ? <FlowView f={parsed} room={room - 26} /> : <SequenceView s={parsed} room={room - 26} />}</figure>;
}

const Tip = ({ id }: { id: string }) => <defs><marker id={id} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1l6 3-6 3" className="tip" /></marker></defs>;
const Label = ({ x, y, text }: { x: number; y: number; text: string }) => <g><rect x={x - half(text)} y={y - 9} width={half(text) * 2} height={18} rx={4} className="lbg" /><text x={x} y={y + 4} className="lt">{text}</text></g>;

function FlowView({ f, room }: { f: Flow; room: number }) {
  const tip = useId();
  const p = useMemo(() => { const first = place(f, f.down); return first.w <= room || f.down ? first : place(f, true); }, [f, room]);
  return (
    <svg width={p.w} height={p.h} viewBox={`${p.x} 0 ${p.w} ${p.h}`} aria-hidden="true"><Tip id={tip} />
      {p.edges.map((e, n) => <path key={n} d={e.path} className={`edge${e.dashed ? " dash" : ""}`} markerEnd={e.arrow ? `url(#${tip})` : undefined} />)}
      {p.nodes.map((n) => <g key={n.id}>{n.shape === "choice" ? <polygon points={`${n.x + n.w / 2},${n.y - 4} ${n.x + n.w},${n.y + n.h / 2} ${n.x + n.w / 2},${n.y + n.h + 4} ${n.x},${n.y + n.h / 2}`} className="nbox" /> : <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={n.shape === "round" ? n.h / 2 : 7} className="nbox" />}{n.lines.map((l, k) => <text key={k} x={n.x + n.w / 2} y={n.y + n.h / 2 + 4.5 + (k - (n.lines.length - 1) / 2) * 18} className="nt">{l}</text>)}</g>)}
      {p.edges.map((e, n) => (e.label ? <Label key={n} x={e.lx} y={e.ly} text={e.label} /> : null))}
    </svg>
  );
}

function SequenceView({ s, room }: { s: Sequence; room: number }) {
  const tip = useId(), w = Math.max(120 * s.people.length, Math.min(room, 210 * s.people.length)), col = w / s.people.length, x = (id: string) => col * (s.people.findIndex((p) => p.id === id) + 0.5);
  let y = 44;
  const rows = s.steps.map((st) => { const gap = "note" in st ? w - 20 : Math.max(col, Math.abs(x(st.from) - x(st.to))) - 16, lines = wrap("note" in st ? st.note : st.label, Math.max(12, Math.floor(gap / 6.6))); y += lines.length * 16 + 20; return { st, lines, y }; });
  return (
    <svg width={w} height={y + 18} viewBox={`0 0 ${w} ${y + 18}`} aria-hidden="true"><Tip id={tip} />
      {s.people.map((p) => <g key={p.id}><line x1={x(p.id)} x2={x(p.id)} y1={32} y2={y + 14} className="life" /><rect x={x(p.id) - Math.min(col - 12, p.label.length * 7.3 + 28) / 2} y={2} width={Math.min(col - 12, p.label.length * 7.3 + 28)} height={30} rx={7} className="nbox" /><text x={x(p.id)} y={21.5} className="nt">{p.label}</text></g>)}
      {rows.map(({ st, lines, y: at }, n) => { const mid = "note" in st ? w / 2 : (x(st.from) + x(st.to)) / 2; return <g key={n}>{lines.map((l, k) => <text key={k} x={mid} y={at - 7 - (lines.length - 1 - k) * 16} className="lt halo">{l}</text>)}{"note" in st ? null : <line x1={x(st.from)} x2={x(st.to) + (x(st.to) > x(st.from) ? -2 : 2)} y1={at} y2={at} className={`edge${st.dashed ? " dash" : ""}`} markerEnd={`url(#${tip})`} />}</g>; })}
    </svg>
  );
}
