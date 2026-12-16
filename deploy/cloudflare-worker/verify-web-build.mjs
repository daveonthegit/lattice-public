#!/usr/bin/env node
// Verifies that the production frontend build (web/dist) points to the intended
// Convex backend, keeps root-relative asset paths for deep links, matches
// deploy/cloudflare-worker/wrangler.toml, and contains no leaked secrets.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const DEFAULT_DIST = path.join(REPO_ROOT, "web", "dist");
const DEFAULT_WRANGLER = path.join(HERE, "wrangler.toml");

const SECRET_MARKERS = [
  "LATTICE_GITHUB_CLIENT_SECRET",
  "LATTICE_GITHUB_WEBHOOK_SECRET",
  "LATTICE_GITHUB_APP_PRIVATE_KEY",
  "BEGIN RSA PRIVATE KEY",
  "BEGIN PRIVATE KEY",
  "whsec_",
];

// Literal example URL inside the convex npm SDK's ConvexReactClient type-error message.
const CONVEX_SDK_EXAMPLE_URL = "https://happy-otter-123.convex.cloud";

export function parseWranglerVars(tomlText, envName = "production") {
  const targetSection = envName === "production" ? "vars" : `env.${envName}.vars`;
  const vars = {};
  let section = null;
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const secMatch = line.match(/^\[\[?([^\]]+)\]\]?$/);
    if (secMatch) {
      section = secMatch[1].trim();
      continue;
    }
    if (section !== targetSection) continue;
    const kv = line.match(/^([A-Za-z0-9_]+)\s*=\s*"([^"]*)"$/);
    if (kv) vars[kv[1]] = kv[2];
  }
  return vars;
}

export function normalizeConvexCloudUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: "expected Convex URL is empty" };
  }
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { ok: false, error: `invalid Convex URL: ${raw}` };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: `Convex URL must use https: (${raw})` };
  }
  if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
    return { ok: false, error: `Convex URL cannot point to localhost (${raw})` };
  }
  if (parsed.hostname.endsWith(".convex.site")) {
    return {
      ok: false,
      error: `VITE_CONVEX_URL must use .convex.cloud, not .convex.site (${raw})`,
    };
  }
  if (!parsed.hostname.endsWith(".convex.cloud")) {
    return {
      ok: false,
      error: `expected a *.convex.cloud backend URL (${raw})`,
    };
  }
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    return {
      ok: false,
      error: `Convex URL must be an origin without path/query/hash (${raw})`,
    };
  }
  return {
    ok: true,
    origin: parsed.origin,
    slug: parsed.hostname.slice(0, -".convex.cloud".length),
  };
}

function walkTextFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTextFiles(full));
    } else if (/\.(html|js|mjs|css|txt|json|svg)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

export function verifyWebBuild(options = {}) {
  const distDir = options.distDir ?? DEFAULT_DIST;
  const wranglerPath = options.wranglerPath === null ? null : (options.wranglerPath ?? DEFAULT_WRANGLER);
  const envName = options.envName ?? "production";
  const errors = [];

  let wranglerSiteUrl = null;
  let wranglerCloudUrl = null;

  if (wranglerPath) {
    if (!fs.existsSync(wranglerPath)) {
      errors.push(`wrangler config not found: ${wranglerPath}`);
    } else {
      const vars = parseWranglerVars(fs.readFileSync(wranglerPath, "utf8"), envName);
      wranglerSiteUrl = vars.CONVEX_SITE_URL ?? null;
      wranglerCloudUrl = vars.CONVEX_CLOUD_URL ?? null;
      if (!wranglerSiteUrl) {
        errors.push(`CONVEX_SITE_URL missing in ${wranglerPath} for env "${envName}"`);
      } else {
        try {
          const site = new URL(wranglerSiteUrl);
          if (site.protocol !== "https:" || !site.hostname.endsWith(".convex.site")) {
            errors.push(`CONVEX_SITE_URL must be an https://*.convex.site URL (got ${wranglerSiteUrl})`);
          } else {
            const derivedCloud = `https://${site.hostname.replace(/\.convex\.site$/, ".convex.cloud")}`;
            if (wranglerCloudUrl && wranglerCloudUrl.replace(/\/+$/, "") !== derivedCloud) {
              errors.push(
                `wrangler.toml CONVEX_CLOUD_URL (${wranglerCloudUrl}) does not match CONVEX_SITE_URL (${wranglerSiteUrl})`,
              );
            }
            if (!wranglerCloudUrl) wranglerCloudUrl = derivedCloud;
          }
        } catch {
          errors.push(`invalid CONVEX_SITE_URL in ${wranglerPath}: ${wranglerSiteUrl}`);
        }
      }
    }
  }

  const rawExpected = options.expectedConvexUrl ?? wranglerCloudUrl;
  const normalized = normalizeConvexCloudUrl(rawExpected);
  if (!normalized.ok) {
    errors.push(normalized.error);
  } else if (wranglerCloudUrl && wranglerCloudUrl.replace(/\/+$/, "") !== normalized.origin) {
    errors.push(
      `expected Convex URL (${normalized.origin}) does not match wrangler.toml (${wranglerCloudUrl})`,
    );
  }

  const indexPath = path.join(distDir, "index.html");
  if (!fs.existsSync(indexPath)) {
    errors.push(`built index.html not found at ${indexPath}; run npm run web:build first`);
    return { ok: false, errors, expectedConvexUrl: normalized.ok ? normalized.origin : null, assets: [] };
  }

  const indexHtml = fs.readFileSync(indexPath, "utf8");
  const scriptRefs = [...indexHtml.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)].map((m) => m[1]);
  const styleRefs = [
    ...indexHtml.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"/gi),
    ...indexHtml.matchAll(/<link\b[^>]*\bhref="([^"]+)"[^>]*\brel="stylesheet"/gi),
  ].map((m) => m[1]);
  const assetRefs = [...new Set([...scriptRefs, ...styleRefs])];

  if (scriptRefs.length === 0) {
    errors.push("index.html does not reference any built script bundle");
  }
  if (styleRefs.length === 0) {
    errors.push("index.html does not reference any built stylesheet");
  }

  for (const ref of assetRefs) {
    if (!ref.startsWith("/assets/")) {
      errors.push(`asset reference must be root-relative (/assets/...) for deep links: ${ref}`);
      continue;
    }
    const assetFile = path.join(distDir, ref.slice(1));
    if (!fs.existsSync(assetFile)) {
      errors.push(`referenced asset missing from dist: ${ref}`);
    }
  }

  const robotsPath = path.join(distDir, "robots.txt");
  if (!fs.existsSync(robotsPath)) {
    errors.push("robots.txt missing from dist");
  } else {
    const robots = fs.readFileSync(robotsPath, "utf8");
    if (!/Disallow:\s*\//i.test(robots)) {
      errors.push("robots.txt must include Disallow: /");
    }
  }

  const assetsDir = path.join(distDir, "assets");
  const jsFiles = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js")).map((f) => path.join(assetsDir, f))
    : [];

  if (jsFiles.length === 0) {
    errors.push(`no JS bundles found under ${assetsDir}`);
  } else if (normalized.ok) {
    const expected = normalized.origin;
    let foundExpected = false;
    const unexpectedUrls = new Set();

    for (const file of jsFiles) {
      const content = fs.readFileSync(file, "utf8");
      if (content.includes(expected)) foundExpected = true;

      for (const m of content.matchAll(/https?:\/\/[A-Za-z0-9.-]+\.convex\.(?:cloud|site)/gi)) {
        const hit = m[0];
        if (hit !== expected && hit !== CONVEX_SDK_EXAMPLE_URL) unexpectedUrls.add(hit);
      }
      for (const m of content.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?/gi)) {
        unexpectedUrls.add(m[0]);
      }
    }

    if (!foundExpected) {
      errors.push(
        `built JS bundle does not contain expected Convex URL ${expected} (check VITE_CONVEX_URL and .env.local)`,
      );
    }
    if (unexpectedUrls.size > 0) {
      errors.push(
        `built JS bundle contains unexpected backend URL(s): ${[...unexpectedUrls].join(", ")}`,
      );
    }
  }

  for (const file of walkTextFiles(distDir)) {
    const content = fs.readFileSync(file, "utf8");
    for (const marker of SECRET_MARKERS) {
      if (content.includes(marker)) {
        errors.push(`forbidden secret marker "${marker}" found in ${path.relative(distDir, file)}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    expectedConvexUrl: normalized.ok ? normalized.origin : null,
    wranglerSiteUrl,
    assets: assetRefs,
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dist" && argv[i + 1]) out.distDir = path.resolve(argv[++i]);
    else if (arg === "--expected-convex-url" && argv[i + 1]) out.expectedConvexUrl = argv[++i];
    else if (arg === "--wrangler" && argv[i + 1]) out.wranglerPath = path.resolve(argv[++i]);
    else if (arg === "--env" && argv[i + 1]) out.envName = argv[++i];
    else if (arg === "--no-wrangler") out.wranglerPath = null;
  }
  if (!out.expectedConvexUrl && process.env.VITE_CONVEX_URL) {
    out.expectedConvexUrl = process.env.VITE_CONVEX_URL;
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = verifyWebBuild(parseArgs(process.argv.slice(2)));
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`verify-web-build: FAIL: ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `verify-web-build: OK (${result.expectedConvexUrl}, ${result.assets.length} root-relative asset refs)`,
  );
}
