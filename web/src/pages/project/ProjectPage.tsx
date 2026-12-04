import { NavLink, Route, Routes, useParams } from 'react-router-dom';
import { ErrorNote, Loading } from '../../components/ui';
import { GATES, stateLabel, type Project } from '../../lib/api';
import { useResource, useStudioEvents } from '../../lib/hooks';
import Bible from './Bible';
import BudgetTab from './BudgetTab';
import Cut from './Cut';
import Dailies from './Dailies';
import Generation from './Generation';
import Overview from './Overview';
import Screenplay from './Screenplay';
import Shots from './Shots';

export interface TabProps {
  project: Project;
  reload: () => Promise<void>;
}

export default function ProjectPage({ onChanged }: { onChanged: () => void }) {
  const { id } = useParams();
  const res = useResource<Project>(id ? `/api/projects/${id}` : null);
  useStudioEvents((e) => {
    if (e['projectId'] === id && ['project', 'shot', 'render', 'job'].includes(String(e['type']))) void res.reload();
  });
  const reload = async () => {
    await res.reload();
    onChanged();
  };

  if (res.error && !res.data) return <ErrorNote error={res.error} title="This project could not be opened" />;
  if (!res.data) return <Loading what="the project" />;
  const p = res.data;
  const base = `/projects/${p.id}`;

  return (
    <>
      <header className="slate">
        <div>
          <h1 className={p.title.length > 36 ? 'long' : ''}>{p.title}</h1>
        </div>
        <div className="slate-meta">
          <span>
            Project <b>{p.id}</b>
          </span>
          <span>
            Stage <b>{p.state === 'on_hold' ? `On hold (from ${stateLabel(p.heldFrom ?? '')})` : stateLabel(p.state)}</b>
          </span>
          <span>
            Runtime <b>{runtime(Number(p.bundle.project.runtime_target_s))}</b>
          </span>
          <span>
            Shots <b>
              {p.counts.approvedShots}/{p.counts.shots}
            </b>{' '}
            approved
          </span>
        </div>
      </header>

      {p.illustrative && (
        <div className="note warn" style={{ marginBottom: 16 }}>
          <strong>Illustrative example</strong>
          This is the Creative Director's sample data. Explore and edit it freely; it can never request budget, generate media or be released.
        </div>
      )}

      <GateStrip project={p} />

      <nav className="tabs" aria-label="Project sections">
        <NavLink to={base} end>
          Overview
        </NavLink>
        <NavLink to={`${base}/screenplay`}>Screenplay</NavLink>
        <NavLink to={`${base}/bible`}>Continuity bible</NavLink>
        <NavLink to={`${base}/shots`}>Shots and storyboard</NavLink>
        <NavLink to={`${base}/budget`}>Budget</NavLink>
        <NavLink to={`${base}/generation`}>Generation</NavLink>
        <NavLink to={`${base}/dailies`}>Dailies</NavLink>
        <NavLink to={`${base}/cut`}>Cut and delivery</NavLink>
      </nav>

      <Routes>
        <Route index element={<Overview project={p} reload={reload} />} />
        <Route path="screenplay" element={<Screenplay project={p} reload={reload} />} />
        <Route path="bible" element={<Bible project={p} reload={reload} />} />
        <Route path="shots" element={<Shots project={p} reload={reload} />} />
        <Route path="budget" element={<BudgetTab project={p} reload={reload} />} />
        <Route path="generation" element={<Generation project={p} reload={reload} />} />
        <Route path="dailies" element={<Dailies project={p} reload={reload} />} />
        <Route path="cut" element={<Cut project={p} reload={reload} />} />
      </Routes>
    </>
  );
}

function runtime(s: number): string {
  return s < 90 ? `${s} s` : `${Math.round(s / 6) / 10} min`;
}

/** The fifteen production gates as one strip of film: exposed frames behind, the current frame lit. */
function GateStrip({ project: p }: { project: Project }) {
  const effective = p.state === 'on_hold' ? (p.heldFrom ?? 'draft') : p.state;
  const current = GATES.findIndex(([k]) => k === effective);
  return (
    <div className="filmstrip" role="list" aria-label="Production gates">
      <div className="frames">
        {GATES.map(([key, label], i) => {
          const cls = p.state === 'cancelled' ? '' : i < current ? 'done' : i === current ? 'current' : i === current + 1 ? 'next' : '';
          return (
            <div key={key} role="listitem" className={`frame ${cls}`} aria-current={i === current ? 'step' : undefined}>
              <span className="gate">P{i + 1}</span>
              <span>{label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
