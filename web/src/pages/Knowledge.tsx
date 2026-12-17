import { useSearchParams } from "react-router-dom";
import { useApp } from "../ctx";
import { SearchPanel } from "../Search";
import { Icon, SectionHead } from "../ui";

export function KnowledgePage() {
  const { org } = useApp();
  const [params] = useSearchParams();
  return (
    <main>
      <div className="sec-head"><h1>Knowledge</h1><span className="sub">{org}</span></div>
      <SearchPanel initial={params.get("q") ?? ""} autoFocus />
      <section className="section" style={{ marginTop: 32 }}>
        <SectionHead><span>Pages</span></SectionHead>
        <div className="empty">
          <h3>Knowledge pages are not indexed yet</h3>
          <p>Decisions and how-tos live as Markdown in the instance repo's <span className="mono nowrap">knowledge/</span> folder. Search will cover them once indexing is switched on; until then it finds landings, intents and asks.</p>
          <div className="cmd"><span>lattice look --all</span><Icon name="code-square" size="sm" /></div>
        </div>
      </section>
    </main>
  );
}
