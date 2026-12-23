// The words of a question, all of them. Nobody should answer half of one: a
// long question is read to its end before the answer buttons are there, and a
// question whose end was never saved says so and offers to ask for it.
import { Fragment, useState, type ReactNode } from "react";
import { MAX_ASK_LENGTH } from "../../convex/lib/constants";
import { useApp, useWho } from "./ctx";
import { copyText } from "./format";
import { useAct, useBusy } from "./ops";
import { Icon } from "./ui";

/** Longer than this is shown from its beginning, with a way to all of it. */
export const LONG = 600;
export { MAX_ASK_LENGTH };

const LINK = /(https?:\/\/[^\s<>"“”]*[^\s<>"“”.,;:!?)\]’'])/g;
/** Addresses can be pressed. Only web addresses, and never as HTML. */
export function linked(text: string): ReactNode {
  return text.split(LINK).map((x, n) => (n % 2 ? <a key={n} className="lnk" href={x} target="_blank" rel="noreferrer noopener">{x}</a> : <Fragment key={n}>{x}</Fragment>));
}

export function Words({ text, className = "ctext", children }: { text: string; className?: string; /** What can be done once all of it was read. */ children?: ReactNode }) {
  const { toast } = useApp(), long = text.length > LONG, [all, setAll] = useState(!long);
  return (
    <>
      <p className={`${className} words${all ? "" : " part"}`}>{linked(text)}</p>
      {long || text.length > 200 ? <div className="btnrow wordrow">{long ? <button className="btn sm" aria-expanded={all} onClick={() => setAll((a) => !a)}>{all ? "Show less" : "Read all of it"}</button> : null}<button className="btn ghost sm" onClick={() => void copyText(text).then((ok) => toast(ok ? "Copied the whole text." : "Could not copy it."))}><Icon name="copy" size="sm" />Copy</button></div> : null}
      {all ? children : <p className="hint">You can answer once you opened all of it.</p>}
    </>
  );
}

/** A question from before longer ones could be stored. The rest exists nowhere but with whoever wrote it. */
export function CutOff({ from, text, item, answer, children }: { from: string; text: string; item?: string; answer?: boolean; children?: ReactNode }) {
  const act = useAct(), who = useWho(), { viewer } = useApp(), [busy, run] = useBusy(), [asked, setAsked] = useState(false), [anyway, setAnyway] = useState(false);
  const rest = `Your ${answer ? "answer" : "question"} arrived without its end: “${text.slice(0, 80).trimEnd()}…”. What does the rest say?`;
  return (
    <>
      <div className="cutoff"><p><Icon name="danger-triangle" size="sm" /><span><b>The end of this was not saved.</b> An older version of Lattice cut long questions, so the words after “…” are gone.</span></p>
        {from === viewer ? null : asked ? <p className="quiet" role="status">{who(from, false)} was asked for the rest. The answer comes back under Questions.</p> : <div className="btnrow"><button className="btn primary" aria-disabled={busy} onClick={() => void run(async () => { const r = await act("ask.send", { to: from, text: rest, ...(item ? { item } : {}) }); if (r.ok) setAsked(true); })}>Ask {who(from, false)} for the rest</button>{children && !anyway ? <button className="btn ghost" onClick={() => setAnyway(true)}>Answer anyway</button> : null}</div>}
        {asked && children && !anyway ? <div className="btnrow"><button className="btn ghost" onClick={() => setAnyway(true)}>Answer anyway</button></div> : null}</div>
      {anyway ? children : null}
    </>
  );
}
