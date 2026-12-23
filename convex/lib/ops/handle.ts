// Dealing with questions: the list a watcher reads, taking one, reporting on it
// and giving it to a person. See lib/asks.ts for the rules.
import { ASK_LEASE_MS, askCoverage, asksOf, asRequest, clearanceText, eventOf, handlingOf, held, isTheirs, lapse, LIMITS, MAX_LAPSES, packAsk, TELLING_MS, toldOf, toPerson, type Ask, type Handling } from "../asks";
import { automationOn, record } from "../coord";
import { DAY_MS } from "../constants";
import { EVIDENCE_ABOUT, some, withEvidence } from "../coverage";
import { sanitizeOneLine } from "../sanitize";
import { askCan, findAsk } from "./people";
import { fail, num, opt, pick, read, rows, str, write, yes, type Caller, type Failure, type Op } from "./types";

const ASK = str("Question id", 40);
const RUNNER = str("Which running agent this is: one fixed name for each machine or session, the same after a restart", 80);
const VERSION = num("The version ask.take answered with");
const PAGE = 20;

/** The one running agent that took it, with the version it took. Its helpers may sign in under another agent name. */
async function myAsk(ctx: Parameters<typeof findAsk>[0], c: Caller, a: { ask: string; runner: string; version: number }): Promise<{ ask: Ask; h: Handling } | Failure> {
  const ask = await findAsk(ctx, c, a.ask);
  if (!ask || (askCan(ask, c.login) === "none" && ask.fromLogin !== c.login && ask.to !== c.login && ask.to !== "@all")) return fail(404, "not_found", `There is no question ${a.ask}.`);
  if (ask.state !== "open") return fail(409, "already_answered", `Question ${ask.askId} was already answered. Stop here.`, { state: ask.state });
  const h = handlingOf(ask);
  if (!held(h, c.now) || h.login !== c.login || h.runner !== a.runner || h.version !== a.version) return fail(409, "moved_on", `You no longer have question ${ask.askId}. Stop here; to go on, take it again.`, { do: `ask.take ${ask.askId}` });
  return { ask, h };
}

export const HANDLE: Op[] = [
  read({
    name: "ask.queue", title: "See every question to deal with, whole, and who has it", args: { after: opt(str("Continue after this place: the `next` of the answer before", 60)) },
    run: async (ctx, c, a) => {
      const all = await asksOf(ctx, c), on = await automationOn(ctx, c.tenant, "asks");
      const place = (q: Ask) => `${q.createdAt}:${q.askId}`, [at, id] = (a.after ?? "").split(":");
      const rest = a.after ? all.filter((q) => q.createdAt > Number(at) || (q.createdAt === Number(at) && q.askId > (id ?? ""))) : all;
      const page = rest.slice(0, PAGE);
      return { ok: true, at: c.now, on, total: all.length, asks: await Promise.all(page.map((q) => packAsk(ctx, c, q, on))), ...(rest.length > PAGE ? { next: place(page.at(-1)!) } : {}), limits: LIMITS };
    },
  }),
  write({
    name: "ask.take", title: "Take a question to deal with", core: true, typed: ["ask"], args: { ask: opt(str("Question id; the oldest free one if left out", 40)), runner: RUNNER },
    run: async (ctx, c, a) => {
      if (!(await automationOn(ctx, c.tenant, "asks"))) return fail(409, "automation_off", "Handling questions automatically is turned off for this team. People answer them.");
      const take = async (ask: Ask, h: Handling, again: boolean) => {
        const next: Handling = again ? { ...h, until: c.now + ASK_LEASE_MS } : { ...h, state: "taken", login: c.login, runner: a.runner, actor: c.actor, until: c.now + ASK_LEASE_MS, version: h.version + 1, why: undefined };
        await ctx.db.patch(ask._id, { handling: next, dueAt: next.until });
        if (!again) await record(ctx, c, "ask.take", { askId: ask.askId });
        return { ok: true as const, id: ask.askId, version: next.version, until: next.until, again, limits: LIMITS, ask: await packAsk(ctx, c, { ...ask, handling: next }), say: again ? `You already have question ${ask.askId}.` : `Question ${ask.askId} is yours. Answer it with ask.answer, or give it back with ask.handoff.` };
      };
      const all = a.ask ? [] : (await asksOf(ctx, c)).filter((q) => q.state === "open");
      // After a restart, finish what this agent had.
      const mine = all.find((q) => { const h = handlingOf(q); return held(h, c.now) && h.login === c.login && h.runner === a.runner; });
      if (mine) return take(mine, handlingOf(mine), true);
      if (a.ask) {
        const ask = await findAsk(ctx, c, a.ask);
        if (!ask || (ask.to !== c.login && ask.to !== "@all" && ask.fromLogin !== c.login)) return fail(404, "not_found", `There is no question ${a.ask}.`);
        if (askCan(ask, c.login) !== "answer") return ask.state === "open" ? fail(403, "not_recipient", "You asked this. Someone else answers it.") : fail(409, "already_answered", "This question is already settled.");
        all.push(ask);
      }
      const forPerson: string[] = [], elsewhere: string[] = [];
      // Questions sent to this person come before those sent to everyone.
      for (let ask of [...all.filter((q) => q.to === c.login), ...all.filter((q) => q.to === "@all")]) {
        let h = handlingOf(ask);
        if (held(h, c.now)) {
          if (a.ask && h.login === c.login && h.runner === a.runner) return take(ask, h, true);
          elsewhere.push(ask.askId); continue;
        }
        if (h.login && h.login !== c.login) { elsewhere.push(ask.askId); continue; }
        if (h.state === "taken") { h = await lapse(ctx, c, ask); ask = { ...ask, handling: h }; }
        const p = await packAsk(ctx, c, ask);
        if (p.state === "person") {
          if (h.state === "person" && h.login === c.login && !h.approvalId) await toPerson(ctx, c, ask, c.login, h.why ?? [], h.note);
          forPerson.push(ask.askId);
          if (a.ask) return { ok: true, id: null, needsPerson: true, ask: await packAsk(ctx, c, (await ctx.db.get(ask._id))!), say: `A person decides about question ${ask.askId}: ${p.whyText} Nothing was started.` };
          continue;
        }
        return take(ask, h, false);
      }
      if (a.ask) return fail(409, "taken", `Another agent is on question ${a.ask}.`);
      return { ok: true, id: null, forPerson, elsewhere, say: `Nothing to take.${forPerson.length ? ` ${forPerson.length} ${forPerson.length === 1 ? "waits" : "wait"} for a person: see ask.queue.` : ""}` };
    },
  }),
  write({
    name: "ask.report", title: "Say how far a question is, and keep it", core: true, typed: ["ask", "text"],
    args: { ask: ASK, text: opt(str("What is done now; leave out to only say you are still on it", 280)), runner: RUNNER, version: VERSION, evidence: opt(rows(EVIDENCE_ABOUT)) },
    run: async (ctx, c, a) => {
      const got = await myAsk(ctx, c, a as never);
      if ("ok" in got) return got;
      const { ask, h } = got;
      const w = a.evidence && !askCoverage(ask).parts.length ? { wrong: "This question is one thing, so it has no numbered parts. Say what you did in the text." } : withEvidence(asRequest(ask), a.evidence, c.actor, c.now);
      if ("wrong" in w) return fail(400, "bad_evidence", w.wrong);
      const until = c.now + ASK_LEASE_MS;
      const next: Handling = { ...h, until, evidence: w.evidence, ...(a.text?.trim() ? { report: { text: sanitizeOneLine(a.text, 280), by: c.actor, at: c.now } } : {}) };
      await ctx.db.patch(ask._id, { handling: next, dueAt: until });
      const { parts, unresolved } = askCoverage({ ...ask, handling: next }), left = parts.filter((p) => p.state !== "shown").length;
      return { ok: true, id: ask.askId, version: h.version, until, ...(parts.length ? { parts, unresolved } : {}), say: `Noted. The question is still open.${left ? ` ${some(left, parts.length)} still ${left === 1 ? "needs" : "need"} evidence.` : ""}` };
    },
  }),
  write({
    name: "ask.handoff", title: "Stop on a question: give it to a person, or back to other agents", core: true, typed: ["ask", "why", "text"],
    args: { ask: ASK, why: pick("unclear, sensitive, approval or blocked give it to the person; pause gives it back to agents", ["unclear", "sensitive", "approval", "blocked", "pause"]), text: str("What you found, and what the person has to decide", 500), runner: RUNNER, version: VERSION },
    run: async (ctx, c, a) => {
      const got = await myAsk(ctx, c, a as never);
      if ("ok" in got) return got;
      const text = sanitizeOneLine(a.text, 500), ask: Ask = { ...got.ask, handling: { ...got.h, report: { text: sanitizeOneLine(text, 280), by: c.actor, at: c.now } } };
      if (a.why === "pause") {
        const h = await lapse(ctx, c, ask);
        return { ok: true, id: ask.askId, state: h.state, say: h.state === "person" ? `Stopped ${MAX_LAPSES} times now. ${c.login} was told.` : "Given back. Another agent can take it." };
      }
      await toPerson(ctx, c, ask, c.login, [a.why], text);
      return { ok: true, id: ask.askId, state: "person", say: `${c.login} was told, with your note. The question is still open.` };
    },
  }),
  write({
    name: "ask.clear", title: "Let an agent carry out a question", person: true, typed: ["ask"], args: { ask: ASK, note: opt(str("What it may and may not do", 280)) },
    ask: async (ctx, c, a) => {
      const ask = await findAsk(ctx, c, a.ask as string);
      return ask && askCan(ask, c.login) === "answer" && isTheirs(handlingOf(ask), c.login) ? clearanceText(ask, handlingOf(ask).why ?? [], handlingOf(ask).note) : null;
    },
    run: async (ctx, c, a) => {
      const ask = await findAsk(ctx, c, a.ask);
      if (!ask || askCan(ask, c.login) !== "answer") return fail(404, "not_found", `There is no open question ${a.ask} for you.`);
      const h = handlingOf(ask);
      if (h.state !== "person") return { ok: true, id: ask.askId, say: "Agents can already take it." };
      if (!isTheirs(h, c.login)) return fail(403, "not_yours", `${h.login} decides about this one.`);
      await ctx.db.patch(ask._id, { handling: { ...h, state: "free", login: c.login, why: undefined, cleared: { by: c.login, at: c.now, note: a.note }, lapses: 0, nudges: 0, version: h.version + 1 }, dueAt: c.now + ASK_LEASE_MS });
      await record(ctx, c, "ask.clear", { askId: ask.askId });
      return { ok: true, id: ask.askId, say: "Your next free agent takes it. It still may not merge, deploy or delete for it." };
    },
  }),
  write({
    // Two machines watch for the same person. The first to call shows the message; if it dies, another does.
    name: "ask.told", title: "Show a message about a question once", args: { ask: ASK, event: str("The `event` of that question in ask.queue", 80), runner: RUNNER, shown: opt(yes("It was shown to the person")) },
    run: async (ctx, c, a) => {
      const ask = await findAsk(ctx, c, a.ask);
      if (!ask || (ask.to !== c.login && ask.to !== "@all" && ask.fromLogin !== c.login)) return fail(404, "not_found", `There is no question ${a.ask}.`);
      const p = ask.state === "open" || ask.state === "counter" ? await packAsk(ctx, c, ask, await automationOn(ctx, c.tenant, "asks")) : null;
      const h = handlingOf(ask), told = toldOf(ask, h, c.login);
      if (!p?.tell || eventOf(ask, h) !== a.event || (told && told.runner !== a.runner && c.now - told.at < TELLING_MS)) return { ok: true, tell: false, say: "Nothing to show: it was shown, or it changed." };
      await ctx.db.patch(ask._id, { handling: { ...h, told: [...(h.told ?? []).filter((t) => t.event === a.event && t.login !== c.login), { event: a.event, login: c.login, runner: a.runner, at: c.now, shown: a.shown ?? false }] }, dueAt: ask.dueAt ?? c.now + DAY_MS });
      return { ok: true, tell: !a.shown, say: a.shown ? "Noted." : "Show it, then say so." };
    },
  }),
];
