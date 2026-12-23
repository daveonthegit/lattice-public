import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import type { WorkItemView } from "../../../convex/projects";
import type { ProjectVision } from "../../../convex/lib/projects";
import { ParticipationPanel } from "../ParticipationPanel";
import { useApp } from "../ctx";
import { Some } from "../lists";
import { agoLong, copyText, dayHeading, plural } from "../format";
import { Avatar, CmdCopy, Crumbs, Icon, Loading } from "../ui";
import "./projects.css";

type Tab = "overview" | "backlog" | "roadmap" | "activity" | "participation";
type QueueFilter = "open" | "claimable" | "unassigned" | "blocked" | "mine" | "in_progress";

const STATE_LABELS: Record<string, string> = {
  backlog: "Backlog",
  ready: "Ready",
  in_progress: "In progress",
  blocked: "Blocked",
  in_review: "In review",
  done: "Done",
  dropped: "Dropped",
};

function linesToArray(text: string): string[] | undefined {
  const arr = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return arr.length > 0 ? arr : undefined;
}

export function ProjectDetailPage() {
  const { projectId = "" } = useParams();
  const { session, viewer, toast } = useApp();
  const data = useQuery(api.web.projectDetail, { session, projectId });
  const createItem = useMutation(api.web.createWorkItem);
  const updateItem = useMutation(api.web.updateWorkItem);
  const claimItem = useMutation(api.web.claimWorkItem);
  const releaseItem = useMutation(api.web.releaseWorkItem);
  const handoffItem = useMutation(api.web.handoffWorkItem);
  const saveMilestone = useMutation(api.web.saveMilestone);
  const updateVision = useMutation(api.web.updateProjectVision);

  const [tab, setTab] = useState<Tab>("overview");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("open");
  const [repoFilter, setRepoFilter] = useState("");
  const [milestoneFilter, setMilestoneFilter] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [handoffId, setHandoffId] = useState<string | null>(null);

  // Vision display & editor state
  const [showFullVision, setShowFullVision] = useState(false);
  const [editingVision, setEditingVision] = useState(false);
  const [visSummary, setVisSummary] = useState("");
  const [visPurpose, setVisPurpose] = useState("");
  const [visAudience, setVisAudience] = useState("");
  const [visGoals, setVisGoals] = useState("");
  const [visPrinciples, setVisPrinciples] = useState("");
  const [visNonGoals, setVisNonGoals] = useState("");
  const [visMeasures, setVisMeasures] = useState("");
  const [visBaseRev, setVisBaseRev] = useState(0);
  const [visErr, setVisErr] = useState<string | null>(null);

  // Add item form
  const [showAddItem, setShowAddItem] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newPriority, setNewPriority] = useState(2);
  const [newState, setNewState] = useState<"backlog" | "ready">("ready");
  const [newRepo, setNewRepo] = useState("");
  const [newMs, setNewMs] = useState("");
  const [newSize, setNewSize] = useState<"" | "S" | "M" | "L">("M");
  const [newDeps, setNewDeps] = useState("");
  const [newDesc, setNewDesc] = useState("");

  // Add milestone form
  const [showAddMs, setShowAddMs] = useState(false);
  const [msId, setMsId] = useState("");
  const [msTitle, setMsTitle] = useState("");
  const [msTarget, setMsTarget] = useState("");
  const [msStatus, setMsStatus] = useState<"planned" | "active" | "done">("planned");

  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  if (data === undefined) return <Loading />;
  if (!data.ok) {
    return (
      <main>
        <Crumbs items={[{ label: "Projects", to: "/projects" }, { label: projectId }]} />
        <div className="empty">
          <h3>Project not found</h3>
          <p>No project named <span className="mono">{projectId}</span> exists in this workspace.</p>
          <Link className="btn sm" to="/projects">Back to Projects</Link>
        </div>
      </main>
    );
  }

  const {
    project,
    milestones,
    items,
    completedHistory,
    recentHandoffs,
    linkedIntents,
    linkedAsks,
    linkedLandings,
    participation,
    onboarding,
  } = data;
  const names = Object.fromEntries(data.people.map((p) => [p.login, p.name]));
  const intentMap = new Map(linkedIntents.map((i) => [i.intentId, i]));
  const askMap = new Map(linkedAsks.map((a) => [a.askId, a]));

  const openItems = items.filter((it) => it.state !== "done" && it.state !== "dropped");
  const blockers = openItems.filter((it) => it.isBlocked);
  const unclaimedPriorities = openItems.filter((it) => !it.ownerLogin && !it.isBlocked);
  const activeOwned = openItems.filter((it) => Boolean(it.ownerLogin));
  const ownersMap = new Map<string, WorkItemView[]>();
  for (const it of activeOwned) {
    const key = it.ownerLogin!;
    ownersMap.set(key, [...(ownersMap.get(key) ?? []), it]);
  }

  const startEditingVision = () => {
    const v = project.vision ?? {};
    setVisSummary(v.summary ?? "");
    setVisPurpose(v.purpose ?? "");
    setVisAudience(v.audience ?? "");
    setVisGoals((v.goals ?? []).join("\n"));
    setVisPrinciples((v.principles ?? []).join("\n"));
    setVisNonGoals((v.nonGoals ?? []).join("\n"));
    setVisMeasures((v.successMeasures ?? []).join("\n"));
    setVisBaseRev(project.visionRevision);
    setVisErr(null);
    setEditingVision(true);
  };

  const saveVision = async () => {
    setVisErr(null);
    setBusyId("vision");
    const nextVision: ProjectVision = {
      summary: visSummary.trim() || undefined,
      purpose: visPurpose.trim() || undefined,
      audience: visAudience.trim() || undefined,
      goals: linesToArray(visGoals),
      principles: linesToArray(visPrinciples),
      nonGoals: linesToArray(visNonGoals),
      successMeasures: linesToArray(visMeasures),
    };
    const res = await updateVision({
      session,
      projectId: project.projectId,
      vision: nextVision,
      expectedVisionRevision: visBaseRev,
    }).catch(() => null);
    setBusyId(null);
    if (!res || !res.ok) {
      if (res && "error" in res && res.error === "vision_revision_conflict") {
        setVisErr(
          `Revision conflict: another teammate updated the vision to rev ${"visionRevision" in res ? res.visionRevision : "newer"}. Re-open the editor to merge changes without overwriting.`,
        );
      } else {
        setVisErr(res && "error" in res ? `Could not save vision: ${res.error}` : "Could not save vision.");
      }
      return;
    }
    toast(`Vision updated (rev ${res.visionRevision})`);
    setEditingVision(false);
    setShowFullVision(true);
  };

  const filteredItems = items.filter((it) => {
    if (repoFilter && it.repo !== repoFilter) return false;
    if (milestoneFilter === "__none__" && it.milestoneId) return false;
    if (milestoneFilter && milestoneFilter !== "__none__" && it.milestoneId !== milestoneFilter) return false;
    if (queueFilter === "open") return it.state !== "done" && it.state !== "dropped";
    if (queueFilter === "claimable") return it.isClaimable;
    if (queueFilter === "unassigned") return it.state !== "done" && it.state !== "dropped" && !it.ownerLogin;
    if (queueFilter === "blocked") return it.state !== "done" && it.state !== "dropped" && it.isBlocked;
    if (queueFilter === "mine") return it.state !== "done" && it.state !== "dropped" && it.ownerLogin === viewer;
    if (queueFilter === "in_progress") return it.state === "in_progress" || it.state === "in_review";
    return true;
  });

  const handleAddItem = async () => {
    if (!newTitle.trim()) {
      setErr("Add a title for the backlog item.");
      return;
    }
    setErr(null);
    setBusyId("add-item");
    const deps = newDeps.split(",").map((s) => s.trim()).filter(Boolean);
    const res = await createItem({
      session,
      projectId: project.projectId,
      title: newTitle.trim(),
      description: newDesc.trim() || undefined,
      priority: newPriority,
      state: newState,
      repo: newRepo || undefined,
      milestoneId: newMs || undefined,
      size: newSize || undefined,
      dependsOn: deps.length > 0 ? deps : undefined,
    }).catch(() => null);
    setBusyId(null);
    if (!res || !res.ok) {
      setErr(res && "error" in res ? `Could not add item: ${res.error}` : "Could not add item.");
      return;
    }
    toast(`Added ${res.item.itemId}`);
    setNewTitle("");
    setNewDesc("");
    setNewDeps("");
    setShowAddItem(false);
  };

  const handleAddMilestone = async () => {
    if (!msTitle.trim()) {
      setErr("Add a milestone title.");
      return;
    }
    setErr(null);
    setBusyId("add-ms");
    const res = await saveMilestone({
      session,
      projectId: project.projectId,
      milestoneId: msId.trim() || undefined,
      title: msTitle.trim(),
      status: msStatus,
      targetDate: msTarget.trim() || undefined,
    }).catch(() => null);
    setBusyId(null);
    if (!res || !res.ok) {
      setErr(res && "error" in res ? `Could not save milestone: ${res.error}` : "Could not save milestone.");
      return;
    }
    toast(`Saved milestone ${res.milestone.milestoneId}`);
    setMsId("");
    setMsTitle("");
    setMsTarget("");
    setShowAddMs(false);
  };

  const handleClaim = async (itemId: string, expectedVersion: number, startIntent: boolean) => {
    setBusyId(itemId);
    const res = await claimItem({
      session,
      itemId,
      expectedVersion,
      startIntent,
    }).catch(() => null);
    setBusyId(null);
    if (!res || !res.ok) {
      toast(res && "error" in res ? `Claim refused: ${res.error}` : "Claim failed");
      return;
    }
    toast(res.message);
  };

  const handleRelease = async (it: WorkItemView) => {
    setBusyId(it.itemId);
    const res = await releaseItem({
      session,
      itemId: it.itemId,
      expectedVersion: it.claimVersion,
      nextState: "ready",
    }).catch(() => null);
    setBusyId(null);
    if (!res || !res.ok) {
      toast(res && "error" in res ? `Release refused: ${res.error}` : "Release failed");
      return;
    }
    toast(`Released ${it.itemId}`);
  };

  const handleQuickState = async (it: WorkItemView, nextState: WorkItemView["state"]) => {
    setBusyId(it.itemId);
    const res = await updateItem({
      session,
      itemId: it.itemId,
      expectedVersion: it.claimVersion,
      state: nextState,
    }).catch(() => null);
    setBusyId(null);
    if (!res || !res.ok) {
      toast(res && "error" in res ? `Update refused: ${res.error}` : "Update failed");
      return;
    }
    toast(`${it.itemId} -> ${STATE_LABELS[nextState] ?? nextState}`);
  };

  const renderItem = (it: WorkItemView) => {
    const mine = it.ownerLogin === viewer;
    const expanded = expandedId === it.itemId;
    const handingOff = handoffId === it.itemId;
    return (
      <div className="item-card" key={it.itemId}>
        <div className="item-main">
          <div className="item-body">
            <div className="item-title-row">
              <span className={`pill p${it.priority}`}>{it.priorityLabel}</span>
              <span className={`pill st-${it.state}`}>{STATE_LABELS[it.state] ?? it.state}</span>
              <button
                className="item-title-btn"
                aria-expanded={expanded}
                onClick={() => setExpandedId(expanded ? null : it.itemId)}
              >
                {it.title}
              </button>
              <span className="proj-slug">{it.itemId}</span>
            </div>

            <div className="item-meta">
              {it.repo ? <span className="mono">{it.repo}</span> : null}
              {it.milestoneId ? <span>Milestone: {it.milestoneId}</span> : null}
              {it.size ? <span>Size {it.size}</span> : null}
              {it.ownerLogin ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <Avatar login={it.ownerLogin} name={names[it.ownerLogin]} />
                  {it.ownerActor ?? it.ownerLogin}
                </span>
              ) : (
                <span>Unassigned</span>
              )}
              {it.unmetDependencies.length > 0 && (
                <span className="pill st-blocked">
                  Waits on {it.unmetDependencies.join(", ")}
                </span>
              )}
              {it.blockedReason ? (
                <span className="pill st-blocked">Blocked: {it.blockedReason}</span>
              ) : null}
              <span>v{it.claimVersion}</span>
            </div>

            {it.handoffNote && (
              <p className="handoff-note" style={{ marginTop: 6 }}>
                <strong>Handoff ({it.handoffBy} → {it.handoffTo ?? "unassigned"}):</strong> {it.handoffNote}
              </p>
            )}

            {(it.linkedIntentIds.length > 0 || it.linkedAskIds.length > 0 || it.linkedPrUrls.length > 0) && (
              <div className="item-links">
                {it.linkedIntentIds.map((id) => {
                  const intent = intentMap.get(id);
                  return (
                    <Link key={id} className="ref" to={`/i/${id}`}>
                      <Icon name="document-text" size="sm" />
                      intent {id}{intent ? ` · ${intent.state}` : ""}
                    </Link>
                  );
                })}
                {it.linkedAskIds.map((id) => {
                  const ask = askMap.get(id);
                  return (
                    <Link key={id} className="ref" to={`/asks?id=${id}`}>
                      <Icon name="chat-round-dots" size="sm" />
                      ask {id}{ask ? ` · ${ask.state}` : ""}
                    </Link>
                  );
                })}
                {it.linkedPrUrls.map((url) => (
                  <a key={url} className="ref" href={url} target="_blank" rel="noreferrer">
                    <Icon name="git-pull-request" size="sm" />
                    {url.replace(/^https?:\/\/github\.com\//, "")}
                  </a>
                ))}
              </div>
            )}
          </div>

          <div className="item-actions">
            {it.isClaimable && (
              <>
                <button
                  className="btn sm primary"
                  disabled={busyId === it.itemId}
                  onClick={() => void handleClaim(it.itemId, it.claimVersion, false)}
                >
                  Claim
                </button>
                <button
                  className="btn sm"
                  disabled={busyId === it.itemId}
                  title="Claim and post a live Lattice intent"
                  onClick={() => void handleClaim(it.itemId, it.claimVersion, true)}
                >
                  Claim &amp; post
                </button>
              </>
            )}
            {mine && it.state !== "done" && (
              <>
                <button
                  className="btn sm"
                  disabled={busyId === it.itemId}
                  onClick={() => setHandoffId(handingOff ? null : it.itemId)}
                >
                  Hand off
                </button>
                <button
                  className="btn sm primary"
                  disabled={busyId === it.itemId}
                  onClick={() => void handleQuickState(it, "done")}
                >
                  Done
                </button>
                <button
                  className="btn sm ghost"
                  disabled={busyId === it.itemId}
                  onClick={() => void handleRelease(it)}
                >
                  Release
                </button>
              </>
            )}
            <button
              className="btn sm ghost"
              onClick={() => setExpandedId(expanded ? null : it.itemId)}
            >
              {expanded ? "Close" : "Details"}
            </button>
          </div>
        </div>

        {handingOff && (
          <HandoffBox
            item={it}
            people={data.people}
            onDone={() => setHandoffId(null)}
            handoffItem={handoffItem}
          />
        )}

        {expanded && (
          <ItemEditor
            item={it}
            projectRepos={project.repos}
            milestones={milestones.map((m) => m.milestoneId)}
            onSaved={() => setExpandedId(null)}
          />
        )}
      </div>
    );
  };

  const hasVisionContent = Boolean(
    project.vision &&
      (project.vision.summary ||
        project.vision.purpose ||
        project.vision.audience ||
        project.vision.goals?.length ||
        project.vision.principles?.length ||
        project.vision.nonGoals?.length ||
        project.vision.successMeasures?.length),
  );

  return (
    <main>
      <Crumbs items={[{ label: "Projects", to: "/projects" }, { label: project.projectId }]} />

      <div className="page-h">
        <Icon name="checklist-minimalistic" size="lg" style={{ width: 28, height: 28, color: "var(--fg-2)", marginTop: 2 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1>{project.name}</h1>
          <div className="meta-line">
            <span className={`pill st-${project.status}`}>{project.status}</span>
            <span className="mono">{project.projectId}</span>
            {project.lead ? <span>Lead: {names[project.lead] ?? project.lead}</span> : null}
            {project.targetDate ? <span>Target {project.targetDate}</span> : null}
            <span>{project.counts.done}/{project.counts.total} done</span>
            <span>rev {project.projectRevision}</span>
          </div>
          {project.summary ? <p className="proj-summary" style={{ marginTop: 6 }}>{project.summary}</p> : null}
          {project.repos.length > 0 && (
            <div className="proj-repos" style={{ marginTop: 8 }}>
              {project.repos.map((r) => (
                <Link key={r} className="repo-pill" to={`/repos/${r}`}>
                  <Icon name="folder-code" size="sm" />
                  {r}
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="acts">
          <button
            className="btn sm primary"
            onClick={() => {
              setShowAddItem((v) => !v);
              setShowAddMs(false);
            }}
          >
            <Icon name="add-circle" size="sm" />
            Add item
          </button>
          <button
            className="btn sm"
            onClick={() => {
              setShowAddMs((v) => !v);
              setShowAddItem(false);
            }}
          >
            Add milestone
          </button>
          {data.exported && (
            <button
              className="btn sm ghost"
              onClick={async () => {
                const ok = await copyText(JSON.stringify(data.exported, null, 2));
                toast(ok ? "Copied portable lattice-project/1 JSON" : "Copy failed");
              }}
            >
              <Icon name="copy" size="sm" />
              Export JSON
            </button>
          )}
        </div>
      </div>

      {/* Shared Project Vision — always visible summary + accessible full vision + revision protection */}
      <section className="vision-card" aria-labelledby="h-vision">
        <div className="vision-head">
          <Icon name="document-text" size="sm" />
          <h2 id="h-vision">Shared project vision</h2>
          <span className="pill st-active">rev {project.visionRevision}</span>
          <div className="btnrow" style={{ marginLeft: "auto" }}>
            {hasVisionContent && !editingVision && (
              <button
                className="btn sm ghost"
                aria-expanded={showFullVision}
                onClick={() => setShowFullVision((v) => !v)}
              >
                {showFullVision ? "Hide full vision" : "Read full vision"}
              </button>
            )}
            <button
              className="btn sm"
              onClick={() => (editingVision ? setEditingVision(false) : startEditingVision())}
            >
              <Icon name="pen" size="sm" />
              {editingVision ? "Cancel" : hasVisionContent ? "Edit vision" : "Set vision"}
            </button>
          </div>
        </div>

        {!editingVision ? (
          <>
            {hasVisionContent ? (
              <>
                <p className="vision-summary">
                  {project.vision?.summary ?? project.vision?.purpose ?? "Structured vision defined."}
                </p>
                <div className="vision-meta">
                  {project.visionUpdatedBy ? (
                    <span>Last edited by <span className="mono">{project.visionUpdatedBy}</span></span>
                  ) : null}
                  {project.visionUpdatedAt ? (
                    <time title={dayHeading(project.visionUpdatedAt)}>
                      {agoLong(project.visionUpdatedAt, data.at)}
                    </time>
                  ) : null}
                  {project.vision?.goals?.length ? (
                    <span>{plural(project.vision.goals.length, "goal")}</span>
                  ) : null}
                  {project.vision?.nonGoals?.length ? (
                    <span>{plural(project.vision.nonGoals.length, "non-goal")}</span>
                  ) : null}
                  {project.vision?.successMeasures?.length ? (
                    <span>{plural(project.vision.successMeasures.length, "measure")}</span>
                  ) : null}
                </div>

                {showFullVision && (
                  <div className="vision-full">
                    {project.vision?.purpose && (
                      <div className="vision-section">
                        <h4>Purpose</h4>
                        <p>{project.vision.purpose}</p>
                      </div>
                    )}
                    {project.vision?.audience && (
                      <div className="vision-section">
                        <h4>Audience</h4>
                        <p>{project.vision.audience}</p>
                      </div>
                    )}
                    {project.vision?.goals && project.vision.goals.length > 0 && (
                      <div className="vision-section">
                        <h4>Goals</h4>
                        <ul>{project.vision.goals.map((g) => <li key={g}>{g}</li>)}</ul>
                      </div>
                    )}
                    {project.vision?.principles && project.vision.principles.length > 0 && (
                      <div className="vision-section">
                        <h4>Principles</h4>
                        <ul>{project.vision.principles.map((p) => <li key={p}>{p}</li>)}</ul>
                      </div>
                    )}
                    {project.vision?.nonGoals && project.vision.nonGoals.length > 0 && (
                      <div className="vision-section">
                        <h4>Non-goals</h4>
                        <ul>{project.vision.nonGoals.map((n) => <li key={n}>{n}</li>)}</ul>
                      </div>
                    )}
                    {project.vision?.successMeasures && project.vision.successMeasures.length > 0 && (
                      <div className="vision-section">
                        <h4>Success measures</h4>
                        <ul>{project.vision.successMeasures.map((m) => <li key={m}>{m}</li>)}</ul>
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="note" style={{ margin: 0 }}>
                No shared project vision recorded yet. Capture purpose, audience, goals, principles, non-goals, and success measures so teammates and independent agents share the same north star.
              </p>
            )}
          </>
        ) : (
          <div className="stack" style={{ marginTop: 10 }}>
            <div>
              <label className="label" htmlFor="v-sum">Vision summary (1–2 sentences)</label>
              <input id="v-sum" className="field" maxLength={280} value={visSummary} onChange={(e) => setVisSummary(e.target.value)} />
            </div>
            <div className="cols2">
              <div>
                <label className="label" htmlFor="v-purp">Purpose</label>
                <textarea id="v-purp" className="field" value={visPurpose} onChange={(e) => setVisPurpose(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="v-aud">Audience</label>
                <textarea id="v-aud" className="field" value={visAudience} onChange={(e) => setVisAudience(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="v-goals">Goals (one per line)</label>
                <textarea id="v-goals" className="field" value={visGoals} onChange={(e) => setVisGoals(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="v-prin">Principles (one per line)</label>
                <textarea id="v-prin" className="field" value={visPrinciples} onChange={(e) => setVisPrinciples(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="v-ng">Non-goals (one per line)</label>
                <textarea id="v-ng" className="field" value={visNonGoals} onChange={(e) => setVisNonGoals(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="v-meas">Success measures (one per line)</label>
                <textarea id="v-meas" className="field" value={visMeasures} onChange={(e) => setVisMeasures(e.target.value)} />
              </div>
            </div>
            {visErr ? <p className="errline" role="alert">{visErr}</p> : null}
            <div className="btnrow">
              <button className="btn sm primary" disabled={busyId === "vision"} onClick={() => void saveVision()}>
                Save vision (base rev {visBaseRev})
              </button>
              <button className="btn sm ghost" onClick={() => setEditingVision(false)}>Cancel</button>
            </div>
          </div>
        )}
      </section>

      {showAddItem && (
        <section className="card" style={{ marginBottom: 18 }}>
          <h3><Icon name="add-circle" />Add backlog item</h3>
          <div className="editor-grid">
            <div style={{ gridColumn: "1 / -1" }}>
              <label className="label" htmlFor="ai-title">Title</label>
              <input id="ai-title" className="field" maxLength={160} placeholder="What needs to be built or decided?" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="ai-priority">Priority</label>
              <select id="ai-priority" className="field" value={newPriority} onChange={(e) => setNewPriority(Number(e.target.value))}>
                <option value={0}>P0 · Urgent</option>
                <option value={1}>P1 · High</option>
                <option value={2}>P2 · Medium</option>
                <option value={3}>P3 · Low</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ai-state">Initial state</label>
              <select id="ai-state" className="field" value={newState} onChange={(e) => setNewState(e.target.value as "backlog" | "ready")}>
                <option value="ready">Ready (claimable)</option>
                <option value="backlog">Backlog</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ai-repo">Repo</label>
              <input id="ai-repo" className="field mono" list="ai-repos" placeholder={project.repos[0] ?? "optional"} value={newRepo} onChange={(e) => setNewRepo(e.target.value)} />
              <datalist id="ai-repos">{project.repos.map((r) => <option key={r} value={r} />)}</datalist>
            </div>
            <div>
              <label className="label" htmlFor="ai-ms">Milestone</label>
              <select id="ai-ms" className="field" value={newMs} onChange={(e) => setNewMs(e.target.value)}>
                <option value="">None</option>
                {milestones.map((m) => <option key={m.milestoneId} value={m.milestoneId}>{m.title} ({m.milestoneId})</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ai-size">Size</label>
              <select id="ai-size" className="field" value={newSize} onChange={(e) => setNewSize(e.target.value as "" | "S" | "M" | "L")}>
                <option value="">None</option>
                <option value="S">S</option>
                <option value="M">M</option>
                <option value="L">L</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ai-deps">Depends on (item IDs, comma-separated)</label>
              <input id="ai-deps" className="field mono" placeholder="w7k2p, w9a3x" value={newDeps} onChange={(e) => setNewDeps(e.target.value)} />
            </div>
            <div style={{ gridColumn: "1 / -1" }}>
              <label className="label" htmlFor="ai-desc">Notes / acceptance criteria (optional)</label>
              <textarea id="ai-desc" className="field" style={{ minHeight: 58 }} value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
            </div>
          </div>
          {err ? <p className="errline" role="alert">{err}</p> : null}
          <div className="btnrow" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busyId === "add-item"} onClick={() => void handleAddItem()}>Create item</button>
            <button className="btn ghost" onClick={() => setShowAddItem(false)}>Cancel</button>
          </div>
        </section>
      )}

      {showAddMs && (
        <section className="card" style={{ marginBottom: 18 }}>
          <h3>Add roadmap milestone</h3>
          <div className="editor-grid">
            <div>
              <label className="label" htmlFor="ms-id">Milestone slug (optional)</label>
              <input id="ms-id" className="field mono" placeholder="m1-api" value={msId} onChange={(e) => setMsId(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="ms-title">Title</label>
              <input id="ms-title" className="field" placeholder="API foundation" value={msTitle} onChange={(e) => setMsTitle(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="ms-target">Target date (YYYY-MM-DD)</label>
              <input id="ms-target" className="field mono" placeholder="2026-07-15" value={msTarget} onChange={(e) => setMsTarget(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="ms-status">Status</label>
              <select id="ms-status" className="field" value={msStatus} onChange={(e) => setMsStatus(e.target.value as "planned" | "active" | "done")}>
                <option value="planned">Planned</option>
                <option value="active">Active</option>
                <option value="done">Done</option>
              </select>
            </div>
          </div>
          {err ? <p className="errline" role="alert">{err}</p> : null}
          <div className="btnrow" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busyId === "add-ms"} onClick={() => void handleAddMilestone()}>Save milestone</button>
            <button className="btn ghost" onClick={() => setShowAddMs(false)}>Cancel</button>
          </div>
        </section>
      )}

      <nav className="tabs" aria-label="Project sections">
        <button aria-current={tab === "overview" ? "page" : undefined} onClick={() => setTab("overview")}>
          Overview
        </button>
        <button aria-current={tab === "backlog" ? "page" : undefined} onClick={() => setTab("backlog")}>
          Backlog <span className="count">{openItems.length}</span>
        </button>
        <button aria-current={tab === "roadmap" ? "page" : undefined} onClick={() => setTab("roadmap")}>
          Roadmap <span className="count">{milestones.length}</span>
        </button>
        <button aria-current={tab === "activity" ? "page" : undefined} onClick={() => setTab("activity")}>
          Activity &amp; Completed <span className="count">{completedHistory.length}</span>
        </button>
        <button aria-current={tab === "participation" ? "page" : undefined} onClick={() => setTab("participation")}>
          Participation &amp; Quickstart
          {participation.unannouncedCount > 0 ? <span className="count ask">{participation.unannouncedCount}</span> : null}
        </button>
      </nav>

      {/* Primary Overview Tab: blockers, unclaimed priorities, current owners, recent handoffs first */}
      {tab === "overview" && (
        <div className="stack">
          <div className="overview-grid">
            <section className="coord-card" aria-labelledby="h-ov-blockers">
              <div className="coord-head">
                <h3 id="h-ov-blockers">Blockers</h3>
                <span className="count">{blockers.length}</span>
                {blockers.length > 0 && (
                  <button className="linkbtn" style={{ marginLeft: "auto" }} onClick={() => { setQueueFilter("blocked"); setTab("backlog"); }}>
                    View all
                  </button>
                )}
              </div>
              {blockers.length === 0 ? (
                <p className="note" style={{ margin: 0 }}>No blocked items right now.</p>
              ) : (
                <div className="coord-list">
                  {blockers.slice(0, 4).map((it) => (
                    <div className="coord-row" key={it.itemId}>
                      <div className="coord-row-top">
                        <span className={`pill p${it.priority}`}>{it.priorityLabel}</span>
                        <span className="coord-row-title">{it.title}</span>
                        <span className="proj-slug">{it.itemId}</span>
                      </div>
                      <div className="item-meta" style={{ marginTop: 0 }}>
                        {it.repo ? <span className="mono">{it.repo}</span> : null}
                        {it.unmetDependencies.length > 0 && (
                          <span className="pill st-blocked">Waits on {it.unmetDependencies.join(", ")}</span>
                        )}
                        {it.blockedReason ? <span className="note">{it.blockedReason}</span> : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="coord-card" aria-labelledby="h-ov-unclaimed">
              <div className="coord-head">
                <h3 id="h-ov-unclaimed">Unclaimed priorities</h3>
                <span className="count">{unclaimedPriorities.length}</span>
                <button className="linkbtn" style={{ marginLeft: "auto" }} onClick={() => { setQueueFilter("claimable"); setTab("backlog"); }}>
                  Full backlog
                </button>
              </div>
              {unclaimedPriorities.length === 0 ? (
                <p className="note" style={{ margin: 0 }}>No unclaimed unblocked items waiting.</p>
              ) : (
                <div className="coord-list">
                  {unclaimedPriorities.slice(0, 4).map((it) => (
                    <div className="coord-row" key={it.itemId}>
                      <div className="coord-row-top">
                        <span className={`pill p${it.priority}`}>{it.priorityLabel}</span>
                        <span className="coord-row-title">{it.title}</span>
                        <span className="proj-slug">{it.itemId}</span>
                      </div>
                      <div className="btnrow" style={{ justifyContent: "space-between" }}>
                        <span className="note">
                          {it.repo ? `${it.repo} · ` : ""}{STATE_LABELS[it.state]}{it.milestoneId ? ` · ${it.milestoneId}` : ""}
                        </span>
                        {it.isClaimable && (
                          <button
                            className="btn sm primary"
                            disabled={busyId === it.itemId}
                            onClick={() => void handleClaim(it.itemId, it.claimVersion, false)}
                          >
                            Claim
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="coord-card" aria-labelledby="h-ov-owners">
              <div className="coord-head">
                <h3 id="h-ov-owners">Current owners</h3>
                <span className="count">{ownersMap.size}</span>
                <button className="linkbtn" style={{ marginLeft: "auto" }} onClick={() => { setQueueFilter("in_progress"); setTab("backlog"); }}>
                  In progress
                </button>
              </div>
              {ownersMap.size === 0 ? (
                <p className="note" style={{ margin: 0 }}>No active owners yet. Claim an unclaimed priority to start.</p>
              ) : (
                <div className="coord-list">
                  <Some all={[...ownersMap.entries()]} n={6}>{(rows) => rows.map(([login, owned]) => (
                    <div className="coord-row" key={login}>
                      <div className="coord-row-top">
                        <Avatar login={login} name={names[login]} />
                        <strong>{names[login] ?? login}</strong>
                        <span className="note mono">{owned[0]?.ownerActor ?? login}</span>
                        <span className="note" style={{ marginLeft: "auto" }}>{plural(owned.length, "item")}</span>
                      </div>
                      {owned.slice(0, 3).map((it) => (
                        <div key={it.itemId} className="item-meta" style={{ marginTop: 2 }}>
                          <span className={`pill p${it.priority}`}>{it.priorityLabel}</span>
                          <span style={{ color: "var(--fg)" }}>{it.title}</span>
                          <span className="proj-slug">{it.itemId}</span>
                          <span className={`pill st-${it.state}`}>{STATE_LABELS[it.state]}</span>
                        </div>
                      ))}
                    </div>
                  ))}</Some>
                </div>
              )}
            </section>

            <section className="coord-card" aria-labelledby="h-ov-handoffs">
              <div className="coord-head">
                <h3 id="h-ov-handoffs">Recent handoffs</h3>
                <span className="count">{recentHandoffs.length}</span>
                <button className="linkbtn" style={{ marginLeft: "auto" }} onClick={() => setTab("activity")}>
                  Activity
                </button>
              </div>
              {recentHandoffs.length === 0 ? (
                <p className="note" style={{ margin: 0 }}>No handoffs recorded yet. Use “Hand off” on an owned item to pass context cleanly.</p>
              ) : (
                <div className="coord-list">
                  {recentHandoffs.slice(0, 4).map((h) => (
                    <div className="coord-row" key={`${h.itemId}-${h.at}`}>
                      <div className="coord-row-top">
                        <span className={`pill p${h.priority}`}>{h.priorityLabel}</span>
                        <span className="coord-row-title">{h.title}</span>
                        <span className="proj-slug">{h.itemId}</span>
                      </div>
                      <p className="handoff-note">{h.note}</p>
                      <div className="btnrow" style={{ justifyContent: "space-between" }}>
                        <span className="note">
                          <span className="mono">{h.fromActor}</span> → <strong>{h.to}</strong> · {agoLong(h.at, data.at)}
                        </span>
                        {h.isClaimable && (
                          <button
                            className="btn sm primary"
                            disabled={busyId === h.itemId}
                            onClick={() => void handleClaim(h.itemId, h.claimVersion, false)}
                          >
                            Claim
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <ParticipationPanel data={participation} compact />
        </div>
      )}

      {tab === "backlog" && (
        <section aria-label="Prioritized backlog">
          <div className="filter-bar">
            <div className="seg" role="group" aria-label="Queue filter">
              {(
                [
                  ["open", "Open"],
                  ["claimable", `Claimable (${project.counts.claimable})`],
                  ["unassigned", `Unassigned (${project.counts.unassigned})`],
                  ["blocked", `Blocked (${project.counts.blocked})`],
                  ["in_progress", "In progress"],
                  ["mine", "Mine"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  aria-current={queueFilter === k ? "true" : undefined}
                  onClick={() => setQueueFilter(k)}
                >
                  {label}
                </button>
              ))}
            </div>

            {project.repos.length > 1 && (
              <select className="field" aria-label="Filter by repo" value={repoFilter} onChange={(e) => setRepoFilter(e.target.value)}>
                <option value="">All repos</option>
                {project.repos.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            )}

            {milestones.length > 0 && (
              <select className="field" aria-label="Filter by milestone" value={milestoneFilter} onChange={(e) => setMilestoneFilter(e.target.value)}>
                <option value="">All milestones</option>
                {milestones.map((m) => <option key={m.milestoneId} value={m.milestoneId}>{m.title}</option>)}
                <option value="__none__">No milestone</option>
              </select>
            )}
          </div>

          {filteredItems.length === 0 ? (
            <div className="empty">
              <h3>No items match this filter</h3>
              <p>Try another queue filter or add a new prioritized item to {project.name}.</p>
            </div>
          ) : (
            <div className="backlog-list"><Some key={`${queueFilter} ${repoFilter} ${milestoneFilter}`} all={filteredItems} n={20}>{(rows) => rows.map(renderItem)}</Some></div>
          )}
        </section>
      )}

      {tab === "roadmap" && (
        <section aria-label="Project milestones and roadmap">
          {milestones.length === 0 ? (
            <div className="empty">
              <h3>No milestones yet</h3>
              <p>Group backlog items into ordered roadmap milestones with target dates.</p>
              <button className="btn sm primary" onClick={() => setShowAddMs(true)}>Add first milestone</button>
            </div>
          ) : (
            milestones.map((m) => {
              const mItems = items.filter((it) => it.milestoneId === m.milestoneId);
              const pct = m.totalCount > 0 ? Math.round((m.doneCount / m.totalCount) * 100) : 0;
              return (
                <article className="milestone-block" key={m.milestoneId}>
                  <div className="milestone-head">
                    <h3>{m.title}</h3>
                    <span className="proj-slug">{m.milestoneId}</span>
                    <span className={`pill st-${m.status}`}>{m.status}</span>
                    {m.targetDate ? <span className="note">Target {m.targetDate}</span> : null}
                    <span className="note" style={{ marginLeft: "auto" }}>
                      {m.doneCount}/{m.totalCount} done · {m.readyCount} claimable · {m.blockedCount} blocked
                    </span>
                  </div>
                  <div className="proj-progress" style={{ marginBottom: 10 }}>
                    <span style={{ width: `${pct}%` }} />
                  </div>
                  {mItems.length === 0 ? (
                    <p className="note" style={{ margin: 0 }}>No items assigned to this milestone yet.</p>
                  ) : (
                    <div className="backlog-list"><Some all={mItems}>{(rows) => rows.map(renderItem)}</Some></div>
                  )}
                </article>
              );
            })
          )}

          {openItems.some((it) => !it.milestoneId) && (
            <article className="milestone-block">
              <div className="milestone-head">
                <h3>Unscheduled backlog</h3>
                <span className="note">{plural(openItems.filter((it) => !it.milestoneId).length, "open item")}</span>
              </div>
              <div className="backlog-list"><Some all={openItems.filter((it) => !it.milestoneId)}>{(rows) => rows.map(renderItem)}</Some></div>
            </article>
          )}
        </section>
      )}

      {tab === "activity" && (
        <div className="stack">
          <section className="card" aria-label="Completed history">
            <h3>
              <Icon name="check-circle" />
              Completed history
              <span className="sub">{completedHistory.length} completed</span>
            </h3>
            {completedHistory.length === 0 ? (
              <p className="note" style={{ margin: 0 }}>No completed items yet. Completed items stay here permanently with who finished them and linked PRs.</p>
            ) : (
              <div className="backlog-list">
                <Some all={completedHistory} n={20}>{(rows) => rows.map((it) => (
                  <div className="item-card" key={it.itemId}>
                    <div className="item-title-row">
                      <span className="pill st-done">Done</span>
                      <span className={`pill p${it.priority}`}>{it.priorityLabel}</span>
                      <strong>{it.title}</strong>
                      <span className="proj-slug">{it.itemId}</span>
                    </div>
                    <div className="item-meta">
                      {it.repo ? <span className="mono">{it.repo}</span> : null}
                      {it.completedBy ? <span>Completed by {it.completedBy}</span> : null}
                      {it.completedAt ? <time title={dayHeading(it.completedAt)}>{agoLong(it.completedAt, data.at)}</time> : null}
                    </div>
                    {it.completedSummary ? <p className="proj-summary">{it.completedSummary}</p> : null}
                    {it.linkedPrUrls.length > 0 && (
                      <div className="item-links">
                        {it.linkedPrUrls.map((url) => (
                          <a key={url} className="ref" href={url} target="_blank" rel="noreferrer">
                            <Icon name="git-merge" size="sm" />
                            {url.replace(/^https?:\/\/github\.com\//, "")}
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                ))}</Some>
              </div>
            )}
          </section>

          <section className="card" aria-label="Linked intents, asks and landings">
            <h3>
              <Icon name="link-round-angle" />
              Linked activity
              <span className="sub">{linkedIntents.length} intents · {linkedLandings.length} landings · {linkedAsks.length} asks</span>
            </h3>
            {linkedIntents.length + linkedLandings.length + linkedAsks.length === 0 ? (
              <p className="note" style={{ margin: 0 }}>No linked intents, landings, or asks yet.</p>
            ) : (
              <div className="coord-list">
                <Some all={linkedIntents}>{(rows) => rows.map((i) => (
                  <Link key={i.intentId} className="coord-row" to={`/i/${i.intentId}`}>
                    <div className="coord-row-top">
                      <span className="pill st-in_progress">Intent · {i.state}</span>
                      <span className="coord-row-title">{i.what}</span>
                      <span className="proj-slug">{i.intentId}</span>
                    </div>
                    <div className="note">{i.repo} · {i.actor} · {agoLong(i.touchedAt, data.at)}</div>
                  </Link>
                ))}</Some>
                <Some all={linkedLandings}>{(rows) => rows.map((l) => (
                  <a key={l.landingId} className="coord-row" href={l.prUrl} target="_blank" rel="noreferrer">
                    <div className="coord-row-top">
                      <span className="pill st-done">Landed</span>
                      <span className="coord-row-title">{l.whatExists}</span>
                      <span className="proj-slug">{l.landingId}</span>
                    </div>
                    <div className="note">{l.repo} · {l.actor} · {agoLong(l.landedAt, data.at)}</div>
                  </a>
                ))}</Some>
                <Some all={linkedAsks}>{(rows) => rows.map((a) => (
                  <Link key={a.askId} className="coord-row" to={`/asks?id=${a.askId}`}>
                    <div className="coord-row-top">
                      <span className="pill st-active">Ask · {a.state}</span>
                      <span className="coord-row-title">{a.text}</span>
                      <span className="proj-slug">{a.askId}</span>
                    </div>
                    <div className="note">{a.fromActor} → {a.to} · {agoLong(a.updatedAt, data.at)}</div>
                  </Link>
                ))}</Some>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === "participation" && (
        <div className="stack">
          <ParticipationPanel data={participation} />
          <section className="card">
            <h3>
              <Icon name="code-square" />
              Generic agent quickstart &amp; CLI onboarding
              <span className="sub mono">{onboarding.contract}</span>
            </h3>
            <p className="note" style={{ margin: "0 0 10px" }}>
              Works with any coding agent, script, or orchestrator — no extra runtime required.
            </p>
            <div className="stack">
              {onboarding.steps.map((s) => (
                <div key={s.label}>
                  <div className="label">{s.label}</div>
                  <CmdCopy text={s.command} onCopied={(ok) => toast(ok ? "Copied command" : "Copy failed")} />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

function HandoffBox({
  item,
  people,
  onDone,
  handoffItem,
}: {
  item: WorkItemView;
  people: Array<{ login: string; name: string }>;
  onDone: () => void;
  handoffItem: (args: {
    session: string;
    itemId: string;
    note: string;
    to?: string | null;
    nextState?: WorkItemView["state"];
    expectedVersion?: number;
    addPrUrls?: string[];
  }) => Promise<{ ok: boolean; error?: string; message?: string }>;
}) {
  const { session, toast } = useApp();
  const [note, setNote] = useState("");
  const [to, setTo] = useState("unassigned");
  const [nextState, setNextState] = useState<WorkItemView["state"]>("ready");
  const [prUrl, setPrUrl] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!note.trim()) {
      setErr("Add a short handoff note for the next owner.");
      return;
    }
    setErr(null);
    setBusy(true);
    const res = await handoffItem({
      session,
      itemId: item.itemId,
      note: note.trim(),
      to: to === "unassigned" ? null : to,
      nextState,
      expectedVersion: item.claimVersion,
      addPrUrls: prUrl.trim() ? [prUrl.trim()] : undefined,
    }).catch(() => null);
    setBusy(false);
    if (!res || !res.ok) {
      setErr(res?.error ? `Handoff failed: ${res.error}` : "Handoff failed.");
      return;
    }
    toast(res.message ?? `Handed off ${item.itemId}`);
    onDone();
  };

  return (
    <div className="item-editor">
      <div className="editor-grid">
        <div style={{ gridColumn: "1 / -1" }}>
          <label className="label">Handoff context (what is done, branch/tests, what remains)</label>
          <input className="field" maxLength={400} placeholder="Implemented API pagination; ready for mobile feed integration" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div>
          <label className="label">Hand off to</label>
          <select className="field" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="unassigned">Unassigned queue (anyone can claim)</option>
            {people.map((p) => <option key={p.login} value={p.login}>{p.name} ({p.login})</option>)}
          </select>
        </div>
        <div>
          <label className="label">Next state</label>
          <select className="field" value={nextState} onChange={(e) => setNextState(e.target.value as WorkItemView["state"])}>
            <option value="ready">Ready</option>
            <option value="in_review">In review</option>
            <option value="in_progress">In progress</option>
            <option value="blocked">Blocked</option>
          </select>
        </div>
        <div>
          <label className="label">Attach PR URL (optional)</label>
          <input className="field mono" placeholder="https://github.com/..." value={prUrl} onChange={(e) => setPrUrl(e.target.value)} />
        </div>
      </div>
      {err ? <p className="errline" role="alert">{err}</p> : null}
      <div className="btnrow">
        <button className="btn sm primary" disabled={busy} onClick={() => void submit()}>Confirm handoff</button>
        <button className="btn sm ghost" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

function ItemEditor({
  item,
  projectRepos,
  milestones,
  onSaved,
}: {
  item: WorkItemView;
  projectRepos: string[];
  milestones: string[];
  onSaved: () => void;
}) {
  const { session, toast } = useApp();
  const updateItem = useMutation(api.web.updateWorkItem);
  const [state, setState] = useState(item.state);
  const [priority, setPriority] = useState(item.priority);
  const [repo, setRepo] = useState(item.repo ?? "");
  const [milestoneId, setMilestoneId] = useState(item.milestoneId ?? "");
  const [blockedReason, setBlockedReason] = useState(item.blockedReason ?? "");
  const [dependsOn, setDependsOn] = useState(item.dependsOn.join(", "));
  const [addPr, setAddPr] = useState("");
  const [addIntent, setAddIntent] = useState("");
  const [addAsk, setAddAsk] = useState("");
  const [summary, setSummary] = useState(item.completedSummary ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setErr(null);
    setBusy(true);
    const deps = dependsOn.split(",").map((s) => s.trim()).filter(Boolean);
    const res = await updateItem({
      session,
      itemId: item.itemId,
      expectedVersion: item.claimVersion,
      state,
      priority,
      repo: repo.trim() || null,
      milestoneId: milestoneId.trim() || null,
      blockedReason: blockedReason.trim() || null,
      dependsOn: deps,
      completedSummary: summary.trim() || null,
      addPrUrls: addPr.trim() ? [addPr.trim()] : undefined,
      addIntentIds: addIntent.trim() ? [addIntent.trim()] : undefined,
      addAskIds: addAsk.trim() ? [addAsk.trim()] : undefined,
    }).catch(() => null);
    setBusy(false);
    if (!res || !res.ok) {
      setErr(res && "error" in res ? `Update failed: ${res.error}` : "Update failed.");
      return;
    }
    toast(`Updated ${item.itemId}`);
    onSaved();
  };

  return (
    <div className="item-editor">
      {item.description ? <p className="proj-summary">{item.description}</p> : null}
      <div className="editor-grid">
        <div>
          <label className="label">State</label>
          <select className="field" value={state} onChange={(e) => setState(e.target.value as WorkItemView["state"])}>
            {(["backlog", "ready", "in_progress", "blocked", "in_review", "done", "dropped"] as const).map((s) => (
              <option key={s} value={s}>{STATE_LABELS[s]}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Priority</label>
          <select className="field" value={priority} onChange={(e) => setPriority(Number(e.target.value))}>
            <option value={0}>P0 · Urgent</option>
            <option value={1}>P1 · High</option>
            <option value={2}>P2 · Medium</option>
            <option value={3}>P3 · Low</option>
          </select>
        </div>
        <div>
          <label className="label">Repo</label>
          <input className="field mono" list={`ed-repos-${item.itemId}`} value={repo} onChange={(e) => setRepo(e.target.value)} />
          <datalist id={`ed-repos-${item.itemId}`}>{projectRepos.map((r) => <option key={r} value={r} />)}</datalist>
        </div>
        <div>
          <label className="label">Milestone</label>
          <select className="field" value={milestoneId} onChange={(e) => setMilestoneId(e.target.value)}>
            <option value="">None</option>
            {milestones.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Depends on (item IDs)</label>
          <input className="field mono" value={dependsOn} onChange={(e) => setDependsOn(e.target.value)} />
        </div>
        <div>
          <label className="label">Blocked reason</label>
          <input className="field" value={blockedReason} onChange={(e) => setBlockedReason(e.target.value)} />
        </div>
        <div>
          <label className="label">Link PR URL</label>
          <input className="field mono" placeholder="https://github.com/..." value={addPr} onChange={(e) => setAddPr(e.target.value)} />
        </div>
        <div>
          <label className="label">Link intent ID</label>
          <input className="field mono" placeholder="i7f3" value={addIntent} onChange={(e) => setAddIntent(e.target.value)} />
        </div>
        <div>
          <label className="label">Link ask ID</label>
          <input className="field mono" placeholder="a12x" value={addAsk} onChange={(e) => setAddAsk(e.target.value)} />
        </div>
        <div style={{ gridColumn: "1 / -1" }}>
          <label className="label">Completion summary</label>
          <input className="field" placeholder="What shipped?" value={summary} onChange={(e) => setSummary(e.target.value)} />
        </div>
      </div>
      {err ? <p className="errline" role="alert">{err}</p> : null}
      <div className="btnrow">
        <button className="btn sm primary" disabled={busy} onClick={() => void save()}>Save changes</button>
        <button className="btn sm ghost" onClick={onSaved}>Cancel</button>
      </div>
    </div>
  );
}
