import { useCallback, useEffect, useState } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import { Loading } from './components/ui';
import { api, stateLabel, type ProjectSummary, type StudioStatus } from './lib/api';
import { useStudioEvents } from './lib/hooks';
import Agents from './pages/Agents';
import Dashboard from './pages/Dashboard';
import Github from './pages/Github';
import Login from './pages/Login';
import Models from './pages/Models';
import NewProject from './pages/NewProject';
import Production from './pages/Production';
import ProjectPage from './pages/project/ProjectPage';

type Session = { authenticated: boolean; loginConfigured: boolean };

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const check = useCallback(async () => {
    try {
      setSession(await api.get<Session>('/api/auth/session'));
    } catch {
      setSession({ authenticated: false, loginConfigured: true });
    }
  }, []);
  useEffect(() => {
    void check();
    const onLost = () => setSession((s) => (s ? { ...s, authenticated: false } : s));
    window.addEventListener('studio:unauthenticated', onLost);
    return () => window.removeEventListener('studio:unauthenticated', onLost);
  }, [check]);

  if (!session) return <Loading what="the studio" />;
  if (!session.authenticated) return <Login configured={session.loginConfigured} onSignedIn={check} />;
  return <Studio onSignOut={check} />;
}

function Studio({ onSignOut }: { onSignOut: () => void }) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [status, setStatus] = useState<StudioStatus | null>(null);
  const refresh = useCallback(async () => {
    try {
      setProjects(await api.get<ProjectSummary[]>('/api/projects'));
    } catch {
      /* the dashboard shows the error */
    }
  }, []);
  useEffect(() => {
    void refresh();
    void api.get<StudioStatus>('/api/status').then(setStatus, () => setStatus(null));
  }, [refresh]);
  const live = useStudioEvents((e) => {
    if (e['type'] === 'project') void refresh();
  });

  const signOut = async () => {
    await api.post('/api/auth/logout').catch(() => undefined);
    onSignOut();
  };

  return (
    <div className="shell">
      <aside className="rail">
        <NavLink to="/" className="brand" end>
          AI Cinema Studio
          <small>Local production office</small>
        </NavLink>
        <nav aria-label="Studio">
          <NavLink to="/" end>
            Dashboard
          </NavLink>
          <NavLink to="/production">Production floor</NavLink>
          <NavLink to="/agents">Studio agents</NavLink>
          <NavLink to="/models">Models and costs</NavLink>
          <NavLink to="/github">Development</NavLink>
        </nav>
        <nav aria-label="Projects">
          <div className="rail-heading">Projects</div>
          {projects.map((p) => (
            <NavLink key={p.id} to={`/projects/${p.id}`} title={stateLabel(p.state)}>
              <span>{p.title}</span>
              <span className="count">{p.counts.approvedShots}/{p.counts.shots}</span>
            </NavLink>
          ))}
          <NavLink to="/new">New project</NavLink>
        </nav>
        <div className="rail-foot">
          <span className="row">
            <span className={`live-dot ${live ? 'on' : ''}`} aria-hidden /> {live ? 'Live updates on' : 'Live updates reconnecting'}
          </span>
          {status && (
            <span>
              Higgsfield: {status.higgsfield.mode === 'live' ? (status.higgsfield.ready ? 'live, ready' : 'live, blocked') : status.higgsfield.mode === 'mock' ? 'development mock' : 'disabled'}
            </span>
          )}
          <button className="quiet" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </aside>
      <main>
        <Routes>
          <Route path="/" element={<Dashboard projects={projects} status={status} />} />
          <Route path="/new" element={<NewProject onCreated={refresh} />} />
          <Route path="/production" element={<Production />} />
          <Route path="/agents" element={<Agents />} />
          <Route path="/models" element={<Models />} />
          <Route path="/github" element={<Github />} />
          <Route path="/projects/:id/*" element={<ProjectPage onChanged={refresh} />} />
          <Route path="*" element={<p className="muted">There is nothing at this address.</p>} />
        </Routes>
      </main>
    </div>
  );
}
