/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as asks from "../asks.js";
import type * as auth from "../auth.js";
import type * as coordSchema from "../coordSchema.js";
import type * as crons from "../crons.js";
import type * as expiry from "../expiry.js";
import type * as github from "../github.js";
import type * as http from "../http.js";
import type * as intents from "../intents.js";
import type * as knowledge from "../knowledge.js";
import type * as landings from "../landings.js";
import type * as legacyOrgLabel from "../legacyOrgLabel.js";
import type * as lib_access from "../lib/access.js";
import type * as lib_constants from "../lib/constants.js";
import type * as lib_coord from "../lib/coord.js";
import type * as lib_coverage from "../lib/coverage.js";
import type * as lib_dbHelpers from "../lib/dbHelpers.js";
import type * as lib_github from "../lib/github.js";
import type * as lib_guards from "../lib/guards.js";
import type * as lib_ids from "../lib/ids.js";
import type * as lib_knowledge from "../lib/knowledge.js";
import type * as lib_lookRenderer from "../lib/lookRenderer.js";
import type * as lib_membership from "../lib/membership.js";
import type * as lib_ops_brief from "../lib/ops/brief.js";
import type * as lib_ops_context from "../lib/ops/context.js";
import type * as lib_ops_fact from "../lib/ops/fact.js";
import type * as lib_ops_guards from "../lib/ops/guards.js";
import type * as lib_ops_index from "../lib/ops/index.js";
import type * as lib_ops_know from "../lib/ops/know.js";
import type * as lib_ops_people from "../lib/ops/people.js";
import type * as lib_ops_roadmap from "../lib/ops/roadmap.js";
import type * as lib_ops_talk from "../lib/ops/talk.js";
import type * as lib_ops_team from "../lib/ops/team.js";
import type * as lib_ops_types from "../lib/ops/types.js";
import type * as lib_ops_views from "../lib/ops/views.js";
import type * as lib_ops_work from "../lib/ops/work.js";
import type * as lib_overlaps from "../lib/overlaps.js";
import type * as lib_projects from "../lib/projects.js";
import type * as lib_remember from "../lib/remember.js";
import type * as lib_sanitize from "../lib/sanitize.js";
import type * as lib_session from "../lib/session.js";
import type * as lib_shared from "../lib/shared.js";
import type * as lib_similar from "../lib/similar.js";
import type * as lib_stamps from "../lib/stamps.js";
import type * as lib_tenantScope from "../lib/tenantScope.js";
import type * as lib_vault from "../lib/vault.js";
import type * as look from "../look.js";
import type * as machineSignIns from "../machineSignIns.js";
import type * as ops from "../ops.js";
import type * as projects from "../projects.js";
import type * as seed from "../seed.js";
import type * as seedTeam from "../seedTeam.js";
import type * as sessions from "../sessions.js";
import type * as vaultSync from "../vaultSync.js";
import type * as web from "../web.js";
import type * as webAuth from "../webAuth.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  asks: typeof asks;
  auth: typeof auth;
  coordSchema: typeof coordSchema;
  crons: typeof crons;
  expiry: typeof expiry;
  github: typeof github;
  http: typeof http;
  intents: typeof intents;
  knowledge: typeof knowledge;
  landings: typeof landings;
  legacyOrgLabel: typeof legacyOrgLabel;
  "lib/access": typeof lib_access;
  "lib/constants": typeof lib_constants;
  "lib/coord": typeof lib_coord;
  "lib/coverage": typeof lib_coverage;
  "lib/dbHelpers": typeof lib_dbHelpers;
  "lib/github": typeof lib_github;
  "lib/guards": typeof lib_guards;
  "lib/ids": typeof lib_ids;
  "lib/knowledge": typeof lib_knowledge;
  "lib/lookRenderer": typeof lib_lookRenderer;
  "lib/membership": typeof lib_membership;
  "lib/ops/brief": typeof lib_ops_brief;
  "lib/ops/context": typeof lib_ops_context;
  "lib/ops/fact": typeof lib_ops_fact;
  "lib/ops/guards": typeof lib_ops_guards;
  "lib/ops/index": typeof lib_ops_index;
  "lib/ops/know": typeof lib_ops_know;
  "lib/ops/people": typeof lib_ops_people;
  "lib/ops/roadmap": typeof lib_ops_roadmap;
  "lib/ops/talk": typeof lib_ops_talk;
  "lib/ops/team": typeof lib_ops_team;
  "lib/ops/types": typeof lib_ops_types;
  "lib/ops/views": typeof lib_ops_views;
  "lib/ops/work": typeof lib_ops_work;
  "lib/overlaps": typeof lib_overlaps;
  "lib/projects": typeof lib_projects;
  "lib/remember": typeof lib_remember;
  "lib/sanitize": typeof lib_sanitize;
  "lib/session": typeof lib_session;
  "lib/shared": typeof lib_shared;
  "lib/similar": typeof lib_similar;
  "lib/stamps": typeof lib_stamps;
  "lib/tenantScope": typeof lib_tenantScope;
  "lib/vault": typeof lib_vault;
  look: typeof look;
  machineSignIns: typeof machineSignIns;
  ops: typeof ops;
  projects: typeof projects;
  seed: typeof seed;
  seedTeam: typeof seedTeam;
  sessions: typeof sessions;
  vaultSync: typeof vaultSync;
  web: typeof web;
  webAuth: typeof webAuth;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
