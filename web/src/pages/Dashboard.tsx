import { Link } from 'react-router-dom';
import { Blockers, Empty, StateBadge, when } from '../components/ui';
import { stateLabel, type ProjectSummary, type StudioStatus } from '../lib/api';

export default function Dashboard({ projects, status }: { projects: ProjectSummary[]; status: StudioStatus | null }) {
  const real = projects.filter((p) => !p.illustrative);
  const integrationNotes: string[] = [];
  if (status) {
    if (status.higgsfield.mode === 'disabled') integrationNotes.push('Higgsfield generation is disabled on this server (HIGGSFIELD_MODE=disabled). Projects can be written and planned; no media can be generated.');
    if (status.higgsfield.mode === 'mock') integrationNotes.push('Higgsfield is in DEVELOPMENT MOCK mode: takes are labelled placeholder cards, not real media, and can never reach a final cut.');
    if (status.higgsfield.mode === 'live' && !status.higgsfield.ready) integrationNotes.push(...status.higgsfield.problems);
    if (!status.media.available) integrationNotes.push(`Media verification and movie assembly are unavailable: ${status.media.reason}`);
    if (!status.textGeneration.available) integrationNotes.push(status.textGeneration.reason);
  }
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p>
            {real.length === 0 ? 'No productions yet.' : `${real.length} production${real.length === 1 ? '' : 's'} on the slate.`} Every project moves through fifteen review gates from brief to release.
          </p>
        </div>
        <Link className="button primary" to="/new">
          New project
        </Link>
      </div>

      {integrationNotes.length > 0 && <Blockers title="What this studio cannot do right now" items={integrationNotes} />}

      <section style={{ marginTop: 24 }}>
        {projects.length === 0 ? (
          <Empty action={<Link className="button primary" to="/new">Create the first project</Link>}>Start with a brief: title, runtime, audience and visual style.</Empty>
        ) : (
          <div className="marquee">
            {projects.map((p) => (
              <Link key={p.id} to={`/projects/${p.id}`}>
                <span className="title">{p.title}</span>
                <span className="meta">
                  {p.id} · {p.counts.scenes} scenes, {p.counts.shots} shots ({p.counts.approvedShots} approved), {p.counts.characters} characters · updated {when(p.updatedAt)}
                </span>
                <span className="state">
                  <StateBadge state={p.state} />
                  <div className="faint" style={{ marginTop: 4 }}>
                    {p.illustrative ? 'Illustrative example' : stateLabel(p.state)}
                  </div>
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
