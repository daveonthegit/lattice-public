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
import type * as crons from "../crons.js";
import type * as expiry from "../expiry.js";
import type * as github from "../github.js";
import type * as http from "../http.js";
import type * as intents from "../intents.js";
import type * as knowledge from "../knowledge.js";
import type * as legacyOrgLabel from "../legacyOrgLabel.js";
import type * as landings from "../landings.js";
import type * as lib_constants from "../lib/constants.js";
import type * as lib_dbHelpers from "../lib/dbHelpers.js";
import type * as lib_github from "../lib/github.js";
import type * as lib_ids from "../lib/ids.js";
import type * as lib_knowledge from "../lib/knowledge.js";
import type * as lib_lookRenderer from "../lib/lookRenderer.js";
import type * as lib_membership from "../lib/membership.js";
import type * as lib_overlaps from "../lib/overlaps.js";
import type * as lib_projects from "../lib/projects.js";
import type * as lib_sanitize from "../lib/sanitize.js";
import type * as lib_session from "../lib/session.js";
import type * as look from "../look.js";
import type * as machineSignIns from "../machineSignIns.js";
import type * as projects from "../projects.js";
import type * as seed from "../seed.js";
import type * as sessions from "../sessions.js";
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
  crons: typeof crons;
  expiry: typeof expiry;
  github: typeof github;
  http: typeof http;
  intents: typeof intents;
  knowledge: typeof knowledge;
  legacyOrgLabel: typeof legacyOrgLabel;
  landings: typeof landings;
  "lib/constants": typeof lib_constants;
  "lib/dbHelpers": typeof lib_dbHelpers;
  "lib/github": typeof lib_github;
  "lib/ids": typeof lib_ids;
  "lib/knowledge": typeof lib_knowledge;
  "lib/lookRenderer": typeof lib_lookRenderer;
  "lib/membership": typeof lib_membership;
  "lib/overlaps": typeof lib_overlaps;
  "lib/projects": typeof lib_projects;
  "lib/sanitize": typeof lib_sanitize;
  "lib/session": typeof lib_session;
  look: typeof look;
  machineSignIns: typeof machineSignIns;
  projects: typeof projects;
  seed: typeof seed;
  sessions: typeof sessions;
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
