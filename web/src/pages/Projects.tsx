import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { ParticipationPanel } from "../ParticipationPanel";
import { useApp } from "../ctx";
import { Some } from "../lists";
import { plural } from "../format";
import { CmdCopy, Icon, Loading } from "../ui";
import "./projects.css";

const SAMPLE_IMPORT = JSON.stringify(
  {
    schemaVersion: "lattice-project/1",
    project: {
      projectId: "example-project",
      name: "Example Cross-Repo Project",
      summary: "Prioritized backlog spanning api and client repos",
      status: "active",
      repos: ["core-api", "mobile-app"],
    },
    milestones: [
      { milestoneId: "m1-foundation", title: "Foundation", status: "active", order: 1 },
    ],
    items: [
      {
        externalKey: "api-endpoint",
        title: "Add cursor pagination endpoint",
        repo: "core-api",
        milestoneId: "m1-foundation",
        state: "ready",
        priority: 1,
        size: "M",
      },
      {
        externalKey: "client-integration",
        title: "Integrate cursor pagination in client",
        repo: "mobile-app",
        milestoneId: "m1-foundation",
        state: "backlog",
        priority: 1,
        size: "M",
        dependsOn: ["api-endpoint"],
      },
    ],
  },
  null,
  2,
);

export function ProjectsPage() {
  const { session, toast } = useApp();
  const data = useQuery(api.web.projectsList, { session });
  const saveProject = useMutation(api.web.saveProject);
  const importProject = useMutation(api.web.importProject);
  const nav = useNavigate();

  const [statusFilter, setStatusFilter] = useState<string>("");
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);

  // Create form state
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [visionSummary, setVisionSummary] = useState("");
  const [repos, setRepos] = useState("");
  const [lead, setLead] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Import form state
  const [importJson, setImportJson] = useState(SAMPLE_IMPORT);
  const [importErr, setImportErr] = useState<string | null>(null);

  if (data === undefined) return <Loading />;
  if (!data.ok) return <p role="alert">Your session ended. Reload to sign in again.</p>;

  const projects = statusFilter
    ? data.projects.filter((p) => p.status === statusFilter)
    : data.projects;

  const submitCreate = async () => {
    if (busy) return;
    if (!slug.trim() || !name.trim()) {
      setFormErr("Add a lowercase slug and project name.");
      return;
    }
    setFormErr(null);
    setBusy(true);
    const repoList = repos
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean);
    const r = await saveProject({
      session,
      projectId: slug.trim(),
      name: name.trim(),
      summary: summary.trim() || undefined,
      vision: visionSummary.trim() ? { summary: visionSummary.trim() } : undefined,
      repos: repoList,
      lead: lead.trim() || undefined,
      targetDate: targetDate.trim() || undefined,
    }).catch(() => null);
    setBusy(false);
    if (!r || !r.ok) {
      setFormErr(r && "error" in r ? `Could not save: ${r.error}` : "Could not save project.");
      return;
    }
    toast(`Saved project ${r.project.projectId}`);
    setShowCreate(false);
    nav(`/projects/${r.project.projectId}`);
  };

  const submitImport = async (dryRun: boolean) => {
    if (busy) return;
    setImportErr(null);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(importJson) as Record<string, unknown>;
    } catch {
      setImportErr("Paste valid JSON matching schemaVersion \"lattice-project/1\".");
      return;
    }
    setBusy(true);
    const r = await importProject({
      session,
      payload: { ...parsed, dryRun },
    }).catch(() => null);
    setBusy(false);
    if (!r || !r.ok) {
      setImportErr(r && "error" in r ? `Import failed: ${r.error}` : "Import failed.");
      return;
    }
    toast(r.message);
    if (!dryRun && "project" in r && r.project) {
      setShowImport(false);
      nav(`/projects/${r.project.projectId}`);
    }
  };

  return (
    <main>
      <div className="sec-head">
        <h1>Projects</h1>
        <span className="sub">
          Durable cross-repo backlogs, milestones, and atomic agent claiming
        </span>
        <div className="right">
          <button
            className="btn sm"
            onClick={() => {
              setShowImport((v) => !v);
              setShowCreate(false);
            }}
          >
            <Icon name="code-square" size="sm" />
            Import JSON
          </button>
          <button
            className="btn sm primary"
            onClick={() => {
              setShowCreate((v) => !v);
              setShowImport(false);
            }}
          >
            <Icon name="add-circle" size="sm" />
            New project
          </button>
        </div>
      </div>

      <div className="filter-bar">
        <div className="seg" role="group" aria-label="Filter projects by status">
          {[
            ["", `All (${data.projects.length})`],
            ["active", "Active"],
            ["paused", "Paused"],
            ["done", "Done"],
          ].map(([val, label]) => (
            <button
              key={val || "all"}
              aria-current={statusFilter === val ? "true" : undefined}
              onClick={() => setStatusFilter(val)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {showCreate && (
        <section className="card" style={{ marginBottom: 20 }}>
          <h3>
            <Icon name="add-circle" />
            Create project
          </h3>
          <div className="editor-grid">
            <div>
              <label className="label" htmlFor="np-slug">Slug (stable ID)</label>
              <input
                id="np-slug"
                className="field mono"
                placeholder="platform-v2"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="np-name">Name</label>
              <input
                id="np-name"
                className="field"
                placeholder="Platform v2"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="np-repos">Repos (comma-separated)</label>
              <input
                id="np-repos"
                className="field mono"
                placeholder="core-api, mobile-app"
                value={repos}
                onChange={(e) => setRepos(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="np-lead">Lead (optional login)</label>
              <input
                id="np-lead"
                className="field"
                list="np-people"
                placeholder="alex-demo"
                value={lead}
                onChange={(e) => setLead(e.target.value)}
              />
              <datalist id="np-people">
                {data.people.map((p) => (
                  <option key={p.login} value={p.login} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="label" htmlFor="np-target">Target date (YYYY-MM-DD)</label>
              <input
                id="np-target"
                className="field mono"
                placeholder="2026-07-15"
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="np-sum">Description</label>
              <input
                id="np-sum"
                className="field"
                placeholder="Short scope description"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </div>
            <div style={{ gridColumn: "1 / -1" }}>
              <label className="label" htmlFor="np-vis">Shared vision summary (purpose &amp; desired outcome)</label>
              <input
                id="np-vis"
                className="field"
                maxLength={280}
                placeholder="Why this project exists and what success looks like"
                value={visionSummary}
                onChange={(e) => setVisionSummary(e.target.value)}
              />
            </div>
          </div>
          {formErr ? <p className="errline" role="alert">{formErr}</p> : null}
          <div className="btnrow" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busy} onClick={() => void submitCreate()}>
              Save project
            </button>
            <button className="btn ghost" onClick={() => setShowCreate(false)}>
              Cancel
            </button>
          </div>
        </section>
      )}

      {showImport && (
        <section className="card" style={{ marginBottom: 20 }}>
          <h3>
            <Icon name="code-square" />
            Portable project import (<span className="mono">lattice-project/1</span>)
          </h3>
          <p className="note" style={{ margin: "0 0 10px" }}>
            Idempotent by <span className="mono">externalKey</span> or <span className="mono">itemId</span>. Preserves active claims by other actors.
          </p>
          <textarea
            className="field mono"
            style={{ minHeight: 180, fontSize: 12 }}
            aria-label="Portable project JSON"
            value={importJson}
            onChange={(e) => setImportJson(e.target.value)}
          />
          {importErr ? <p className="errline" role="alert">{importErr}</p> : null}
          <div className="btnrow" style={{ marginTop: 12 }}>
            <button className="btn" disabled={busy} onClick={() => void submitImport(true)}>
              Validate (dry run)
            </button>
            <button className="btn primary" disabled={busy} onClick={() => void submitImport(false)}>
              Import &amp; sync
            </button>
            <button className="btn ghost" onClick={() => setShowImport(false)}>
              Cancel
            </button>
          </div>
        </section>
      )}

      {projects.length === 0 ? (
        <div className="empty">
          <h3>No projects yet</h3>
          <p>
            Create a project to coordinate a prioritized backlog and roadmap across repos, or import a portable <span className="mono">lattice-project/1</span> JSON file.
          </p>
          <button className="btn sm primary" onClick={() => setShowCreate(true)}>
            Create first project
          </button>
        </div>
      ) : (
        <div className="proj-grid">
          <Some all={projects} n={10}>{(rows) => rows.map((p) => {
            const pct = p.counts.total > 0 ? Math.round((p.counts.done / p.counts.total) * 100) : 0;
            return (
              <article className="proj-card" key={p.projectId}>
                <div className="proj-card-head">
                  <Link to={`/projects/${p.projectId}`}>
                    <h2>{p.name}</h2>
                  </Link>
                  <span className="proj-slug">{p.projectId}</span>
                  <span className={`pill st-${p.status}`} style={{ marginLeft: "auto" }}>
                    {p.status}
                  </span>
                </div>
                {p.vision?.summary ? (
                  <p className="vision-preview">
                    <strong>Vision:</strong> {p.vision.summary}
                    <span className="note"> · rev {p.visionRevision}</span>
                  </p>
                ) : p.summary ? (
                  <p className="proj-summary">{p.summary}</p>
                ) : null}
                {p.repos.length > 0 && (
                  <div className="proj-repos">
                    {p.repos.map((r) => (
                      <Link key={r} className="repo-pill" to={`/repos/${r}`}>
                        <Icon name="folder-code" size="sm" />
                        {r}
                      </Link>
                    ))}
                  </div>
                )}
                <div className="proj-progress" aria-label={`${pct}% completed`}>
                  <span style={{ width: `${pct}%` }} />
                </div>
                <div className="proj-counts">
                  <span><b>{p.counts.claimable}</b> claimable</span>
                  <span><b>{p.counts.inProgress}</b> in progress</span>
                  <span><b>{p.counts.unassigned}</b> unassigned</span>
                  {p.counts.blocked > 0 && (
                    <span className="warn-t"><b>{p.counts.blocked}</b> blocked</span>
                  )}
                  <span><b>{p.counts.done}</b>/{p.counts.total} done</span>
                  {p.targetDate ? <span>Target {p.targetDate}</span> : null}
                </div>
                <div className="btnrow" style={{ marginTop: 2 }}>
                  <Link className="btn sm" to={`/projects/${p.projectId}`}>
                    Open backlog &amp; roadmap
                    <Icon name="alt-arrow-right" size="sm" />
                  </Link>
                  <span className="note" style={{ marginLeft: "auto" }}>
                    {p.lead ? `Lead: ${p.lead}` : plural(p.repos.length, "repo")}
                  </span>
                </div>
              </article>
            );
          })}</Some>
        </div>
      )}

      {data.participation && (
        <div className="section">
          <ParticipationPanel data={data.participation} />
        </div>
      )}

      <section className="card section" aria-labelledby="h-onboard">
        <h3>
          <Icon name="code-square" />
          <span id="h-onboard">Agent &amp; CLI onboarding</span>
          <span className="sub mono">{data.onboarding.contract}</span>
        </h3>
        <p className="note" style={{ margin: "0 0 10px" }}>
          Connect Steward, coding agents, or terminal workflows to inspect claimable items and report work automatically.
        </p>
        <div className="stack">
          {data.onboarding.steps.map((s) => (
            <div key={s.label}>
              <div className="label">{s.label}</div>
              <CmdCopy
                text={s.command}
                onCopied={(ok) => toast(ok ? "Copied command" : "Copy failed")}
              />
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
