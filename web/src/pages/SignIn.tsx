import { useAction } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { copyText } from "../format";
import {
  classifySignInRejection,
  normalizeSignInErrorReason,
  signInErrorMessage,
  type SignInErrorReason,
} from "../signInError";
import { Icon, Mark } from "../ui";

interface Cfg { org: string | null; clientId: string | null; configured: boolean }

const STATE_KEY = "lattice.oauth-state";

function startGithub(cfg: Cfg) {
  if (!cfg.clientId) return;
  const state = crypto.randomUUID();
  try { sessionStorage.setItem(STATE_KEY, state); } catch { /* proceed; the callback will refuse */ }
  const u = new URL("https://github.com/login/oauth/authorize");
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("redirect_uri", `${location.origin}/auth/github/callback`);
  u.searchParams.set("state", state);
  u.searchParams.set("prompt", "select_account");
  location.assign(u.toString());
}

function Frame({ org, children }: { org: string; children: React.ReactNode }) {
  return (
    <>
      <header className="top"><div className="top-in"><span className="brand"><Mark />Lattice</span><span className="org">{org}</span></div></header>
      <div className="auth-wrap">{children}</div>
    </>
  );
}

export function SignIn({ cfg, org, expired }: { cfg: Cfg | undefined; org: string; expired: boolean }) {
  const orgLabel = cfg?.org ?? org;
  return (
    <Frame org={orgLabel}>
      <div className="card center-card">
        <Icon name={expired ? "clock-circle" : "login-3"} size="lg" style={{ width: 28, height: 28, color: "var(--fg-2)" }} />
        <h2>{expired ? "Your session ended" : "Sign in to Lattice"}</h2>
        <p>
          {expired
            ? "Sessions last 8 hours. Sign in again to pick up where you were."
            : `See who's working on what across ${orgLabel}, answer asks and search knowledge.`}
        </p>
        <button className="btn primary" style={{ width: "100%", height: 34 }} disabled={!cfg?.configured} onClick={() => cfg && startGithub(cfg)}>
          <Icon name="login-3" size="sm" />{expired ? "Sign in again" : "Continue with GitHub"}
        </button>
        {cfg && !cfg.configured ? <p className="errline" role="alert">Sign-in is not set up on this instance yet. An org owner needs to finish the GitHub App setup.</p> : null}
        <p className="caption" style={{ marginTop: 16 }}>
          {expired
            ? <>Your CLI token is separate and still works: <span className="mono nowrap">lattice look</span></>
            : "Sign-in only proves who you are. Repo access belongs to the org's GitHub App."}
        </p>
      </div>
    </Frame>
  );
}

type Outcome =
  | { kind: "working" }
  | { kind: "not_member"; login: string; org: string }
  | { kind: "error"; reason: SignInErrorReason };

export function Callback({ cfg, onSession }: { cfg: Cfg | undefined; onSession: (s: string) => void }) {
  const complete = useAction(api.webAuth.completeSignIn);
  const nav = useNavigate();
  const [out, setOut] = useState<Outcome>({ kind: "working" });
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const p = new URLSearchParams(location.search);
    // Dev builds only: render a result state without talking to GitHub.
    const preview = import.meta.env.DEV ? p.get("preview") : null;
    if (preview === "not_member") { setOut({ kind: "not_member", login: "octo-guest", org: "acme" }); return; }
    if (preview === "error") { setOut({ kind: "error", reason: "state" }); return; }
    if (
      preview === "not_configured" ||
      preview === "github_unreachable" ||
      preview === "bad_code" ||
      preview === "connection_lost" ||
      preview === "sign_in_failed"
    ) {
      setOut({ kind: "error", reason: preview });
      return;
    }
    const code = p.get("code");
    let expected: string | null = null;
    try { expected = sessionStorage.getItem(STATE_KEY); sessionStorage.removeItem(STATE_KEY); } catch { /* none */ }
    if (!code || !expected || p.get("state") !== expected) {
      setOut({ kind: "error", reason: "state" });
      return;
    }
    complete({ code, redirectUri: `${location.origin}/auth/github/callback` }).then(
      (r) => {
        if (r.status === "ok") { onSession(r.session); nav("/", { replace: true }); }
        else if (r.status === "not_member") setOut({ kind: "not_member", login: r.login, org: r.org });
        else setOut({ kind: "error", reason: normalizeSignInErrorReason(r.reason) });
      },
      (err) => setOut({ kind: "error", reason: classifySignInRejection(err) }),
    );
  }, [complete, nav, onSession]);

  const org = cfg?.org ?? "";
  const [copied, setCopied] = useState(false);

  if (out.kind === "working") return <Frame org={org}><div className="loading" role="status" style={{ textAlign: "center" }}>Signing you in…</div></Frame>;

  if (out.kind === "not_member") {
    const ask = `Hi, could you add my GitHub account (${out.login}) to the ${out.org} organization so I can use Lattice? Thanks.`;
    return (
      <Frame org={out.org}>
        <div className="card center-card">
          <Icon name="user-block" size="lg" style={{ width: 28, height: 28, color: "var(--fg-2)" }} />
          <h2>This Lattice is for {out.org} members</h2>
          <p>You're signed in to GitHub as <span className="mono">{out.login}</span>, which isn't a member of the <span className="nowrap">{out.org}</span> organization.</p>
          <button className="btn primary" style={{ width: "100%", height: 34 }} onClick={() => cfg && startGithub(cfg)}>
            <Icon name="login-3" size="sm" />Use another account
          </button>
          <p className="caption" style={{ marginTop: 16 }}>Need access? Ask an org owner to add you on GitHub, then sign in again.</p>
          <button className="btn sm" style={{ marginTop: 4 }} onClick={async () => setCopied(await copyText(ask))}>
            <Icon name="copy" size="sm" />{copied ? "Copied" : "Copy an access request"}
          </button>
        </div>
      </Frame>
    );
  }

  const msg = signInErrorMessage(out.reason);
  return (
    <Frame org={org}>
      <div className="card center-card">
        <Icon name="login-3" size="lg" style={{ width: 28, height: 28, color: "var(--fg-2)" }} />
        <h2>Sign-in did not finish</h2>
        <p>{msg}</p>
        <a className="btn primary" style={{ width: "100%", height: 34 }} href="/">Back to sign-in</a>
      </div>
    </Frame>
  );
}
