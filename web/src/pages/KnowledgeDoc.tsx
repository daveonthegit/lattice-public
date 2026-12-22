import { useQuery } from "convex/react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { useApp } from "../ctx";
import { agoLong } from "../format";
import { Markdown } from "../Markdown";
import { Guard, kindLabel } from "../Search";
import { Crumbs, Icon, Loading } from "../ui";

function ProjectContext({ path }: { path: string }) {
  const { session } = useApp();
  const shell = useQuery(api.web.shell, { session });
  const repo = shell?.ok && shell.repos.find(r => path === `projects/${r.name}.md`);
  return (
    <nav className="guide-links" aria-label="First task">
      {repo && <Link to={`/repos/${repo.name}`}><Icon name="folder-code" size="sm" />Work in {repo.name}</Link>}
      <Link to="/knowledge/guides?q=setup"><Icon name="notebook" size="sm" />Find setup instructions</Link>
      <Link to="/asks?new=1" state={repo ? { guideRepo: repo.name } : null}><Icon name="chat-round-dots" size="sm" />Ask about a first task</Link>
    </nav>
  );
}

function Doc({ path }: { path: string }) {
  const { session } = useApp();
  const res = useQuery(api.web.knowledgePage, { session, path });
  if (res === undefined) return <Loading />;
  if (!res.ok) return <p className="errline" role="alert">Your session ended. Reload to sign in again.</p>;
  if (res.state === "notFound") {
    return (
      <div className="empty">
        <h3>No page called “{path}”</h3>
        <p>It may have been renamed or removed, or not indexed yet. <Link className="lnk" to={`/knowledge/guides?q=${encodeURIComponent(path.split("/").pop()!.replace(/\.md$/, ""))}`}>Search for it</Link>.</p>
      </div>
    );
  }
  if (res.state === "ambiguous") {
    return (
      <div className="empty">
        <h3>More than one page matches “{path}”</h3>
        <ul className="kpages">{res.matches.map((m) => <li key={m}><Link to={`/knowledge/${m}`}><span className="tt mono">{m}</span></Link></li>)}</ul>
      </div>
    );
  }
  const p = res.page;
  const refs = p.fromRefs.filter((r) => /^https:\/\//i.test(r));
  const plain = p.fromRefs.filter((r) => !/^https:\/\//i.test(r));
  return (
    <article>
      <div className="kmeta">
        <span className="kind">{kindLabel(p.kind)}</span>
        <span className="mono">knowledge/{p.path}</span>
        <span>{p.sha.slice(0, 7)} · indexed {agoLong(p.updatedAt, Date.now())}</span>
        {p.sourceUrl ? <a className="lnk" href={p.sourceUrl} target="_blank" rel="noreferrer noopener"><Icon name="square-share-line" size="sm" /> View source on GitHub</a> : null}
      </div>
      {p.kind === "project" && <ProjectContext path={p.path} />}
      <Markdown text={p.body} path={p.path} />
      {p.fromRefs.length ? (
        <p className="note kfrom">From: {refs.map((r) => <a key={r} className="lnk" href={r} target="_blank" rel="noreferrer noopener">{r.replace(/^https:\/\/github\.com\//, "")}</a>)}{plain.length ? <span className="mono"> {plain.join(", ")}</span> : null}</p>
      ) : null}
    </article>
  );
}

export function KnowledgeDocPage() {
  const params = useParams();
  const path = params["*"] ?? "";
  return (
    <main>
      <Crumbs items={[{ to: "/knowledge/guides", label: "Project guides" }, { label: path.split("/").pop() ?? path }]} />
      <Guard label="this page" key={path}><Doc path={path} /></Guard>
    </main>
  );
}
