import { useState } from 'react';
import { Empty, ErrorNote, MockBadge, StateBadge, bytes, when } from '../../components/ui';
import { api, type Asset } from '../../lib/api';
import { useResource } from '../../lib/hooks';
import type { TabProps } from './ProjectPage';
import { ReviewForm } from './ReviewForm';

export default function Dailies({ project: p, reload }: TabProps) {
  const assets = useResource<Asset[]>(`/api/projects/${p.id}/assets`);
  const [shotId, setShotId] = useState<string | null>(null);
  const inReview = p.bundle.shots.filter((s) => s['state'] === 'creative_review');
  const shot = p.bundle.shots.find((s) => s.id === shotId) ?? inReview[0] ?? null;
  const takes = (assets.data ?? []).filter((a) => shot && a.shot_id === shot.id);

  return (
    <div className="stack">
      <div className="split">
        <div className="panel">
          <h3>Waiting for review</h3>
          {inReview.length === 0 ? (
            <p className="muted">No verified takes are waiting. New takes arrive here once their media passes verification.</p>
          ) : (
            <div className="shot-list">
              {inReview.map((s) => (
                <button key={s.id} className={shot?.id === s.id ? 'selected' : ''} onClick={() => setShotId(s.id)}>
                  {s.id}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="panel">
          {!shot ? (
            <Empty>Choose a shot to watch its takes.</Empty>
          ) : (
            <div className="stack">
              <div className="spread">
                <h3 style={{ margin: 0 }}>{shot.id}</h3>
                <StateBadge state={String(shot['state'])} />
              </div>
              <p className="muted">{String(shot['action'] ?? '')}</p>
              {takes.length === 0 && <p className="muted">No media for this shot yet.</p>}
              {takes.map((a) => (
                <Take key={a.id} asset={a} />
              ))}
              {shot['state'] === 'creative_review' && takes[0] && (
                <ReviewForm
                  key={shot.id}
                  sceneId={String(shot['scene_id'])}
                  shotId={shot.id}
                  attemptId={takes[0].attempt_id}
                  withRubric
                  roles={[
                    { value: 'creative_director', label: 'Creative Director' },
                    { value: 'owner', label: 'Studio Owner' },
                  ]}
                  submit={async (input) => {
                    const r = await api.post(`/api/projects/${p.id}/shots/${shot.id}/review`, { ...input, attemptId: takes[0]!.attempt_id });
                    await reload();
                    return r;
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>
      <AssetLibrary assets={assets.data ?? []} error={assets.error} />
    </div>
  );
}

function Take({ asset: a }: { asset: Asset }) {
  return (
    <figure style={{ margin: 0 }}>
      {a.mime.startsWith('video/') ? <video className="player" src={a.url} controls preload="metadata" /> : <img className="player" src={a.url} alt={`Take ${a.attempt_id ?? ''}`} style={{ objectFit: 'contain' }} />}
      <figcaption className="row faint" style={{ marginTop: 6 }}>
        {a.attempt_id} · {a.verified ? 'media verified' : 'failed verification'} · {bytes(a.bytes)}
        {a.is_mock && <MockBadge />}
      </figcaption>
      {!a.verified && Array.isArray(a.verification['errors']) && <div className="note error">{(a.verification['errors'] as string[]).join('; ')}</div>}
    </figure>
  );
}

function AssetLibrary({ assets, error }: { assets: Asset[]; error: Parameters<typeof ErrorNote>[0]['error'] }) {
  return (
    <div className="panel table-wrap">
      <h3>Asset library</h3>
      <ErrorNote error={error} />
      {assets.length === 0 ? (
        <p className="muted">Generated takes and assembled cuts are stored here, outside Git, with their checksums.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Asset</th>
              <th>Kind</th>
              <th>Verification</th>
              <th className="num">Size</th>
              <th>SHA-256</th>
              <th>Created</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {assets.map((a) => (
              <tr key={a.id}>
                <td>
                  {a.label || a.attempt_id || a.id} {a.is_mock && <MockBadge />}
                </td>
                <td>{a.kind}</td>
                <td>
                  <StateBadge state={a.verified ? 'verified' : 'failed'} />
                </td>
                <td className="num">{bytes(a.bytes)}</td>
                <td>
                  <code title={a.sha256}>{a.sha256.slice(0, 12)}</code>
                </td>
                <td>{when(a.created_at)}</td>
                <td>
                  <a href={`${a.url}?download=1`}>Download</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
