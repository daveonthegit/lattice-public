import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { resolveLink } from "../../convex/lib/knowledge";
import { slug } from "../../convex/lib/vault";
import { Diagram } from "./Diagram";

/**
 * A small, safe Markdown renderer for knowledge pages. It builds React
 * elements only (no HTML injection): raw HTML in a page shows as text, and a
 * link is followed only when it is http(s), mailto, or a page inside knowledge/.
 */

function stripFrontMatter(text: string): string {
  const t = text.replace(/\r\n?/g, "\n");
  if (!t.startsWith("---\n")) return t;
  const end = t.indexOf("\n---", 3);
  if (end === -1) return t;
  const after = t.indexOf("\n", end + 1);
  return after === -1 ? "" : t.slice(after + 1);
}

/** Where a link inside a page goes. Without one, links go to the older guides. */
export type Go = (path: string) => string | null;

function href(from: string, target: string, children: ReactNode, key: number, go?: Go): ReactNode {
  if (/^(https?:|mailto:)/i.test(target)) {
    return <a key={key} href={target} target="_blank" rel="noreferrer noopener">{children}</a>;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return <Fragment key={key}>{children}</Fragment>;
  const r = resolveLink(from, target);
  if (go) {
    const to = r.type === "page" ? go(r.path) : null;
    return to ? <Link key={key} to={to}>{children}</Link> : <Fragment key={key}>{children}</Fragment>;
  }
  if (r.type === "page") return <Link key={key} to={`/knowledge/${r.path}`}>{children}</Link>;
  if (r.type === "dir") return <Link key={key} to={`/knowledge?q=${encodeURIComponent(`in:${r.path}`)}`}>{children}</Link>;
  return <Fragment key={key}>{children}</Fragment>; // anchors, files we do not index, paths outside knowledge/
}

const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|!?\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)|\*\*([^*]+)\*\*|(?<![*\w])\*([^*\s][^*]*)\*(?!\*)|(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g;

export function inline(text: string, from: string, go?: Go): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    if (m[2] !== undefined) out.push(<code key={k++}>{m[2]}</code>);
    else if (m[3] !== undefined) {
      const label = m[0].startsWith("!") ? m[3] || "image" : m[3];
      out.push(href(from, (m[4] ?? m[5])!, inline(label, from, go), k++, go));
    } else if (go && m[7] && /: see Technical\.$/.test(m[7])) out.push(<button key={k++} type="button" className="lnkbtn deeper">{m[7]}</button>); // the reader opens that version
    else if (m[6] !== undefined) out.push(<strong key={k++}>{inline(m[6], from, go)}</strong>);
    else if (m[7] !== undefined) out.push(<em key={k++}>{inline(m[7], from, go)}</em>);
    else if (m[8] !== undefined) out.push(href(from, m[8], m[8], k++, go));
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function cells(line: string): string[] {
  return line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
}

export function Markdown({ text, path, go }: { text: string; path: string; go?: Go }) {
  const used = new Set(["top"]);
  const idOf = (title: string) => { let id = slug(title); for (let n = 2; used.has(id); n++) id = `${slug(title)}-${n}`; used.add(id); return id; };
  const lines = stripFrontMatter(text).split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;
  const startsBlock = (l: string) =>
    /^(#{1,6}\s|```|~~~|>\s?|\s*([-*+]|\d+[.)])\s|\s*(-{3,}|\*{3,})\s*$)/.test(l) || (l.includes("|") && /^\s*\|/.test(l));
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const fence = line.match(/^\s*(```+|~~~+)\s*(\S*)/);
    if (fence) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!.slice(0, 3))) buf.push(lines[i++]!);
      i++;
      if (go && fence[2] === "mermaid") { blocks.push(<Diagram key={key++} source={buf.join("\n")} />); continue; }
      blocks.push(<pre key={key++} className="textview scroll" tabIndex={0}>{buf.join("\n")}</pre>);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      const level = Math.min(h[1]!.length, 4);
      const Tag = (`h${level}`) as "h1" | "h2" | "h3" | "h4";
      blocks.push(<Tag key={key++} id={go ? idOf(h[2]!) : undefined}>{inline(h[2]!, path, go)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push(<hr key={key++} />); i++; continue; }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-+\s*(\||$)/.test(lines[i + 1]!)) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) rows.push(cells(lines[i++]!));
      blocks.push(
        <div key={key++} className="tbl" tabIndex={0}>
          <table>
            <thead><tr>{head.map((c, n) => <th key={n}>{inline(c, path, go)}</th>)}</tr></thead>
            <tbody>{rows.map((r, n) => <tr key={n}>{head.map((_, c) => <td key={c}>{inline(r[c] ?? "", path, go)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) buf.push(lines[i++]!.replace(/^>\s?/, ""));
      blocks.push(<blockquote key={key++}>{inline(buf.join(" "), path, go)}</blockquote>);
      continue;
    }
    const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (li) {
      const ordered = /\d/.test(li[2]!);
      const items: { depth: number; text: string }[] = [];
      while (i < lines.length) {
        const m = lines[i]!.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (m) items.push({ depth: Math.min(Math.floor(m[1]!.length / 2), 3), text: m[3]! });
        else if (lines[i]!.trim() && /^\s{2,}\S/.test(lines[i]!) && items.length) items[items.length - 1]!.text += " " + lines[i]!.trim();
        else break;
        i++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={key++}>
          {items.map((it, n) => <li key={n} style={it.depth ? { marginLeft: it.depth * 18 } : undefined}>{inline(it.text, path, go)}</li>)}
        </List>,
      );
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!)) buf.push(lines[i++]!.trim());
    if (!buf.length) { buf.push(line.trim()); i++; }
    blocks.push(<p key={key++}>{inline(buf.join(" "), path, go)}</p>);
  }
  return <div className="doc md">{blocks}</div>;
}
