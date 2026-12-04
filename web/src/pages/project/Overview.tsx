import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Blockers, ErrorNote, StateBadge, when } from '../../components/ui';
import { api, stateLabel, type Json } from '../../lib/api';
import { useAction } from '../../lib/hooks';
import AgentTasks from './AgentTasks';
import type { TabProps } from './ProjectPage';

const ROLE_LABEL: Record<string, string> = { owner: 'Studio Owner', executive_producer: 'Executive Producer', creative_director: 'Creative Director', qa: 'QA' };

export default function Overview({ project: p, reload }: TabProps) {
  return (
    <div className="grid-2">
      <div className="stack">
        <NextGate project={p} reload={reload} />
        {p.warnings.length > 0 && <Blockers title="Continuity references to fix" items={p.warnings} />}
        <AgentTasks project={p} reload={reload} />
        <Lifecycle project={p} reload={reload} />
      </div>
      <div className="stack">
        <Brief project={p} reload={reload} />
        <GateHistory reviews={p.bundle.reviews} />
      </div>
    </div>
  );
}

function NextGate({ project: p, reload }: TabProps) {
  const [roles, setRoles] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [att, setAtt] = useState({ mix: false, subtitles: false, titles: false, credits: false });
  const [override, setOverride] = useState(false);
  const { busy, error, run } = useAction();
  const n = p.next;
  if (p.state === 'cancelled') return <div className="panel">This project was cancelled. Its records are kept read-only.</div>;
  if (p.state === 'on_hold') return null;
  if (!n)
    return (
      <div className="panel">
        <h3>Released</h3>
        {p.releaseBasis === 'owner_override' ? (
          <div className="note warn">Released on the Owner's authority. No independent QA reviewer verified this film; the override and its reason are in the approval record.</div>
        ) : (
          <p className="muted">The final movie has passed every gate.</p>
        )}
      </div>
    );
  const automatic = n.approvers === 'automatic';
  const approvers = automatic ? [] : (n.approvers as string[]);
  const needsAttest = n.state === 'final_qa';
  // The single Owner login cannot stand in for independent QA; releasing anyway is an explicit override.
  const noIndependentQa = n.gate === 'P15' && n.blockers.some((b) => b.startsWith('Independent QA is not verified'));
  const otherBlockers = n.blockers.filter((b) => !b.startsWith('Independent QA is not verified'));

  const advance = async () => {
    const ok = await run(() => api.post(`/api/projects/${p.id}/transition`, { to: n.state, roles, reason, ...(needsAttest ? { attestations: att } : {}), ...(override ? { ownerOverride: true } : {}) }));
    if (ok) {
      setRoles([]);
      setReason('');
      await reload();
    }
  };

  return (
    <div className="panel">
      <h3>
        Next: {n.gate} {stateLabel(n.state)}
      </h3>
      {automatic ? (
        <p className="muted">This gate opens automatically when the first generated shot passes media verification.</p>
      ) : (
        <>
          {n.blockers.length ? <Blockers items={n.blockers} title="Before this gate can be approved" /> : <div className="note ok">Every requirement for this gate is met.</div>}
          <fieldset style={{ border: 'none', padding: 0, margin: '16px 0 0' }}>
            <legend className="faint" style={{ marginBottom: 6 }}>
              Recorded approval from
            </legend>
            <div className="row">
              {approvers.map((r) => (
                <label key={r} className="check">
                  <input type="checkbox" checked={roles.includes(r)} onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))} />
                  {ROLE_LABEL[r] ?? r}
                </label>
              ))}
            </div>
          </fieldset>
          {needsAttest && (
            <fieldset style={{ border: 'none', padding: 0, margin: '12px 0 0' }}>
              <legend className="faint" style={{ marginBottom: 6 }}>
                Delivery checks completed by a person
              </legend>
              <div className="row">
                {(['mix', 'subtitles', 'titles', 'credits'] as const).map((k) => (
                  <label key={k} className="check">
                    <input type="checkbox" checked={att[k]} onChange={(e) => setAtt({ ...att, [k]: e.target.checked })} /> {k}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {noIndependentQa && (
            <label className="check" style={{ marginTop: 12 }}>
              <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} disabled={otherBlockers.length > 0} />
              Release on my authority as Owner, without independent QA. This is recorded as an override, not as a QA approval.
            </label>
          )}
          <label style={{ marginTop: 12 }}>
            {override ? 'Reason for the override (required)' : 'Note for the record (optional)'}
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
          </label>
          <ErrorNote error={error} />
          <div style={{ marginTop: 12 }}>
            <button className="primary" disabled={busy || (override ? otherBlockers.length > 0 || !reason.trim() : n.blockers.length > 0) || !approvers.every((r) => roles.includes(r))} onClick={() => void advance()}>
              Approve {n.gate} and move to {stateLabel(n.state)}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function Lifecycle({ project: p, reload }: TabProps) {
  const nav = useNavigate();
  const { busy, error, run } = useAction();
  const [reopenTo, setReopenTo] = useState('');
  const [reopenWhy, setReopenWhy] = useState('');
  const [maxAttempts, setMaxAttempts] = useState(String(p.bundle.project.max_attempts ?? 3));
  const act = async (fn: () => Promise<unknown>) => {
    if (await run(fn)) await reload();
  };
  return (
    <div className="panel">
      <h3>Production controls</h3>
      <div className="row">
        {p.state === 'on_hold' ? (
          <button disabled={busy} onClick={() => void act(() => api.post(`/api/projects/${p.id}/transition`, { to: p.heldFrom, roles: ['owner'], reason: 'resumed' }))}>
            Resume at {stateLabel(p.heldFrom ?? '')}
          </button>
        ) : (
          p.state !== 'cancelled' &&
          p.state !== 'released' && (
            <button disabled={busy} onClick={() => void act(() => api.post(`/api/projects/${p.id}/transition`, { to: 'on_hold', roles: ['owner'], reason: 'paused by owner' }))}>
              Put on hold
            </button>
          )
        )}
        <a className="button" href={`/api/projects/${p.id}/export`} download>
          Export bundle
        </a>
        {p.state !== 'cancelled' && p.state !== 'released' && (
          <button
            className="danger"
            disabled={busy}
            onClick={() => window.confirm('Cancel this production? Open attempts that were not yet submitted are stopped; records are kept.') && void act(() => api.post(`/api/projects/${p.id}/transition`, { to: 'cancelled', roles: ['owner'], reason: 'cancelled by owner' }))}
          >
            Cancel production
          </button>
        )}
        {(p.state === 'draft' || p.state === 'cancelled') && (
          <button
            className="danger"
            disabled={busy}
            onClick={async () => {
              if (!window.confirm(`Delete ${p.id} permanently? Its ID will not be reused.`)) return;
              if (await run(() => api.del(`/api/projects/${p.id}`))) {
                await reload().catch(() => undefined);
                nav('/');
              }
            }}
          >
            Delete project
          </button>
        )}
      </div>
      {p.reopenTargets.length > 0 && (
        <div className="form" style={{ marginTop: 18 }}>
          <div className="form-row">
            <label>
              Reopen an earlier stage
              <select value={reopenTo} onChange={(e) => setReopenTo(e.target.value)}>
                <option value="">Choose a stage</option>
                {p.reopenTargets.map((t) => (
                  <option key={t} value={t}>
                    {stateLabel(t)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Reason
              <input value={reopenWhy} onChange={(e) => setReopenWhy(e.target.value)} />
            </label>
          </div>
          <div>
            <button disabled={busy || !reopenTo || reopenWhy.trim().length < 5} onClick={() => void act(() => api.post(`/api/projects/${p.id}/reopen`, { to: reopenTo, reason: reopenWhy, role: 'creative_director' }))}>
              Reopen and unlock
            </button>
          </div>
        </div>
      )}
      <div className="row" style={{ marginTop: 18, alignItems: 'end' }}>
        <label style={{ width: 200 }}>
          Generation attempts per shot
          <input type="number" min={1} max={10} value={maxAttempts} onChange={(e) => setMaxAttempts(e.target.value)} />
        </label>
        <button disabled={busy || Number(maxAttempts) === p.bundle.project.max_attempts} onClick={() => void act(() => api.put(`/api/projects/${p.id}/max-attempts`, { maxAttempts: Number(maxAttempts) }))}>
          Save limit
        </button>
      </div>
      <ErrorNote error={error} />
    </div>
  );
}

const BRIEF_FIELDS: [string, string, 'line' | 'text'][] = [
  ['logline', 'Logline', 'text'],
  ['synopsis', 'Synopsis', 'text'],
  ['audience', 'Audience', 'line'],
  ['visual_style', 'Visual style', 'text'],
];

function Brief({ project: p, reload }: TabProps) {
  const brief = p.bundle.project;
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(BRIEF_FIELDS.map(([k]) => [k, String(brief[k] ?? '')])));
  const { busy, error, run } = useAction();
  const locked = p.state !== 'draft' && p.state !== 'brief_approved' && p.state !== 'screenplay_draft';
  const dirty = BRIEF_FIELDS.some(([k]) => draft[k] !== String(brief[k] ?? ''));
  const save = async () => {
    const patch = Object.fromEntries(BRIEF_FIELDS.filter(([k]) => draft[k] !== String(brief[k] ?? '')).map(([k]) => [k, draft[k]]));
    if (await run(() => api.patch(`/api/projects/${p.id}/brief`, { patch, rev: p.rev }))) await reload();
  };
  return (
    <div className="panel">
      <h3>Brief</h3>
      <p className="faint" style={{ marginBottom: 12 }}>
        {(brief.genre as string[] | undefined)?.join(', ')} · {String(brief.runtime_target_s)} seconds · written by people, no text generation is connected
      </p>
      <div className="form">
        {BRIEF_FIELDS.map(([k, label, kind]) => (
          <label key={k}>
            {label}
            {kind === 'text' ? (
              <textarea rows={k === 'synopsis' ? 6 : 2} value={draft[k]} readOnly={locked} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
            ) : (
              <input value={draft[k]} readOnly={locked} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
            )}
          </label>
        ))}
        <ErrorNote error={error} />
        {!locked && (
          <div>
            <button className="primary" disabled={busy || !dirty} onClick={() => void save()}>
              Save brief
            </button>
          </div>
        )}
        {locked && <p className="faint">The brief is locked once the screenplay is locked. Reopen the screenplay stage to change it.</p>}
      </div>
    </div>
  );
}

function GateHistory({ reviews }: { reviews: Json[] }) {
  const gates = reviews.filter((r) => r['kind'] === 'gate').slice().reverse();
  return (
    <div className="panel">
      <h3>Approvals on record</h3>
      {gates.length === 0 ? (
        <p className="muted">No gate has been approved yet.</p>
      ) : (
        <table>
          <tbody>
            {gates.map((r) => (
              <tr key={String(r['id'])}>
                <td>
                  <b>{String(r['gate'])}</b>
                </td>
                <td>
                  {ROLE_LABEL[String(r['role'])] ?? String(r['role'])}
                  {r['notes'] ? <div className="faint">{String(r['notes'])}</div> : null}
                </td>
                <td>
                  <StateBadge state={String(r['decision'])} />
                </td>
                <td className="faint">{when(String(r['at']))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
