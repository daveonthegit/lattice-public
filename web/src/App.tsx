import { useQuery } from "convex/react";
import { Route, Routes } from "react-router-dom";
import { DonePage, LogPage, LoosePage, PeoplePage, PersonPage, QuestionsPage, RepoPage, ReposPage } from "./pages/Team";
import { api } from "../../convex/_generated/api";
import { Shell } from "./Shell";
import { Loading } from "./ui";
import { useStoredSession } from "./session";
import { Callback, SignIn } from "./pages/SignIn";
import { AsText } from "./pages/AsText";
import { IntentPage } from "./pages/Intent";
import { KnowledgePage } from "./pages/Knowledge";
import { KnowledgeDocPage } from "./pages/KnowledgeDoc";
import { ProjectDetailPage } from "./pages/ProjectDetail";
import { HomePage, ProjectPage } from "./pages/Project";
import { ProjectsPage } from "./pages/Projects";
import { SignInsPage } from "./pages/SignIns";
import { ChangePage } from "./pages/Changes";
import { ApprovalPage } from "./pages/ForYou";
import { FactsPage } from "./pages/Facts";
import { ReaderPage } from "./pages/Reader";
import { ProjectsRoad, RoadmapPage } from "./pages/Roadmap";
import { AutomationsPage, ChangesPage, ProfilePage, ResultsPage, SafeguardPage, SafeguardsPage } from "./pages/Safeguards";
import { StartPage, VaultChanges, VaultHome, VaultMap, VaultPages, VaultSources, VaultYours } from "./pages/Vault";

export function App() {
  const [session, setSession] = useStoredSession();
  const info = useQuery(api.web.session, { session: session ?? undefined });
  const cfg = useQuery(api.webAuth.publicConfig, {});

  // The callback page must run even though no session exists yet.
  return (
    <Routes>
      <Route path="/auth/github/callback" element={<Callback cfg={cfg} onSession={setSession} />} />
      <Route
        path="*"
        element={
          info === undefined ? (
            <Loading />
          ) : info.state !== "ok" || !session ? (
            <SignIn cfg={cfg} org={info.org} expired={info.state === "expired"} />
          ) : (
            <Shell session={session} org={info.org} viewer={info.login} onSignOut={() => setSession(null)}>
              <Routes>
                <Route index element={<HomePage />} />
                <Route path="work" element={<HomePage list />} />
                <Route path="p/:projectId" element={<ProjectPage />} />
                <Route path="p/:projectId/a/:id" element={<ProjectPage />} />
                <Route path="p/:projectId/talk" element={<ProjectPage tab="talk" />} />
                <Route path="p/:projectId/talk/:talkId" element={<ProjectPage tab="talk" />} />
                <Route path="p/:projectId/knowledge" element={<ProjectPage tab="knowledge" />} />
                <Route path="p/:projectId/people" element={<ProjectPage tab="people" />} />
                <Route path="a/:id" element={<HomePage list />} />
                <Route path="activity" element={<LogPage />} />
                <Route path="projects" element={<ProjectsRoad />} />
                <Route path="projects/:projectId" element={<RoadmapPage />} />
                <Route path="projects/:projectId/manage" element={<ProjectDetailPage />} />
                <Route path="backlogs" element={<ProjectsPage />} />
                <Route path="start" element={<StartPage />} />
                <Route path="automations" element={<AutomationsPage />} />
                <Route path="approvals" element={<ApprovalPage />} />
                <Route path="approvals/:id" element={<ApprovalPage />} />
                <Route path="safeguards" element={<SafeguardsPage />} />
                <Route path="safeguards/repos" element={<ProfilePage />} />
                <Route path="safeguards/repos/:repo" element={<ProfilePage />} />
                <Route path="safeguards/results" element={<ResultsPage />} />
                <Route path="safeguards/changes" element={<ChangesPage />} />
                <Route path="safeguards/:id" element={<SafeguardPage />} />
                <Route path="changes/:repo/:sha" element={<ChangePage />} />
                <Route path="asks" element={<QuestionsPage />} />
                <Route path="i/:id" element={<IntentPage />} />
                <Route path="done" element={<DonePage />} />
                <Route path="people" element={<PeoplePage />} />
                <Route path="repos" element={<ReposPage />} />
                <Route path="people/:login" element={<PersonPage />} />
                <Route path="repos/:repo" element={<RepoPage />} />
                <Route path="unannounced" element={<LoosePage />} />
                <Route path="knowledge" element={<VaultHome />} />
                <Route path="knowledge/page/:id" element={<ReaderPage />} />
                <Route path="knowledge/facts" element={<FactsPage />} />
                <Route path="knowledge/pages" element={<VaultPages />} />
                <Route path="knowledge/map" element={<VaultMap />} />
                <Route path="knowledge/changes" element={<VaultChanges />} />
                <Route path="knowledge/history" element={<VaultYours />} />
                <Route path="knowledge/sources" element={<VaultSources />} />
                <Route path="knowledge/guides" element={<KnowledgePage />} />
                <Route path="knowledge/*" element={<KnowledgeDocPage />} />
                <Route path="signins" element={<SignInsPage />} />
                <Route path="text" element={<AsText />} />
                <Route path="*" element={<main className="wide"><div className="phead"><h1>There is no page here</h1><p>The address may be old or mistyped. <a className="lnk" href="/work">Back to Now</a></p></div></main>} />
              </Routes>
            </Shell>
          )
        }
      />
    </Routes>
  );
}
