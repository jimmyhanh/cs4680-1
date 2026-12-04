import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ErrorNote } from '../components/ui';
import { api, type Project } from '../lib/api';
import { useAction } from '../lib/hooks';

export default function NewProject({ onCreated }: { onCreated: () => void }) {
  const nav = useNavigate();
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ title: '', runtime: '120', genre: '', audience: '', style: '', logline: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const p = await run(() =>
      api.post<Project>('/api/projects', {
        title: f.title,
        runtime_target_s: Number(f.runtime),
        genre: f.genre.split(',').map((g) => g.trim()).filter(Boolean),
        audience: f.audience,
        visual_style: f.style,
        ...(f.logline ? { logline: f.logline } : {}),
      }),
    );
    if (p) {
      onCreated();
      nav(`/projects/${p.id}`);
    }
  };

  const loadExample = async () => {
    const p = await run(() => api.post<Project>('/api/projects/example'));
    if (p) {
      onCreated();
      nav(`/projects/${p.id}`);
    }
  };

  const importFile = async (file: File) => {
    const text = await file.text();
    const p = await run(async () => {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const bundle = (parsed['bundle'] as Record<string, unknown> | undefined) ?? parsed;
      return api.post<Project>('/api/projects/import', { bundle, screenplay: typeof parsed['screenplay'] === 'string' ? parsed['screenplay'] : '' });
    });
    if (p) {
      onCreated();
      nav(`/projects/${p.id}`);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>New project</h1>
          <p>Write the brief. The project starts as a draft with a zero budget; nothing is generated until the Owner approves a budget at gate P9.</p>
        </div>
      </div>
      <div className="grid-2">
        <form className="panel form" onSubmit={(e) => void create(e)}>
          <h3>Brief</h3>
          <label>
            Title
            <input value={f.title} onChange={set('title')} required maxLength={200} />
          </label>
          <div className="form-row">
            <label>
              Target runtime (seconds)
              <input type="number" min={5} max={36000} value={f.runtime} onChange={set('runtime')} required />
            </label>
            <label>
              Genres, comma separated
              <input value={f.genre} onChange={set('genre')} required placeholder="Drama, Mystery" />
            </label>
          </div>
          <label>
            Audience
            <input value={f.audience} onChange={set('audience')} required />
          </label>
          <label>
            Visual style
            <textarea rows={3} value={f.style} onChange={set('style')} required />
          </label>
          <label>
            Logline (optional, needed before the screenplay gate)
            <textarea rows={2} value={f.logline} onChange={set('logline')} maxLength={300} />
          </label>
          <ErrorNote error={error} />
          <div>
            <button className="primary" disabled={busy}>
              Create project
            </button>
          </div>
        </form>
        <div className="stack">
          <div className="panel">
            <h3>Import a project bundle</h3>
            <p className="muted">Load a bundle exported from this studio or written against the creative contract. It is checked against the schema before anything is saved.</p>
            <label style={{ marginTop: 12 }}>
              Bundle file (.json)
              <input type="file" accept="application/json,.json" onChange={(e) => e.target.files?.[0] && void importFile(e.target.files[0])} />
            </label>
          </div>
          <div className="panel">
            <h3>Explore the example</h3>
            <p className="muted">Opens the Creative Director's illustrative project. It is labelled as an example and can never request budget or generate.</p>
            <div style={{ marginTop: 12 }}>
              <button onClick={() => void loadExample()} disabled={busy}>
                Load the example project
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
