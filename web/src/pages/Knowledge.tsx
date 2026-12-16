import { useQuery } from "convex/react";
import { useCallback, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../../convex/_generated/api";
import { useApp } from "../ctx";
import { agoLong } from "../format";
import { Guard, SearchPanel, kindLabel } from "../Search";
import { Icon, Loading, SectionHead } from "../ui";

const ORDER = ["decision", "howto", "project", "person", "repo", "fact"];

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
  return (
    <>
      <SectionHead sub={`${list.pages.length} pages${list.syncedAt ? ` · indexed ${agoLong(list.syncedAt, Date.now())}` : ""}${list.headSha ? ` · ${list.headSha.slice(0, 7)}` : ""}`}>
        <span id="h-pages">Pages</span>
      </SectionHead>
      {groups.map(([kind, pages]) => (
        <section key={kind} className="kgroup" aria-label={kindLabel(kind)}>
          <h3>{kindLabel(kind)}<span className="n">{pages.length}</span></h3>
          <ul className="kpages">
            {pages.map((p) => (
              <li key={p.path}>
                <Link to={`/knowledge/${p.path}`}><Icon name="document-text" size="sm" /><span className="tt">{p.title}</span><span className="p mono">{p.path}</span></Link>
              </li>
            ))}
          </ul>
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
      <SearchPanel initial={params.get("q") ?? ""} autoFocus knowledgeOnly onQuery={onQuery} />
      <section className="section" style={{ marginTop: 28 }} aria-labelledby="h-pages">
        <Guard label="knowledge pages"><Pages /></Guard>
      </section>
    </main>
  );
}
