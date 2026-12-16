import type { FunctionReturnType } from "convex/server";
import { Link } from "react-router-dom";
import type { ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import { age, avClass, initial, quietCopy, when } from "./format";
import { ICONS } from "./icons";

export type NowData = Extract<FunctionReturnType<typeof api.web.now>, { ok: true }>;
export type IntentV = NowData["people"][number]["live"][number];
export type LandingV = NowData["people"][number]["landed"][number];
export type AskV = NowData["asksForYou"][number];
export type UnannV = NowData["people"][number]["unannounced"][number];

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
      <rect x="0.5" y="0.5" width="17" height="17" rx="4.5" fill="#e8e8ea" />
      <path d="M6 4.5v9M12 4.5v9M4.5 6h9M4.5 12h9" stroke="#111113" strokeWidth="1.5" strokeLinecap="round" />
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

export function OverlapChip({ o, viewer, names }: { o: IntentV["overlaps"][number]; viewer: string; names: Record<string, string> }) {
  const who = o.otherLogin === viewer ? "you" : names[o.otherLogin] ?? o.otherLogin;
  return (
    <span className="ov" title={o.acked ? "Acknowledged" : undefined}>
      with {who} · <span className="mono">{o.detail.split("/").pop()}</span>
      {o.acked ? <span className="sr-only"> (acknowledged)</span> : null}
    </span>
  );
}

export function IntentRow({
  i,
  now,
  viewer,
  names,
  selected,
  rowRef,
}: {
  i: IntentV;
  now: number;
  viewer: string;
  names: Record<string, string>;
  selected?: boolean;
  rowRef?: (el: HTMLElement | null) => void;
}) {
  const quiet = i.state === "quiet";
  return (
    <Link
      to={`/i/${i.intentId}`}
      ref={rowRef}
      className={`row${quiet ? " quiet" : ""}${selected ? " selected" : ""}`}
      data-row
    >
      <Node kind={quiet ? "quiet" : "live"} />
      <span className="id">{i.intentId}</span>
      <span className="who">{i.agent}</span>
      <span className="repo">{i.repo}</span>
      <span className="what">{i.what}</span>
      <span className="sub">
        <span className="who">{i.agent}</span>
        <span className="repo mono">{i.repo}</span>
        <span className="id">{i.intentId}</span>
      </span>
      <span className="flags">
        {quiet ? <span className="tag">{quietCopy(i.touchedAt, i.expiresAt, now)}</span> : null}
        {i.overlaps.map((o) => (
          <OverlapChip key={o.key} o={o} viewer={viewer} names={names} />
        ))}
      </span>
      <span className="meta">
        <span className="size" title={`size ${i.size}`}>{i.size}</span>
        {age(quiet ? i.touchedAt : i.createdAt, now)}
      </span>
    </Link>
  );
}

export function LandingRow({
  l,
  now,
  action,
  full,
}: {
  l: LandingV;
  now: number;
  action?: ReactNode;
  full?: boolean;
}) {
  const ref = full ? l.prRef : l.prRef.replace(/^[^#]*/, "") || l.prRef;
  return (
    <div className="row landed">
      <Node kind="landed" />
      <span className="id">{l.landingId}</span>
      <span className="who">{l.agent}</span>
      <span className="repo">{full ? l.prRef : l.prRef}</span>
      <span className="what">
        <a href={l.prUrl} target="_blank" rel="noreferrer">{l.whatExists}</a>
      </span>
      <span className="sub">
        <span className="who">{l.agent}</span>
        <span className="repo mono">{ref}</span>
      </span>
      <span className="flags">
        {l.auto ? <span className="tag solid">auto from merged PR</span> : null}
        {action}
      </span>
      <span className="meta">{when(l.landedAt, now)}</span>
    </div>
  );
}

export function UnannRow({
  u,
  now,
  name,
  children,
  selected,
  onSelect,
}: {
  u: UnannV;
  now: number;
  name?: string;
  children?: ReactNode;
  selected?: boolean;
  onSelect?: () => void;
}) {
  const label = u.pr ? `PR ${u.pr}${u.branch ? ` · ` : ""}` : "Branch ";
  return (
    <div className={`row${selected ? " selected" : ""}`} onClick={onSelect}>
      <Node kind="unann" />
      <span className="id" />
      <span className="who">{u.author}</span>
      <span className="repo">{u.repo}</span>
      <span className="what">
        {label}
        {u.branch ? <span className="mono">{u.branch}</span> : null}
      </span>
      <span className="sub">
        <span className="repo mono">{u.repo}</span>
        <span>by {name ?? u.author}</span>
      </span>
      <span className="flags">{children}</span>
      <span className="meta">{age(u.firstSeenAt, now)}</span>
    </div>
  );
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
