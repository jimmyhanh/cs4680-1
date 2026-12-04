import { useState } from 'react';
import { Blockers, Empty, ErrorNote, MockBadge, StateBadge, credits, when } from '../../components/ui';
import { api, type Job } from '../../lib/api';
import { useAction, useResource, useStudioEvents } from '../../lib/hooks';
import { JobTable } from '../Production';
import type { TabProps } from './ProjectPage';

const GENERATING = ['in_generation', 'dailies_review'];

export default function Generation({ project: p, reload }: TabProps) {
  const jobs = useResource<Job[]>(`/api/jobs?projectId=${p.id}`);
  const [selected, setSelected] = useState<string | null>(null);
  const detail = useResource<Job>(selected ? `/api/jobs/${selected}` : null);
  useStudioEvents((e) => {
    if (e['type'] === 'job' && e['projectId'] === p.id) {
      void jobs.reload();
      if (selected) void detail.reload();
    }
  });
  const { busy, error, run } = useAction();
  const generate = async (shotId: string) => {
    const job = await run(() => api.post<Job>(`/api/projects/${p.id}/shots/${shotId}/attempts`));
    if (job) {
      setSelected(job.id);
      await Promise.all([jobs.reload(), reload()]);
    }
  };

  const ready = p.bundle.shots.filter((s) => (s.status ?? 'active') === 'active' && ['prompt_ready', 'revision_requested', 'provider_failed', 'needs_reconciliation', 'budget_reserved', 'submitted'].includes(String(s['state'])));
  const blockers: string[] = [];
  if (!GENERATING.includes(p.state)) blockers.push(`Shots can be generated only once the project reaches In generation (gate P10). It is now ${p.state.replace(/_/g, ' ')}.`);
  if (!p.budget.generationEnabled) blockers.push('The Owner has not allowed paid generation for this project (Budget tab).');

  return (
    <div className="stack">
      <Blockers items={blockers} title="Generation is not open" />
      <ErrorNote error={error} title="The attempt was not created" />
      <div className="panel table-wrap">
        <h3>Shots</h3>
        {ready.length === 0 ? (
          <p className="muted">No shot has a prompt package waiting. Build prompts in Shots and storyboard.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Shot</th>
                <th>State</th>
                <th>Attempts used</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {ready.map((s) => {
                const used = (jobs.data ?? []).filter((j) => j.shotId === s.id && !['not_submitted', 'rejected'].includes(j.status)).length;
                const canGo = s['state'] === 'prompt_ready' && !s['continuity_stale'];
                return (
                  <tr key={s.id}>
                    <td>{s.id}</td>
                    <td>
                      <StateBadge state={String(s['state'])} />
                      {s['continuity_stale'] ? <div className="faint">Rebuild the prompt after the continuity change</div> : null}
                      {s['state'] === 'revision_requested' || s['state'] === 'provider_failed' ? <div className="faint">Revise the shot or rebuild its prompt to try again</div> : null}
                    </td>
                    <td>
                      {used} of {String(p.bundle.project.max_attempts ?? 3)}
                    </td>
                    <td>
                      <button className="primary" disabled={busy || !canGo || blockers.length > 0} onClick={() => void generate(s.id)}>
                        Generate take
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="split" style={{ gridTemplateColumns: '1fr minmax(280px, 380px)' }}>
        <div className="panel table-wrap">
          <h3>Attempts</h3>
          {jobs.data?.length ? <JobTable jobs={jobs.data} onSelect={(j) => setSelected(j.id)} selected={selected} /> : <Empty>No attempts yet.</Empty>}
        </div>
        <div className="panel">{detail.data ? <JobDetail job={detail.data} onChanged={async () => { await Promise.all([jobs.reload(), detail.reload(), reload()]); }} /> : <p className="muted">Choose an attempt to see its history.</p>}</div>
      </div>
    </div>
  );
}

function JobDetail({ job: j, onChanged }: { job: Job; onChanged: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [note, setNote] = useState('');
  const act = async (fn: () => Promise<unknown>) => {
    if (await run(fn)) {
      setNote('');
      await onChanged();
    }
  };
  const reconcile = (action: 'lookup' | 'resubmit' | 'abandon') => act(() => api.post(`/api/jobs/${j.id}/reconcile`, { action, note }));
  return (
    <div className="stack">
      <div className="spread">
        <h3 style={{ margin: 0 }}>{j.attemptId}</h3>
        <StateBadge state={j.status} />
      </div>
      {j.isMock && <MockBadge />}
      <p className="faint">
        {j.modelId} · {j.estimateUsd ? `Higgsfield estimate $${j.estimateUsd} (reserved $${((j.estimateUsdCents ?? 0) / 100).toFixed(2)})` : 'no USD estimate yet'} · {credits(j.estimatedCredits)} planning credits · prompt revision {j.promptRev}
        <br />
        Idempotency key <code>{j.idempotencyKey}</code>
        {j.providerRequestId && (
          <>
            <br />
            Higgsfield request <code>{j.providerRequestId}</code>
          </>
        )}
      </p>
      {j.status === 'needs_reconciliation' && (
        <div className="note warn">
          <strong>The studio cannot tell whether Higgsfield accepted this request</strong>
          It is never resent automatically. Check the Higgsfield dashboard, then record what you found.
          <label style={{ marginTop: 10 }}>
            What you checked
            <input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="row" style={{ marginTop: 10 }}>
            {j.providerRequestId && (
              <button disabled={busy || note.length < 3} onClick={() => void reconcile('lookup')}>
                Check status again
              </button>
            )}
            <button disabled={busy || note.length < 3} onClick={() => void reconcile('resubmit')} title="Resends with the same idempotency key, so Higgsfield returns the original request if it exists">
              Resend with the same key
            </button>
            <button className="danger" disabled={busy || note.length < 3} onClick={() => void reconcile('abandon')}>
              Abandon (credits stay counted)
            </button>
          </div>
        </div>
      )}
      {['pending', 'queued'].includes(j.status) && (
        <div>
          <button className="danger" disabled={busy} onClick={() => void act(() => api.post(`/api/jobs/${j.id}/cancel`))}>
            Cancel attempt
          </button>
        </div>
      )}
      <ErrorNote error={error} />
      <ol style={{ margin: 0, paddingLeft: 18 }}>
        {(j.events ?? []).map((e, i) => (
          <li key={i} style={{ marginBottom: 6 }}>
            <b>{e.status.replace(/_/g, ' ')}</b> <span className="faint">{when(e.at)}</span>
            <div className="muted">{e.message}</div>
          </li>
        ))}
      </ol>
    </div>
  );
}
