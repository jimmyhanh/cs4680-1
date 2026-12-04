import path from 'node:path';
import { nowIso, type Db } from '../db/database.js';
import type { CreativeService } from '../creative/service.js';
import type { MediaPort } from '../integrations/media-port.js';
import { audit } from '../lib/audit.js';
import { AppError, conflict, notFound } from '../lib/errors.js';
import type { EventBus } from '../lib/events.js';
import { newId } from '../lib/ids.js';

export type RenderKind = 'rough_cut' | 'final';

export interface Render {
  id: string;
  projectId: string;
  kind: RenderKind;
  status: 'running' | 'completed' | 'failed';
  assetId: string | null;
  shotIds: string[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
  /** False once the approved takes changed or the project was reopened after this render. */
  current: boolean;
  asset?: { id: string; bytes: number; sha256: string; verified: boolean; verification: unknown } | null;
}

type Row = Record<string, unknown>;

/**
 * Assembles the playable movie from approved, verified, non-mock takes in screenplay order,
 * using the Production Engineer's media library. Nothing is fabricated: if any shot lacks an
 * approved verified video, the render is refused with the list of blockers.
 */
export class RenderService {
  private running = new Set<string>();

  constructor(
    private readonly db: Db,
    private readonly creative: CreativeService,
    private readonly media: MediaPort,
    private readonly bus: EventBus,
    private readonly mediaDir: string,
  ) {}

  list(projectId: string): Render[] {
    const now = { cutKey: this.cutKey(projectId), epoch: this.epoch(projectId) };
    return (this.db.prepare('SELECT * FROM renders WHERE project_id=? ORDER BY created_at DESC').all(projectId) as Row[]).map((r) => this.map(r, now));
  }

  get(projectId: string, id: string): Render {
    const r = this.db.prepare('SELECT * FROM renders WHERE id=? AND project_id=?').get(id, projectId) as Row | undefined;
    if (!r) throw notFound('Render');
    return this.map(r);
  }

  /** The cut a render made now would contain: each active shot with its approved take, in order. */
  cutKey(projectId: string): string {
    return JSON.stringify(this.timeline(projectId).shots.map((s) => [s.shotId, s.attemptId]));
  }

  private epoch(projectId: string): number {
    return ((this.db.prepare('SELECT reopen_epoch FROM projects WHERE id=?').get(projectId) as Row | undefined)?.['reopen_epoch'] as number | undefined) ?? 0;
  }

  /**
   * Latest completed, verified render of a kind that is still CURRENT (used by gates P12-P15):
   * made from exactly the takes approved now, and not before the latest reopen.
   */
  latestVerified(projectId: string, kind: RenderKind): { id: string; assetId: string; sha256: string } | null {
    const r = this.db
      .prepare(
        `SELECT r.id, r.asset_id, a.sha256 FROM renders r JOIN assets a ON a.id=r.asset_id
         WHERE r.project_id=? AND r.kind=? AND r.status='completed' AND a.verified=1 AND a.is_mock=0 AND r.cut_key=? AND r.epoch=?
         ORDER BY r.created_at DESC LIMIT 1`,
      )
      .get(projectId, kind, this.cutKey(projectId), this.epoch(projectId)) as Row | undefined;
    return r ? { id: r['id'] as string, assetId: r['asset_id'] as string, sha256: r['sha256'] as string } : null;
  }

  /** Inputs in timeline order, or the concrete reasons the movie cannot be assembled. */
  timeline(projectId: string): { shots: { shotId: string; sceneId: string; attemptId: string | null; assetId: string | null; durationS: number; state: string; filePath: string | null; ok: boolean; problem?: string }[]; blockers: string[] } {
    const bundle = this.creative.bundle(projectId);
    const sceneOrder = new Map(bundle.scenes.map((s) => [s.id, Number(s['order'] ?? 0)]));
    const shots = bundle.shots
      .filter((s) => (s.status ?? 'active') === 'active')
      .sort((a, b) => (sceneOrder.get(String(a['scene_id'])) ?? 0) - (sceneOrder.get(String(b['scene_id'])) ?? 0) || Number(a['order'] ?? 0) - Number(b['order'] ?? 0));
    const blockers: string[] = [];
    const out = shots.map((s) => {
      const attemptId = (s['approved_attempt_id'] as string | null) ?? null;
      const asset = attemptId
        ? (this.db.prepare(`SELECT id, file_name, verified, is_mock, kind FROM assets WHERE project_id=? AND attempt_id=? AND verified=1 ORDER BY created_at LIMIT 1`).get(projectId, attemptId) as Row | undefined)
        : undefined;
      let problem: string | undefined;
      if (s['state'] !== 'approved') problem = `${s.id} is ${String(s['state'])}, not approved`;
      else if (!asset) problem = `${s.id}: approved attempt has no verified media`;
      else if (asset['is_mock'] === 1) problem = `${s.id}: approved take is a DEVELOPMENT MOCK, not real media`;
      else if (asset['kind'] !== 'video') problem = `${s.id}: approved take is ${String(asset['kind'])}, not video`;
      if (problem) blockers.push(problem);
      return {
        shotId: s.id,
        sceneId: String(s['scene_id']),
        attemptId,
        assetId: (asset?.['id'] as string | undefined) ?? null,
        durationS: Number((s['camera'] as Row)['duration_s'] ?? 0),
        state: String(s['state']),
        filePath: asset ? path.join(this.mediaDir, asset['file_name'] as string) : null,
        ok: !problem,
        ...(problem ? { problem } : {}),
      };
    });
    if (!out.length) blockers.push('No active shots');
    if (!this.media.available) blockers.push(`Media assembly unavailable: ${this.media.reason}`);
    return { shots: out, blockers };
  }

  start(projectId: string, kind: RenderKind): Render {
    const project = this.creative.getProject(projectId);
    const allowed: Record<RenderKind, string[]> = { rough_cut: ['dailies_review', 'rough_cut'], final: ['picture_lock', 'final_qa'] };
    if (!allowed[kind].includes(project.state)) throw conflict('invalid_state', `A ${kind.replace('_', ' ')} can be rendered while the project is ${allowed[kind].join(' or ')} (now ${project.state})`);
    if (this.running.has(projectId)) throw conflict('render_running', 'A render is already running for this project');
    const { shots, blockers } = this.timeline(projectId);
    if (blockers.length) throw new AppError(409, 'render_blocked', 'The movie cannot be assembled yet', blockers);
    const style = project.bundle.project.style;
    const [w, h] = String(style?.resolution ?? '1920x1080').split('x').map(Number);
    const id = newId('rnd');
    const now = nowIso();
    const cutKey = JSON.stringify(shots.map((s) => [s.shotId, s.attemptId]));
    this.db
      .prepare('INSERT INTO renders (id, project_id, kind, status, shot_ids, cut_key, epoch, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, kind, 'running', JSON.stringify(shots.map((s) => s.shotId)), cutKey, this.epoch(projectId), now, now);
    audit(this.db, 'render.start', projectId, { id, kind });
    this.running.add(projectId);
    this.bus.emit({ type: 'render', projectId, renderId: id, status: 'running' });
    void this.run(projectId, id, kind, shots.map((s) => s.filePath!), w ?? 1920, h ?? 1080, Number(style?.fps ?? 24));
    return this.get(projectId, id);
  }

  private async run(projectId: string, id: string, kind: RenderKind, inputs: string[], width: number, height: number, fps: number): Promise<void> {
    try {
      const rel = path.posix.join(projectId, 'renders', `${projectId}-${kind}-${id.slice(4, 12)}.mp4`);
      const result = await this.media.assembleMovie({ inputs, outputPath: path.join(this.mediaDir, rel), width, height, fps });
      const inspection = await this.media.inspectMedia({ filePath: result.outputPath, expectedKind: 'video', expect: { width, height, fps } });
      const assetId = newId('ast');
      this.db
        .prepare(
          `INSERT INTO assets (id, project_id, kind, label, file_name, mime, bytes, sha256, source, verified, verification, is_mock, created_at)
           VALUES (?,?, 'video', ?, ?, 'video/mp4', ?, ?, 'render', ?, ?, 0, ?)`,
        )
        .run(assetId, projectId, `${kind.replace('_', ' ')} ${id}`, path.relative(this.mediaDir, result.outputPath), result.bytes, result.sha256, inspection.ok ? 1 : 0, JSON.stringify({ ...inspection, durationS: result.durationS }), nowIso());
      const status = inspection.ok ? 'completed' : 'failed';
      this.db.prepare('UPDATE renders SET status=?, asset_id=?, error=?, updated_at=? WHERE id=?').run(status, assetId, inspection.ok ? null : inspection.errors.join('; '), nowIso(), id);
      this.bus.emit({ type: 'render', projectId, renderId: id, status });
    } catch (err) {
      this.db.prepare("UPDATE renders SET status='failed', error=?, updated_at=? WHERE id=?").run(err instanceof Error ? err.message : String(err), nowIso(), id);
      this.bus.emit({ type: 'render', projectId, renderId: id, status: 'failed' });
    } finally {
      this.running.delete(projectId);
    }
  }

  private map(r: Row, current?: { cutKey: string; epoch: number }): Render {
    const now = current ?? { cutKey: this.cutKey(r['project_id'] as string), epoch: this.epoch(r['project_id'] as string) };
    const assetId = (r['asset_id'] as string | null) ?? null;
    const a = assetId ? (this.db.prepare('SELECT id, bytes, sha256, verified, verification FROM assets WHERE id=?').get(assetId) as Row | undefined) : undefined;
    return {
      id: r['id'] as string,
      projectId: r['project_id'] as string,
      kind: r['kind'] as RenderKind,
      status: r['status'] as Render['status'],
      assetId,
      shotIds: JSON.parse(r['shot_ids'] as string) as string[],
      error: (r['error'] as string | null) ?? null,
      createdAt: r['created_at'] as string,
      updatedAt: r['updated_at'] as string,
      current: r['cut_key'] === now.cutKey && r['epoch'] === now.epoch,
      asset: a ? { id: a['id'] as string, bytes: a['bytes'] as number, sha256: a['sha256'] as string, verified: a['verified'] === 1, verification: JSON.parse(a['verification'] as string) } : null,
    };
  }
}
