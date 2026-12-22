// Reads the small part of Mermaid people use most: flowcharts and sequences.
// Anything else returns null and is shown as the text it is.

export interface Flow { kind: "flow"; down: boolean; nodes: Array<{ id: string; label: string; shape: "box" | "round" | "choice" }>; edges: Array<{ from: string; to: string; label?: string; dashed: boolean; arrow: boolean }> }
export interface Sequence { kind: "sequence"; people: Array<{ id: string; label: string }>; steps: Array<{ from: string; to: string; label: string; dashed: boolean } | { note: string }> }
export type Diagram = Flow | Sequence;

const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, "$1").replace(/<br\s*\/?>/gi, " ").trim();
const NODE = /^([\w-]+)\s*(?:\[\((.*?)\)\]|\(\[(.*?)\]\)|\[(.*?)\]|\(\((.*?)\)\)|\((.*?)\)|\{(.*?)\})?/;
const EDGE = /^\s*(?:(-->|---|-\.->|==>)\s*(?:\|([^|]*)\|)?|--\s+(.+?)\s+-->)\s*/;

export function parseDiagram(source: string): Diagram | null {
  const lines = source.split("\n").map((l) => l.replace(/%%.*$/, "").trim()).filter(Boolean), head = lines.shift() ?? "";
  const flow = /^(?:flowchart|graph)\s+(TB|TD|LR|RL|BT)\b/i.exec(head);
  if (flow) return parseFlow(lines, !/LR|RL/i.test(flow[1]!));
  return /^sequenceDiagram$/i.test(head) ? parseSequence(lines) : null;
}

function parseFlow(lines: string[], down: boolean): Flow | null {
  const nodes = new Map<string, Flow["nodes"][number]>(), edges: Flow["edges"] = [];
  for (const line of lines.flatMap((l) => l.split(";")).map((l) => l.trim()).filter(Boolean)) {
    if (/^(style|classDef|class|linkStyle|click|direction)\b/.test(line)) continue;
    if (/^(subgraph|end)\b/.test(line)) return null; // drawn wrong is worse than not drawn
    let rest = line, from: string | null = null, link: { label?: string; dashed: boolean; arrow: boolean } | null = null;
    while (rest) {
      const m = NODE.exec(rest);
      if (!m) return null;
      const id = m[1]!, text = m.slice(2).find((x) => x !== undefined), seen = nodes.get(id);
      if (!seen || text !== undefined) nodes.set(id, { id, label: text === undefined ? seen?.label ?? id : unquote(text), shape: m[7] !== undefined ? "choice" : m[3] !== undefined || m[5] !== undefined || m[6] !== undefined ? "round" : "box" });
      if (from && link) edges.push({ from, to: id, ...link });
      from = id; rest = rest.slice(m[0].length);
      if (!rest.trim()) break;
      const e = EDGE.exec(rest);
      if (!e) return null;
      link = { label: unquote(e[2] ?? e[3] ?? "") || undefined, dashed: e[1] === "-.->", arrow: e[1] !== "---" };
      rest = rest.slice(e[0].length);
      if (!rest) return null;
    }
  }
  return nodes.size && nodes.size <= 40 ? { kind: "flow", down, nodes: [...nodes.values()], edges } : null;
}

function parseSequence(lines: string[]): Sequence | null {
  const people = new Map<string, string>(), steps: Sequence["steps"] = [];
  for (const line of lines) {
    const p = /^(?:participant|actor)\s+(\S+)(?:\s+as\s+(.+))?$/.exec(line), s = /^([\w-]*\w)\s*(--?>>?|--?x)\s*([\w-]+)\s*:\s*(.+)$/.exec(line), n = /^note\s+(?:over|left of|right of)\s+[^:]+:\s*(.+)$/i.exec(line);
    if (p) people.set(p[1]!, unquote(p[2] ?? p[1]!));
    else if (s) { for (const x of [s[1]!, s[3]!]) if (!people.has(x)) people.set(x, x); steps.push({ from: s[1]!, to: s[3]!, label: unquote(s[4]!), dashed: s[2]!.startsWith("--") }); }
    else if (n) steps.push({ note: unquote(n[1]!) });
    else if (!/^(autonumber|activate|deactivate)\b/.test(line)) return null;
  }
  return people.size && people.size <= 6 && steps.length ? { kind: "sequence", people: [...people].map(([id, label]) => ({ id, label })), steps } : null;
}

export interface Placed { /** Where the drawing starts: labels may stand left of the boxes. */ x: number; w: number; h: number; nodes: Array<Flow["nodes"][number] & { x: number; y: number; w: number; h: number; lines: string[] }>; edges: Array<Flow["edges"][number] & { path: string; lx: number; ly: number }> }
/** Half of a label with its margin. */
export const half = (s = "") => s.length * 3.2 + 5;
const width = (s: string, per = 7.3) => s.length * per;
export function wrap(s: string, max: number): string[] {
  const out: string[] = [""];
  for (const w of s.split(/\s+/)) { const last = out.at(-1)!; if (last && last.length + w.length + 1 > max) out.push(w); else out[out.length - 1] = last ? `${last} ${w}` : w; }
  return out;
}

/** Puts each node one step after the furthest node that leads to it. Arrows that go back do not count. */
export function place(f: Flow, down: boolean): Placed {
  const out = new Map(f.nodes.map((n) => [n.id, f.edges.filter((e) => e.from === n.id)])), back = new Set<Flow["edges"][number]>(), state = new Map<string, 1 | 2>(), order: string[] = [];
  const visit = (id: string) => { state.set(id, 1); for (const e of out.get(id)!) { const s = state.get(e.to); if (s === 1) back.add(e); else if (!s) visit(e.to); } state.set(id, 2); order.unshift(id); };
  for (const n of f.nodes) if (!state.has(n.id)) visit(n.id);
  const rank = new Map(f.nodes.map((n) => [n.id, 0]));
  for (const id of order) for (const e of out.get(id)!) if (!back.has(e)) rank.set(e.to, Math.max(rank.get(e.to)!, rank.get(id)! + 1));
  const rows: string[][] = [];
  for (const n of f.nodes) (rows[rank.get(n.id)!] ??= []).push(n.id);
  // One pass that puts nodes near what leads to them keeps most lines from crossing.
  rows.forEach((row, r) => { if (!r) return; const at = new Map(rows[r - 1]!.map((id, i) => [id, i])); const mid = (id: string) => { const from = f.edges.filter((e) => e.to === id && at.has(e.from)).map((e) => at.get(e.from)!); return from.length ? from.reduce((a, b) => a + b, 0) / from.length : 99; }; row.sort((a, b) => mid(a) - mid(b)); });
  const size = new Map(f.nodes.map((n) => { const lines = wrap(n.label, 22), pad = n.shape === "choice" ? 44 : 28; return [n.id, { lines, w: Math.max(76, Math.max(...lines.map((l) => width(l))) + pad), h: 24 + lines.length * 18 }]; }));
  const labelGap = (r: number) => { const ls = f.edges.filter((e) => e.label && Math.min(rank.get(e.from)!, rank.get(e.to)!) === r && rank.get(e.from) !== rank.get(e.to)); return down ? (ls.length ? 62 : 40) : Math.max(48, ...ls.map((e) => width(e.label!, 6.4) + 34)); };
  const main = (id: string) => (down ? size.get(id)!.h : size.get(id)!.w), cross = (id: string) => (down ? size.get(id)!.w : size.get(id)!.h);
  const gap = down ? 28 : 34, spans = rows.map((r) => r.reduce((n, id) => n + cross(id), 0) + gap * (r.length - 1)), widest = Math.max(...spans);
  const pos = new Map<string, { x: number; y: number }>(); let along = 2;
  rows.forEach((row, r) => { let c = 2 + (widest - spans[r]!) / 2; const thick = Math.max(...row.map(main)); for (const id of row) { const m = along + (thick - main(id)) / 2; pos.set(id, down ? { x: c, y: m } : { x: m, y: c }); c += cross(id) + gap; } along += thick + (r < rows.length - 1 ? labelGap(r) : 0); });
  const far = f.edges.filter((e) => Math.abs(rank.get(e.from)! - rank.get(e.to)!) > 1).length;
  const edges = f.edges.map((e) => {
    const a = { ...pos.get(e.from)!, ...size.get(e.from)! }, b = { ...pos.get(e.to)!, ...size.get(e.to)! }, step = rank.get(e.to)! - rank.get(e.from)!;
    const twin = f.edges.some((o) => o !== e && o.from === e.to && o.to === e.from), shift = twin ? (step > 0 ? -11 : 11) : 0;
    const fwd = step >= 0;
    const p = down ? { x1: a.x + a.w / 2 + shift, y1: fwd ? a.y + a.h : a.y, x2: b.x + b.w / 2 + shift, y2: fwd ? b.y - 2 : b.y + b.h + 2 } : { x1: fwd ? a.x + a.w : a.x, y1: a.y + a.h / 2 + shift, x2: fwd ? b.x - 2 : b.x + b.w + 2, y2: b.y + b.h / 2 + shift };
    if (Math.abs(step) > 1) { // around the outside, so it does not run through what is between
      const side = widest + 22; const path = down ? `M${a.x + a.w} ${a.y + a.h / 2} C${side + 10} ${a.y + a.h / 2} ${side + 10} ${b.y + b.h / 2} ${b.x + b.w + 2} ${b.y + b.h / 2}` : `M${a.x + a.w / 2} ${a.y + a.h} C${a.x + a.w / 2} ${side + 10} ${b.x + b.w / 2} ${side + 10} ${b.x + b.w / 2} ${b.y + b.h + 2}`;
      return { ...e, path, lx: down ? side - 6 : (a.x + b.x + b.w) / 2, ly: down ? (a.y + b.y + b.h) / 2 : side - 4 };
    }
    const mx = (p.x1 + p.x2) / 2, my = (p.y1 + p.y2) / 2;
    return { ...e, path: down ? `M${p.x1} ${p.y1} C${p.x1} ${my} ${p.x2} ${my} ${p.x2} ${p.y2}` : `M${p.x1} ${p.y1} C${mx} ${p.y1} ${mx} ${p.y2} ${p.x2} ${p.y2}`, lx: down && twin ? mx + Math.sign(shift) * (half(e.label) + 4) : mx, ly: down ? my : my + (shift < 0 ? -10 : shift > 0 ? 10 : -10) };
  });
  const ends = edges.filter((e) => e.label).flatMap((e) => [e.lx - half(e.label) - 2, e.lx + half(e.label) + 2]), left = Math.min(0, ...ends), right = Math.max((down ? widest : along) + 4 + (down && far ? 40 : 0), ...ends);
  return { x: left, w: right - left, h: (down ? along : widest) + 4 + (!down && far ? 34 : 0), nodes: f.nodes.map((n) => ({ ...n, ...pos.get(n.id)!, ...size.get(n.id)! })), edges };
}

/** What a diagram says, for someone who cannot see it. */
export function describe(d: Diagram): string {
  if (d.kind === "sequence") return d.steps.map((s) => ("note" in s ? s.note : `${s.from} to ${s.to}: ${s.label}`)).join(". ");
  const name = new Map(d.nodes.map((n) => [n.id, n.label]));
  return d.edges.map((e) => `${name.get(e.from)} to ${name.get(e.to)}${e.label ? `: ${e.label}` : ""}`).join(". ");
}
