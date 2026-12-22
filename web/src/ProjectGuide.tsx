import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import { useApp } from "./ctx";
import { Guard } from "./Search";
import { Icon } from "./ui";

/** No inferred aliases or outside repository lookups. Offer search on a miss. */
function GuideLink({ repo }: { repo: string }) {
  const { session } = useApp();
  const list = useQuery(api.web.knowledgeList, { session });
  if (list === undefined) return <span className="note">Checking project guides…</span>;
  if (!list.ok) return null;
  const path = `projects/${repo}.md`;
  const guide = list.pages.find(p => p.path === path && p.kind === "project" && p.path !== "projects/README.md");
  return (
    <Link to={guide ? `/knowledge/${guide.path}` : `/knowledge/guides?q=${encodeURIComponent(repo)}`}>
      <Icon name="notebook" size="sm" />{guide ? `Project guide · ${guide.title}` : `Search guides for ${repo}`}
    </Link>
  );
}

export function ProjectGuide({ repo }: { repo: string }) {
  return (
    <nav className="guide-links" aria-label="Project knowledge">
      <Guard label="project guides" key={repo}><GuideLink repo={repo} /></Guard>
      <Link to="/knowledge/guides"><Icon name="checklist-minimalistic" size="sm" />Start here</Link>
    </nav>
  );
}
