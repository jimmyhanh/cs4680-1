import { useState } from 'react';
import { ErrorNote } from '../../components/ui';
import type { Json } from '../../lib/api';
import { useAction } from '../../lib/hooks';

export const CATEGORIES = ['identity', 'wardrobe', 'props', 'environment', 'camera', 'direction', 'lighting', 'performance', 'artifacts', 'style', 'technical', 'story'];
const FINDING_CATEGORIES = [...CATEGORIES, 'pacing', 'sound', 'subtitles', 'credits'];

/**
 * A review decision with the contract's rubric and findings. A revision request must say exactly
 * what to change (a prompt section or parameter), so the next take can be corrected deliberately.
 */
export function ReviewForm({
  sceneId,
  shotId,
  attemptId,
  roles,
  withRubric,
  submit,
}: {
  sceneId: string;
  shotId: string | null;
  attemptId: string | null;
  roles: { value: string; label: string }[];
  withRubric: boolean;
  submit: (input: { decision: string; role: string; rubric?: Json; findings: Json[]; notes: string }) => Promise<unknown>;
}) {
  const [role, setRole] = useState(roles[0]!.value);
  const [rubric, setRubric] = useState<Record<string, string>>({});
  const [finding, setFinding] = useState({ category: 'lighting', severity: 'major', observed: '', correction: '', time_range: '' });
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction();
  const hasFinding = finding.observed.trim().length > 0;

  const send = async (decision: string) => {
    const findings: Json[] = hasFinding
      ? [
          {
            scene_id: sceneId,
            shot_id: shotId,
            attempt_id: attemptId,
            category: finding.category,
            severity: finding.severity,
            observed: finding.observed,
            correction: finding.correction,
            ...(finding.time_range ? { time_range: finding.time_range } : {}),
          },
        ]
      : [];
    const r = await run(() => submit({ decision, role, ...(withRubric && Object.keys(rubric).length ? { rubric } : {}), findings, notes }));
    if (r !== undefined) {
      setFinding({ ...finding, observed: '', correction: '', time_range: '' });
      setNotes('');
      setRubric({});
    }
  };

  return (
    <div className="form">
      <label>
        Reviewing as
        <select value={role} onChange={(e) => setRole(e.target.value)}>
          {roles.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      {withRubric && (
        <div className="table-wrap">
          <table>
            <tbody>
              {CATEGORIES.map((c) => (
                <tr key={c}>
                  <td>{c}</td>
                  {['pass', 'fail', 'n/a'].map((v) => (
                    <td key={v}>
                      <label className="check">
                        <input type="radio" name={`rubric-${c}`} checked={rubric[c] === v} onChange={() => setRubric({ ...rubric, [c]: v })} /> {v}
                      </label>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="form-row">
        <label>
          Finding category
          <select value={finding.category} onChange={(e) => setFinding({ ...finding, category: e.target.value })}>
            {FINDING_CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          Severity
          <select value={finding.severity} onChange={(e) => setFinding({ ...finding, severity: e.target.value })}>
            <option>critical</option>
            <option>major</option>
            <option>minor</option>
          </select>
        </label>
        <label>
          Time (s), optional
          <input value={finding.time_range} onChange={(e) => setFinding({ ...finding, time_range: e.target.value })} placeholder="2.5-4" />
        </label>
      </div>
      <label>
        What you saw
        <input value={finding.observed} onChange={(e) => setFinding({ ...finding, observed: e.target.value })} />
      </label>
      <label>
        Exact correction (name the prompt section or parameter)
        <input value={finding.correction} onChange={(e) => setFinding({ ...finding, correction: e.target.value })} placeholder="lighting: key light from camera left, warm 2700K" />
      </label>
      <label>
        Notes
        <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <ErrorNote error={error} />
      <div className="row">
        <button className="primary" disabled={busy} onClick={() => void send('approved')}>
          Approve
        </button>
        <button disabled={busy || !hasFinding} onClick={() => void send('revision_requested')}>
          Request revision
        </button>
        <button className="danger" disabled={busy} onClick={() => void send('rejected')}>
          Reject
        </button>
      </div>
    </div>
  );
}
