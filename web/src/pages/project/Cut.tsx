import { Blockers, Empty, ErrorNote, StateBadge, bytes, when } from '../../components/ui';
import { api, type Render } from '../../lib/api';
import { useAction, useResource, useStudioEvents } from '../../lib/hooks';
import type { TabProps } from './ProjectPage';
import { ReviewForm } from './ReviewForm';

interface Timeline {
  shots: { shotId: string; sceneId: string; attemptId: string | null; assetId: string | null; durationS: number; state: string; ok: boolean; problem?: string }[];
  blockers: string[];
}

export default function Cut({ project: p, reload }: TabProps) {
  const timeline = useResource<Timeline>(`/api/projects/${p.id}/timeline`);
  const renders = useResource<Render[]>(`/api/projects/${p.id}/renders`);
  useStudioEvents((e) => {
    if (e['type'] === 'render' && e['projectId'] === p.id) void renders.reload();
  });
  const { busy, error, run } = useAction();
  const start = async (kind: 'rough_cut' | 'final') => {
    if (await run(() => api.post(`/api/projects/${p.id}/renders`, { kind }))) await renders.reload();
  };
  const total = (timeline.data?.shots ?? []).reduce((n, s) => n + s.durationS, 0);
  const latest = (kind: string) => (renders.data ?? []).find((r) => r.kind === kind && r.status === 'completed' && r.asset?.verified && r.current);
  const rough = latest('rough_cut');
  const final = latest('final');
  const reviewsFor = (id: string) => p.bundle.reviews.filter((r) => r['target_id'] === id);

  return (
    <div className="stack">
      <div className="panel">
        <div className="spread">
          <h3 style={{ margin: 0 }}>Timeline</h3>
          <span className="faint">
            {timeline.data?.shots.length ?? 0} shots · {Math.round(total)} s of {String(p.bundle.project.runtime_target_s)} s target
          </span>
        </div>
        <div className="timeline" aria-label="Cut order">
          {(timeline.data?.shots ?? []).map((s) => (
            <div key={s.shotId} className={`clip ${s.ok ? 'ok' : ''}`} style={{ width: Math.max(56, s.durationS * 14) }} title={s.problem ?? `${s.shotId} approved take ${s.attemptId}`}>
              <b>{s.shotId.replace('-', ' ')}</b>
              <span>{s.ok ? `${s.durationS}s` : s.state.replace(/_/g, ' ')}</span>
            </div>
          ))}
        </div>
        {timeline.data && <Blockers title="The movie cannot be assembled yet" items={timeline.data.blockers} />}
        <ErrorNote error={error ?? timeline.error} />
        <div className="row" style={{ marginTop: 12 }}>
          <button className="primary" disabled={busy || !!timeline.data?.blockers.length} onClick={() => void start('rough_cut')}>
            Assemble rough cut
          </button>
          <button disabled={busy || !!timeline.data?.blockers.length} onClick={() => void start('final')}>
            Render final movie
          </button>
          <span className="faint">Assembly uses only approved, verified takes in script order. Rough cut needs stage Rough cut; the final needs Picture lock.</span>
        </div>
      </div>

      <div className="grid-2">
        <RenderPanel title="Rough cut" render={rough} reviews={rough ? reviewsFor(rough.id) : []} empty="No rough cut has been assembled.">
          {rough && p.state === 'rough_cut' && (
            <ReviewForm
              sceneId={p.bundle.scenes[0]?.id ?? 'SC010'}
              shotId={null}
              attemptId={null}
              withRubric={false}
              roles={[{ value: 'creative_director', label: 'Creative Director' }, { value: 'owner', label: 'Studio Owner' }]}
              submit={async (input) => {
                const r = await api.post(`/api/projects/${p.id}/reviews`, { kind: 'rough_cut', targetId: rough.id, ...input });
                await reload();
                return r;
              }}
            />
          )}
        </RenderPanel>
        <RenderPanel title="Final movie" render={final} reviews={final ? reviewsFor(final.id) : []} empty="The final movie has not been rendered.">
          {final && p.state === 'final_qa' && (
            <ReviewForm
              sceneId={p.bundle.scenes[0]?.id ?? 'SC010'}
              shotId={null}
              attemptId={null}
              withRubric={false}
              roles={[{ value: 'qa', label: 'QA' }]}
              submit={async (input) => {
                const r = await api.post(`/api/projects/${p.id}/reviews`, { kind: 'final_qa', targetId: final.id, ...input });
                await reload();
                return r;
              }}
            />
          )}
        </RenderPanel>
      </div>

      <div className="panel table-wrap">
        <h3>Render history</h3>
        {!renders.data?.length ? (
          <p className="muted">No renders yet.</p>
        ) : (
          <table>
            <tbody>
              {renders.data.map((r) => (
                <tr key={r.id}>
                  <td>{r.kind === 'final' ? 'Final' : 'Rough cut'}</td>
                  <td>
                    <StateBadge state={r.status} />
                  </td>
                  <td className="muted">
                    {r.error ?? `${r.shotIds.length} shots`}
                    {r.status === 'completed' && !r.current && <div className="faint">Out of date: approved takes changed or the project was reopened since this render</div>}
                  </td>
                  <td>{when(r.createdAt)}</td>
                  <td>{r.asset && <a href={`/api/assets/${r.asset.id}/file?download=1`}>Download</a>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function RenderPanel({ title, render: r, reviews, empty, children }: { title: string; render: Render | undefined; reviews: Record<string, unknown>[]; empty: string; children?: React.ReactNode }) {
  return (
    <div className="panel stack">
      <h3 style={{ margin: 0 }}>{title}</h3>
      {!r || !r.asset ? (
        <Empty>{empty}</Empty>
      ) : (
        <>
          <video className="player" src={`/api/assets/${r.asset.id}/file`} controls preload="metadata" />
          <div className="spread">
            <span className="faint">
              {bytes(r.asset.bytes)} · SHA-256 <code>{r.asset.sha256.slice(0, 12)}</code> · media verified
            </span>
            <a className="button primary" href={`/api/assets/${r.asset.id}/file?download=1`}>
              Download movie
            </a>
          </div>
          {reviews.map((v) => (
            <div key={String(v['id'])} className="note">
              <strong>
                {String(v['role'])}: {String(v['decision']).replace(/_/g, ' ')}
              </strong>
              {String(v['notes'] ?? '')}
            </div>
          ))}
        </>
      )}
      {children}
    </div>
  );
}
