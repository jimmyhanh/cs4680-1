import { useState } from 'react';
import { EntityCreator, EntityEditor } from '../../components/EntityEditor';
import { Empty } from '../../components/ui';
import type { Json, Versioned } from '../../lib/api';
import type { TabProps } from './ProjectPage';

type Col = 'characters' | 'costumes' | 'voices' | 'props' | 'environments';

const SECTIONS: { col: Col; label: string; one: string; template: Json; describe: (e: Versioned) => string }[] = [
  {
    col: 'characters',
    label: 'Characters',
    one: 'character',
    describe: (e) => String(e['anchor_description'] ?? ''),
    template: {
      id: 'CHR-NAME',
      name: '',
      role_in_story: 'protagonist',
      identity: { age_range: '', build: '', skin_tone: '', face: '', eyes: '', hair: '' },
      anchor_description: '',
      personality: '',
      voice_id: 'VOC-NAME',
      arc: { want: '', need: '', change: '' },
    },
  },
  { col: 'costumes', label: 'Costumes', one: 'costume', describe: (e) => `${String(e['character_id'])}: ${String(e['anchor_description'] ?? '')}`, template: { id: 'CST-NAME-01', character_id: 'CHR-NAME', name: '', anchor_description: '' } },
  { col: 'voices', label: 'Voices', one: 'voice', describe: (e) => `${String(e['character_id'])}: ${String(e['timbre'])}, ${String(e['pitch'])}, ${String(e['pace'])}`, template: { id: 'VOC-NAME', character_id: 'CHR-NAME', timbre: '', pitch: '', pace: '' } },
  { col: 'props', label: 'Props', one: 'prop', describe: (e) => String(e['anchor_description'] ?? ''), template: { id: 'PRP-NAME', name: '', anchor_description: '', hero: false } },
  {
    col: 'environments',
    label: 'Environments',
    one: 'environment',
    describe: (e) => String(e['anchor_description'] ?? ''),
    template: { id: 'ENV-NAME', name: '', interior: true, anchor_description: '', layout_notes: '', palette: [] },
  },
];

export default function Bible({ project: p, reload }: TabProps) {
  const [col, setCol] = useState<Col>('characters');
  const [selected, setSelected] = useState<string | null>(null);
  const section = SECTIONS.find((s) => s.col === col)!;
  const list: Versioned[] = col === 'costumes' ? p.bundle.characters.flatMap((c) => c.costumes ?? []) : (p.bundle[col] as Versioned[]);
  const current = selected === 'new' ? null : list.find((e) => e.id === selected) ?? null;

  return (
    <>
      <p className="muted" style={{ marginBottom: 16 }}>
        The bible fixes how every character, costume, prop and place looks. Each anchor description is repeated word for word in every prompt, so changing one marks the affected shots for a continuity check. The bible locks at gate P5.
      </p>
      <div className="tabs" role="tablist" style={{ marginBottom: 16 }}>
        {SECTIONS.map((s) => (
          <a
            key={s.col}
            href="#"
            role="tab"
            aria-selected={col === s.col}
            className={col === s.col ? 'active' : ''}
            onClick={(e) => {
              e.preventDefault();
              setCol(s.col);
              setSelected(null);
            }}
          >
            {s.label} <span className="faint">{s.col === 'costumes' ? p.bundle.characters.flatMap((c) => c.costumes ?? []).length : (p.bundle[s.col] as Versioned[]).length}</span>
          </a>
        ))}
      </div>
      <div className="split">
        <div className="panel">
          <div className="shot-list">
            {list.map((e) => (
              <button key={e.id} className={selected === e.id ? 'selected' : ''} onClick={() => setSelected(e.id)}>
                <span>
                  {String(e['name'] ?? e.id)}
                  <div className="faint">
                    {e.id}
                    {e.status === 'retired' ? ' · retired' : ''}
                    {e.lock ? ' · locked' : ''}
                  </div>
                </span>
              </button>
            ))}
            {list.length === 0 && <p className="muted">No {section.label.toLowerCase()} yet.</p>}
          </div>
          <button style={{ marginTop: 12 }} onClick={() => setSelected('new')}>
            Add a {section.one}
          </button>
        </div>
        <div className="panel">
          {selected === 'new' ? (
            <EntityCreator
              key={col}
              projectId={p.id}
              collection={col}
              label={section.one}
              template={section.template}
              onCreated={async (e) => {
                await reload();
                setSelected(e.id);
              }}
            />
          ) : current ? (
            <>
              <h3>{String(current['name'] ?? current.id)}</h3>
              <p className="muted" style={{ marginBottom: 14 }}>
                {section.describe(current)}
              </p>
              <EntityEditor projectId={p.id} collection={col} entity={current} onSaved={reload} />
            </>
          ) : (
            <Empty>Choose an entry to read and revise it, or add a new {section.one}.</Empty>
          )}
        </div>
      </div>
    </>
  );
}
