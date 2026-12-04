import { useEffect, useState } from 'react';
import { api, type Json, type Versioned } from '../lib/api';
import { useAction } from '../lib/hooks';
import { ErrorNote, when } from './ui';

const SERVER_FIELDS = ['id', 'rev', 'history', 'lock', 'status', 'state', 'continuity_stale', 'stale_causes', 'approved_attempt_id', 'derived_from'];

/**
 * Edits one versioned entity as JSON against the creative contract. The server validates the result
 * with the JSON Schema and reference rules and reports problems field by field; server-managed
 * fields are shown read-only.
 */
export function EntityEditor({ projectId, collection, entity, onSaved }: { projectId: string; collection: string; entity: Versioned; onSaved: () => Promise<void> }) {
  const editable = () => JSON.stringify(Object.fromEntries(Object.entries(entity).filter(([k]) => !SERVER_FIELDS.includes(k) && k !== 'costumes')), null, 2);
  const [text, setText] = useState(editable);
  const [summary, setSummary] = useState('');
  const [parseError, setParseError] = useState('');
  const { busy, error, run } = useAction();
  const [history, setHistory] = useState<Json[] | null>(null);
  useEffect(() => {
    setText(editable());
    setHistory(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity.id, entity.rev]);

  const save = async () => {
    let patch: Json;
    try {
      patch = JSON.parse(text) as Json;
      setParseError('');
    } catch (e) {
      setParseError(`Not valid JSON: ${(e as Error).message}`);
      return;
    }
    const ok = await run(() => api.patch(`/api/projects/${projectId}/entities/${collection}/${entity.id}`, { patch, rev: entity.rev, summary: summary.trim() || 'edit' }));
    if (ok) {
      setSummary('');
      await onSaved();
    }
  };
  const retire = async () => {
    const reason = window.prompt(`Why is ${entity.id} being retired? Its ID will never be reused.`);
    if (!reason) return;
    if (await run(() => api.post(`/api/projects/${projectId}/entities/${collection}/${entity.id}/retire`, { reason }))) await onSaved();
  };
  const loadHistory = async () => setHistory((await run(() => api.get<Json[]>(`/api/projects/${projectId}/history/${entity.id}`))) ?? null);

  const locked = Boolean(entity.lock);
  return (
    <div className="stack">
      <div className="spread">
        <span className="faint">
          {entity.id} · rev {entity.rev} · {entity.status ?? 'active'}
          {locked && ` · locked by gate ${entity.lock!.gate}`}
        </span>
        <div className="row">
          <button className="quiet" onClick={() => void loadHistory()}>
            Show history
          </button>
          {!locked && entity.status !== 'retired' && (
            <button className="quiet" onClick={() => void retire()}>
              Retire
            </button>
          )}
        </div>
      </div>
      <textarea className="code" aria-label={`${entity.id} fields`} value={text} onChange={(e) => setText(e.target.value)} readOnly={locked || entity.status === 'retired'} spellCheck={false} />
      {!locked && entity.status !== 'retired' && (
        <div className="row" style={{ alignItems: 'end' }}>
          <label style={{ flex: 1 }}>
            What changed (kept in the history)
            <input value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={200} />
          </label>
          <button className="primary" onClick={() => void save()} disabled={busy || text === editable()}>
            Save revision
          </button>
        </div>
      )}
      {parseError && <div className="note error">{parseError}</div>}
      <ErrorNote error={error} />
      {history && (
        <table>
          <tbody>
            {history
              .slice()
              .reverse()
              .map((h) => (
                <tr key={String(h['rev'])}>
                  <td>rev {String(h['rev'])}</td>
                  <td>{String(h['summary'])}</td>
                  <td className="faint">{when(String(h['at']))}</td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Creates an entity from a contract-shaped JSON template. */
export function EntityCreator({ projectId, collection, template, onCreated, label }: { projectId: string; collection: string; template: Json; onCreated: (e: Versioned) => Promise<void> | void; label: string }) {
  const [text, setText] = useState(() => JSON.stringify(template, null, 2));
  const [parseError, setParseError] = useState('');
  const { busy, error, run } = useAction();
  const create = async () => {
    let data: Json;
    try {
      data = JSON.parse(text) as Json;
      setParseError('');
    } catch (e) {
      setParseError(`Not valid JSON: ${(e as Error).message}`);
      return;
    }
    const created = await run(() => api.post<Versioned>(`/api/projects/${projectId}/entities/${collection}`, { data }));
    if (created) await onCreated(created);
  };
  return (
    <div className="stack">
      <p className="muted">Fill in the template. Fields follow the creative contract; the studio checks them before saving.</p>
      <textarea className="code" aria-label={`New ${label}`} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      {parseError && <div className="note error">{parseError}</div>}
      <ErrorNote error={error} />
      <div>
        <button className="primary" onClick={() => void create()} disabled={busy}>
          Add {label}
        </button>
      </div>
    </div>
  );
}
