import { useQuery } from "convex/react";
import { Route, Routes } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import { Shell } from "./Shell";
import { Loading } from "./ui";
import { useStoredSession } from "./session";
import { Callback, SignIn } from "./pages/SignIn";
import { AsksPage } from "./pages/Asks";
import { AsText } from "./pages/AsText";
import { IntentPage } from "./pages/Intent";
import { KnowledgePage } from "./pages/Knowledge";
import { KnowledgeDocPage } from "./pages/KnowledgeDoc";
import { NowPage } from "./pages/Now";
import { PersonPage } from "./pages/Person";
import { ProjectDetailPage } from "./pages/ProjectDetail";
import { ProjectsPage } from "./pages/Projects";
import { RepoPage } from "./pages/Repo";
import { SignInsPage } from "./pages/SignIns";
import { UnannouncedPage } from "./pages/Unannounced";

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
                <Route index element={<NowPage />} />
                <Route path="projects" element={<ProjectsPage />} />
                <Route path="projects/:projectId" element={<ProjectDetailPage />} />
                <Route path="asks" element={<AsksPage />} />
                <Route path="i/:id" element={<IntentPage />} />
                <Route path="people/:login" element={<PersonPage />} />
                <Route path="repos/:repo" element={<RepoPage />} />
                <Route path="unannounced" element={<UnannouncedPage />} />
                <Route path="knowledge" element={<KnowledgePage />} />
                <Route path="knowledge/*" element={<KnowledgeDocPage />} />
                <Route path="signins" element={<SignInsPage />} />
                <Route path="text" element={<AsText />} />
                <Route path="*" element={<div className="loading">Nothing here. <a className="lnk" href="/">Back to Now</a></div>} />
              </Routes>
            </Shell>
          )
        }
      />
    </Routes>
  );
}
