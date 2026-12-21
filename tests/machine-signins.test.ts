import { describe, expect, it } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { generateToken, sha256Hex } from "../convex/lib/ids";
import { createAuthedUser, createTestBackend } from "./helpers";

type T = ReturnType<typeof createTestBackend>;

async function webSession(t: T, login: string, tenant: string) {
  const secret = generateToken().replace(/^lat_/, "lws_");
  await t.mutation(internal.sessions.createSession, {
    tokenHash: await sha256Hex(secret),
    login,
    tenant,
  });
  return secret;
}

async function machine(t: T, login: string, tenant: string, label: string) {
  const token = generateToken();
  await t.mutation(internal.auth.issueToken, {
    tokenHash: await sha256Hex(token),
    login,
    tenant,
    label,
  });
  const headers = new Headers({
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  });
  return { token, headers };
}

const get = (t: T, h: Headers) => t.fetch("/api/signins", { headers: h });
const revoke = (t: T, h: Headers, body: unknown) =>
  t.fetch("/api/signins/revoke", { method: "POST", headers: h, body: JSON.stringify(body) });

async function ids(t: T, h: Headers) {
  const j = await (await get(t, h)).json();
  return j.signIns as Array<{ id: string; machine: string; ref: string; current: boolean; account: string }>;
}

describe("machine sign-ins: list and revoke", () => {
  it("lists only my own sign-ins and marks the current machine", async () => {
    const t = createTestBackend();
    const laptop = await machine(t, "alex-demo", "acme", "laptop");
    await machine(t, "alex-demo", "acme", "desktop");
    await machine(t, "jordan-demo", "acme", "jordan-laptop"); // other account, same org
    await machine(t, "alex-demo", "other-org", "alex-elsewhere"); // same login, other org

    const res = await get(t, laptop.headers);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.account).toBe("alex-demo");
    const names = body.signIns.map((s: { machine: string }) => s.machine).sort();
    expect(names).toEqual(["desktop", "laptop"]);
    const current = body.signIns.filter((s: { current: boolean }) => s.current);
    expect(current).toHaveLength(1);
    expect(current[0].machine).toBe("laptop");
    // No secrets leak in the view.
    expect(JSON.stringify(body)).not.toMatch(/tokenHash|lat_/);
  });

  it("tells duplicate machine names apart by id and ref", async () => {
    const t = createTestBackend();
    const a = await machine(t, "alex-demo", "acme", "work-mac");
    const b = await machine(t, "alex-demo", "acme", "work-mac");
    const rows = await ids(t, a.headers);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
    expect(new Set(rows.map((r) => r.ref)).size).toBe(2);
    expect(rows.filter((r) => r.current)).toHaveLength(1);

    // Revoke exactly the other one; the caller's own stays alive.
    const other = rows.find((r) => !r.current)!;
    const res = await revoke(t, a.headers, { id: other.id, confirm: true });
    expect(res.status).toBe(200);
    expect((await get(t, a.headers)).status).toBe(200);
    expect((await get(t, b.headers)).status).toBe(401);
  });

  it("revocation takes effect on the very next request and spares other sessions", async () => {
    const t = createTestBackend();
    const keep = await machine(t, "alex-demo", "acme", "keep");
    const drop = await machine(t, "alex-demo", "acme", "drop");
    const bystander = await machine(t, "jordan-demo", "acme", "keep");
    const target = (await ids(t, keep.headers)).find((r) => r.machine === "drop")!;

    expect((await get(t, drop.headers)).status).toBe(200);
    const res = await revoke(t, keep.headers, { id: target.id, confirm: true });
    expect(res.status).toBe(200);
    expect((await res.json()).target.machine).toBe("drop");

    expect((await get(t, drop.headers)).status).toBe(401);
    const post = await t.fetch("/api/intents", {
      method: "POST",
      headers: drop.headers,
      body: JSON.stringify({ repo: "api", what: "should fail" }),
    });
    expect(post.status).toBe(401);
    expect((await get(t, keep.headers)).status).toBe(200);
    expect((await get(t, bystander.headers)).status).toBe(200);
    expect(await ids(t, keep.headers)).toHaveLength(1);

    // Revoking again is a clean not_found, not a success.
    expect((await revoke(t, keep.headers, { id: target.id, confirm: true })).status).toBe(404);
  });

  it("requires explicit confirmation and an id", async () => {
    const t = createTestBackend();
    const a = await machine(t, "alex-demo", "acme", "a");
    const b = await machine(t, "alex-demo", "acme", "b");
    const target = (await ids(t, a.headers)).find((r) => !r.current)!;
    expect((await revoke(t, a.headers, { id: target.id })).status).toBe(400);
    expect((await revoke(t, a.headers, { id: target.id, confirm: "yes" })).status).toBe(400);
    expect((await revoke(t, a.headers, { confirm: true })).status).toBe(400);
    expect((await get(t, b.headers)).status).toBe(200);
  });

  it("denies cross-account revocation inside one org", async () => {
    const t = createTestBackend();
    const alex = await machine(t, "alex-demo", "acme", "alex-box");
    const jordan = await machine(t, "jordan-demo", "acme", "jordan-box");
    const alexRow = (await ids(t, alex.headers))[0]!;
    const res = await revoke(t, jordan.headers, { id: alexRow.id, confirm: true });
    expect(res.status).toBe(404);
    expect((await get(t, alex.headers)).status).toBe(200);
    // Indistinguishable from an id that never existed.
    const bogus = await revoke(t, jordan.headers, { id: "not-a-real-id", confirm: true });
    expect(bogus.status).toBe(404);
    expect(await res.json()).toEqual(await bogus.json());
  });

  it("denies cross-org revocation even for the same login", async () => {
    const t = createTestBackend();
    const acme = await machine(t, "alex-demo", "acme", "acme-box");
    const beta = await machine(t, "alex-demo", "beta", "beta-box");
    const acmeRow = (await ids(t, acme.headers))[0]!;
    const res = await revoke(t, beta.headers, { id: acmeRow.id, confirm: true });
    expect(res.status).toBe(404);
    expect((await get(t, acme.headers)).status).toBe(200);
    expect((await ids(t, beta.headers)).map((r) => r.machine)).toEqual(["beta-box"]);
  });

  it("refuses legacy tokens with no organization and unauthenticated callers", async () => {
    const t = createTestBackend();
    const legacy = await createAuthedUser(t, "orphan-demo", "cli");
    expect((await get(t, legacy.headers)).status).toBe(403);
    expect((await t.fetch("/api/signins")).status).toBe(401);
    expect(
      (await t.fetch("/api/signins/revoke", { method: "POST", body: "{}" })).status,
    ).toBe(401);
  });

  it("works from the web session with the same isolation", async () => {
    const t = createTestBackend();
    const alexMac = await machine(t, "alex-demo", "acme", "work-mac");
    await machine(t, "alex-demo", "acme", "work-mac");
    const jordanMac = await machine(t, "jordan-demo", "acme", "work-mac");
    await machine(t, "alex-demo", "beta", "beta-mac");
    const alexWeb = await webSession(t, "alex-demo", "acme");
    const jordanWeb = await webSession(t, "jordan-demo", "acme");

    const list = await t.query(api.machineSignIns.list, { session: alexWeb });
    if (!list.ok) throw new Error("expected ok");
    expect(list.signIns).toHaveLength(2);
    expect(list.signIns.every((s) => !s.current && s.account === "alex-demo")).toBe(true);

    const target = list.signIns[0]!;
    const denied = await t.mutation(api.machineSignIns.revoke, {
      session: jordanWeb, signInId: target.id, confirm: true,
    });
    expect(denied).toEqual({ ok: false, error: "not_found" });
    const unconfirmed = await t.mutation(api.machineSignIns.revoke, {
      session: alexWeb, signInId: target.id, confirm: false,
    });
    expect(unconfirmed).toEqual({ ok: false, error: "confirmation_required" });
    const noSession = await t.mutation(api.machineSignIns.revoke, {
      session: "lws_" + "0".repeat(64), signInId: target.id, confirm: true,
    });
    expect(noSession).toEqual({ ok: false, error: "unauthorized" });

    const done = await t.mutation(api.machineSignIns.revoke, {
      session: alexWeb, signInId: target.id, confirm: true,
    });
    expect(done.ok).toBe(true);
    const after = await t.query(api.machineSignIns.list, { session: alexWeb });
    if (!after.ok) throw new Error("expected ok");
    expect(after.signIns).toHaveLength(1);
    // Jordan's same-named machine and Alex's other org are untouched.
    expect((await get(t, jordanMac.headers)).status).toBe(200);
    void alexMac;
    expect(
      (await t.query(api.machineSignIns.list, { session: "" })),
    ).toEqual({ ok: false, error: "unauthorized" });
  });
});
