import { useMutation } from "convex/react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import { WordsAnswer, yesOrNo } from "./Answer";
import { useApp } from "./ctx";
import { ignoreShortcut } from "./keyboard";
import { agoLong } from "./format";
import { Icon, Kbd, type AskV } from "./ui";

export function stateLabel(a: AskV) {
  return a.state === "counter" ? "countered" : a.state === "withdrawn" ? "withdrawn" : a.state;
}

export function AskRefs({ a }: { a: AskV }) {
  if (!a.ref) return null;
  const isIntent = /^i[0-9a-z]{3}$/.test(a.ref);
  return (
    <div className="refs">
      {isIntent ? (
        <Link className="ref" to={`/i/${a.ref}`}><Icon name="link-round-angle" size="sm" />{a.ref}</Link>
      ) : (
        <span className="ref"><Icon name="git-pull-request" size="sm" />{a.ref}</span>
      )}
    </div>
  );
}

/** Only the focused request owns reply shortcuts. */
export function AnswerBar({ a }: { a: AskV }) {
  const { session, toast } = useApp();
  const reply = useMutation(api.web.replyAsk);
  const counterButton = useRef<HTMLButtonElement>(null);
  const [drafting, setDrafting] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const send = async (decision: "yes" | "no" | "counter" | "withdrawn", t?: string) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    const r = await reply({ session, askId: a.askId, decision, text: t })
      .catch(() => ({ ok: false, error: "offline" }));
    setBusy(false);
    if (!r.ok && r.error === "offline") { setErr("Reply could not be confirmed. Check the ask before retrying."); return; }
    if (!r.ok) { setErr(r.error === "counter_needs_text" ? "Write your counter first." : "You can't answer this one."); return; }
    setDrafting(false);
    toast(decision === "withdrawn" ? `Withdrew ${a.askId}` : `Answered ${a.askId}: ${decision}`);
  };

  const cancelCounter = () => {
    setDrafting(false);
    counterButton.current?.focus();
  };
  const can = a.viewerCan;
  if (can === "none") return null;
  if (can === "answer" && a.text && !yesOrNo(a.text)) return <WordsAnswer ask={a.askId} />;
  if (can === "withdraw") {
    return (
      <div className="answer">
        <button className="btn" disabled={busy} onClick={() => void send("withdrawn")}>Withdraw</button>
        {err ? <span className="errline">{err}</span> : null}
      </div>
    );
  }
  return (
    <>
      <div className="answer" onKeyDown={(e) => {
        if (e.repeat && e.key === "Enter") e.preventDefault();
        if (busy || drafting || e.metaKey || e.ctrlKey || ignoreShortcut(e.nativeEvent)) return;
        if (e.key === "y") void send("yes");
        else if (e.key === "n") void send("no");
        else if (e.key === "c" && can === "answer") setDrafting(true);
      }}>
        <button className="btn" disabled={busy} onClick={() => void send("yes")}>Yes<Kbd k="Y" /></button>
        <button className="btn no" disabled={busy} onClick={() => void send("no")}>No<Kbd k="N" /></button>
        {can === "answer" ? (
          <button ref={counterButton} className="btn" aria-pressed={drafting} onClick={() => setDrafting((d) => !d)}>Counter<Kbd k="C" /></button>
        ) : null}
        <span className="hint">or <span className="mono">lattice reply {a.askId} yes|no{can === "answer" ? "|counter" : ""}</span></span>
      </div>
      {drafting ? (
        <div style={{ marginTop: 12 }}>
          <label className="label" htmlFor={`c-${a.askId}`}>Your counter</label>
          <textarea id={`c-${a.askId}`} className="field" autoFocus maxLength={280} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancelCounter();
              if (!e.repeat && !e.nativeEvent.isComposing && text.trim() && e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send("counter", text);
            }} />
          <div className="counter-n">{text.length} / 280</div>
          <div className="btnrow" style={{ marginTop: 8 }}>
            <button className="btn primary" disabled={busy || !text.trim()} onClick={() => void send("counter", text)}>
              <Icon name="plain" size="sm" />Send counter<Kbd k="⌘↵" />
            </button>
            <button className="btn ghost" onClick={cancelCounter}>Cancel<kbd>Esc</kbd></button>
            <span className="note" style={{ marginLeft: "auto" }}>{a.fromLogin} answers yes or no</span>
          </div>
        </div>
      ) : null}
      {err ? <p className="errline" role="alert">{err}</p> : null}
    </>
  );
}

export function whoLine(a: AskV, viewer: string, names: Record<string, string>) {
  const from = a.fromLogin === viewer ? "you" : `${names[a.fromLogin] ?? a.fromLogin}/${a.fromAgent}`;
  const to = a.to === "@all" ? "@all" : a.to === viewer ? "you" : names[a.to] ?? a.to;
  return `${from} to ${to}`;
}

export { agoLong };
