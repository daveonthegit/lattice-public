import { useQuery } from "convex/react";
import { useCallback, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { useApp } from "../ctx";
import { agoLong } from "../format";
import { Guard, SearchPanel, kindLabel } from "../Search";
import { Some } from "../lists";
import { Icon, Loading, SectionHead } from "../ui";

const ORDER = ["project", "howto", "person", "repo", "decision", "fact"];

function Pages() {
  const { session } = useApp();
  const list = useQuery(api.web.knowledgeList, { session });
  const groups = useMemo(() => {
    if (!list || !list.ok) return [];
    const by = new Map<string, typeof list.pages>();
    for (const p of list.pages) by.set(p.kind, [...(by.get(p.kind) ?? []), p]);
    return [...by.entries()].sort((a, b) => (ORDER.indexOf(a[0]) + 1 || 99) - (ORDER.indexOf(b[0]) + 1 || 99));
  }, [list]);
  if (list === undefined) return <Loading />;
  if (!list.ok) return <p className="errline" role="alert">Your session ended. Reload to sign in again.</p>;
  if (list.pages.length === 0) {
    return (
      <div className="empty">
        <h3>No knowledge pages are indexed yet</h3>
        <p>Pages are Markdown in the instance repo's <span className="mono nowrap">knowledge/</span> folder. They appear here after the next push to its default branch, or when someone runs <span className="mono nowrap">lattice know add</span>.</p>
      </div>
    );
  }
  const paths = new Set(list.pages.map(p => p.path));
  const company = [
    ["runbooks/onboarding.md", "Onboarding"], ["people.md", "People"], ["repos.md", "Repositories"],
    ["runbooks/setup.md", "Local setup"], ["projects/README.md", "Project index"],
  ].filter(([path]) => paths.has(path));
  return (
    <>
      <section className="start-here" aria-labelledby="h-start">
        <h2 id="h-start">Start here</h2>
        <p>Check your access and find the people who maintain your project. Open its guide below for setup and dependencies.</p>
        <nav className="guide-links" aria-label="Company guides">
          {company.map(([path, title]) => (
            <Link key={path} to={`/knowledge/${path}`}><Icon name="notebook" size="sm" />{title}</Link>
          ))}
          {!company.length && <Link to="/knowledge/guides?q=onboarding">Search for onboarding</Link>}
        </nav>
        <details>
          <summary>Plan your first task</summary>
          <ol>
            <li>Read the repository README and contributor instructions. Confirm any conflicting setup steps with a maintainer.</li>
            <li>Run the documented local check with sample data. Record the expected result and what you observed.</li>
            <li>Check <Link className="lnk" to="/">active work</Link> for overlap. <Link className="lnk" to="/asks?new=1">Ask a teammate</Link> to confirm a small change, its reviewer and how to verify it.</li>
          </ol>
        </details>
      </section>
      <SectionHead sub={`${list.pages.length} pages${list.syncedAt ? ` · indexed ${agoLong(list.syncedAt, Date.now())}` : ""}${list.headSha ? ` · ${list.headSha.slice(0, 7)}` : ""}`}>
        <span id="h-pages">Pages</span>
      </SectionHead>
      {groups.map(([kind, pages]) => (
        <section key={kind} className="kgroup" aria-label={kindLabel(kind)}>
          <h3>{kind === "project" ? "Project guides" : kindLabel(kind)}{" "}<span className="n">{pages.length}</span></h3>
          <Some all={pages} n={20}>{(rows) => <ul className="kpages">
            {rows.map((p) => (
              <li key={p.path}>
                <Link to={`/knowledge/${p.path}`}><Icon name="document-text" size="sm" /><span className="tt">{p.title}</span><span className="p mono">{p.path}</span></Link>
              </li>
            ))}
          </ul>}</Some>
        </section>
      ))}
    </>
  );
}

export function KnowledgePage() {
  const { org } = useApp();
  const [params, setParams] = useSearchParams();
  const onQuery = useCallback((q: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (q.trim()) next.set("q", q); else next.delete("q");
      next.delete("focus");
      return next;
    }, { replace: true });
  }, [setParams]);
  return (
    <main>
      <div className="sec-head"><h1>Knowledge</h1><span className="sub">{org}</span></div>
      <SearchPanel initial={params.get("q") ?? ""} autoFocus={params.has("focus")} onQuery={onQuery} />
      <section className="section" style={{ marginTop: 28 }} aria-label="Knowledge index">
        <Guard label="knowledge pages"><Pages /></Guard>
      </section>
    </main>
  );
}
