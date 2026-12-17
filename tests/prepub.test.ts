// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractAssetMetadataText,
  parseBlocklist,
  runPrepubCheck,
  scanAssetDirectory,
  scanText,
  scanTree,
} from "../scripts/prepub-check.mjs";

const tmpDirs: string[] = [];

function makeTempDir(prefix = "lattice-prepub-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makePngWithTextChunk(type: "tEXt" | "zTXt", key: string, value: string): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const payload =
    type === "tEXt"
      ? Buffer.concat([Buffer.from(key, "latin1"), Buffer.from([0]), Buffer.from(value, "utf8")])
      : Buffer.concat([
          Buffer.from(key, "latin1"),
          Buffer.from([0, 0]),
          deflateSync(Buffer.from(value, "utf8")),
        ]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  const crc = Buffer.alloc(4);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, len, Buffer.from(type, "ascii"), payload, crc, iend]);
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("pre-publication privacy & safety checks", () => {
  it("flags secrets and high-entropy credentials while allowing synthetic test placeholders", () => {
    const sample = [
      ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
      ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3"].join("_"),
      ["AKIA", "IOSFODNN7EXAMPLE"].join(""),
      ["xoxb", "1234567890-1234567890-abcdefgh"].join("-"),
      ["whsec", "abcd1234efgh5678"].join("_"),
      ["prod:real-deploy-99|", "AbCdEfGhIjKlMnOpQrStUvWxYz=="].join(""),
      ["lat", "9f8e7d6c5b4a3210fedcba9876543210"].join("_"),
      ["lws", "9f8e7d6c5b4a3210fedcba9876543210"].join("_"),
      ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"].join("."),
    ].join("\n");

    const findings = scanText(sample, "sample.txt");
    expect(findings.filter((f) => f.category === "secrets")).toHaveLength(9);

    const synthetic = [
      "token=lat_" + "a".repeat(64),
      "session=lws_synthetic_demo_session_token",
      "const pem = `" + ["-----BEGIN", "PRIVATE KEY-----"].join(" ") + "\\n${btoa(bin)}\\n" + ["-----END", "PRIVATE KEY-----"].join(" ") + "`;",
    ].join("\n");
    expect(scanText(synthetic, "synthetic.ts")).toEqual([]);
  });

  it("flags private hosts, real deployments, and non-allowlisted URLs", () => {
    const sample = [
      ["https://", "board", ".", "private-corp.com/asks"].join(""),
      ["https://", "real-tenant-777", ".", "convex.cloud"].join(""),
      ["https://", "real-tenant-777", ".", "convex.site/api/health"].join(""),
      ["https://", "lattice-prod.realacct", ".", "workers.dev"].join(""),
      ["http://", "10.0.4.12:8080/status"].join(""),
      ["http://", "100.64.12.34:3000/"].join(""),
      ["https://", "devbox.tail999", ".", "ts.net/"].join(""),
    ].join("\n");

    const findings = scanText(sample, "hosts.md");
    expect(findings.filter((f) => f.category === "private-host").length).toBeGreaterThanOrEqual(7);

    const clean = [
      "https://board.example.com/asks",
      "https://happy-otter-123.convex.cloud",
      "https://happy-otter-123.convex.site/api/health",
      "https://lattice-proxy-staging.example.workers.dev",
      "http://localhost:5173",
      "http://127.0.0.1:3210",
      "https://docs.convex.dev/functions",
    ].join("\n");
    expect(scanText(clean, "docs.md")).toEqual([]);
  });

  it("flags private GitHub repos/orgs and local blocklist tenant or wrapper identifiers", () => {
    const sample = [
      ["https://github.com/", "private-corp/secret-app"].join(""),
      ["git@github.com:", "private-corp/infra.git"].join(""),
      ["https://raw.githubusercontent.com/", "private-corp/kb/main/README.md"].join(""),
      ["https://api.github.com/orgs/", "private-corp/members"].join(""),
      ["https://github.com/", "daveonthegit/lattice"].join(""),
      "Deploy codename: Project-Nebula-Internal",
      "Run example-wrapper status",
    ].join("\n");

    const blocklist = parseBlocklist("# private terms\nProject-Nebula-Internal\nexample-wrapper\nre:secret\\s+codename\n");
    const findings = scanText(sample, "notes.md", { blocklist });
    expect(findings.filter((f) => f.category === "tenant-id")).toHaveLength(7);

    const allowed = [
      "https://github.com/daveonthegit/lattice-public",
      "https://github.com/example-org/core-api/pull/12",
      "https://github.com/acme/acme-kb",
      "https://github.com/login/oauth/authorize",
    ].join("\n");
    expect(scanText(allowed, "README.md", { blocklist })).toEqual([]);
  });

  it("flags personal data, internal machine paths, and AI attribution", () => {
    const sample = [
      ["Contact: ", "jane.doe", "@", "private-company.io"].join(""),
      ["ID: ", "123", "-", "45", "-", "6789"].join(""),
      ["Path: ", "/Us", "ers/jane/code/app"].join(""),
      ["Linux: ", "/ho", "me/jane/work/app"].join(""),
      ["Win: ", "C:\\Us", "ers\\jane\\app"].join(""),
      ["Temp: ", "/var/", "folders/xx/slot/1"].join(""),
      ["Co-Authored", "-By: Claude <noreply", "@", "anthropic.com>"].join(""),
      ["Generated ", "with Claude Code"].join(""),
    ].join("\n");

    const findings = scanText(sample, "pr-body.md");
    const categories = new Set(findings.map((f) => f.category));
    expect(categories.has("personal-data")).toBe(true);
    expect(categories.has("internal-path")).toBe(true);
    expect(categories.has("internal-link")).toBe(true);
    expect(findings.length).toBeGreaterThanOrEqual(8);

    const clean = [
      "Synthetic contact: alex@example.com",
      "Author: daveonthegit <114205178+daveonthegit@users.noreply.github.com>",
      "Remote: git@github.com:acme/api-server.git",
    ].join("\n");
    expect(scanText(clean, "clean.md")).toEqual([]);
  });

  it("flags unintended artifacts in an outgoing tree and metadata inside PNG visuals", () => {
    const dir = makeTempDir("lattice-tree-");
    fs.writeFileSync(path.join(dir, ".env.local"), "PORT=3000\n");
    fs.writeFileSync(path.join(dir, "fixture.SOURCE"), "origin=private\n");
    fs.writeFileSync(path.join(dir, "shot.png"), makePngWithTextChunk("tEXt", "Comment", "ok"));
    fs.mkdirSync(path.join(dir, "web", "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "web", "dist", "index.html"), "<html></html>");

    const treeRes = scanTree(dir);
    expect(treeRes.findings.filter((f) => f.category === "artifact")).toHaveLength(4);

    const assetDir = makeTempDir("lattice-assets-");
    const leakyPng = makePngWithTextChunk(
      "zTXt",
      "Source",
      ["/Us", "ers/alice/private-tenant/capture.png"].join(""),
    );
    fs.writeFileSync(path.join(assetDir, "screen.png"), leakyPng);
    expect(extractAssetMetadataText(leakyPng, "screen.png")).toContain("Source:");
    const assetFindings = scanAssetDirectory(assetDir, {
      blocklist: parseBlocklist("private-tenant\n"),
    });
    expect(assetFindings.some((f) => f.category === "internal-path")).toBe(true);
    expect(assetFindings.some((f) => f.category === "tenant-id")).toBe(true);

    const cleanAssetDir = makeTempDir("lattice-assets-clean-");
    fs.writeFileSync(
      path.join(cleanAssetDir, "now-desktop.png"),
      makePngWithTextChunk("tEXt", "Software", "Synthetic Fixture Capture"),
    );
    expect(scanAssetDirectory(cleanAssetDir)).toEqual([]);
  });

  it("scans git remotes, refs, commit metadata, and external PR text files", () => {
    const dir = makeTempDir("lattice-git-");
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Synthetic Author");
    git("config", "user.email", "12345+synthetic@users.noreply.github.com");
    git("remote", "add", "origin", "https://github.com/daveonthegit/lattice-public.git");
    fs.writeFileSync(path.join(dir, "README.md"), "# Synthetic\n");
    git("add", "README.md");
    git("commit", "-q", "-m", "Initial synthetic commit");

    const cleanPr = path.join(makeTempDir("lattice-pr-"), "pr.md");
    fs.writeFileSync(cleanPr, "## Summary\n\nUpdated synthetic workspace docs.\n");

    const passRes = runPrepubCheck({ root: dir, allCommits: true, textFiles: [cleanPr] });
    expect(passRes.ok).toBe(true);

    // Add a private remote and an AI-attributed commit + leaky PR body
    git("remote", "add", "private", ["https://github.com/", "private-corp/lattice.git"].join(""));
    fs.writeFileSync(path.join(dir, "note.txt"), "hello\n");
    git("add", "note.txt");
    git("commit", "-q", "-m", ["Add note\n\nCo-Authored", "-By: Claude"].join(""));

    const leakyPr = path.join(makeTempDir("lattice-pr-bad-"), "pr.md");
    fs.writeFileSync(leakyPr, ["See ", "/Us", "ers/alice/notes.md"].join(""));

    const failRes = runPrepubCheck({ root: dir, allCommits: true, textFiles: [leakyPr] });
    expect(failRes.ok).toBe(false);
    expect(failRes.findings.some((f) => f.source === "git:remotes" && f.category === "tenant-id")).toBe(true);
    expect(failRes.findings.some((f) => f.source.startsWith("git:commits") && f.category === "internal-link")).toBe(true);
    expect(failRes.findings.some((f) => f.source === "text-file:pr.md" && f.category === "internal-path")).toBe(true);
  });

  it("flags secrets, local paths, and forbidden files introduced in an earlier commit and later removed", () => {
    const dir = makeTempDir("lattice-history-");
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Synthetic Author");
    git("config", "user.email", "12345+synthetic@users.noreply.github.com");
    git("remote", "add", "origin", "https://github.com/daveonthegit/lattice-public.git");
    fs.writeFileSync(path.join(dir, "README.md"), "# Synthetic\n");
    git("add", "README.md");
    git("commit", "-q", "-m", "Initial commit");

    // Commit 1 introduces a secret, a local path, and a forbidden .env.local file
    fs.writeFileSync(
      path.join(dir, "config.txt"),
      [
        ["token=", "ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3"].join(""),
        ["home=", "/Us", "ers/alice/work"].join(""),
      ].join("\n") + "\n",
    );
    fs.writeFileSync(path.join(dir, ".env.local"), "PORT=3000\n");
    git("add", "-f", "config.txt", ".env.local");
    git("commit", "-q", "-m", "Temporary debug setup");

    // Commit 2 removes all of them so the working tree is clean
    fs.rmSync(path.join(dir, "config.txt"));
    fs.rmSync(path.join(dir, ".env.local"));
    git("add", "-A");
    git("commit", "-q", "-m", "Clean up debug setup");

    const res = runPrepubCheck({ root: dir, allCommits: true });
    expect(res.ok).toBe(false);
    expect(res.findings.some((f) => f.source.startsWith("git:diff(") && f.category === "secrets")).toBe(true);
    expect(res.findings.some((f) => f.source.startsWith("git:diff(") && f.category === "internal-path")).toBe(true);
    expect(res.findings.some((f) => f.source.startsWith("git:path(") && f.category === "artifact")).toBe(true);
  });

  it("passes cleanly on the current repository working tree and history", () => {
    const res = runPrepubCheck({ allCommits: true });
    expect(res.findings).toEqual([]);
    expect(res.ok).toBe(true);
  });
});
