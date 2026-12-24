// The invented team with agents that start work by themselves: one that is
// there, one that is away, one that vanished, and one assignment nobody could
// finish. Used by the browser suite and for taking pictures.
const MIN = 60_000, HOUR = 60 * MIN;
export async function plantAlone(app, { t, seed }) {
  const t0 = Date.now(), { ids } = seed;
  const as = async (actor, op, args, ago = 0, claim) => {
    const r = await t.mutation(app.internal.ops.actAs, { tenant: "example-org", login: actor.split("/")[0], actor, op, args, now: t0 - ago, ...(claim ? { claim } : {}) });
    if (!r.ok) throw new Error(`${op}: ${r.say}`);
    return r;
  };
  const take = async (actor, runner, projects, ago) => { const r = await as(actor, "work.take", { runner, projects }, ago); return { ...r, claim: r.id ? { item: r.id, n: r.claim } : undefined }; };
  // A watcher takes what comes first; here it finds this one only.
  const only = async (id, run) => {
    const away = (tenant, was) => t.run(async (c) => { for (const i of await c.db.query("work_items").collect()) if (i.itemId !== id && i.tenant === was) await c.db.patch(i._id, { tenant }); });
    await away("elsewhere", "example-org");
    try { return await run(); } finally { await away("example-org", "elsewhere"); }
  };
  const web = "alex-demo/web", codex = "jordan-demo/codex", claude = "alex-demo/claude", gemini = "sam-demo/gemini";

  // Sam's agent has not been there for three hours, and has work waiting for it.
  await as("sam-demo/web", "item.give", { id: ids.missing, to: "me" }, 4 * HOUR);
  await t.run(async (c) => { await c.db.insert("runners", { tenant: "example-org", login: "sam-demo", actor: gemini, runner: "office-2001-gemini", projects: ["offline-reader"], at: t0 - 3 * HOUR, until: t0 - 3 * HOUR + 5 * MIN }); });

  // Alex's agent began this and vanished; Jordan's carried on from what it had pushed.
  await as(web, "item.edit", { id: ids.covers, brief: "- Article page: the cover shows without a signal\n- List: the small cover shows without a signal\n- Settings: covers can be left out to save space" }, 5 * HOUR);
  const first = await only(ids.covers, () => take(claude, "desk-1001-claude", ["offline-reader"], 3 * HOUR));
  if (first.id !== ids.covers) throw new Error(`took ${first.id}`);
  await as(claude, "item.report", { id: ids.covers, text: "The cover on the article page is kept", next: "Keep the small one for the list", branch: "work/covers", commit: "4f1c9a27d0", files: ["src/store/covers.ts"], evidence: [{ part: 1, where: "Article page", shows: "The cover is there in flight mode" }] }, 2 * HOUR, first.claim);
  const second = await only(ids.covers, () => take(codex, "studio-3003-codex", ["offline-reader"], 40 * MIN));
  if (second.id !== ids.covers) throw new Error(`took ${second.id}`);
  await as(codex, "item.report", { id: ids.covers, text: "The list keeps its small covers too", next: "Let people leave covers out", commit: "b82e6d1034", evidence: [{ part: 2, where: "List", shows: "Twenty covers in flight mode" }] }, 12 * MIN, second.claim);
  await as(codex, "work.keep", { id: ids.covers, claim: second.claim.n, runner: "studio-3003-codex" }, 2 * MIN, second.claim);

  // Three runs led nowhere.
  for (const n of [0, 1, 2]) {
    const r = await only(ids.clean, () => take(claude, "desk-1001-claude", ["offline-reader"], 90 * MIN - n * 20 * MIN));
    if (r.id !== ids.clean) throw new Error(`took ${r.id}`);
    await as(claude, "work.end", { id: ids.clean, claim: r.claim.n, runner: "desk-1001-claude", note: ["The tests of the store did not start.", "The tests of the store did not start.", "Not clear which articles count as old."][n] }, 80 * MIN - n * 20 * MIN, r.claim);
  }
  return { as, take, claims: { covers: second.claim } };
}
