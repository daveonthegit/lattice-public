// Answering a question in the way it was asked.
import { useId, useState } from "react";
import { MAX_ASK_LENGTH } from "../../convex/lib/constants";
import { useAct, useBusy } from "./ops";

const BINARY = /^(ok|okay|can|could|may|might|should|shall|is|are|was|were|am|do|does|did|will|would|have|has|had|any|anyone|anybody)\b/i;
/** Only a question with two answers gets the two buttons. “This or that?” does not. */
export function yesOrNo(text: string): boolean {
  const asked = text.split(/(?<=[.!?])\s+/).filter((s) => s.trim().endsWith("?"));
  return asked.length > 0 && asked.every((s) => BINARY.test(s.trim()) && !/\bor\b(?! not\?)/i.test(s));
}

export function WordsAnswer({ ask, counter, onCancel }: { ask: string; counter?: boolean; onCancel?: () => void }) {
  const act = useAct(), [busy, run] = useBusy(), [text, setText] = useState(""), id = useId();
  return (
    <form className="wordsanswer" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void run(() => act("ask.answer", { ask, answer: counter ? "counter" : "done", text })); }}>
      <label htmlFor={id}>Your answer</label>
      <textarea id={id} className="field grow" rows={2} maxLength={MAX_ASK_LENGTH} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
      <div className="btnrow"><button className="btn primary" aria-disabled={busy || !text.trim()}>Send</button>
        {onCancel ? <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button> : null}</div>
    </form>
  );
}
