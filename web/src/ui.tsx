import type { FunctionReturnType } from "convex/server";
import { Link } from "react-router-dom";
import type { ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import { avClass, initial } from "./format";
import { ICONS } from "./icons";

type NowData = Extract<FunctionReturnType<typeof api.web.now>, { ok: true }>;
export type AskV = NowData["asksForYou"][number];

export function Icon({ name, size, style }: { name: string; size?: "sm" | "lg"; style?: React.CSSProperties }) {
  const body = ICONS[name];
  return (
    <svg
      className={`ic${size ? ` ${size}` : ""}`}
      style={style}
      viewBox="0 0 24 24"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: body ?? "" }}
    />
  );
}

export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 18 18" aria-hidden="true">
      <rect x="0.5" y="0.5" width="17" height="17" rx="4.5" className="mark-face" />
      <path d="M6 4.5v9M12 4.5v9M4.5 6h9M4.5 12h9" className="mark-line" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function Avatar({ login, name, lg }: { login: string; name?: string; lg?: boolean }) {
  return <span className={`avatar ${avClass(login)}${lg ? " lg" : ""}`}>{initial(name ?? login)}</span>;
}

export function Node({ kind, style }: { kind: "live" | "quiet" | "landed" | "unann"; style?: React.CSSProperties }) {
  const label = { live: "live", quiet: "quiet", landed: "landed", unann: "no intent" }[kind];
  return <span className={`node n-${kind}`} role="img" aria-label={label} style={style} />;
}

export function Kbd({ k }: { k: string }) {
  return <>{k.split("").map((c, i) => <kbd key={i}>{c}</kbd>)}</>;
}

export function SectionHead({ children, sub, right }: { children: ReactNode; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="sec-head">
      <h2>{children}</h2>
      {sub ? <span className="sub">{sub}</span> : null}
      {right ? <div className="right">{right}</div> : null}
    </div>
  );
}

export function Loading() {
  return <div className="loading" role="status">Loading…</div>;
}

export function Crumbs({ items }: { items: Array<{ to?: string; label: ReactNode }> }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      {items.map((it, n) => (
        <span key={n} style={{ display: "contents" }}>
          {n > 0 ? <Icon name="alt-arrow-right" size="sm" /> : null}
          {it.to ? <Link to={it.to}>{it.label}</Link> : <span>{it.label}</span>}
        </span>
      ))}
    </nav>
  );
}

export function CmdCopy({ text, onCopied }: { text: string; onCopied?: (ok: boolean) => void }) {
  return (
    <div className="cmd">
      <span>{text}</span>
      <button
        className="linkbtn"
        aria-label={`Copy ${text}`}
        onClick={async () => onCopied?.(await (await import("./format")).copyText(text))}
      >
        <Icon name="copy" size="sm" />
      </button>
    </div>
  );
}
