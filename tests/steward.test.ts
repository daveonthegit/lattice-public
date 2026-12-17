import { describe, expect, it } from "vitest";
import { internal } from "../convex/_generated/api";
import { createAuthedUser, createTestBackend } from "./helpers";

type T = ReturnType<typeof createTestBackend>;

async function post(
  t: T,
  headers: Headers,
  body: Record<string, unknown>,
  extra: Record<string, string> = {},
) {
  const h = new Headers(headers);
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return t.fetch("/api/intents", {
    method: "POST",
    headers: h,
    body: JSON.stringify(body),
  });
}

const scout = (task: string, extra: Record<string, unknown> = {}) => ({
  source: "steward",
  repo: "api-server",
  what: "scout the thing",
  task,
  ...extra,
});

const intentCount = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("intents").collect()).length);

describe("steward intents (contract steward-intent/1)", () => {
  it("is idempotent per (tenant, task), including detached scouts", async () => {
    const t = createTestBackend();
    const u = await createAuthedUser(t, "alice", "steward", "Acme-Corp");
    const tenant = { "X-Lattice-Tenant": "acme-corp" };
    const first = await post(t, u.headers, scout("task-1"), tenant);
    expect(first.status).toBe(200);
    const a = (await first.json()) as any;
    expect(a.created).toBe(true);
    expect(a.intent.branch).toBeUndefined();

    const retry = await post(t, u.headers, scout("task-1", { what: "changed" }), tenant);
    const b = (await retry.json()) as any;
    expect(b.created).toBe(false);
    expect(b.intent.intentId).toBe(a.intent.intentId);
    expect(b.intent.what).toBe("scout the thing");
    expect(b.message).toContain("already posted");
    expect(await intentCount(t)).toBe(1);
    const events = await t.run(async (ctx) => ctx.db.query("events").collect());
    expect(events.filter((e) => e.type === "intent.posted")).toHaveLength(1);
  });

  it("replays even after the intent is dropped or on a different repo", async () => {
    const t = createTestBackend();
    const u = await createAuthedUser(t, "alice", "steward", "acme-corp");
    const a = (await (await post(t, u.headers, scout("task-9"))).json()) as any;
    await t.run(async (ctx) => {
      const row = await ctx.db.query("intents").first();
      await ctx.db.patch(row!._id, { state: "dropped" });
    });
    const b = (await (await post(t, u.headers, scout("task-9", { repo: "other" }))).json()) as any;
    expect(b.created).toBe(false);
    expect(b.intent.intentId).toBe(a.intent.intentId);
    expect(b.intent.state).toBe("dropped");
    expect(await intentCount(t)).toBe(1);
  });

  it("concurrent duplicate deliveries create exactly one intent", async () => {
    const t = createTestBackend();
    const u = await createAuthedUser(t, "alice", "steward", "acme-corp");
    const rs = await Promise.all(
      Array.from({ length: 8 }, () => post(t, u.headers, scout("task-c"))),
    );
    const bodies = (await Promise.all(rs.map((r) => r.json()))) as any[];
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(bodies.filter((b) => b.created)).toHaveLength(1);
    expect(new Set(bodies.map((b) => b.intent.intentId)).size).toBe(1);
    expect(await intentCount(t)).toBe(1);
  });

  it("isolates tenants: same task id in two tenants stays separate", async () => {
    const t = createTestBackend();
    const acme = await createAuthedUser(t, "alice", "steward", "acme-corp");
    const other = await createAuthedUser(t, "bob", "steward", "beta-org");
    const a = (await (await post(t, acme.headers, scout("same"))).json()) as any;
    const b = (await (await post(t, other.headers, scout("same"))).json()) as any;
    expect(a.created && b.created).toBe(true);
    expect(a.intent.intentId).not.toBe(b.intent.intentId);
    expect(a.intent.tenant).toBe("acme-corp");
    expect(b.intent.tenant).toBe("beta-org");
    // Replays stay inside their own tenant.
    const a2 = (await (await post(t, acme.headers, scout("same"))).json()) as any;
    expect(a2.intent.intentId).toBe(a.intent.intentId);
    expect(await intentCount(t)).toBe(2);
  });

  it("rejects a tenant header that does not match the token (personal or other orgs)", async () => {
    const t = createTestBackend();
    const u = await createAuthedUser(t, "alice", "steward", "acme-corp");
    for (const claimed of ["other-user", "beta-labs", "Gamma-Org"]) {
      const res = await post(t, u.headers, scout("task-x"), { "X-Lattice-Tenant": claimed });
      expect(res.status).toBe(403);
      expect(((await res.json()) as any).error).toBe("tenant_mismatch");
    }
    expect(await intentCount(t)).toBe(0);
  });

  it("refuses steward intents from tokens with no tenant, and without a task", async () => {
    const t = createTestBackend();
    const legacy = await createAuthedUser(t, "carol", "steward");
    const res = await post(t, legacy.headers, scout("task-l"));
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error).toBe("tenant_required");

    const u = await createAuthedUser(t, "alice", "steward", "acme-corp");
    const noTask = await post(t, u.headers, { source: "steward", repo: "r", what: "w" });
    expect(noTask.status).toBe(400);
    const withId = await post(t, u.headers, scout("t", { intentId: "i7f3" }));
    expect(withId.status).toBe(400);
    expect(await intentCount(t)).toBe(0);
  });

  it("leaves ordinary interactive posts alone", async () => {
    const t = createTestBackend();
    const legacy = await createAuthedUser(t, "carol", "cli");
    const body = { repo: "r", what: "w", branch: "b", task: "same" };
    const a = (await (await post(t, legacy.headers, body, { "X-Lattice-Tenant": "anything" })).json()) as any;
    expect(a.created).toBe(true);
    const b = (await (await post(t, legacy.headers, body)).json()) as any;
    expect(b.created).toBe(false); // branch upsert, as before
    const c = await post(t, legacy.headers, { repo: "r", what: "w2", task: "same" });
    expect(((await c.json()) as any).created).toBe(true);
    const d = await post(t, legacy.headers, { repo: "r", what: "w3", task: "same" });
    expect(((await d.json()) as any).created).toBe(true); // task is no key for non-steward
  });

  it("keeps one intent per task when tasks share a branch (same tenant, same actor)", async () => {
    const t = createTestBackend();
    const u = await createAuthedUser(t, "alice", "steward", "acme-corp");
    const a = (await (await post(t, u.headers, scout("A", { branch: "feat/x", what: "title A" }))).json()) as any;
    const b = (await (await post(t, u.headers, scout("B", { branch: "feat/x", what: "title B" }))).json()) as any;
    expect(b.created).toBe(true);
    expect(b.intent.intentId).not.toBe(a.intent.intentId);
    const a2 = (await (await post(t, u.headers, scout("A", { branch: "feat/x", what: "title A" }))).json()) as any;
    expect(a2.created).toBe(false);
    expect(a2.intent.intentId).toBe(a.intent.intentId);
    const rows = await t.run(async (ctx) => ctx.db.query("intents").collect());
    expect(rows.map((r) => [r.task, r.what]).sort()).toEqual([["A", "title A"], ["B", "title B"]]);
  });

  it("same actor, same branch, different tenants never share a row", async () => {
    const t = createTestBackend();
    const acme = await createAuthedUser(t, "alice", "steward", "acme-corp");
    const other = await createAuthedUser(t, "alice", "steward", "beta-org");
    await post(t, acme.headers, scout("A", { branch: "feat/x" }));
    const b = (await (await post(t, other.headers, scout("B", { branch: "feat/x" }))).json()) as any;
    expect(b.created).toBe(true);
    const rows = await t.run(async (ctx) => ctx.db.query("intents").collect());
    expect(rows.map((r) => [r.tenant, r.task]).sort()).toEqual([["acme-corp", "A"], ["beta-org", "B"]]);
    // ordinary posts on that branch do not refresh either steward row
    const cli = await createAuthedUser(t, "alice", "steward", "acme-corp");
    await post(t, cli.headers, { repo: "api-server", what: "ordinary", branch: "feat/x", source: "cli", task: "Z" });
    const after = await t.run(async (ctx) => ctx.db.query("intents").collect());
    expect(after).toHaveLength(3);
    expect(after.find((r) => r.task === "A")!.what).toBe("scout the thing");
  });

  it("an earlier ordinary post with the same task does not occupy the steward key", async () => {
    const t = createTestBackend();
    const u = await createAuthedUser(t, "alice", "cli", "acme-corp");
    const hook = await post(t, u.headers, { repo: "r", what: "commit subject", source: "hook", task: "task-1" });
    expect(((await hook.json()) as any).created).toBe(true);
    const s = (await (await post(t, u.headers, scout("task-1", { what: "Scheduled task title", repo: "api-server" }))).json()) as any;
    expect(s.created).toBe(true);
    expect(s.intent.what).toBe("Scheduled task title");
    expect(s.intent.source).toBe("steward");
    expect(await intentCount(t)).toBe(2);
  });

  it("demo seed runs with its steward rows", async () => {
    const t = createTestBackend();
    process.env.LATTICE_ALLOW_DEMO_SEED = "1";
    try {
      await t.mutation(internal.seed.demo, {});
    } finally {
      delete process.env.LATTICE_ALLOW_DEMO_SEED;
    }
    expect(await intentCount(t)).toBeGreaterThan(0);
  });
});
