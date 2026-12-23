import { Link } from "react-router-dom";
import type { ParticipationView } from "../../convex/projects";
import { useApp } from "./ctx";
import { useShown } from "./lists";
import { agoLong, copyText } from "./format";
import { Avatar, Icon } from "./ui";

const STATUS_LABEL: Record<string, string> = {
  active_in_lattice: "Active in Lattice",
  unannounced_work: "Unannounced GitHub work",
  no_recent_signal: "No recent signal (unknown)",
  never_seen_in_lattice: "No agent seen yet (unknown)",
};

export function ParticipationPanel({
  data,
  compact,
}: {
  data: ParticipationView;
  compact?: boolean;
}) {
  const { viewer, toast } = useApp();
  const gaps = data.people.filter((p) => p.status !== "active_in_lattice").length;
  const [repos, moreRepos] = useShown(data.repos, 12), [people, morePeople] = useShown(data.people, 10);

  return (
    <section className="card" aria-labelledby="h-participation">
      <h3>
        <Icon name="git-branch" />
        <span id="h-participation">Participation &amp; agent coverage</span>
        <span className="sub">
          {data.unannouncedCount} unannounced · {gaps} unknown or gap
        </span>
      </h3>

      <p className="part-note">{data.coverageNote}</p>

      {!compact && data.repos.length > 0 && (
        <div className="repo-cov-grid" aria-label="Repository coverage">
          {repos.map((r) => (
            <Link key={r.repo} className="repo-cov-chip" to={`/repos/${r.repo}`}>
              <Icon name="folder-code" size="sm" />
              <span className="mono">{r.repo}</span>
              <span className={`pill ${r.unannouncedCount > 0 ? "part-unannounced_work" : r.webhookCoverage === "observed" ? "part-active_in_lattice" : "part-unknown"}`}>
                {r.unannouncedCount > 0
                  ? `${r.unannouncedCount} unannounced`
                  : r.webhookCoverage === "observed"
                    ? "GitHub observed"
                    : "Webhook unknown"}
              </span>
            </Link>
          ))}
          {moreRepos}
        </div>
      )}

      {data.people.length === 0 ? (
        <p className="note" style={{ margin: 0 }}>
          No contributors observed yet. Work may still be happening locally or outside connected repos.
        </p>
      ) : (
        <div className="part-list">
          {people.map((p) => {
            const pillClass =
              p.status === "unannounced_work"
                ? "part-unannounced_work"
                : p.status === "active_in_lattice"
                  ? "part-active_in_lattice"
                  : "part-unknown";
            return (
              <div className="part-row" key={p.login}>
                <div className="part-who">
                  <Avatar login={p.login} name={p.name} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      <Link to={`/people/${p.login}`}>{p.name}</Link>
                      {p.login === viewer ? <span className="note"> · you</span> : null}
                    </div>
                    <div className="note mono">{p.login}</div>
                  </div>
                </div>
                <div className="part-detail">
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <span className={`pill ${pillClass}`}>
                      {STATUS_LABEL[p.status] ?? p.status}
                    </span>
                    <span className="note">
                      Certainty: <b>{p.activityCertainty}</b>
                    </span>
                    {p.recentAgents.map((a) => (
                      <span
                        key={a.agent}
                        className={`chip agent${a.recent ? " on" : ""}`}
                        title={`Last seen ${agoLong(a.lastSeenAt, data.at)}`}
                      >
                        {a.agent} ({agoLong(a.lastSeenAt, data.at)})
                      </span>
                    ))}
                  </div>
                  <div className="note">
                    {p.summary}
                    {p.claimedItems > 0 ? ` · ${p.claimedItems} claimed backlog item${p.claimedItems === 1 ? "" : "s"}` : ""}
                    {p.liveIntents > 0 ? ` · ${p.liveIntents} live intent${p.liveIntents === 1 ? "" : "s"}` : ""}
                  </div>
                  {p.unannouncedSample.length > 0 && (
                    <div className="note mono">
                      Unannounced:{" "}
                      {p.unannouncedSample
                        .map((u) => `${u.repo}${u.branch ? `:${u.branch}` : ""}${u.pr ? ` (${u.pr})` : ""}`)
                        .join(", ")}
                    </div>
                  )}
                </div>
                <div className="btnrow">
                  {p.login !== viewer && p.status !== "active_in_lattice" && (
                    <Link
                      className="btn sm"
                      to={`/asks?new=1&to=${encodeURIComponent(p.login)}`}
                    >
                      Ask {p.name}
                    </Link>
                  )}
                  {(p.status === "never_seen_in_lattice" || p.status === "unannounced_work") && (
                    <button
                      className="btn sm ghost"
                      onClick={async () => {
                        const cmd = `lattice login --org ${data.tenant} && lattice init && lattice hooks install`;
                        toast((await copyText(cmd)) ? "Copied setup command" : "Copy failed");
                      }}
                    >
                      Copy setup
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {morePeople}
        </div>
      )}
    </section>
  );
}
