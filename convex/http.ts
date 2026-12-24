import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import { ConvexError } from "convex/values";
import { readClaim } from "./lib/claims";
import { generateToken, sha256Hex } from "./lib/ids";
import { catalog } from "./lib/ops";
import { briefly } from "./lib/ops/brief";
import type { Outcome } from "./lib/ops/types";
import {
  buildAppManifest,
  checkSetupState,
  makeSetupState,
  parseGithubEvent,
  parseGithubSignal,
  verifyWebhookSignature,
} from "./lib/github";
import { MAX_ASK_LENGTH } from "./lib/constants";
import { renderLookText } from "./lib/lookRenderer";
import { isOrgMember } from "./lib/membership";
import {
  renderLintText,
  renderSearchText,
  renderShowText,
} from "./lib/knowledge";
import {
  findUnsupportedFields,
  isMilestoneStatus,
  isProjectStatus,
  isWorkItemState,
  normalizeVisionInput,
  PROJECT_CONTRACT_VERSION,
  renderCapabilitiesText,
  renderItemsListText,
  renderOnboardingText,
  renderParticipationText,
  renderProjectShowText,
  renderProjectsListText,
  renderVisionText,
} from "./lib/projects";

const http = httpRouter();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

async function authenticate(
  ctx: ActionCtx,
  request: Request,
): Promise<
  | {
      login: string;
      actor: string;
      tokenHash: string;
      tenant: string | undefined;
    }
  | Response
> {
  const token = extractBearerToken(request);
  if (!token) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  }
  const tokenHash = await sha256Hex(token);
  const agent = request.headers.get("x-lattice-agent") ?? undefined;
  const verified = await ctx.runMutation(internal.auth.verifyToken, {
    tokenHash,
    agent,
  });
  if (!verified) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  }
  // Contract steward-intent/1: a caller that names its tenant must match the
  // token's tenant. Tokens issued before tenant scoping carry none; they
  // skip this check but are refused for steward intents (tenant_required).
  const claimed = request.headers.get("x-lattice-tenant")?.trim().toLowerCase();
  if (claimed && verified.tenant && claimed !== verified.tenant) {
    return jsonResponse({ ok: false, error: "tenant_mismatch" }, 403);
  }
  return { ...verified, tokenHash };
}

function asOptionalString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v : undefined;
}

function asOptionalStringArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((item): item is string => typeof item === "string");
}

function asOptionalNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asNullableString(v: unknown): string | null | undefined {
  if (v === null) return null;
  return typeof v === "string" ? v : undefined;
}

async function authenticateProject(
  ctx: ActionCtx,
  request: Request,
): Promise<
  | {
      login: string;
      actor: string;
      tokenHash: string;
      tenant: string;
    }
  | Response
> {
  const auth = await authenticate(ctx, request);
  if (auth instanceof Response) return auth;
  if (!auth.tenant) {
    return jsonResponse({ ok: false, error: "tenant_required" }, 403);
  }
  return { ...auth, tenant: auth.tenant };
}

function isTruthyParam(value: string | null): boolean {
  if (!value) return false;
  const lower = value.toLowerCase();
  return lower === "1" || lower === "true" || lower === "yes";
}

// ---------------------------------------------------------------------------
// The shared action list: the same actions the web page uses. See docs/actions.md
// ---------------------------------------------------------------------------

function outcomeResponse(outcome: Outcome): Response {
  return jsonResponse(outcome, outcome.ok ? 200 : outcome.status);
}

// GET /api/ops — every action, its arguments and how to type it. No data in it.
http.route({
  path: "/api/ops",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    return jsonResponse({ ok: true, contract: "lattice-actions/1", ops: catalog() });
  }),
});

// POST /api/read {op, args} and POST /api/act {op, args, key?}
for (const kind of ["read", "act"] as const) {
  http.route({
    path: `/api/${kind}`,
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const auth = await authenticateProject(ctx, request);
      if (auth instanceof Response) return auth;
      const body = await parseJsonBody(request);
      const op = body && asOptionalString(body.op);
      if (!body || !op) {
        return jsonResponse({ ok: false, error: "op_required", say: "Send {\"op\": \"item.next\", \"args\": {}}." }, 400);
      }
      const who = { tenant: auth.tenant, login: auth.login, actor: auth.actor, op, args: body.args, claim: readClaim(request.headers.get("x-lattice-claim")) };
      try {
        if (kind === "read") {
          const full = await ctx.runQuery(internal.ops.readAs, who);
          const short = body.brief === true ? briefly(op, full) : undefined;
          return outcomeResponse(short ? { ...full, say: short.say, brief: short.lines } as Outcome : full);
        }
        return outcomeResponse(
          await ctx.runMutation(internal.ops.actAs, { ...who, key: asOptionalString(body.key) }),
        );
      } catch (e) {
        if (e instanceof ConvexError) {
          const data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
          return outcomeResponse(data as Outcome);
        }
        throw e;
      }
    }),
  });
}

// GET /api/health
http.route({
  path: "/api/health",
  method: "GET",
  handler: httpAction(async () => {
    return jsonResponse({ ok: true, service: "lattice" });
  }),
});

// POST /api/login — exchange a GitHub token once for a revocable Lattice token
http.route({
  path: "/api/login",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const requiredOrg = process.env.LATTICE_GITHUB_ORG?.trim();
    const allowAnyGithubUser =
      process.env.LATTICE_ALLOW_ANY_GITHUB_USER === "1";
    if (!requiredOrg && !allowAnyGithubUser) {
      return jsonResponse({ ok: false, error: "org_not_configured" }, 503);
    }

    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const githubToken = asOptionalString(body.githubToken);
    if (!githubToken) {
      return jsonResponse({ ok: false, error: "github_token_required" }, 400);
    }

    const ghHeaders = {
      Authorization: `Bearer ${githubToken}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "lattice",
    };

    const userRes = await fetch("https://api.github.com/user", {
      method: "GET",
      headers: ghHeaders,
    });
    if (!userRes.ok) {
      return jsonResponse({ ok: false, error: "invalid_github_token" }, 401);
    }

    const ghUser = (await userRes.json()) as {
      login?: unknown;
      name?: unknown;
    };
    if (typeof ghUser.login !== "string" || !ghUser.login.trim()) {
      return jsonResponse({ ok: false, error: "invalid_github_user" }, 401);
    }
    const login = ghUser.login.trim();
    const name =
      typeof ghUser.name === "string" && ghUser.name.trim()
        ? ghUser.name.trim()
        : undefined;

    if (requiredOrg) {
      const isMember = await isOrgMember(githubToken, requiredOrg, login);
      if (!isMember) {
        return jsonResponse(
          { ok: false, error: "not_org_member", org: requiredOrg },
          403,
        );
      }
    }

    const rawToken = generateToken();
    const tokenHash = await sha256Hex(rawToken);
    const agent =
      asOptionalString(body.agent) ??
      request.headers.get("x-lattice-agent") ??
      undefined;
    const label = asOptionalString(body.label);

    const issued = await ctx.runMutation(internal.auth.issueToken, {
      tokenHash,
      login,
      name,
      agent,
      label,
      tenant: requiredOrg,
    });

    return jsonResponse({
      ok: true,
      login: issued.login,
      actor: issued.actor,
      token: rawToken,
      ...(requiredOrg ? { tenant: requiredOrg.toLowerCase() } : {}),
      message: `ok ${issued.login}`,
    });
  }),
});

// POST /api/tokens/revoke
http.route({
  path: "/api/tokens/revoke",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(ctx, request);
    if (auth instanceof Response) return auth;

    const result = await ctx.runMutation(internal.auth.revokeToken, {
      tokenHash: auth.tokenHash,
    });
    return jsonResponse({ ok: true, revoked: result.revoked });
  }),
});

// GET /api/signins — the caller's own machine sign-ins (tenant-scoped).
// POST /api/signins/revoke {id, confirm:true} — revoke one of them.
http.route({
  path: "/api/signins",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const signIns = await ctx.runQuery(internal.machineSignIns.listForToken, {
      login: auth.login,
      tenant: auth.tenant,
      tokenHash: auth.tokenHash,
    });
    return jsonResponse({ ok: true, account: auth.login, signIns });
  }),
});

http.route({
  path: "/api/signins/revoke",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    const id = body ? asOptionalString(body.id) : undefined;
    if (!id) return jsonResponse({ ok: false, error: "id_required" }, 400);
    const result = await ctx.runMutation(internal.machineSignIns.revokeForToken, {
      login: auth.login,
      tenant: auth.tenant,
      tokenHash: auth.tokenHash,
      signInId: id,
      confirm: body?.confirm === true,
    });
    if (result.ok) return jsonResponse(result);
    return jsonResponse(
      result,
      result.error === "not_found" ? 404 : result.error === "unauthorized" ? 401 : 400,
    );
  }),
});

// POST /api/intents — lattice post
http.route({
  path: "/api/intents",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(ctx, request);
    if (auth instanceof Response) return auth;

    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const repo = asOptionalString(body.repo);
    const what = asOptionalString(body.what);
    if (!repo || !what) {
      return jsonResponse(
        { ok: false, error: "repo_and_what_required" },
        400,
      );
    }

    const sizeRaw = asOptionalString(body.size);
    const size =
      sizeRaw === "S" || sizeRaw === "M" || sizeRaw === "L"
        ? sizeRaw
        : sizeRaw === undefined
          ? undefined
          : null;
    if (size === null) {
      return jsonResponse({ ok: false, error: "invalid_size" }, 400);
    }

    const sourceRaw = asOptionalString(body.source);
    const source =
      sourceRaw === "cli" ||
      sourceRaw === "hook" ||
      sourceRaw === "steward" ||
      sourceRaw === "github"
        ? sourceRaw
        : sourceRaw === undefined
          ? undefined
          : null;
    if (source === null) {
      return jsonResponse({ ok: false, error: "invalid_source" }, 400);
    }

    const task = asOptionalString(body.task);
    if (source === "steward") {
      if (!auth.tenant) {
        return jsonResponse({ ok: false, error: "tenant_required" }, 403);
      }
      if (!task) {
        return jsonResponse({ ok: false, error: "task_required" }, 400);
      }
      if (asOptionalString(body.intentId)) {
        return jsonResponse({ ok: false, error: "intent_id_not_allowed" }, 400);
      }
    }

    const result = await ctx.runMutation(internal.intents.postIntent, {
      actor: auth.actor,
      login: auth.login,
      tenant: auth.tenant,
      repo,
      what,
      size,
      areas: asOptionalStringArray(body.areas),
      branch: asOptionalString(body.branch),
      files: asOptionalStringArray(body.files),
      prUrl: asOptionalString(body.prUrl),
      task,
      workItemId: asOptionalString(body.workItemId),
      source,
      intentId: asOptionalString(body.intentId),
    }).catch((e: unknown) => {
      if (e instanceof ConvexError && (typeof e.data === "string" ? JSON.parse(e.data) : e.data)?.error === "intent_not_found") return null;
      throw e;
    });
    if (!result) return jsonResponse({ ok: false, error: "intent_not_found" }, 404);

    const overlapLines = result.overlaps.map(
      (o) => `!overlap ${o.otherIntentId}: ${o.detail} (${o.reason})`,
    );
    const message = [
      `${result.intent.intentId} posted`,
      ...overlapLines,
    ].join("\n");

    return jsonResponse({
      ok: true,
      created: result.created,
      intent: result.intent,
      overlaps: result.overlaps,
      message: source === "steward" && !result.created
        ? `${result.intent.intentId} already posted`
        : message,
    });
  }),
});

// POST /api/intents/touch — lattice touch
http.route({
  path: "/api/intents/touch",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;

    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const intentId = asOptionalString(body.intentId);
    const repo = asOptionalString(body.repo);
    const branch = asOptionalString(body.branch);
    if (!intentId && !(repo && branch)) {
      return jsonResponse(
        { ok: false, error: "intent_id_or_repo_branch_required" },
        400,
      );
    }

    const sizeRaw = asOptionalString(body.size);
    const size =
      sizeRaw === "S" || sizeRaw === "M" || sizeRaw === "L"
        ? sizeRaw
        : sizeRaw === undefined
          ? undefined
          : null;
    if (size === null) {
      return jsonResponse({ ok: false, error: "invalid_size" }, 400);
    }

    try {
      const result = await ctx.runMutation(internal.intents.touchIntent, {
        actor: auth.actor,
        login: auth.login,
        tenant: auth.tenant,
        intentId,
        repo,
        branch,
        files: asOptionalStringArray(body.files),
        areas: asOptionalStringArray(body.areas),
        prUrl: asOptionalString(body.prUrl),
        what: asOptionalString(body.what),
        size,
        claim: readClaim(request.headers.get("x-lattice-claim")),
      });

      if (!result) {
        return jsonResponse({ ok: false, error: "intent_not_found" }, 404);
      }

      return jsonResponse({
        ok: true,
        intent: result.intent,
        overlaps: result.overlaps,
        message: `${result.intent.intentId} touched`,
      });
    } catch (err) {
      return jsonResponse(
        {
          ok: false,
          error: err instanceof Error ? err.message : "touch_failed",
        },
        409,
      );
    }
  }),
});

// POST /api/intents/drop — lattice drop
http.route({
  path: "/api/intents/drop",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;

    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const intentId = asOptionalString(body.intentId);
    if (!intentId) {
      return jsonResponse({ ok: false, error: "intent_id_required" }, 400);
    }

    const intent = await ctx.runMutation(internal.intents.dropIntent, {
      actor: auth.actor,
      login: auth.login,
      tenant: auth.tenant,
      intentId,
    });
    if (!intent) {
      return jsonResponse({ ok: false, error: "intent_not_found" }, 404);
    }

    return jsonResponse({
      ok: true,
      intent,
      message: `${intent.intentId} dropped`,
    });
  }),
});

// GET /api/look — lattice look [--repo R|--all|--me] [--json]
http.route({
  path: "/api/look",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;

    const url = new URL(request.url);
    const repo = url.searchParams.get("repo") ?? undefined;
    const all = isTruthyParam(url.searchParams.get("all"));
    const me = isTruthyParam(url.searchParams.get("me"));
    const format = (url.searchParams.get("format") ?? "text").toLowerCase();

    const data = await ctx.runQuery(internal.look.getLook, {
      viewerActor: auth.actor,
      viewerLogin: auth.login,
      tenant: auth.tenant,
      repo: repo || undefined,
      all,
      me,
    });

    if (format === "json") {
      return jsonResponse({ ok: true, ...data });
    }

    return textResponse(renderLookText(data));
  }),
});

// GET /api/know/search?q=<words>[&limit=N][&format=json] — lattice know search
http.route({
  path: "/api/know/search",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const q = url.searchParams.get("q") ?? "";
    if (!q.trim()) return jsonResponse({ ok: false, error: "q_required" }, 400);
    const limit = Number(url.searchParams.get("limit") ?? "") || undefined;
    const res = await ctx.runQuery(internal.knowledge.search, { q, limit });
    if ((url.searchParams.get("format") ?? "text").toLowerCase() === "json") {
      return jsonResponse({ ok: true, q, ...res });
    }
    return textResponse(renderSearchText(q, res.hits, res.note));
  }),
});

// GET /api/know/show?path=<page>[&format=json] — lattice know show
http.route({
  path: "/api/know/show",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const path = url.searchParams.get("path") ?? "";
    if (!path.trim()) return jsonResponse({ ok: false, error: "path_required" }, 400);
    const res = await ctx.runQuery(internal.knowledge.getPage, { path });
    if ("ambiguous" in res) {
      return jsonResponse({ ok: false, error: "ambiguous", matches: res.ambiguous }, 409);
    }
    if ("notFound" in res) return jsonResponse({ ok: false, error: "not_found" }, 404);
    const page = res.page;
    if ((url.searchParams.get("format") ?? "text").toLowerCase() === "json") {
      return jsonResponse({
        ok: true,
        page: {
          path: page.path,
          title: page.title,
          kind: page.kind,
          sha: page.sha,
          fromRefs: page.fromRefs,
          body: page.body,
        },
      });
    }
    return textResponse(renderShowText(page));
  }),
});

// POST /api/know/add — lattice know add. The server commits the page to the
// instance repo as the GitHub App; the commit message names the actor.
http.route({
  path: "/api/know/add",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    const path = asOptionalString(body.path);
    const text = typeof body.body === "string" ? body.body : undefined;
    if (!path) return jsonResponse({ ok: false, error: "path_required" }, 400);
    if (!text) return jsonResponse({ ok: false, error: "body_required" }, 400);
    const result = await ctx.runAction(internal.knowledge.addPage, {
      actor: auth.actor,
      path,
      body: text,
      title: asOptionalString(body.title),
      kind: asOptionalString(body.kind),
      from: asOptionalStringArray(body.from),
      overwrite: body.overwrite === true,
    });
    const { status, ...rest } = result;
    return jsonResponse(rest, status);
  }),
});

// GET /api/know/lint[?format=json] — broken links, orphan pages, stale index pages
http.route({
  path: "/api/know/lint",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const res = await ctx.runQuery(internal.knowledge.lint, {});
    if ((url.searchParams.get("format") ?? "text").toLowerCase() === "json") {
      return jsonResponse({ ok: true, ...res });
    }
    return textResponse(renderLintText(res.report, { sha: res.indexedSha }));
  }),
});

// POST /api/landings — lattice land
http.route({
  path: "/api/landings",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(ctx, request);
    if (auth instanceof Response) return auth;

    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const repo = asOptionalString(body.repo);
    const prUrl = asOptionalString(body.prUrl);
    const whatExists = asOptionalString(body.whatExists);
    if (!repo || !prUrl || !whatExists) {
      return jsonResponse(
        { ok: false, error: "repo_pr_url_and_what_exists_required" },
        400,
      );
    }

    const result = await ctx.runMutation(internal.landings.recordLanding, {
      actor: auth.actor,
      login: auth.login,
      repo,
      prUrl,
      whatExists,
      intentId: asOptionalString(body.intentId),
      workItemId: asOptionalString(body.workItemId),
      tenant: auth.tenant,
      mergedSha: asOptionalString(body.mergedSha),
      files: asOptionalStringArray(body.files),
      auto: typeof body.auto === "boolean" ? body.auto : undefined,
    });

    return jsonResponse({
      ok: true,
      landing: result.landing,
      closedIntentId: result.closedIntentId,
      message: `${result.landing.landingId} landed`,
    });
  }),
});

// POST /api/asks — lattice ask
http.route({
  path: "/api/asks",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;

    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const to = asOptionalString(body.to);
    const text = asOptionalString(body.text);
    if (!to || !text) {
      return jsonResponse({ ok: false, error: "to_and_text_required" }, 400);
    }
    if (text.length > MAX_ASK_LENGTH) return jsonResponse({ ok: false, error: "text_too_long", max: MAX_ASK_LENGTH }, 400);

    const ask = await ctx.runMutation(internal.asks.createAsk, {
      actor: auth.actor,
      login: auth.login,
      tenant: auth.tenant,
      to,
      text,
      ref: asOptionalString(body.ref),
    });

    return jsonResponse({
      ok: true,
      ask,
      message: `${ask.askId} sent to ${ask.to}`,
    });
  }),
});

// POST /api/asks/reply — lattice reply
http.route({
  path: "/api/asks/reply",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;

    const body = await parseJsonBody(request);
    if (!body) {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const askId = asOptionalString(body.askId);
    const decision = asOptionalString(body.decision);
    if (
      !askId ||
      (decision !== "yes" &&
        decision !== "no" &&
        decision !== "counter" &&
        decision !== "done" &&
        decision !== "withdrawn")
    ) {
      return jsonResponse(
        { ok: false, error: "valid_ask_id_and_decision_required" },
        400,
      );
    }

    const text = asOptionalString(body.text);
    if (decision === "counter" && !text) {
      return jsonResponse(
        { ok: false, error: "counter_requires_text" },
        400,
      );
    }
    if (text && text.length > MAX_ASK_LENGTH) return jsonResponse({ ok: false, error: "text_too_long", max: MAX_ASK_LENGTH }, 400);

    const ask = await ctx.runMutation(internal.asks.replyAsk, {
      actor: auth.actor,
      login: auth.login,
      tenant: auth.tenant,
      askId,
      decision,
      text,
    });
    if (!ask) {
      return jsonResponse({ ok: false, error: "ask_not_found" }, 404);
    }
    if ("refused" in ask) {
      return "say" in ask ? jsonResponse({ ok: false, error: ask.refused, say: ask.say, message: ask.say }, 409) : jsonResponse({ ok: false, error: ask.refused }, 403);
    }

    return jsonResponse({
      ok: true,
      ask,
      message: `${ask.askId} ${decision}`,
    });
  }),
});

// ---------------------------------------------------------------------------
// Projects, Vision, Backlogs, Milestones, Claiming, Handoffs & Sync (lattice-project/1)
// ---------------------------------------------------------------------------

const PROJECT_POST_KEYS = new Set([
  "projectId",
  "name",
  "summary",
  "status",
  "repos",
  "lead",
  "targetDate",
  "vision",
  "expectedRevision",
  "expectedVisionRevision",
  "createOnly",
]);
const VISION_POST_KEYS = new Set(["projectId", "vision", "expectedVisionRevision", "why"]);
const MILESTONE_POST_KEYS = new Set([
  "projectId",
  "milestoneId",
  "title",
  "summary",
  "status",
  "order",
  "targetDate",
]);
const ITEM_CREATE_KEYS = new Set([
  "projectId",
  "title",
  "description",
  "repo",
  "milestoneId",
  "state",
  "priority",
  "rank",
  "size",
  "labels",
  "dependsOn",
  "externalKey",
  "idempotencyKey",
  "externalRef",
  "blockedReason",
  "linkedPrUrls",
  "linkedIntentIds",
  "linkedAskIds",
]);
const ITEM_CHANGE_KEYS = new Set([
  "itemId",
  "expectedVersion",
  "title",
  "description",
  "repo",
  "milestoneId",
  "state",
  "priority",
  "rank",
  "size",
  "labels",
  "dependsOn",
  "blockedReason",
  "completedSummary",
  "ownerLogin",
  "force",
  "addPrUrls",
  "addIntentIds",
  "addAskIds",
  "addLandingIds",
  "externalRef",
]);
const ITEM_CLAIM_KEYS = new Set([
  "itemId",
  "expectedVersion",
  "force",
  "allowBlocked",
  "leaseMinutes",
  "startIntent",
  "branch",
  "repo",
]);
const ITEM_RELEASE_KEYS = new Set([
  "itemId",
  "nextState",
  "blockedReason",
  "expectedVersion",
]);
const ITEM_HANDOFF_KEYS = new Set([
  "itemId",
  "note",
  "to",
  "nextState",
  "blockedReason",
  "expectedVersion",
  "force",
  "addPrUrls",
  "addIntentIds",
  "addAskIds",
]);

function rejectUnsupportedFields(
  body: Record<string, unknown>,
  allowed: Set<string>,
): Response | null {
  const unsupportedFields = findUnsupportedFields(body, allowed);
  if (unsupportedFields.length > 0) {
    return jsonResponse(
      { ok: false, error: "unsupported_fields", unsupportedFields },
      400,
    );
  }
  return null;
}

// GET /api/projects/capabilities — explicit contract version & feature discovery
http.route({
  path: "/api/projects/capabilities",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const format = (url.searchParams.get("format") ?? "json").toLowerCase();
    const data = await ctx.runQuery(internal.projects.getCapabilities, {
      tenant: auth.tenant,
      actor: auth.actor,
    });
    if (format === "text") {
      return textResponse(renderCapabilitiesText(data));
    }
    return jsonResponse({ ok: true, ...data });
  }),
});

// GET /api/projects/vision?project=<slug>
http.route({
  path: "/api/projects/vision",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const project = url.searchParams.get("project")?.trim();
    if (!project) {
      return jsonResponse({ ok: false, error: "project_required" }, 400);
    }
    const format = (url.searchParams.get("format") ?? "json").toLowerCase();
    const data = await ctx.runQuery(internal.projects.getVision, {
      tenant: auth.tenant,
      projectId: project,
    });
    if (!data) {
      return jsonResponse({ ok: false, error: "not_found" }, 404);
    }
    if (format === "text") {
      return textResponse(renderVisionText(data));
    }
    return jsonResponse({ ok: true, ...data });
  }),
});

// POST /api/projects/vision — revision-protected shared vision update
http.route({
  path: "/api/projects/vision",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    const bad = rejectUnsupportedFields(body, VISION_POST_KEYS);
    if (bad) return bad;

    const projectId = asOptionalString(body.projectId);
    if (!projectId || body.vision === undefined) {
      return jsonResponse(
        { ok: false, error: "project_id_and_vision_required" },
        400,
      );
    }
    const visNorm = normalizeVisionInput(body.vision, "vision");
    if (visNorm.unsupportedFields.length > 0) {
      return jsonResponse(
        {
          ok: false,
          error: "unsupported_fields",
          unsupportedFields: visNorm.unsupportedFields,
        },
        400,
      );
    }
    if (visNorm.invalid || !visNorm.vision) {
      return jsonResponse(
        { ok: false, error: "project_id_and_vision_required" },
        400,
      );
    }

    const res = await ctx.runMutation(internal.projects.updateVision, {
      tenant: auth.tenant,
      actor: auth.actor,
      login: auth.login,
      projectId,
      vision: visNorm.vision,
      expectedVisionRevision: asOptionalNumber(body.expectedVisionRevision),
      why: asOptionalString(body.why),
    });
    const { status, ...rest } = res;
    return jsonResponse(rest, status);
  }),
});

// GET /api/projects
http.route({
  path: "/api/projects",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const status = url.searchParams.get("status") ?? undefined;
    if (status && !isProjectStatus(status)) {
      return jsonResponse({ ok: false, error: "invalid_status" }, 400);
    }
    const repo = url.searchParams.get("repo") ?? undefined;
    const format = (url.searchParams.get("format") ?? "json").toLowerCase();

    const data = await ctx.runQuery(internal.projects.listProjects, {
      tenant: auth.tenant,
      viewerLogin: auth.login,
      status,
      repo: repo || undefined,
    });
    if (format === "text") {
      return textResponse(renderProjectsListText(auth.tenant, data.projects));
    }
    return jsonResponse({ ok: true, ...data });
  }),
});

// POST /api/projects — create or upsert project
http.route({
  path: "/api/projects",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    const bad = rejectUnsupportedFields(body, PROJECT_POST_KEYS);
    if (bad) return bad;

    const projectId = asOptionalString(body.projectId);
    const name = asOptionalString(body.name);
    if (!projectId || !name) {
      return jsonResponse({ ok: false, error: "project_id_and_name_required" }, 400);
    }
    const statusRaw = asOptionalString(body.status);
    let projectStatus: ReturnType<typeof isProjectStatus> extends true ? never : ("active" | "paused" | "done" | "archived" | undefined);
    if (statusRaw !== undefined) {
      if (!isProjectStatus(statusRaw)) {
        return jsonResponse({ ok: false, error: "invalid_status" }, 400);
      }
      projectStatus = statusRaw;
    }
    const visNorm = normalizeVisionInput(body.vision, "vision");
    if (visNorm.unsupportedFields.length > 0) {
      return jsonResponse(
        {
          ok: false,
          error: "unsupported_fields",
          unsupportedFields: visNorm.unsupportedFields,
        },
        400,
      );
    }
    if (visNorm.invalid) {
      return jsonResponse({ ok: false, error: "invalid_vision" }, 400);
    }

    const res = await ctx.runMutation(internal.projects.upsertProject, {
      tenant: auth.tenant,
      actor: auth.actor,
      login: auth.login,
      projectId,
      name,
      summary: typeof body.summary === "string" ? body.summary : undefined,
      status: projectStatus,
      repos: asOptionalStringArray(body.repos),
      lead: typeof body.lead === "string" ? body.lead : undefined,
      targetDate: typeof body.targetDate === "string" ? body.targetDate : undefined,
      vision: visNorm.vision,
      expectedRevision: asOptionalNumber(body.expectedRevision),
      expectedVisionRevision: asOptionalNumber(body.expectedVisionRevision),
      createOnly: body.createOnly === true,
    });
    const { status, ...rest } = res;
    return jsonResponse(rest, status);
  }),
});

// GET /api/projects/show?project=<slug>
http.route({
  path: "/api/projects/show",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const project = url.searchParams.get("project")?.trim();
    if (!project) {
      return jsonResponse({ ok: false, error: "project_required" }, 400);
    }
    const format = (url.searchParams.get("format") ?? "json").toLowerCase();

    const data = await ctx.runQuery(internal.projects.showProject, {
      tenant: auth.tenant,
      projectId: project,
      viewerLogin: auth.login,
    });
    if (!data) {
      return jsonResponse({ ok: false, error: "not_found" }, 404);
    }
    if (format === "text") {
      return textResponse(renderProjectShowText(data));
    }
    return jsonResponse({ ok: true, ...data });
  }),
});

// POST /api/projects/milestones
http.route({
  path: "/api/projects/milestones",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    const bad = rejectUnsupportedFields(body, MILESTONE_POST_KEYS);
    if (bad) return bad;

    const projectId = asOptionalString(body.projectId);
    const title = asOptionalString(body.title);
    if (!projectId || !title) {
      return jsonResponse({ ok: false, error: "project_id_and_title_required" }, 400);
    }
    const statusRaw = asOptionalString(body.status);
    let milestoneStatus: "planned" | "active" | "done" | "dropped" | undefined;
    if (statusRaw !== undefined) {
      if (!isMilestoneStatus(statusRaw)) {
        return jsonResponse({ ok: false, error: "invalid_status" }, 400);
      }
      milestoneStatus = statusRaw;
    }

    const res = await ctx.runMutation(internal.projects.upsertMilestone, {
      tenant: auth.tenant,
      actor: auth.actor,
      login: auth.login,
      projectId,
      milestoneId: asOptionalString(body.milestoneId),
      title,
      summary: typeof body.summary === "string" ? body.summary : undefined,
      status: milestoneStatus,
      order: asOptionalNumber(body.order),
      targetDate: typeof body.targetDate === "string" ? body.targetDate : undefined,
    });
    const { status, ...rest } = res;
    return jsonResponse(rest, status);
  }),
});

// GET /api/projects/items
http.route({
  path: "/api/projects/items",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const projectId = url.searchParams.get("project") ?? undefined;
    const milestoneId = url.searchParams.get("milestone") ?? undefined;
    const repo = url.searchParams.get("repo") ?? undefined;
    const stateParam = url.searchParams.get("state") ?? undefined;
    const states = stateParam
      ? stateParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    if (states && states.some((s) => !isWorkItemState(s))) {
      return jsonResponse({ ok: false, error: "invalid_state" }, 400);
    }
    const owner = url.searchParams.get("owner") ?? undefined;
    const claimable = isTruthyParam(url.searchParams.get("claimable"));
    const blocked = isTruthyParam(url.searchParams.get("blocked"));
    const includeClosed = isTruthyParam(url.searchParams.get("includeClosed"));
    const format = (url.searchParams.get("format") ?? "json").toLowerCase();

    const data = await ctx.runQuery(internal.projects.listItems, {
      tenant: auth.tenant,
      viewerLogin: auth.login,
      projectId: projectId || undefined,
      milestoneId: milestoneId || undefined,
      repo: repo || undefined,
      states,
      owner: owner || undefined,
      claimable,
      blocked,
      includeClosed,
    });
    if (format === "text") {
      const header = `lattice items (${auth.tenant}${projectId ? `/${projectId}` : ""}) | ${data.items.length} item${data.items.length === 1 ? "" : "s"}`;
      return textResponse(renderItemsListText(header, data.items));
    }
    return jsonResponse({ ok: true, ...data });
  }),
});

// POST /api/projects/items — create work item (idempotent on externalKey)
http.route({
  path: "/api/projects/items",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    const bad = rejectUnsupportedFields(body, ITEM_CREATE_KEYS);
    if (bad) return bad;

    const projectId = asOptionalString(body.projectId);
    const title = asOptionalString(body.title);
    if (!projectId || !title) {
      return jsonResponse({ ok: false, error: "project_id_and_title_required" }, 400);
    }
    const stateRaw = asOptionalString(body.state);
    let itemState: "backlog" | "ready" | "in_progress" | "blocked" | "in_review" | "done" | "dropped" | undefined;
    if (stateRaw !== undefined) {
      if (!isWorkItemState(stateRaw)) {
        return jsonResponse({ ok: false, error: "invalid_state" }, 400);
      }
      itemState = stateRaw;
    }
    const sizeRaw = asOptionalString(body.size);
    const size =
      sizeRaw === "S" || sizeRaw === "M" || sizeRaw === "L"
        ? sizeRaw
        : sizeRaw === undefined
          ? undefined
          : null;
    if (size === null) {
      return jsonResponse({ ok: false, error: "invalid_size" }, 400);
    }
    const priority =
      typeof body.priority === "number" || typeof body.priority === "string"
        ? body.priority
        : undefined;

    const res = await ctx.runMutation(internal.projects.createItem, {
      tenant: auth.tenant,
      actor: auth.actor,
      login: auth.login,
      projectId,
      title,
      description: typeof body.description === "string" ? body.description : undefined,
      repo: asOptionalString(body.repo),
      milestoneId: asOptionalString(body.milestoneId),
      state: itemState,
      priority,
      rank: asOptionalNumber(body.rank),
      size,
      labels: asOptionalStringArray(body.labels),
      dependsOn: asOptionalStringArray(body.dependsOn),
      externalKey: asOptionalString(body.externalKey) ?? asOptionalString(body.idempotencyKey),
      externalRef: asOptionalString(body.externalRef),
      blockedReason: asOptionalString(body.blockedReason),
      linkedPrUrls: asOptionalStringArray(body.linkedPrUrls),
      linkedIntentIds: asOptionalStringArray(body.linkedIntentIds),
      linkedAskIds: asOptionalStringArray(body.linkedAskIds),
    });
    const { status, ...rest } = res;
    return jsonResponse(rest, status);
  }),
});

// POST /api/projects/items/change — update fields, state, priority, dependencies, links
http.route({
  path: "/api/projects/items/change",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    const bad = rejectUnsupportedFields(body, ITEM_CHANGE_KEYS);
    if (bad) return bad;

    const itemId = asOptionalString(body.itemId);
    if (!itemId) {
      return jsonResponse({ ok: false, error: "item_id_required" }, 400);
    }
    const stateRaw = asOptionalString(body.state);
    let changeState: "backlog" | "ready" | "in_progress" | "blocked" | "in_review" | "done" | "dropped" | undefined;
    if (stateRaw !== undefined) {
      if (!isWorkItemState(stateRaw)) {
        return jsonResponse({ ok: false, error: "invalid_state" }, 400);
      }
      changeState = stateRaw;
    }
    let size: "S" | "M" | "L" | null | undefined;
    if (body.size === null) size = null;
    else if (body.size !== undefined) {
      if (body.size === "S" || body.size === "M" || body.size === "L") {
        size = body.size;
      } else {
        return jsonResponse({ ok: false, error: "invalid_size" }, 400);
      }
    }
    const priority =
      typeof body.priority === "number" || typeof body.priority === "string"
        ? body.priority
        : undefined;

    const res = await ctx.runMutation(internal.projects.changeItem, {
      tenant: auth.tenant,
      claim: readClaim(request.headers.get("x-lattice-claim")),
      actor: auth.actor,
      login: auth.login,
      itemId,
      expectedVersion: asOptionalNumber(body.expectedVersion),
      title: asOptionalString(body.title),
      description: asNullableString(body.description),
      repo: asNullableString(body.repo),
      milestoneId: asNullableString(body.milestoneId),
      state: changeState,
      priority,
      rank: asOptionalNumber(body.rank),
      size,
      labels: asOptionalStringArray(body.labels),
      dependsOn: asOptionalStringArray(body.dependsOn),
      blockedReason: asNullableString(body.blockedReason),
      completedSummary: asNullableString(body.completedSummary),
      ownerLogin: asNullableString(body.ownerLogin),
      force: body.force === true,
      addPrUrls: asOptionalStringArray(body.addPrUrls),
      addIntentIds: asOptionalStringArray(body.addIntentIds),
      addAskIds: asOptionalStringArray(body.addAskIds),
      addLandingIds: asOptionalStringArray(body.addLandingIds),
      externalRef: asNullableString(body.externalRef),
    });
    const { status, ...rest } = res;
    return jsonResponse(rest, status);
  }),
});

// POST /api/projects/items/claim — atomic concurrent-safe claim
http.route({
  path: "/api/projects/items/claim",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    const bad = rejectUnsupportedFields(body, ITEM_CLAIM_KEYS);
    if (bad) return bad;

    const itemId = asOptionalString(body.itemId);
    if (!itemId) {
      return jsonResponse({ ok: false, error: "item_id_required" }, 400);
    }

    const res = await ctx.runMutation(internal.projects.claimItem, {
      tenant: auth.tenant,
      claim: readClaim(request.headers.get("x-lattice-claim")),
      actor: auth.actor,
      login: auth.login,
      itemId,
      expectedVersion: asOptionalNumber(body.expectedVersion),
      force: body.force === true,
      allowBlocked: body.allowBlocked === true,
      leaseMinutes: asOptionalNumber(body.leaseMinutes),
      startIntent: body.startIntent === true,
      branch: asOptionalString(body.branch),
      repo: asOptionalString(body.repo),
    });
    const { status, ...rest } = res;
    return jsonResponse(rest, status);
  }),
});

// POST /api/projects/items/release — release active claim
http.route({
  path: "/api/projects/items/release",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    const bad = rejectUnsupportedFields(body, ITEM_RELEASE_KEYS);
    if (bad) return bad;

    const itemId = asOptionalString(body.itemId);
    if (!itemId) {
      return jsonResponse({ ok: false, error: "item_id_required" }, 400);
    }
    const nextStateRaw = asOptionalString(body.nextState);
    let releaseState: "backlog" | "ready" | "in_progress" | "blocked" | "in_review" | "done" | "dropped" | undefined;
    if (nextStateRaw !== undefined) {
      if (!isWorkItemState(nextStateRaw)) {
        return jsonResponse({ ok: false, error: "invalid_release_state" }, 400);
      }
      releaseState = nextStateRaw;
    }

    const res = await ctx.runMutation(internal.projects.releaseItem, {
      tenant: auth.tenant,
      claim: readClaim(request.headers.get("x-lattice-claim")),
      actor: auth.actor,
      login: auth.login,
      itemId,
      nextState: releaseState,
      blockedReason: asOptionalString(body.blockedReason),
      expectedVersion: asOptionalNumber(body.expectedVersion),
    });
    const { status, ...rest } = res;
    return jsonResponse(rest, status);
  }),
});

// POST /api/projects/items/handoff — explicit handoff with context note
http.route({
  path: "/api/projects/items/handoff",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    const bad = rejectUnsupportedFields(body, ITEM_HANDOFF_KEYS);
    if (bad) return bad;

    const itemId = asOptionalString(body.itemId);
    const note = asOptionalString(body.note);
    if (!itemId || !note) {
      return jsonResponse(
        { ok: false, error: "item_id_and_note_required" },
        400,
      );
    }
    const nextStateRaw = asOptionalString(body.nextState);
    let nextState:
      | "backlog"
      | "ready"
      | "in_progress"
      | "blocked"
      | "in_review"
      | "done"
      | "dropped"
      | undefined;
    if (nextStateRaw !== undefined) {
      if (!isWorkItemState(nextStateRaw)) {
        return jsonResponse({ ok: false, error: "invalid_state" }, 400);
      }
      nextState = nextStateRaw;
    }

    const res = await ctx.runMutation(internal.projects.handoffItem, {
      tenant: auth.tenant,
      claim: readClaim(request.headers.get("x-lattice-claim")),
      actor: auth.actor,
      login: auth.login,
      itemId,
      note,
      to: asNullableString(body.to),
      nextState,
      blockedReason: asOptionalString(body.blockedReason),
      expectedVersion: asOptionalNumber(body.expectedVersion),
      force: body.force === true,
      addPrUrls: asOptionalStringArray(body.addPrUrls),
      addIntentIds: asOptionalStringArray(body.addIntentIds),
      addAskIds: asOptionalStringArray(body.addAskIds),
    });
    const { status, ...rest } = res;
    return jsonResponse(rest, status);
  }),
});

// POST /api/projects/sync — idempotent portable import/sync (lattice-project/1)
http.route({
  path: "/api/projects/sync",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const body = await parseJsonBody(request);
    if (!body) return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    if (
      !body.project ||
      typeof body.project !== "object" ||
      Array.isArray(body.project)
    ) {
      return jsonResponse({ ok: false, error: "project_required" }, 400);
    }

    const res = await ctx.runMutation(internal.projects.syncProject, {
      tenant: auth.tenant,
      actor: auth.actor,
      login: auth.login,
      payload: body,
    });
    const { status, ...rest } = res;
    return jsonResponse(rest, status);
  }),
});

// GET /api/projects/export?project=<slug>
http.route({
  path: "/api/projects/export",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const project = url.searchParams.get("project")?.trim();
    if (!project) {
      return jsonResponse({ ok: false, error: "project_required" }, 400);
    }
    const exported = await ctx.runQuery(internal.projects.exportProject, {
      viewerLogin: auth.login,
      tenant: auth.tenant,
      projectId: project,
    });
    if (!exported) {
      return jsonResponse({ ok: false, error: "not_found" }, 404);
    }
    return jsonResponse({ ok: true, ...exported });
  }),
});

// GET /api/projects/participation[?project=<slug>][&format=json|text]
http.route({
  path: "/api/projects/participation",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const project = url.searchParams.get("project")?.trim() || undefined;
    const format = (url.searchParams.get("format") ?? "json").toLowerCase();

    const data = await ctx.runQuery(internal.projects.getParticipation, {
      viewerLogin: auth.login,
      tenant: auth.tenant,
      projectId: project,
    });
    if (!data) {
      return jsonResponse({ ok: false, error: "not_found" }, 404);
    }
    if (format === "text") {
      return textResponse(renderParticipationText(data));
    }
    return jsonResponse({ ok: true, ...data });
  }),
});

// GET /api/projects/onboarding[?project=<slug>][&format=json|text]
http.route({
  path: "/api/projects/onboarding",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateProject(ctx, request);
    if (auth instanceof Response) return auth;
    const url = new URL(request.url);
    const project = url.searchParams.get("project")?.trim() || undefined;
    const format = (url.searchParams.get("format") ?? "json").toLowerCase();

    const data = await ctx.runQuery(internal.projects.getOnboarding, {
      tenant: auth.tenant,
      actor: auth.actor,
      projectId: project,
      baseUrl: publicBaseUrl(request),
    });
    if (format === "text") {
      return textResponse(renderOnboardingText(data));
    }
    return jsonResponse({ ok: true, ...data });
  }),
});

// ---------------------------------------------------------------------------
// GitHub App (phase 4)
// ---------------------------------------------------------------------------

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function publicBaseUrl(request: Request): string {
  const configured = process.env.LATTICE_PUBLIC_URL?.trim();
  return (configured || new URL(request.url).origin).replace(/\/+$/, "");
}

// POST /github/webhook — signature-verified GitHub App webhook receiver.
// Unsigned or badly signed requests are refused before anything is parsed.
http.route({
  path: "/github/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = process.env.LATTICE_GITHUB_WEBHOOK_SECRET?.trim();
    if (!secret) {
      return jsonResponse({ ok: false, error: "webhook_not_configured" }, 503);
    }
    const rawBody = await request.text();
    const valid = await verifyWebhookSignature(
      secret,
      rawBody,
      request.headers.get("x-hub-signature-256"),
    );
    if (!valid) {
      return jsonResponse({ ok: false, error: "invalid_signature" }, 401);
    }

    const eventName = request.headers.get("x-github-event") ?? "";
    if (eventName === "ping") {
      return jsonResponse({ ok: true, handled: "ping" });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const signal = parseGithubSignal(eventName, payload);
    if (signal) {
      return jsonResponse({ ok: true, ...(await ctx.runMutation(internal.github.recordSignal, { signal })) });
    }

    const event = parseGithubEvent(eventName, payload);
    if (!event) {
      return jsonResponse({ ok: true, handled: "ignored" }, 202);
    }

    let knowledge: { ok: boolean; reason?: string; changed?: number } | undefined;
    if (event.kind === "push" && event.isDefaultBranch && !event.deleted) {
      // Re-index the instance repo's knowledge/ when it changed. Never throws.
      try {
        knowledge = await ctx.runAction(internal.knowledge.onPush, {
          owner: event.owner,
          repo: event.repo,
          author: event.author,
          after: event.after,
          installationId: event.installationId,
          files: event.files,
          commitCount: event.commitCount,
        });
      } catch {
        knowledge = { ok: false, reason: "error" };
      }
      await ctx.runMutation(internal.vaultSync.onPush, {
        tenant: event.owner.trim().toLowerCase(),
        repo: event.repo.trim().toLowerCase(),
      });
    }
    const result = await ctx.runMutation(internal.github.processEvent, {
      event,
    });
    let check: { posted: boolean; reason?: string } | undefined;
    if (result.check) {
      check = await ctx.runAction(internal.github.postCheck, result.check);
    }
    return jsonResponse({ ok: true, handled: result.handled, check, knowledge });
  }),
});

// GET /github/setup?token=<LATTICE_SETUP_TOKEN> — manifest-flow setup page.
// Auto-submits the App manifest to GitHub. See docs/github-app.md.
http.route({
  path: "/github/setup",
  method: "GET",
  handler: httpAction(async (_ctx, request) => {
    const setupToken = process.env.LATTICE_SETUP_TOKEN?.trim();
    if (!setupToken) {
      return htmlResponse("<p>Setup is disabled: LATTICE_SETUP_TOKEN is not set.</p>", 503);
    }
    const url = new URL(request.url);
    const given = url.searchParams.get("token") ?? "";
    if (given !== setupToken) {
      return htmlResponse("<p>Forbidden.</p>", 403);
    }
    const base = publicBaseUrl(request);
    const manifest = buildAppManifest({
      baseUrl: base,
      webUrl: process.env.LATTICE_WEB_URL?.trim() || undefined,
      appName: process.env.LATTICE_APP_NAME?.trim() || undefined,
      full: process.env.LATTICE_APP_FULL_EVENTS === "1",
    });
    const state = await makeSetupState(setupToken, Date.now());
    const org = process.env.LATTICE_GITHUB_ORG?.trim();
    const target = org
      ? `https://github.com/organizations/${encodeURIComponent(org)}/settings/apps/new`
      : "https://github.com/settings/apps/new";
    const action = `${target}?state=${encodeURIComponent(state)}`;
    return htmlResponse(
      `<!doctype html><meta charset="utf-8"><title>Lattice setup</title>
<p>Click the button, then click <b>Create GitHub App</b> on GitHub. This must finish within one hour.</p>
<form method="post" action="${escapeHtml(action)}">
<input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">
<button type="submit">Register the Lattice GitHub App</button>
</form>`,
    );
  }),
});

// GET /github/setup/callback?code=…&state=… — manifest-flow redirect target.
// Exchanges the code and shows the credentials ONCE. Nothing is stored.
http.route({
  path: "/github/setup/callback",
  method: "GET",
  handler: httpAction(async (_ctx, request) => {
    const setupToken = process.env.LATTICE_SETUP_TOKEN?.trim();
    if (!setupToken) {
      return htmlResponse("<p>Setup is disabled.</p>", 503);
    }
    const url = new URL(request.url);
    const code = url.searchParams.get("code");
    const okState = await checkSetupState(
      setupToken,
      url.searchParams.get("state"),
      Date.now(),
    );
    if (!okState || !code) {
      return htmlResponse("<p>Invalid or expired setup state.</p>", 400);
    }
    const res = await fetch(
      `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "lattice",
        },
      },
    );
    if (!res.ok) {
      return htmlResponse(
        `<p>GitHub refused the code (${res.status}). Start again from /github/setup.</p>`,
        502,
      );
    }
    const app = (await res.json()) as {
      id?: number;
      slug?: string;
      html_url?: string;
      pem?: string;
      webhook_secret?: string;
      client_id?: string;
      client_secret?: string;
    };
    const env = [
      `LATTICE_GITHUB_APP_ID=${app.id ?? ""}`,
      `LATTICE_GITHUB_WEBHOOK_SECRET=${app.webhook_secret ?? ""}`,
      `LATTICE_GITHUB_CLIENT_ID=${app.client_id ?? ""}`,
      `LATTICE_GITHUB_CLIENT_SECRET=${app.client_secret ?? ""}`,
      `LATTICE_GITHUB_APP_PRIVATE_KEY=${(app.pem ?? "").trim().replace(/\n/g, "\\n")}`,
    ].join("\n");
    return htmlResponse(
      `<!doctype html><meta charset="utf-8"><title>Lattice App created</title>
<p>App <b>${escapeHtml(app.slug ?? "")}</b> created. Copy these into your Convex environment now; they are not stored and will not be shown again.</p>
<pre style="white-space:pre-wrap;word-break:break-all">${escapeHtml(env)}</pre>
<p>Next: <a href="${escapeHtml((app.html_url ?? "https://github.com") + "/installations/new")}">install the App on your org</a>. Then unset LATTICE_SETUP_TOKEN.</p>`,
    );
  }),
});

// Web sign-in (phase 5) needs no HTTP route here: the browser lands on
// <web>/auth/github/callback and calls the public action webAuth.completeSignIn.

export default http;
