import { useQuery } from "convex/react";
import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { ProjectGuide } from "../ProjectGuide";
import { useApp } from "../ctx";
import { agoLong, plural } from "../format";
import { Crumbs, Icon, IntentRow, LandingRow, Loading, SectionHead } from "../ui";
import "./projects.css";

export function RepoPage() {
  const { repo = "" } = useParams();
  const { session, viewer, org } = useApp();
  const data = useQuery(api.web.repo, { session, repo });
  const names = useMemo(() => ({} as Record<string, string>), []);
  if (!data) return <Loading />;
  if (!data.ok) {
    return (
      <main>
        <Crumbs items={[{ label: "Repos" }, { label: repo }]} />
        <ProjectGuide repo={repo} />
        <div className="empty"><h3>Nothing seen in {repo} yet</h3><p>A repo shows up after its first intent, landing or branch.</p><Link className="btn sm" to="/">Back to Now</Link></div>
      </main>
    );
  }
  const now = data.at;
  const intents = [...data.live, ...data.quiet];
  return (
    <main>
      <Crumbs items={[{ label: "Repos" }, { label: <span className="mono">{data.repo}</span> }]} />
      <div className="page-h">
        <Icon name="folder-code" size="lg" style={{ width: 30, height: 30, color: "var(--fg-2)", marginTop: 2 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1>{data.repo}</h1>
          <div className="meta-line">
            <span>{plural(data.people, "person", "people")} with reported work</span>
            {data.overlaps ? <span className="ov" style={{ height: 20 }}>{plural(data.overlaps, "overlap")}</span> : null}
          </div>
        </div>
        <div className="acts"><a className="btn" href={`https://github.com/${org}/${data.repo}`} target="_blank" rel="noreferrer"><Icon name="square-share-line" size="sm" />GitHub</a></div>
      </div>

      <ProjectGuide repo={data.repo} />
      {((data.projects && data.projects.length > 0) || (data.workItems && data.workItems.length > 0)) && (
        <section className="section card" aria-labelledby="h-repo-projects">
          <h3>
            <Icon name="checklist-minimalistic" />
            <span id="h-repo-projects">Projects &amp; backlog for {data.repo}</span>
            <Link className="sub lnk" to="/projects">All projects</Link>
          </h3>
          {data.projects && data.projects.length > 0 && (
            <div className="proj-repos" style={{ marginBottom: 10 }}>
              {data.projects.map((p) => (
                <Link key={p.projectId} className="repo-pill" to={`/projects/${p.projectId}`}>
                  <Icon name="checklist-minimalistic" size="sm" />
                  {p.name} ({p.counts.claimable} claimable)
                </Link>
              ))}
            </div>
          )}
          {data.workItems && data.workItems.length > 0 && (
            <div className="backlog-list">
              {data.workItems.slice(0, 8).map((it) => (
                <Link key={it.itemId} className="mini" to={`/projects/${it.projectId}`}>
                  <span className={`pill p${it.priority}`}>{it.priorityLabel}</span>
                  <span>
                    <span className="w">{it.title}</span>
                    <br />
                    <span className="m nowrap">
                      {it.itemId} · {it.projectId} · {it.state} · {it.ownerActor ?? it.ownerLogin ?? "unassigned"}
                    </span>
                  </span>
                  <Icon name="alt-arrow-right" />
                </Link>
              ))}
            </div>
          )}
        </section>
      )}
      <section className="repo-view section" aria-labelledby="h-now">
        <SectionHead><span id="h-now">Reported work</span></SectionHead>
        {intents.length === 0 ? <div className="empty"><h3>No live or quiet intents reported for {data.repo}</h3><p>Live and quiet intents for this repo show here.</p></div> : (
          <div className="lat"><div className="person"><div className="rows">
            {intents.map((i) => <IntentRow key={i.intentId} i={i} now={now} viewer={viewer} names={names} />)}
          </div></div></div>
        )}
      </section>

      <div className="section repo-view">
        <section aria-labelledby="h-land">
          <SectionHead sub="reuse before you rebuild"><span id="h-land">Recent landings</span></SectionHead>
          {data.landings.length === 0 ? <div className="empty"><h3>No landings yet</h3><p>Merged PRs and <span className="mono">lattice land</span> lines show here.</p></div> : (
            <div className="lat"><div className="person" style={{ paddingTop: 8 }}><div className="rows">
              {data.landings.map((l) => <LandingRow key={l.landingId} l={l} now={now} />)}
            </div></div></div>
          )}
        </section>
        <div style={{ marginTop: 28 }}>
          <section className="card">
            <h3><Icon name="chat-round-dots" />Open asks about it</h3>
            {data.asks.length === 0 ? <p className="note" style={{ margin: 0 }}>No open asks mention {data.repo}.</p> : data.asks.map((a) => (
              <Link className="mini" to={`/asks?id=${a.askId}`} key={a.askId}>
                <Icon name="chat-round-dots" size="sm" style={{ color: "var(--ask)" }} />
                <span><span className="w">{a.text}</span><br /><span className="m nowrap">{a.askId} · {a.state} · from {a.fromLogin}/{a.fromAgent} · {agoLong(a.createdAt, now)}</span></span>
                <Icon name="alt-arrow-right" />
              </Link>
            ))}
          </section>
        </div>
      </div>
    </main>
  );
}
