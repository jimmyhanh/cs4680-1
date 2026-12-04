import { useState } from 'react';
import { ErrorNote, Loading, credits, when } from '../components/ui';
import { api } from '../lib/api';
import { useAction, useResource } from '../lib/hooks';

interface Field {
  type: string;
  required?: boolean;
  enum?: (string | number)[];
  min?: number;
  max?: number;
  default?: unknown;
  maxLength?: number;
}
interface Model {
  id: string;
  name: string;
  kind: string;
  apiPath: string;
  sourceUrl: string;
  verifiedAt: string;
  costUnit: 'per_second' | 'per_generation';
  fields: Record<string, Field>;
  cost: { creditsPerUnit: number; unit: string; sourceNote: string; updatedAt: string } | null;
}

export default function Models() {
  const cat = useResource<{ verifiedAt: string; source: string; models: Model[] }>('/api/models');
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Models and costs</h1>
          <p>
            Only models whose API path and fields were read from the official Higgsfield documentation can be used. Catalog checked {cat.data?.verifiedAt ?? '…'} against{' '}
            {cat.data && (
              <a href={cat.data.source} target="_blank" rel="noreferrer">
                the model reference
              </a>
            )}
            .
          </p>
        </div>
      </div>
      <div className="note warn" style={{ marginBottom: 20 }}>
        <strong>Costs are entered by the Owner</strong>
        Enter each model's credit cost from Higgsfield's official pricing page and say where it came from. Until a model has a cost, no estimate can be completed and nothing using it can be generated.
      </div>
      <ErrorNote error={cat.error} />
      {cat.loading && !cat.data && <Loading what="the model catalog" />}
      <div className="stack">
        {cat.data?.models.map((m) => (
          <ModelPanel key={m.id} model={m} onSaved={cat.reload} />
        ))}
      </div>
    </>
  );
}

function ModelPanel({ model: m, onSaved }: { model: Model; onSaved: () => Promise<void> }) {
  const [cost, setCost] = useState(m.cost ? String(m.cost.creditsPerUnit) : '');
  const [source, setSource] = useState(m.cost?.sourceNote ?? '');
  const { busy, error, run } = useAction();
  const save = async () => {
    const ok = await run(() => api.put(`/api/models/${m.id}/cost`, { creditsPerUnit: Number(cost), sourceNote: source }));
    if (ok) await onSaved();
  };
  const unit = m.costUnit === 'per_second' ? 'credits per second of video' : 'credits per generation';
  return (
    <div className="panel">
      <div className="spread">
        <div>
          <h3 style={{ marginBottom: 4 }}>{m.name}</h3>
          <div className="faint">
            {m.kind} · <code>{m.apiPath}</code> · verified {m.verifiedAt} ·{' '}
            <a href={m.sourceUrl} target="_blank" rel="noreferrer">
              documentation
            </a>
          </div>
        </div>
        <span className={`badge ${m.cost ? 'ok' : 'warn'}`}>{m.cost ? `${credits(m.cost.creditsPerUnit)} ${unit}` : 'No cost entered'}</span>
      </div>
      <div className="grid-2" style={{ marginTop: 16 }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Parameter</th>
                <th>Accepted values</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(m.fields).map(([k, f]) => (
                <tr key={k}>
                  <td>
                    <code>{k}</code>
                    {f.required && <span className="faint"> required</span>}
                  </td>
                  <td className="muted">
                    {f.enum ? f.enum.join(', ') : f.min !== undefined ? `${f.type} ${f.min}–${f.max}` : f.maxLength ? `text up to ${f.maxLength} characters` : f.type}
                    {f.default !== undefined && <span className="faint"> (default {String(f.default)})</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="form">
          <label>
            Cost ({unit})
            <input type="number" min={0} step="any" value={cost} onChange={(e) => setCost(e.target.value)} />
          </label>
          <label>
            Source of this figure
            <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="Higgsfield pricing page, checked on …" />
          </label>
          <ErrorNote error={error} />
          <div className="row">
            <button className="primary" onClick={() => void save()} disabled={busy || !(Number(cost) > 0) || source.trim().length < 3}>
              Save cost
            </button>
            {m.cost && <span className="faint">Last set {when(m.cost.updatedAt)}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}
