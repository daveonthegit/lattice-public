// How long a web sign-in lasts, and what ends it before its time.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { buildAppManifest, hmacSha256Hex } from "../convex/lib/github";
import { generateToken, sha256Hex } from "../convex/lib/ids";
import { sessionTtlMs } from "../convex/lib/session";
import { withApp, withoutApp } from "./fakeGithub";
import { createTestBackend } from "./helpers";

type T = ReturnType<typeof createTestBackend>;
const HOUR = 3600_000, DAY = 24 * HOUR, START = Date.UTC(2026, 0, 5, 9);
const at = (ms: number) => vi.setSystemTime(START + ms);

/** GitHub as the App sees it: who is a member, or how it fails. */
function github(members: Record<string, "active" | "pending" | number>) {
  const asked: string[] = [], state = { members, installed: true, asked };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    if (path === "/orgs/acme/installation") return state.installed ? json({ id: 1 }) : json({}, 404);
    if (path === "/app/installations/1/access_tokens") return json({ token: "synthetic-installation-token" });
    const who = /^\/orgs\/acme\/memberships\/(.+)$/.exec(path)?.[1];
    if (!who) return json({}, 500);
    asked.push(who);
    const is = state.members[who] ?? 404;
    return typeof is === "number" ? json({}, is) : json({ state: is });
  }));
  return state;
}

async function signIn(t: T, login: string, tenant = "acme") {
  const session = generateToken().replace(/^lat_/, "lws_");
  const { expiresAt } = await t.mutation(internal.sessions.createSession, { tokenHash: await sha256Hex(session), login, tenant });
  return { session, expiresAt };
}
const state = async (t: T, session: string) => (await t.query(api.web.session, { session })).state;
const check = (t: T, login?: string) => t.action(internal.sessions.checkMembers, { login });
/** The hourly rounds from one hour after the sign-in to another. */
async function rounds(t: T, from: number, to: number) { for (let h = from; h <= to; h++) { at(h * HOUR); await check(t); } }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); at(0);
  vi.stubEnv("LATTICE_GITHUB_ORG", "acme"); vi.spyOn(console, "warn").mockImplementation(() => {});
  withApp();
});
afterEach(() => { withoutApp(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("how long a web sign-in lasts", () => {
  it("is 30 days, or what the server says", () => {
    expect(sessionTtlMs({})).toBe(30 * DAY);
    expect(sessionTtlMs({ LATTICE_WEB_SESSION_DAYS: " 14 " })).toBe(14 * DAY);
    expect(sessionTtlMs({ LATTICE_WEB_SESSION_DAYS: "0.5" })).toBe(DAY / 2);
    expect(sessionTtlMs({ LATTICE_WEB_SESSION_DAYS: "9999" })).toBe(365 * DAY);
    for (const bad of ["", "  ", "0", "-3", "a month"]) expect(sessionTtlMs({ LATTICE_WEB_SESSION_DAYS: bad })).toBe(30 * DAY);
  });

  it("goes on after 8 hours, and ends exactly at its end for reading and writing", async () => {
    const t = createTestBackend(); github({ "alex-demo": "active" });
    const { session, expiresAt } = await signIn(t, "alex-demo");
    expect(expiresAt).toBe(START + 30 * DAY);
    await rounds(t, 1, 9);
    expect(await state(t, session)).toBe("ok");
    expect((await t.query(api.web.shell, { session })).ok).toBe(true);

    at(30 * DAY - 1); await check(t);
    expect(await state(t, session)).toBe("ok");
    at(30 * DAY);
    expect(await state(t, session)).toBe("expired");
    expect(await t.query(api.web.now, { session })).toEqual({ ok: false, error: "unauthorized" });
    expect(await t.mutation(api.web.createAsk, { session, to: "jordan-demo", text: "hi" })).toEqual({ ok: false, error: "unauthorized" });
    // Being a member does not make it longer.
    expect(await check(t, "alex-demo")).toEqual({ checked: 0, ended: 0 });
    expect(await state(t, session)).toBe("expired");
  });

  it("follows the setting for new sign-ins", async () => {
    const t = createTestBackend(); github({ "alex-demo": "active" }); vi.stubEnv("LATTICE_WEB_SESSION_DAYS", "2");
    const { session } = await signIn(t, "alex-demo");
    at(2 * DAY - 1); await check(t);
    expect(await state(t, session)).toBe("ok");
    at(2 * DAY);
    expect(await state(t, session)).toBe("expired");
  });

  it("stays ended after signing out, also when GitHub confirms the person later", async () => {
    const t = createTestBackend(); github({ "alex-demo": "active" });
    const here = await signIn(t, "alex-demo"), phone = await signIn(t, "alex-demo");
    at(9 * HOUR); await check(t);
    await t.mutation(api.sessions.signOut, { session: here.session });
    expect(await state(t, here.session)).toBe("none");
    at(20 * HOUR); await check(t);
    expect(await state(t, here.session)).toBe("none");
    expect(await t.query(api.web.now, { session: here.session })).toEqual({ ok: false, error: "unauthorized" });
    expect(await state(t, phone.session)).toBe("ok");
  });
});

describe("who leaves the organization", () => {
  it("loses every web session at the next check, and nothing else changes", async () => {
    const t = createTestBackend(), gh = github({ "alex-demo": "active", "jordan-demo": "active" });
    const one = await signIn(t, "alex-demo"), two = await signIn(t, "alex-demo"), jordan = await signIn(t, "jordan-demo"), elsewhere = await signIn(t, "alex-demo", "other-org");
    const token = generateToken(), tokenHash = await sha256Hex(token);
    await t.mutation(internal.auth.issueToken, { tokenHash, login: "alex-demo", tenant: "acme" });
    delete gh.members["alex-demo"];
    at(3 * HOUR);
    expect(await check(t)).toEqual({ checked: 2, ended: 2 });
    expect([await state(t, one.session), await state(t, two.session), await state(t, jordan.session)]).toEqual(["none", "none", "ok"]);
    const rows = await t.run((ctx) => ctx.db.query("sessions").collect());
    expect(rows.find((r) => r.tenant === "other-org")!.revokedAt).toBeUndefined();
    expect(elsewhere.session).toBeTruthy();
    expect(await t.mutation(internal.auth.verifyToken, { tokenHash })).toMatchObject({ login: "alex-demo" });
    // Added again: the old session stays closed, a new sign-in opens.
    gh.members["alex-demo"] = "active"; await check(t, "alex-demo");
    expect(await state(t, one.session)).toBe("none");
    expect(await state(t, (await signIn(t, "alex-demo")).session)).toBe("ok");
  });

  it("loses them at once when GitHub reports it", async () => {
    vi.useRealTimers(); // the report starts the check through the scheduler
    const t = createTestBackend(), gh = github({ "alex-demo": "active" }); vi.stubEnv("LATTICE_GITHUB_WEBHOOK_SECRET", "synthetic-hook-secret");
    const { session } = await signIn(t, "alex-demo");
    expect(buildAppManifest({ baseUrl: "https://lattice.example.com", full: true }).default_events).toContain("organization");
    delete gh.members["alex-demo"];
    const body = JSON.stringify({ action: "member_removed", organization: { login: "acme" }, membership: { user: { login: "Alex-Demo" } } });
    const r = await t.fetch("/github/webhook", { method: "POST", body, headers: { "x-github-event": "organization", "x-hub-signature-256": `sha256=${await hmacSha256Hex("synthetic-hook-secret", body)}` } });
    expect(await r.json()).toEqual({ ok: true, handled: "access_checked" });
    await vi.waitFor(async () => expect(await state(t, session)).toBe("none"));
    await t.finishInProgressScheduledFunctions();
  });

  it("does not lose a session that is newer than the answer", async () => {
    const t = createTestBackend(); github({});
    at(HOUR); const { session } = await signIn(t, "alex-demo");
    await t.mutation(internal.sessions.keepMembers, { tenant: "acme", answers: [{ login: "alex-demo", member: false, askedAt: START }] });
    expect(await state(t, session)).toBe("ok");
  });
});

describe("when GitHub does not confirm a membership", () => {
  it("counts the last confirmation for 8 hours, then stops, and goes on when it is confirmed again", async () => {
    const t = createTestBackend(), gh = github({ "alex-demo": "active" }), { session } = await signIn(t, "alex-demo");
    await rounds(t, 1, 3); // confirmed at 3 h
    gh.members["alex-demo"] = 500;
    await rounds(t, 4, 10);
    at(11 * HOUR - 1); expect(await state(t, session)).toBe("ok");
    at(11 * HOUR); expect(await state(t, session)).toBe("expired");
    expect(await t.mutation(api.web.createAsk, { session, to: "jordan-demo", text: "hi" })).toEqual({ ok: false, error: "unauthorized" });
    gh.members["alex-demo"] = "active"; await check(t);
    expect(await state(t, session)).toBe("ok");
  });

  it.each([["without an App", () => withoutApp()], ["when the App is not installed", (gh: { installed: boolean }) => { gh.installed = false; }], ["when the App may not ask", (gh: ReturnType<typeof github>) => { gh.members["alex-demo"] = 403; }]] as const)("ends nobody early and holds nobody longer than 8 hours %s", async (_n, breakIt) => {
    const t = createTestBackend(), gh = github({ "alex-demo": "active" }), { session } = await signIn(t, "alex-demo");
    breakIt(gh as any);
    await rounds(t, 1, 7);
    expect(await state(t, session)).toBe("ok");
    at(8 * HOUR); expect(await check(t)).toEqual({ checked: 0, ended: 0 });
    expect(await state(t, session)).toBe("expired");
    expect(console.warn).toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(/alex-demo|acme/);
  });

  it("asks about someone every few hours, not every hour", async () => {
    const t = createTestBackend(), gh = github({ "alex-demo": "active" }); await signIn(t, "alex-demo");
    await rounds(t, 1, 24);
    expect(gh.asked).toHaveLength(8);
  });
});
