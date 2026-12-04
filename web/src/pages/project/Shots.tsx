import { useEffect, useMemo, useState } from 'react';
import { EntityCreator, EntityEditor } from '../../components/EntityEditor';
import { Empty, ErrorNote, MockBadge, StateBadge } from '../../components/ui';
import { api, type Asset, type Json, type Versioned } from '../../lib/api';
import { useAction, useResource } from '../../lib/hooks';
import type { TabProps } from './ProjectPage';

const FRAMINGS = ['extreme_wide', 'wide', 'full', 'medium_wide', 'medium', 'medium_close', 'close_up', 'extreme_close_up', 'insert', 'over_the_shoulder', 'two_shot', 'pov'];
const ANGLES = ['eye_level', 'high', 'low', 'overhead', 'dutch', 'worms_eye'];
const KINDS = ['text_to_video', 'text_to_image', 'image_to_video'];
const words = (s: string) => s.replace(/_/g, ' ');

interface CatalogModel {
  id: string;
  name: string;
  kind: string;
  cost: { creditsPerUnit: number } | null;
}

type Selection = { kind: 'scene' | 'shot'; id: string } | { kind: 'new-scene' } | { kind: 'new-shot'; sceneId: string } | null;

export default function Shots({ project: p, reload }: TabProps) {
  const [view, setView] = useState<'plan' | 'boards'>('plan');
  const [sel, setSel] = useState<Selection>(null);
  const assets = useResource<Asset[]>(`/api/projects/${p.id}/assets`);
  const scenes = useMemo(() => p.bundle.scenes.slice().sort((a, b) => Number(a['order']) - Number(b['order'])), [p.bundle.scenes]);
  const shotsOf = (sceneId: string) => p.bundle.shots.filter((s) => s['scene_id'] === sceneId).sort((a, b) => Number(a['order']) - Number(b['order']));

  return (
    <>
      <div className="spread" style={{ marginBottom: 16 }}>
        <p className="muted">Plan every shot: framing, lens, movement, action and continuity. A shot's prompt is assembled from the bible exactly as written, never improvised.</p>
        <div className="row" role="tablist">
          <button className={view === 'plan' ? 'primary' : ''} onClick={() => setView('plan')} aria-pressed={view === 'plan'}>
            Shot plan
          </button>
          <button className={view === 'boards' ? 'primary' : ''} onClick={() => setView('boards')} aria-pressed={view === 'boards'}>
            Storyboard
          </button>
        </div>
      </div>

      {view === 'boards' ? (
        <Storyboard project={p} assets={assets.data ?? []} scenes={scenes} shotsOf={shotsOf} onOpen={(id) => {
          setSel({ kind: 'shot', id });
          setView('plan');
        }} />
      ) : (
        <div className="split">
          <div className="panel">
            {scenes.length === 0 && <p className="muted">No scenes yet.</p>}
            {scenes.map((sc) => (
              <div key={sc.id}>
                <button className="quiet scene-label" style={{ margin: '10px 0 2px', padding: '0 10px' }} onClick={() => setSel({ kind: 'scene', id: sc.id })}>
                  {sc.id} {String(sc['heading'] ?? '')}
                </button>
                <div className="shot-list">
                  {shotsOf(sc.id).map((s) => (
                    <button key={s.id} className={sel && 'id' in sel && sel.id === s.id ? 'selected' : ''} onClick={() => setSel({ kind: 'shot', id: s.id })}>
                      <span>
                        {s.id.split('-')[1]} {words(String((s['camera'] as Json)?.['framing'] ?? ''))}
                        {s['continuity_stale'] ? <div className="faint">Continuity check needed</div> : null}
                      </span>
                      <StateBadge state={String(s['state'])} />
                    </button>
                  ))}
                  <button className="quiet" onClick={() => setSel({ kind: 'new-shot', sceneId: sc.id })}>
                    Add a shot to {sc.id}
                  </button>
                </div>
              </div>
            ))}
            <button style={{ marginTop: 14 }} onClick={() => setSel({ kind: 'new-scene' })}>
              Add a scene
            </button>
          </div>
          <div className="panel">
            {!sel && <Empty>Choose a scene or shot to edit it.</Empty>}
            {sel?.kind === 'new-scene' && (
              <EntityCreator
                projectId={p.id}
                collection="scenes"
                label="scene"
                template={{ heading: 'INT. LOCATION - NIGHT', environment_id: p.bundle.environments[0]?.id ?? 'ENV-NAME', time_of_day: 'night', characters: [], wardrobe: {}, purpose: '', story_beat: '', est_duration_s: 30 }}
                onCreated={async (e) => {
                  await reload();
                  setSel({ kind: 'scene', id: e.id });
                }}
              />
            )}
            {sel?.kind === 'new-shot' && (
              <EntityCreator
                key={sel.sceneId}
                projectId={p.id}
                collection="shots"
                label="shot"
                template={{
                  scene_id: sel.sceneId,
                  camera: { framing: 'wide', angle: 'eye_level', lens_mm: 35, movement: 'static', duration_s: 5, lighting: '' },
                  action: '',
                  characters: [],
                  costumes: [],
                  props: [],
                  generation_kind: 'text_to_video',
                }}
                onCreated={async (e) => {
                  await reload();
                  setSel({ kind: 'shot', id: e.id });
                }}
              />
            )}
            {sel?.kind === 'scene' && (() => {
              const sc = p.bundle.scenes.find((s) => s.id === sel.id);
              return sc ? (
                <>
                  <h3>
                    {sc.id} {String(sc['heading'])}
                  </h3>
                  <p className="muted" style={{ marginBottom: 14 }}>
                    {String(sc['story_beat'] ?? '')}
                  </p>
                  <EntityEditor projectId={p.id} collection="scenes" entity={sc} onSaved={reload} />
                </>
              ) : null;
            })()}
            {sel?.kind === 'shot' && (() => {
              const s = p.bundle.shots.find((x) => x.id === sel.id);
              return s ? <ShotEditor key={`${s.id}:${s.rev}`} project={p} reload={reload} shot={s} /> : null;
            })()}
          </div>
        </div>
      )}
    </>
  );
}

function ShotEditor({ project: p, reload, shot }: TabProps & { shot: Versioned }) {
  const cam = (shot['camera'] ?? {}) as Json;
  const [f, setF] = useState({
    framing: String(cam['framing'] ?? 'wide'),
    angle: String(cam['angle'] ?? 'eye_level'),
    lens_mm: String(cam['lens_mm'] ?? 35),
    movement: String(cam['movement'] ?? ''),
    duration_s: String(cam['duration_s'] ?? 5),
    lighting: String(cam['lighting'] ?? ''),
    action: String(shot['action'] ?? ''),
    performance: String(shot['performance'] ?? ''),
    negative: String(shot['negative'] ?? ''),
    generation_kind: String(shot['generation_kind'] ?? 'text_to_video'),
  });
  const [advanced, setAdvanced] = useState(false);
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const locked = Boolean(shot.lock);

  const save = async () => {
    const patch: Json = {
      camera: { ...cam, framing: f.framing, angle: f.angle, lens_mm: Number(f.lens_mm), movement: f.movement, duration_s: Number(f.duration_s), lighting: f.lighting },
      action: f.action,
      generation_kind: f.generation_kind,
      ...(f.performance ? { performance: f.performance } : {}),
      ...(f.negative ? { negative: f.negative } : {}),
    };
    if (await run(() => api.patch(`/api/projects/${p.id}/entities/shots/${shot.id}`, { patch, rev: shot.rev, summary: 'shot editor' }))) await reload();
  };

  return (
    <div className="stack">
      <div className="spread">
        <h3 style={{ margin: 0 }}>{shot.id}</h3>
        <div className="row">
          <StateBadge state={String(shot['state'])} />
          {shot['continuity_stale'] ? <span className="badge warn">Continuity check needed</span> : null}
        </div>
      </div>
      {advanced ? (
        <EntityEditor projectId={p.id} collection="shots" entity={shot} onSaved={reload} />
      ) : (
        <div className="form">
          <div className="form-row">
            <label>
              Framing
              <select value={f.framing} onChange={set('framing')} disabled={locked}>
                {FRAMINGS.map((x) => (
                  <option key={x} value={x}>
                    {words(x)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Angle
              <select value={f.angle} onChange={set('angle')} disabled={locked}>
                {ANGLES.map((x) => (
                  <option key={x} value={x}>
                    {words(x)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Lens (mm)
              <input type="number" min={8} max={300} value={f.lens_mm} onChange={set('lens_mm')} readOnly={locked} />
            </label>
            <label>
              Duration (s)
              <input type="number" min={1} max={60} step="0.5" value={f.duration_s} onChange={set('duration_s')} readOnly={locked} />
            </label>
          </div>
          <div className="form-row">
            <label>
              Camera movement
              <input value={f.movement} onChange={set('movement')} readOnly={locked} placeholder="slow push-in" />
            </label>
            <label>
              Lighting
              <input value={f.lighting} onChange={set('lighting')} readOnly={locked} />
            </label>
          </div>
          <label>
            Action
            <textarea rows={3} value={f.action} onChange={set('action')} readOnly={locked} />
          </label>
          <label>
            Performance direction
            <textarea rows={2} value={f.performance} onChange={set('performance')} readOnly={locked} />
          </label>
          <div className="form-row">
            <label>
              Generation
              <select value={f.generation_kind} onChange={set('generation_kind')} disabled={locked}>
                {KINDS.map((x) => (
                  <option key={x} value={x}>
                    {words(x)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Avoid in this shot
              <input value={f.negative} onChange={set('negative')} readOnly={locked} />
            </label>
          </div>
          <ErrorNote error={error} />
          {!locked && (
            <div>
              <button className="primary" onClick={() => void save()} disabled={busy}>
                Save shot
              </button>
            </div>
          )}
          {locked && <p className="faint">Locked by gate {shot.lock!.gate}. Reopen the shot list stage to change it.</p>}
        </div>
      )}
      <button className="quiet" onClick={() => setAdvanced(!advanced)}>
        {advanced ? 'Back to the shot editor' : 'Edit every field (characters, costumes, props, continuity)'}
      </button>
      <WrittenBoard project={p} reload={reload} shot={shot} />
      <PromptPanel project={p} reload={reload} shot={shot} />
    </div>
  );
}

function WrittenBoard({ project: p, reload, shot }: TabProps & { shot: Versioned }) {
  const existing = p.bundle.storyboard.written_boards.find((b) => b['shot_id'] === shot.id) ?? {};
  const [b, setB] = useState({
    composition: String(existing['composition'] ?? ''),
    movement_path: String(existing['movement_path'] ?? ''),
    key_pose_start: String(existing['key_pose_start'] ?? ''),
    key_pose_end: String(existing['key_pose_end'] ?? ''),
    notes: String(existing['notes'] ?? ''),
  });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof b) => (e: { target: { value: string } }) => setB({ ...b, [k]: e.target.value });
  const save = async () => {
    const board: Json = { shot_id: shot.id, composition: b.composition, movement_path: b.movement_path, key_pose_start: b.key_pose_start, key_pose_end: b.key_pose_end, ...(b.notes ? { notes: b.notes } : {}) };
    if (await run(() => api.put(`/api/projects/${p.id}/storyboard/written-boards`, { board }))) await reload();
  };
  return (
    <details>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Written storyboard panel</summary>
      <div className="form" style={{ marginTop: 12 }}>
        <label>
          Composition
          <textarea rows={2} value={b.composition} onChange={set('composition')} />
        </label>
        <label>
          Movement path
          <input value={b.movement_path} onChange={set('movement_path')} />
        </label>
        <div className="form-row">
          <label>
            Opening pose
            <input value={b.key_pose_start} onChange={set('key_pose_start')} />
          </label>
          <label>
            Closing pose
            <input value={b.key_pose_end} onChange={set('key_pose_end')} />
          </label>
        </div>
        <label>
          Notes
          <input value={b.notes} onChange={set('notes')} />
        </label>
        <ErrorNote error={error} />
        <div>
          <button onClick={() => void save()} disabled={busy}>
            Save panel
          </button>
        </div>
      </div>
    </details>
  );
}

function PromptPanel({ project: p, reload, shot }: TabProps & { shot: Versioned }) {
  const models = useResource<{ models: CatalogModel[] }>('/api/models');
  const pkgs = p.bundle.prompts.filter((x) => x['shot_id'] === shot.id);
  const latest = pkgs[pkgs.length - 1];
  const kind = String(shot['generation_kind']);
  const wanted = kind === 'text_to_image' ? 'image' : 'video';
  const usable = (models.data?.models ?? []).filter((m) => m.kind === wanted);
  const [model, setModel] = useState('');
  useEffect(() => {
    if (!model && usable[0]) setModel(usable.find((m) => m.id === shot['preferred_model'])?.id ?? usable[0].id);
  }, [usable, model, shot]);
  const { busy, error, run } = useAction();
  const build = async () => {
    if (await run(() => api.post(`/api/projects/${p.id}/shots/${shot.id}/prompt`, { model }))) await reload();
  };
  const latestModel = latest?.['model'] as { model_id: string; params: Json } | null | undefined;
  return (
    <div className="stack" style={{ borderTop: '1px solid var(--leader)', paddingTop: 16 }}>
      <h3 style={{ margin: 0 }}>Prompt package</h3>
      {kind === 'image_to_video' && (
        <div className="note warn">Image-to-video needs a start frame uploaded to Higgsfield. That upload is not connected yet, so switch this shot to text-to-video or text-to-image to generate it.</div>
      )}
      <div className="row" style={{ alignItems: 'end' }}>
        <label style={{ flex: 1 }}>
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {usable.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.cost ? '' : ' (no cost entered)'}
              </option>
            ))}
          </select>
        </label>
        <button className="primary" onClick={() => void build()} disabled={busy || !model}>
          {latest ? 'Rebuild prompt' : 'Build prompt'}
        </button>
      </div>
      <ErrorNote error={error} />
      {latest ? (
        <>
          <p className="faint">
            Revision {String(latest['prompt_rev'])} · {latestModel?.model_id ?? 'no model'} · {latestModel ? Object.entries(latestModel.params).map(([k, v]) => `${k} ${String(v)}`).join(', ') : ''}
          </p>
          <div className="prompt-text">{String(latest['prompt'])}</div>
          {latest['negative_prompt'] ? (
            <p className="faint">
              Avoid: {String(latest['negative_prompt'])}
            </p>
          ) : null}
        </>
      ) : (
        <p className="muted">No prompt has been built for this shot.</p>
      )}
    </div>
  );
}

function Storyboard({ project: p, assets, scenes, shotsOf, onOpen }: { project: TabProps['project']; assets: Asset[]; scenes: Versioned[]; shotsOf: (id: string) => Versioned[]; onOpen: (id: string) => void }) {
  if (!p.bundle.shots.length) return <Empty>The storyboard fills in as shots are planned.</Empty>;
  return (
    <div className="stack">
      {scenes.map((sc) => (
        <section key={sc.id}>
          <h3 style={{ marginBottom: 10 }}>
            {sc.id} {String(sc['heading'])}
          </h3>
          <div className="boards">
            {shotsOf(sc.id).map((s) => {
              const board = p.bundle.storyboard.written_boards.find((b) => b['shot_id'] === s.id);
              const approved = s['approved_attempt_id'] as string | null;
              const media = assets.filter((a) => a.shot_id === s.id && a.verified);
              const shown = media.find((a) => a.attempt_id === approved) ?? media[0];
              const cam = s['camera'] as Json;
              return (
                <button key={s.id} className="board" style={{ padding: 0, textAlign: 'left', fontWeight: 400 }} onClick={() => onOpen(s.id)}>
                  <div className="board-frame">
                    {shown ? (
                      shown.mime.startsWith('video/') ? (
                        <video src={shown.url} muted preload="metadata" />
                      ) : (
                        <img src={shown.url} alt={`Frame from ${s.id}`} />
                      )
                    ) : (
                      <span>Not generated</span>
                    )}
                    {shown?.is_mock && <MockBadge />}
                  </div>
                  <div className="board-body">
                    <div className="spread">
                      <h4>{s.id.split('-')[1]}</h4>
                      <StateBadge state={String(s['state'])} />
                    </div>
                    <span className="muted">
                      {words(String(cam['framing']))}, {String(cam['lens_mm'])}mm, {String(cam['movement'])}, {String(cam['duration_s'])}s
                    </span>
                    <span>{board ? String(board['composition']) : String(s['action'])}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
