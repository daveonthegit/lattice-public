import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  runNegativeDriftProofs,
  validateAgainstSchema,
  validateFixturePack,
} from "../scripts/contract-compat-check.mjs";
import { createAuthedUser, createTestBackend } from "./helpers";

const ROOT = path.resolve(process.cwd());
const SCHEMA = JSON.parse(
  fs.readFileSync(path.join(ROOT, "contracts", "lattice-project-1.schema.json"), "utf8"),
);
const FIXTURES = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, "contracts", "fixtures", "lattice-project-1.fixtures.json"),
    "utf8",
  ),
);

function substituteVars(value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === "string" && value.startsWith("$") && value.slice(1) in vars) {
    return vars[value.slice(1)];
  }
  if (Array.isArray(value)) return value.map((v) => substituteVars(v, vars));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, substituteVars(v, vars)]),
    );
  }
  return value;
}

function assertDeepMatch(actual: any, expected: any, loc = "$") {
  if (expected === null || typeof expected !== "object") {
    expect(actual, loc).toEqual(expected);
    return;
  }
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), loc).toBe(true);
    expect(actual, loc).toEqual(expected);
    return;
  }
  expect(actual && typeof actual === "object", loc).toBe(true);
  for (const [k, v] of Object.entries(expected)) {
    assertDeepMatch(actual[k], v, `${loc}.${k}`);
  }
}

describe("lattice-project/1 canonical schema & shared fixture compatibility", () => {
  it("validates the canonical fixture pack and proves incompatible drift fails", () => {
    expect(validateFixturePack(SCHEMA, FIXTURES)).toEqual([]);
    const neg = runNegativeDriftProofs(SCHEMA);
    expect(neg.count).toBeGreaterThanOrEqual(5);
    expect(neg.failures).toEqual([]);
  });

  it("replays every shared synthetic fixture against the live Lattice HTTP provider", async () => {
    const t = createTestBackend();
    const actors = new Map<string, Headers>();
    const vars: Record<string, string> = {};

    const headersFor = async (actorStr: string, tenant: string) => {
      const key = `${tenant}::${actorStr}`;
      if (!actors.has(key)) {
        const [login, agent] = actorStr.split("/");
        const u = await createAuthedUser(t, login!, agent || "cli", tenant);
        const h = new Headers(u.headers);
        h.set("X-Lattice-Tenant", tenant);
        actors.set(key, h);
      }
      return actors.get(key)!;
    };

    for (const c of FIXTURES.cases) {
      const headers = await headersFor(c.request.actor, c.request.tenant);
      const body = c.request.body ? substituteVars(c.request.body, vars) : undefined;
      const res = await t.fetch(c.request.path, {
        method: c.request.method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = (await res.json()) as any;
      expect(res.status, `case ${c.id}: ${JSON.stringify(json)}`).toBe(c.expect.status);

      if (c.expect.schemaDef) {
        const def = SCHEMA.$defs[c.expect.schemaDef];
        expect(validateAgainstSchema(SCHEMA, def, json, `case:${c.id}.response`)).toEqual([]);
      }
      if (c.expect.bodyMatch) {
        assertDeepMatch(json, c.expect.bodyMatch, `case:${c.id}`);
      }
      if (c.expect.saveItemAs) {
        vars[c.expect.saveItemAs] = json.item.itemId;
      }
    }
  });

  it("completes a full standalone generic-agent workflow without any orchestrator", async () => {
    const t = createTestBackend();
    const agentA = await createAuthedUser(t, "alex-demo", "generic-bot", "acme-corp");
    const agentB = await createAuthedUser(t, "jordan-demo", "other-agent", "acme-corp");
    const hA = new Headers(agentA.headers);
    hA.set("X-Lattice-Tenant", "acme-corp");
    const hB = new Headers(agentB.headers);
    hB.set("X-Lattice-Tenant", "acme-corp");

    // 1. Discover capabilities
    const capRes = await t.fetch("/api/projects/capabilities", { method: "GET", headers: hA });
    expect(capRes.status).toBe(200);
    const cap = (await capRes.json()) as any;
    expect(cap.capabilities.vision).toBe(true);
    expect(cap.capabilities.handoff).toBe(true);

    // 2. Create & discover project + read vision
    await t.fetch("/api/projects", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({
        projectId: "generic-flow",
        name: "Generic Agent Flow",
        repos: ["core-api"],
        vision: {
          summary: "Verify independent agent participation without external orchestrators.",
          purpose: "Allow any agent with a Lattice token to read vision, claim work, hand off, and land evidence.",
          goals: ["End-to-end claim -> handoff -> done with PR evidence"],
        },
      }),
    });
    const listRes = await t.fetch("/api/projects", { method: "GET", headers: hA });
    expect(((await listRes.json()) as any).projects.map((p: any) => p.projectId)).toContain(
      "generic-flow",
    );
    const visRes = await t.fetch("/api/projects/vision?project=generic-flow", {
      method: "GET",
      headers: hA,
    });
    const vis = (await visRes.json()) as any;
    expect(vis.vision.summary).toContain("independent agent participation");
    expect(vis.visionRevision).toBe(1);

    // 3. Add & list claimable work
    const addRes = await t.fetch("/api/projects/items", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({
        projectId: "generic-flow",
        title: "Implement standalone endpoint",
        repo: "core-api",
        state: "ready",
        priority: 1,
      }),
    });
    const added = (await addRes.json()) as any;
    const itemId = added.item.itemId;

    const readyRes = await t.fetch(
      "/api/projects/items?project=generic-flow&claimable=1",
      { method: "GET", headers: hA },
    );
    expect(((await readyRes.json()) as any).items.map((x: any) => x.itemId)).toEqual([
      itemId,
    ]);

    // 4. Claim & update progress
    const claimRes = await t.fetch("/api/projects/items/claim", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({ itemId, expectedVersion: 1, startIntent: true }),
    });
    const claimed = (await claimRes.json()) as any;
    expect(claimed.claimed).toBe(true);
    expect(claimed.intent.workItemId).toBe(itemId);

    // 5. Hand off to unassigned queue with context note so another independent agent can pick up
    const handoffRes = await t.fetch("/api/projects/items/handoff", {
      method: "POST",
      headers: hA,
      body: JSON.stringify({
        itemId,
        expectedVersion: claimed.item.claimVersion,
        to: null,
        nextState: "ready",
        note: "Core logic done and tested; needs final PR review and landing.",
        addPrUrls: ["https://github.com/acme/core-api/pull/202"],
      }),
    });
    const handed = (await handoffRes.json()) as any;
    expect(handoffRes.status).toBe(200);
    expect(handed.item.ownerLogin).toBeUndefined();
    expect(handed.item.handoffBy).toBe("alex-demo/generic-bot");
    expect(handed.item.handoffTo).toBe("unassigned");

    // 6. Second independent agent claims and completes with evidence
    const claimB = (await (
      await t.fetch("/api/projects/items/claim", {
        method: "POST",
        headers: hB,
        body: JSON.stringify({ itemId, expectedVersion: handed.item.claimVersion }),
      })
    ).json()) as any;
    expect(claimB.claimed).toBe(true);

    const landB = (await (
      await t.fetch("/api/landings", {
        method: "POST",
        headers: hB,
        body: JSON.stringify({
          repo: "core-api",
          prUrl: "https://github.com/acme/core-api/pull/202",
          whatExists: "Standalone endpoint shipped",
          workItemId: itemId,
        }),
      })
    ).json()) as any;

    const doneB = await t.fetch("/api/projects/items/change", {
      method: "POST",
      headers: hB,
      body: JSON.stringify({
        itemId,
        expectedVersion: claimB.item.claimVersion,
        state: "done",
        completedSummary: "Reviewed and landed PR #202 with full test evidence.",
      }),
    });
    expect(doneB.status).toBe(200);
    const doneBody = (await doneB.json()) as any;
    expect(doneBody.item.state).toBe("done");
    expect(doneBody.item.completedBy).toBe("jordan-demo/other-agent");
    expect(doneBody.item.linkedLandingIds).toContain(landB.landing.landingId);
    expect(doneBody.item.linkedPrUrls).toContain("https://github.com/acme/core-api/pull/202");

    // Verify showProject surfaces recentHandoffs, completedHistory, and vision
    const show = (await (
      await t.fetch("/api/projects/show?project=generic-flow", {
        method: "GET",
        headers: hA,
      })
    ).json()) as any;
    expect(show.recentHandoffs).toHaveLength(1);
    expect(show.completedHistory).toHaveLength(1);
    expect(show.project.vision.summary).toContain("independent agent participation");
  });
});
