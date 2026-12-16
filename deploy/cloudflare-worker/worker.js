// Cloudflare Worker hosting Lattice's static React web app alongside a
// pass-through proxy for Convex HTTP actions (/api/* and /github/*).
//
// Routing & boundary guarantees:
//   - /api and /api/*       -> proxied verbatim to CONVEX_SITE_URL (no-store)
//   - /github and /github/* -> proxied verbatim to CONVEX_SITE_URL (raw body
//                              bytes untouched so X-Hub-Signature-256 verifies;
//                              no-store)
//   - /assets/*             -> served strictly from ASSETS (immutable 1y cache;
//                              missing assets return 404, never index.html)
//   - /auth and /auth/*     -> SPA index.html (200, no-store, no-referrer, CSP)
//   - all other GET/HEAD    -> exact static asset if present (e.g. /robots.txt),
//                              else SPA index.html (200, no-cache, CDN no-store,
//                              CSP) so deep links like /i/:id and /repos/a.b work
//   - non-GET/HEAD on UI    -> 405 Method Not Allowed

export function isProxyPath(pathname) {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/github" ||
    pathname.startsWith("/github/")
  );
}

export function isAuthPath(pathname) {
  return pathname === "/auth" || pathname.startsWith("/auth/");
}

export function isImmutableAssetPath(pathname) {
  return pathname.startsWith("/assets/");
}

export function resolveConvexSiteUrl(env) {
  const raw = typeof env?.CONVEX_SITE_URL === "string" ? env.CONVEX_SITE_URL.trim() : "";
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function resolveConvexCloudOrigin(env, siteUrl) {
  const raw = typeof env?.CONVEX_CLOUD_URL === "string" ? env.CONVEX_CLOUD_URL.trim() : "";
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
      return null;
    }
  }
  if (siteUrl && siteUrl.hostname.endsWith(".convex.site")) {
    const host = siteUrl.hostname.replace(/\.convex\.site$/, ".convex.cloud");
    const port = siteUrl.port ? `:${siteUrl.port}` : "";
    return `${siteUrl.protocol}//${host}${port}`;
  }
  return null;
}

export function buildSpaCsp(cloudOrigin) {
  const connectSrc = cloudOrigin
    ? `'self' ${cloudOrigin} ${cloudOrigin.replace(/^http/, "ws")}`
    : "'self'";
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connectSrc}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function applyCommonSecurityHeaders(headers) {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("Strict-Transport-Security", "max-age=31536000");
}

function applyNoStoreHeaders(headers) {
  headers.set("Cache-Control", "no-store");
  headers.set("CDN-Cache-Control", "no-store");
  headers.set("Pragma", "no-cache");
}

function plainResponse(status, body, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    ...extraHeaders,
  });
  applyCommonSecurityHeaders(headers);
  applyNoStoreHeaders(headers);
  return new Response(body, { status, headers });
}

function jsonError(status, error) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
  });
  applyCommonSecurityHeaders(headers);
  applyNoStoreHeaders(headers);
  return new Response(JSON.stringify({ ok: false, error }), { status, headers });
}

async function proxyToConvex(request, siteUrl) {
  const upstreamUrl = new URL(request.url);
  upstreamUrl.protocol = siteUrl.protocol;
  upstreamUrl.hostname = siteUrl.hostname;
  upstreamUrl.port = siteUrl.port;

  const headers = new Headers(request.headers);
  headers.delete("host");

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const init = {
    method: request.method,
    headers,
    redirect: "manual",
  };
  if (hasBody && request.body !== null) {
    init.body = request.body;
    init.duplex = "half";
  }

  // Forward the raw body stream untouched so X-Hub-Signature-256 verifies
  // over the exact bytes GitHub signed, and disable Cloudflare edge caching.
  const upstreamRequest = new Request(upstreamUrl.toString(), init);
  const upstreamResponse = await fetch(upstreamRequest, {
    cf: { cacheTtl: 0, cacheEverything: false },
  });

  const respHeaders = new Headers(upstreamResponse.headers);
  applyCommonSecurityHeaders(respHeaders);
  applyNoStoreHeaders(respHeaders);

  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: respHeaders,
  });
}

async function serveSpaHtml(request, env, siteUrl, pathname) {
  const indexUrl = new URL("/index.html", request.url);
  const indexRes = await env.ASSETS.fetch(
    new Request(indexUrl.toString(), { method: request.method }),
  );
  if (!indexRes.ok) {
    return plainResponse(503, "Lattice web entrypoint is unavailable.\n");
  }

  const headers = new Headers(indexRes.headers);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "text/html; charset=utf-8");
  }
  applyCommonSecurityHeaders(headers);
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Content-Security-Policy", buildSpaCsp(resolveConvexCloudOrigin(env, siteUrl)));

  if (isAuthPath(pathname)) {
    applyNoStoreHeaders(headers);
  } else {
    headers.set("Cache-Control", "no-cache");
    headers.set("CDN-Cache-Control", "no-store");
  }

  return new Response(indexRes.body, { status: 200, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const siteUrl = resolveConvexSiteUrl(env);

    if (isProxyPath(pathname)) {
      if (!siteUrl) {
        return jsonError(503, "convex_site_url_not_configured");
      }
      return proxyToConvex(request, siteUrl);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return plainResponse(405, "Method Not Allowed\n", { Allow: "GET, HEAD" });
    }

    if (!env?.ASSETS || typeof env.ASSETS.fetch !== "function") {
      return plainResponse(503, "Lattice web assets are not configured.\n");
    }

    if (isImmutableAssetPath(pathname)) {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status === 404) {
        return plainResponse(404, "Not Found\n");
      }
      const headers = new Headers(assetRes.headers);
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Robots-Tag", "noindex, nofollow");
      headers.set("Strict-Transport-Security", "max-age=31536000");
      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      });
    }

    if (pathname !== "/" && pathname !== "/index.html") {
      const directRes = await env.ASSETS.fetch(request);
      if (directRes.status !== 404) {
        const contentType = directRes.headers.get("Content-Type") || "";
        if (!contentType.toLowerCase().includes("text/html")) {
          const headers = new Headers(directRes.headers);
          applyCommonSecurityHeaders(headers);
          headers.set("Cache-Control", "public, max-age=3600");
          return new Response(directRes.body, {
            status: directRes.status,
            statusText: directRes.statusText,
            headers,
          });
        }
      }
    }

    return serveSpaHtml(request, env, siteUrl, pathname);
  },
};
