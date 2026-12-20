import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { generateToken, sha256Hex } from "../convex/lib/ids";
import { createAuthedUser, createTestBackend } from "./helpers";

type T = ReturnType<typeof createTestBackend>;
const ORG = "synth-alpha";
const NOW = Date.now();

afterEach(() => vi.unstubAllEnvs());

/** Raw inserts shaped like rows written before organization labels existed. */
async function seedLegacy(t: T, opts: { tenant?: string } = {}) {
  const tenant = opts.tenant;
  const label = tenant ? { tenant } : {};
  return t.run(async (ctx) => {
    await ctx.db.insert("people", { login: "alex-demo", name: "Alex Demo", aliases: [], kind: "human" });
    await ctx.db.insert("actors", { actorId: "alex-demo/cli", login: "alex-demo", agent: "cli", lastSeenAt: NOW - 1000, ...(tenant ? { seenTenants: [{ tenant, lastSeenAt: NOW - 1000 }] } : {}) });
    await ctx.db.insert("intents", {
      intentId: "i0a1", actor: "alex-demo/cli", login: "alex-demo", repo: "core-api", areas: ["auth"],
      what: "Legacy live work", size: "M", branch: "feat/legacy", files: ["src/a.ts"], source: "cli",
      state: "live", createdAt: NOW - 5000, touchedAt: NOW - 4000, quietAt: NOW + 3_600_000, expiresAt: NOW + 7_200_000, ...label,
    });
    await ctx.db.insert("landings", {
      landingId: "l0a1", actor: "alex-demo/cli", login: "alex-demo", repo: "core-api",
      prUrl: "https://example.com/acme/core-api/pull/1", whatExists: "Legacy landing", intentId: "i0a1",
      files: [], auto: false, landedAt: NOW - 3000, ...label,
    });
    await ctx.db.insert("asks", {
      askId: "a0a1", fromActor: "alex-demo/cli", fromLogin: "alex-demo", to: "jordan-demo", text: "Legacy open ask",
      state: "open", createdAt: NOW - 2000, updatedAt: NOW - 2000, ...label,
    });
    await ctx.db.insert("asks", {
      askId: "a0a2", fromActor: "alex-demo/cli", fromLogin: "alex-demo", to: "@all", text: "Legacy broadcast",
      state: "open", createdAt: NOW - 1900, updatedAt: NOW - 1900, ...label,
    });
    await ctx.db.insert("gh_activity", {
      repo: "core-api", branch: "feat/legacy", author: "alex-demo", firstSeenAt: NOW - 6000, matchedIntentId: "i0a1", ...label,
    });
    await ctx.db.insert("events", {
      at: NOW - 5000, actor: "alex-demo/cli", type: "intent.posted", payloadJson: JSON.stringify({ intentId: "i0a1" }), ...label,
    });
  });
}

async function dump(t: T) {
  return t.run(async (ctx) => {
    const out: Record<string, unknown[]> = {};
    for (const table of ["asks", "intents", "landings", "gh_activity", "events", "actors", "tokens", "sessions", "people"] as const) {
      out[table] = await ctx.db.query(table).collect();
    }
    return out;
  });
}

function strip(rows: unknown[]) {
  return rows.map((r) => {
    const { tenant: _t, seenTenants: _s, ...rest } = r as Record<string, unknown>;
    return rest;
  });
}

async function look(t: T, headers: Headers) {
  const res = await t.fetch("/api/look?all=1&format=json", { headers });
  return { status: res.status, body: (await res.json()) as any };
}

async function prep(t: T) {
  const preview = await t.query(internal.legacyOrgLabel.preview, { org: ORG });
  return preview;
}

describe("one-time legacy organization labeling", () => {
  it("makes pre-upgrade open asks and history visible and answerable, keeping everything else identical", async () => {
    vi.stubEnv("LATTICE_GITHUB_ORG", ORG);
    const t = createTestBackend();
    await seedLegacy(t);
    // Current-version rows that already carry the label, plus a legacy credential.
    const jordan = await createAuthedUser(t, "jordan-demo", "cli", ORG);
    const legacyToken = await createAuthedUser(t, "old-demo", "cli");
    const labeledAsk = await t.mutation(internal.asks.createAsk, {
      actor: "jordan-demo/cli", login: "jordan-demo", tenant: ORG, to: "alex-demo", text: "Already labeled",
    });

    // Before: the upgrade hides legacy asks and replies fail.
    const before = await look(t, jordan.headers);
    expect(before.body.asksForYou.map((a: any) => a.askId)).not.toContain("a0a1");
    const lost = await t.fetch("/api/asks/reply", {
      method: "POST", headers: jordan.headers, body: JSON.stringify({ askId: "a0a1", decision: "yes" }),
    });
    expect(lost.status).toBe(404);

    const snapshot = await dump(t);
    const preview = await prep(t);
    expect(preview.ok).toBe(true);
    expect(preview.tables.asks).toEqual({ total: 3, labeled: 1, unlabeled: 2 });
    expect(preview.tables.events.unlabeled).toBeGreaterThan(0);
    expect(preview.unlabeledCredentials.tokens).toBe(1);
    expect(await dump(t)).toEqual(snapshot); // preview wrote nothing

    // Missing / stale fingerprint is refused and changes nothing.
    await expect(t.mutation(internal.legacyOrgLabel.apply, { org: ORG })).rejects.toThrow(/expectedFingerprint/);
    await expect(
      t.mutation(internal.legacyOrgLabel.apply, { org: ORG, expectedFingerprint: "00000000" }),
    ).rejects.toThrow(/fingerprint mismatch/);
    expect(await dump(t)).toEqual(snapshot);

    const res = await t.mutation(internal.legacyOrgLabel.apply, { org: ORG, expectedFingerprint: preview.fingerprint });
    expect(res.noop).toBe(false);
    expect(res.changed).toBe(preview.toLabel);

    // Only labels changed: every other field, id and link is identical.
    const after = await dump(t);
    for (const table of ["asks", "intents", "landings", "gh_activity", "events", "actors", "people"]) {
      expect(strip(after[table]!)).toEqual(strip(snapshot[table]!));
    }
    expect(after.tokens).toEqual(snapshot.tokens);
    expect(after.sessions).toEqual(snapshot.sessions);
    const labeledBefore = (snapshot.asks as any[]).find((a) => a.askId === labeledAsk.askId);
    expect((after.asks as any[]).find((a) => a.askId === labeledAsk.askId)).toEqual(labeledBefore);
    for (const table of ["asks", "intents", "landings", "gh_activity", "events"]) {
      expect((after[table] as any[]).every((r) => r.tenant === ORG)).toBe(true);
    }

    // Open requests and activity are visible and answerable.
    const visible = await look(t, jordan.headers);
    expect(visible.body.asksForYou.map((a: any) => a.askId).sort()).toEqual(["a0a1", "a0a2"]);
    expect(JSON.stringify(visible.body)).toContain("Legacy live work");
    const answered = await t.fetch("/api/asks/reply", {
      method: "POST", headers: jordan.headers, body: JSON.stringify({ askId: "a0a1", decision: "yes", text: "ok" }),
    });
    expect(answered.status).toBe(200);
    const ask = await t.run(async (ctx) => ctx.db.query("asks").withIndex("by_askId", (q) => q.eq("askId", "a0a1")).first());
    expect(ask?.state).toBe("yes");
    const web = await t.query(api.web.shell, { session: await webSession(t, "jordan-demo") });
    expect(web).toMatchObject({ liveCount: 1, asksForYou: 1 });

    // Verify, rerun no-op.
    const v = await t.query(internal.legacyOrgLabel.verify, { org: ORG });
    expect(v.verified).toBe(true);
    const settled = await dump(t);
    const again = await t.mutation(internal.legacyOrgLabel.apply, { org: ORG });
    expect(again.noop).toBe(true);
    expect(again.changed).toBe(0);
    expect(await dump(t)).toEqual(settled);
    // Other teams still see nothing of it; a legacy credential stays refused.
    // (Created after labeling: a store that already held another org's credentials would be refused.)
    const beta = await createAuthedUser(t, "casey-beta", "cli", "synth-beta");
    const betaLook = await look(t, beta.headers);
    expect(JSON.stringify(betaLook.body)).not.toContain("Legacy");
    expect(betaLook.body.asksForYouCount).toBe(0);
    expect((await look(t, legacyToken.headers)).status).toBe(403);

  });

  it("recovers: revert removes exactly the labels apply added", async () => {
    vi.stubEnv("LATTICE_GITHUB_ORG", ORG);
    const t = createTestBackend();
    await seedLegacy(t);
    const jordan = await createAuthedUser(t, "jordan-demo", "cli", ORG);
    await t.mutation(internal.asks.createAsk, {
      actor: "jordan-demo/cli", login: "jordan-demo", tenant: ORG, to: "alex-demo", text: "Keep my label",
    });
    const snapshot = await dump(t);
    const p = await prep(t);
    const res = await t.mutation(internal.legacyOrgLabel.apply, { org: ORG, expectedFingerprint: p.fingerprint });
    await t.mutation(internal.legacyOrgLabel.revert, { org: ORG, manifest: res.manifest });
    expect(await dump(t)).toEqual(snapshot);
    void jordan;
  });

  it("is a no-op on an empty store and on a store with no legacy rows", async () => {
    vi.stubEnv("LATTICE_GITHUB_ORG", ORG);
    const t = createTestBackend();
    const p = await prep(t);
    expect(p.ok).toBe(true);
    expect(p.toLabel).toBe(0);
    const r = await t.mutation(internal.legacyOrgLabel.apply, { org: ORG });
    expect(r).toMatchObject({ changed: 0, noop: true });
    expect((await t.query(internal.legacyOrgLabel.verify, { org: ORG })).verified).toBe(true);

    await seedLegacy(t, { tenant: ORG }); // already labeled
    const snap = await dump(t);
    expect((await t.mutation(internal.legacyOrgLabel.apply, { org: ORG })).noop).toBe(true);
    expect(await dump(t)).toEqual(snap);
  });

  it("refuses to run unless the server is dedicated to the named organization", async () => {
    const t = createTestBackend();
    await seedLegacy(t);
    const snap = await dump(t);
    await expect(t.query(internal.legacyOrgLabel.preview, { org: ORG })).rejects.toThrow(/not set/);
    vi.stubEnv("LATTICE_GITHUB_ORG", "synth-beta");
    await expect(t.query(internal.legacyOrgLabel.preview, { org: ORG })).rejects.toThrow(/does not match/);
    await expect(t.mutation(internal.legacyOrgLabel.apply, { org: ORG, expectedFingerprint: "x" })).rejects.toThrow(/does not match/);
    expect(await dump(t)).toEqual(snap);
  });

  describe("stops on ambiguous or conflicting records without changing anything", () => {
    async function expectRefused(t: T, reason: RegExp) {
      const snap = await dump(t);
      const p = await prep(t);
      expect(p.ok).toBe(false);
      expect(JSON.stringify(p.conflicts)).toMatch(reason);
      await expect(
        t.mutation(internal.legacyOrgLabel.apply, { org: ORG, expectedFingerprint: p.fingerprint }),
      ).rejects.toThrow(/refusing to label/);
      expect(await dump(t)).toEqual(snap);
      expect((await t.query(internal.legacyOrgLabel.verify, { org: ORG })).verified).toBe(false);
    }

    it("another organization's label on any record", async () => {
      vi.stubEnv("LATTICE_GITHUB_ORG", ORG);
      const t = createTestBackend();
      await seedLegacy(t);
      await t.run(async (ctx) => {
        await ctx.db.insert("asks", {
          askId: "a9z9", fromActor: "x/cli", fromLogin: "x", to: "@all", text: "other", state: "open",
          createdAt: NOW, updatedAt: NOW, tenant: "synth-beta",
        });
      });
      await expectRefused(t, /different organization/);
    });

    it("another organization's credentials or presence", async () => {
      vi.stubEnv("LATTICE_GITHUB_ORG", ORG);
      const t = createTestBackend();
      await seedLegacy(t);
      await createAuthedUser(t, "casey-beta", "cli", "synth-beta");
      await expectRefused(t, /tokens/);
      const t2 = createTestBackend();
      await seedLegacy(t2);
      await t2.run(async (ctx) => {
        const a = await ctx.db.query("actors").first();
        await ctx.db.patch(a!._id, { seenTenants: [{ tenant: "synth-beta", lastSeenAt: NOW }] });
      });
      await expectRefused(t2, /actors/);
    });

    it("non-canonical or blank labels", async () => {
      vi.stubEnv("LATTICE_GITHUB_ORG", ORG);
      const t = createTestBackend();
      await seedLegacy(t);
      await t.run(async (ctx) => {
        const a = await ctx.db.query("asks").first();
        await ctx.db.patch(a!._id, { tenant: "Synth-Alpha" });
        const i = await ctx.db.query("intents").first();
        await ctx.db.patch(i!._id, { tenant: "" });
      });
      await expectRefused(t, /canonical|blank/);
    });

    it("duplicate ids", async () => {
      vi.stubEnv("LATTICE_GITHUB_ORG", ORG);
      const t = createTestBackend();
      await seedLegacy(t);
      await t.run(async (ctx) => {
        await ctx.db.insert("asks", {
          askId: "a0a1", fromActor: "x/cli", fromLogin: "x", to: "@all", text: "dup", state: "open", createdAt: NOW, updatedAt: NOW,
        });
      });
      await expectRefused(t, /duplicate id/);
    });

    it("links that do not resolve", async () => {
      vi.stubEnv("LATTICE_GITHUB_ORG", ORG);
      const t = createTestBackend();
      await seedLegacy(t);
      await t.run(async (ctx) => {
        await ctx.db.insert("landings", {
          landingId: "l9z9", actor: "x/cli", login: "x", repo: "core-api", prUrl: "https://example.com/p/2",
          whatExists: "orphan", intentId: "i-missing", files: [], auto: false, landedAt: NOW,
        });
      });
      await expectRefused(t, /does not resolve/);
    });

    it("steward task collisions", async () => {
      vi.stubEnv("LATTICE_GITHUB_ORG", ORG);
      const t = createTestBackend();
      await seedLegacy(t);
      await t.run(async (ctx) => {
        const base = {
          actor: "x/steward", login: "x", repo: "core-api", areas: [], what: "w", size: "S" as const, files: [],
          source: "steward" as const, state: "live" as const, task: "task-1", createdAt: NOW, touchedAt: NOW,
          quietAt: NOW + 1, expiresAt: NOW + 2,
        };
        await ctx.db.insert("intents", { intentId: "i7a1", ...base });
        await ctx.db.insert("intents", { intentId: "i7a2", ...base, tenant: ORG });
      });
      await expectRefused(t, /collide/);
    });
  });
});

async function webSession(t: T, login: string) {
  const secret = generateToken().replace(/^lat_/, "lws_");
  await t.mutation(internal.sessions.createSession, {
    tokenHash: await sha256Hex(secret), login, tenant: ORG,
  });
  return secret;
}
