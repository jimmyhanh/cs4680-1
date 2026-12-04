import { Link } from 'react-router-dom';
import { Empty, ErrorNote, Loading, MockBadge, StateBadge, credits, when } from '../components/ui';
import type { Job } from '../lib/api';
import { useResource, useStudioEvents } from '../lib/hooks';

/** Live view of every generation attempt across projects. */
export default function Production() {
  const jobs = useResource<Job[]>('/api/jobs');
  useStudioEvents((e) => {
    if (e['type'] === 'job') void jobs.reload();
  });
  const open = (jobs.data ?? []).filter((j) => ['pending', 'submitting', 'queued', 'in_progress', 'downloading', 'needs_reconciliation'].includes(j.status));
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Production floor</h1>
          <p>Every generation attempt in the studio, updated live. Attempts are created only from a shot's Generate action and pass through the budget check first.</p>
        </div>
      </div>
      <ErrorNote error={jobs.error} />
      {jobs.loading && !jobs.data && <Loading what="attempts" />}
      {jobs.data && jobs.data.length === 0 && <Empty>No generation attempts yet. They appear here once a project with an approved budget starts generating shots.</Empty>}
      {jobs.data && jobs.data.length > 0 && (
        <>
          <p className="muted" style={{ marginBottom: 12 }}>
            {open.length} in flight · {jobs.data.filter((j) => j.status === 'needs_reconciliation').length} need the Owner's reconciliation
          </p>
          <div className="panel table-wrap">
            <JobTable jobs={jobs.data} showProject />
          </div>
        </>
      )}
    </>
  );
}

export function JobTable({ jobs, showProject, onSelect, selected }: { jobs: Job[]; showProject?: boolean; onSelect?: (j: Job) => void; selected?: string | null }) {
  return (
    <table>
      <thead>
        <tr>
          {showProject && <th>Project</th>}
          <th>Attempt</th>
          <th>Model</th>
          <th>Status</th>
          <th className="num">Credits</th>
          <th>Submissions</th>
          <th>Updated</th>
          <th>Last problem</th>
        </tr>
      </thead>
      <tbody>
        {jobs.map((j) => (
          <tr key={j.id} className={`${onSelect ? 'clickable' : ''} ${selected === j.id ? 'selected' : ''}`} onClick={() => onSelect?.(j)}>
            {showProject && (
              <td>
                <Link to={`/projects/${j.projectId}/generation`}>{j.projectId}</Link>
              </td>
            )}
            <td>
              {j.attemptId} {j.isMock && <MockBadge />}
            </td>
            <td>{j.modelId}</td>
            <td>
              <StateBadge state={j.status} />
            </td>
            <td className="num">{credits(j.estimatedCredits)}</td>
            <td>
              {j.submitAttempts}/{j.maxSubmitAttempts}
            </td>
            <td>{when(j.updatedAt)}</td>
            <td className="muted">{j.lastError ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
