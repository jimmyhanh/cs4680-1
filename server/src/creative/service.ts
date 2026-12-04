import fs from 'node:fs';
import { nowIso, transaction, type Db } from '../db/database.js';
import { CATALOG, buildRequestBody, costUnits, getModel, type CatalogModel } from '../higgsfield/catalog.js';
import { audit } from '../lib/audit.js';
import { ceilCredits, fromCenti, toCenti } from '../services/budget.js';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.js';
import type { EventBus } from '../lib/events.js';
import { assemblePrompt, isGateOnly, referenceErrors, safeReferenceErrors } from './rules.js';
import { bundleSchemaErrors, defSchemaErrors, idPattern, type DefName } from './schema.js';
import {
  GATE_APPROVERS,
  GATE_LOCKS,
  GENERATION_STATES,
  PROJECT_STATES,
  SHOT_EDGES,
  SHOT_PROMPT_BUILDABLE,
  SHOT_REVISABLE,
  gateFor,
  gateNumber,
  nextProjectState,
  reopenTargets,
  type MainProjectState,
  type ProjectState,
  type Role,
  type ShotState,
} from './states.js';
import type { Bundle, EntityCollection, Json, Versioned } from './types.js';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const COLLECTION_DEF: Record<EntityCollection, DefName> = {
  characters: 'character',
  costumes: 'costume',
  voices: 'voice',
  props: 'prop',
  environments: 'environment',
  scenes: 'scene',
  shots: 'shot',
};

const ID_DEF: Record<EntityCollection, string> = {
  characters: 'characterId',
  costumes: 'costumeId',
  voices: 'voiceId',
  props: 'propId',
  environments: 'environmentId',
  scenes: 'sceneId',
  shots: 'shotId',
};

/** Which project-level lock group protects each collection, and the gate that sets it. */
const LOCK_GROUP: Record<EntityCollection, { group: 'scenes' | 'bible' | 'shots'; gate: string }> = {
  characters: { group: 'bible', gate: 'P5' },
  costumes: { group: 'bible', gate: 'P5' },
  voices: { group: 'bible', gate: 'P5' },
  props: { group: 'bible', gate: 'P5' },
  environments: { group: 'bible', gate: 'P5' },
  scenes: { group: 'scenes', gate: 'P4' },
  shots: { group: 'shots', gate: 'P6' },
};

const SERVER_FIELDS = ['id', 'rev', 'history', 'lock', 'status', 'state', 'continuity_stale', 'stale_causes', 'approved_attempt_id', 'derived_from'];
const ACTOR = 'owner';
const ANCHOR_WORDS: Partial<Record<EntityCollection, number>> = { characters: 40, environments: 40, costumes: 30 };
/** §7 safety: wording that targets real people or trademarks. */
const DENY_LIST = [/\blook-?alike\b/i, /\bcelebrity\b/i, /\bin the style of\b/i, /\btrademark/i, /\blogo of\b/i];
const REVISION_TOKENS = /\b(framing|subject|action|performance|environment|lighting|style|constraints?|negative|seed|duration|start[ _]frame|end[ _]frame|reference|split shot|camera|lens|movement|model)\b/i;

export interface ProjectSummary {
  id: string;
  title: string;
  state: ProjectState;
  heldFrom: ProjectState | null;
  illustrative: boolean;
  rev: number;
  screenplayRev: number;
  createdAt: string;
  updatedAt: string;
  counts: { scenes: number; shots: number; approvedShots: number; characters: number };
  /** How the release was authorised; 'owner_override' means no independent QA. */
  releaseBasis: 'owner_override' | null;
}

export interface ProjectView extends ProjectSummary {
  bundle: Bundle;
  screenplay: string;
  warnings: string[];
  next: { state: MainProjectState; gate: string; approvers: Role[] | 'automatic'; blockers: string[] } | null;
  reopenTargets: MainProjectState[];
  estimate: Estimate | null;
}

export interface EstimateLine {
  shot_id: string;
  scene_id: string;
  model: string | null;
  units: number;
  unit_cost: number | null;
  expected: number | null;
  ceiling: number | null;
}

export interface Estimate {
  computed_at: string;
  catalog_snapshot_date: string;
  credit_unit: string;
  expected_attempts: number;
  max_attempts: number;
  lines: EstimateLine[];
  total_expected: number;
  total_ceiling: number;
  incomplete: boolean;
  scenes: { scene_id: string; expected: number; ceiling: number; incomplete: boolean }[];
}

export interface TransitionInput {
  to: ProjectState;
  roles?: Role[];
  reason?: string;
  attestations?: { mix?: boolean; subtitles?: boolean; titles?: boolean; credits?: boolean };
  /** P15 only: the Owner releases without an independent QA identity. Recorded as an override. */
  ownerOverride?: boolean;
}

/**
 * The studio has one login (the Owner). A review in the 'qa' role from that session is the Owner's
 * judgement, not independent QA, so release needs an explicit, recorded Owner override.
 */
export const NO_INDEPENDENT_QA =
  'Independent QA is not verified: the only login is the Owner, so a qa-role review is not independent. Release requires an explicit Owner override, which is recorded as such';

/** Hooks into the operational side (budget, provider, media, renders) used by gate guards. */
export interface GateContext {
  budget(projectId: string): { capCredits: number; generationEnabled: boolean; approvedNote: string; pilot: boolean };
  pipelineReady(): { ok: boolean; problems: string[] };
  render(projectId: string, kind: 'rough_cut' | 'final'): { id: string; assetId: string; sha256: string } | null;
  cancelOpenJobs(projectId: string): void;
  /** Open agent tasks (dispatched but not approved/rejected/cancelled) block the next gate. */
  openTasks(projectId: string): string[];
}

export class CreativeService {
  private gateContext: GateContext | null = null;

  constructor(
    private readonly db: Db,
    private readonly bus: EventBus,
  ) {}

  setGateContext(ctx: GateContext): void {
    this.gateContext = ctx;
  }

  private get ctx(): GateContext {
    if (!this.gateContext) throw new Error('gate context not configured');
    return this.gateContext;
  }

  // ================================================================ load / save

  private row(projectId: string): Any {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as Any | undefined;
    if (!row) throw notFound('Project');
    return row;
  }

  bundle(projectId: string): Bundle {
    return JSON.parse(this.row(projectId)['bundle']) as Bundle;
  }

  /** Validates against the schema (hard errors) and persists. Reference errors are warnings until a gate needs them. */
  private save(projectId: string, bundle: Bundle, summary: string): void {
    const errors = bundleSchemaErrors(bundle);
    if (errors.length) throw new AppError(422, 'schema_invalid', 'The change would break the creative contract schema', errors.slice(0, 50));
    const state = (bundle.project.state ?? 'draft') as ProjectState;
    this.db
      .prepare('UPDATE projects SET bundle=?, title=?, state=?, rev=rev+1, updated_at=? WHERE id=?')
      .run(JSON.stringify(bundle), bundle.project.title, state, nowIso(), projectId);
    audit(this.db, 'bundle.save', projectId, summary);
  }

  private snapshot(projectId: string, entity: Json & { id: string; rev?: number }, summary: string): string {
    const result = this.db
      .prepare('INSERT INTO entity_revisions (project_id, entity_id, rev, snapshot, summary, created_at) VALUES (?,?,?,?,?,?)')
      .run(projectId, entity.id, (entity.rev as number | undefined) ?? 0, JSON.stringify(entity), summary, nowIso());
    return `rev:${String(result.lastInsertRowid)}`;
  }

  /** Bumps rev, stores the prior version and appends history (never overwrites). */
  private bump(projectId: string, entity: Versioned, summary: string, by = ACTOR): void {
    const ref = this.snapshot(projectId, structuredClone(entity), summary);
    entity.rev += 1;
    entity.history = [...(entity.history ?? []), { rev: entity.rev, at: nowIso(), by, summary, snapshot_ref: ref }];
  }

  getSnapshot(projectId: string, ref: string): Json {
    const m = /^rev:(\d+)$/.exec(ref);
    if (!m) throw badRequest('invalid_ref', 'Unknown snapshot reference');
    const row = this.db.prepare('SELECT snapshot FROM entity_revisions WHERE id=? AND project_id=?').get(Number(m[1]), projectId) as { snapshot: string } | undefined;
    if (!row) throw notFound('Snapshot');
    return JSON.parse(row.snapshot) as Json;
  }

  // ================================================================ projects

  listProjects(): ProjectSummary[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all() as Any[];
    return rows.map((r) => this.summary(r));
  }

  private summary(r: Any): ProjectSummary {
    const b = JSON.parse(r['bundle']) as Bundle;
    const activeShots = b.shots.filter((s) => (s.status ?? 'active') === 'active');
    return {
      id: r['id'],
      title: r['title'],
      state: r['state'],
      heldFrom: r['held_from'] ?? null,
      releaseBasis: r['release_basis'] ?? null,
      illustrative: r['illustrative'] === 1,
      rev: r['rev'],
      screenplayRev: r['screenplay_rev'],
      createdAt: r['created_at'],
      updatedAt: r['updated_at'],
      counts: {
        scenes: b.scenes.filter((s) => (s.status ?? 'active') === 'active').length,
        shots: activeShots.length,
        approvedShots: activeShots.filter((s) => s['state'] === 'approved').length,
        characters: b.characters.filter((c) => (c.status ?? 'active') === 'active').length,
      },
    };
  }

  getProject(projectId: string): ProjectView {
    const r = this.row(projectId);
    const bundle = JSON.parse(r['bundle']) as Bundle;
    const state = r['state'] as ProjectState;
    const next = nextProjectState(state);
    return {
      ...this.summary(r),
      bundle,
      screenplay: r['screenplay'],
      warnings: safeReferenceErrors(bundle),
      next: next ? { state: next, gate: gateFor(next), approvers: GATE_APPROVERS[gateFor(next)] ?? [], blockers: this.gateBlockers(projectId, next) } : null,
      reopenTargets: reopenTargets(state),
      estimate: r['estimate'] ? (JSON.parse(r['estimate']) as Estimate) : null,
    };
  }

  createProject(input: Json & { id?: string; title: string }): ProjectView {
    const id = input.id ? String(input.id) : projectIdFromTitle(input.title);
    if (!idPattern('projectId').test(id)) throw badRequest('invalid_id', `Project ID ${id} must match PRJ-<UPPERCASE-WORDS>`);
    if (this.db.prepare('SELECT 1 FROM projects WHERE id=?').get(id)) throw conflict('duplicate_id', `${id} already exists; project IDs are never reused`);
    const brief: Any = {
      ...input,
      id,
      illustrative: false,
      state: 'draft',
      max_attempts: input['max_attempts'] ?? 3,
      budget_ceiling: input['budget_ceiling'] ?? 0,
      budget_unit: input['budget_unit'] ?? 'credits',
      origin: { kind: 'human' },
    };
    const errors = defSchemaErrors('brief', brief, '/project');
    if (errors.length) throw new AppError(422, 'schema_invalid', 'The project brief does not satisfy the creative contract', errors);
    const bundle: Bundle = {
      schema_version: '1',
      project_id: id,
      project: brief as Bundle['project'],
      characters: [],
      voices: [],
      props: [],
      environments: [],
      scenes: [],
      shots: [],
      storyboard: { written_boards: [], frames: [], reference_requests: [] },
      prompts: [],
      reviews: [],
    };
    this.insertProject(bundle, '', false);
    audit(this.db, 'project.create', id);
    return this.getProject(id);
  }

  private insertProject(bundle: Bundle, screenplay: string, illustrative: boolean): void {
    const errors = bundleSchemaErrors(bundle);
    if (errors.length) throw new AppError(422, 'schema_invalid', 'Bundle does not satisfy the creative contract', errors.slice(0, 50));
    const now = nowIso();
    transaction(this.db, () => {
      this.db
        .prepare('INSERT INTO projects (id, title, state, illustrative, bundle, screenplay, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(bundle.project_id, bundle.project.title, bundle.project.state ?? 'draft', illustrative ? 1 : 0, JSON.stringify(bundle), screenplay, now, now);
      this.db.prepare('INSERT INTO budgets (project_id, cap_credits, generation_enabled, updated_at) VALUES (?, 0, 0, ?)').run(bundle.project_id, now);
    });
  }

  /**
   * Explicit "load example" action (§1.2): imports the illustrative fixture under a new ID,
   * keeping illustrative:true and an "ILLUSTRATIVE EXAMPLE" title so it is never mistaken for a production.
   */
  loadExample(fixturePath: string): ProjectView {
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as Bundle;
    if (fixture.project?.illustrative !== true) throw badRequest('not_illustrative', 'Only the illustrative fixture can be loaded as an example');
    let n = 1;
    const base = 'PRJ-EXAMPLE';
    let id = base;
    while (this.db.prepare('SELECT 1 FROM projects WHERE id=?').get(id)) id = `${base}-${++n}`;
    const bundle = JSON.parse(JSON.stringify(fixture).split(fixture.project_id).join(id)) as Bundle;
    bundle.project.illustrative = true;
    bundle.project.state = 'draft';
    if (!/ILLUSTRATIVE EXAMPLE/.test(bundle.project.title)) bundle.project.title = `ILLUSTRATIVE EXAMPLE - ${bundle.project.title}`;
    const screenplay = bundle.scenes.map((s) => `${String(s['heading'])} [${s.id}]\n\n${String(s['summary'] ?? '')}\n`).join('\n');
    this.insertProject(bundle, `<!-- ILLUSTRATIVE EXAMPLE: loaded from templates/fixtures, not a real production -->\n\n${screenplay}`, true);
    audit(this.db, 'project.load_example', id);
    return this.getProject(id);
  }

  /** Import a full bundle (validated: schema + references, errors reported with JSON paths). */
  importBundle(bundle: Bundle, screenplay = ''): ProjectView {
    if (bundle?.project?.illustrative) throw badRequest('illustrative_import', 'Illustrative data can only be loaded through the explicit "load example" action');
    // Schema first; reference checks only on schema-valid input (mirrors validate_bundle).
    const schemaErrors = bundleSchemaErrors(bundle);
    const errors = schemaErrors.length ? [...schemaErrors, 'reference/continuity checks skipped until schema errors are fixed'] : safeReferenceErrors(bundle).filter((e) => !isGateOnly(e));
    if (errors.length) throw new AppError(422, 'import_invalid', 'Import rejected', errors.slice(0, 100));
    if (this.db.prepare('SELECT 1 FROM projects WHERE id=?').get(bundle.project_id)) throw conflict('duplicate_id', `${bundle.project_id} already exists`);
    bundle.project.state = 'draft';
    this.insertProject(bundle, screenplay, false);
    audit(this.db, 'project.import', bundle.project_id);
    return this.getProject(bundle.project_id);
  }

  exportBundle(projectId: string): { bundle: Bundle; screenplay: string } {
    const r = this.row(projectId);
    return { bundle: JSON.parse(r['bundle']) as Bundle, screenplay: r['screenplay'] as string };
  }

  updateBrief(projectId: string, patch: Json, expectedRev: number): ProjectView {
    transaction(this.db, () => {
      const r = this.row(projectId);
      if (r['rev'] !== expectedRev) throw conflict('stale_revision', `Project is at rev ${r['rev']}, you edited rev ${expectedRev}; reload and reapply`);
      const bundle = JSON.parse(r['bundle']) as Bundle;
      this.assertOpen(bundle);
      const state = bundle.project.state as ProjectState;
      const afterBrief = PROJECT_STATES.indexOf(state as MainProjectState) >= PROJECT_STATES.indexOf('brief_approved');
      for (const key of Object.keys(patch)) {
        if (['id', 'state', 'illustrative', 'origin'].includes(key)) throw badRequest('server_field', `${key} is managed by the server`);
        if (afterBrief && ['title', 'runtime_target_s', 'genre', 'audience', 'visual_style', 'budget_ceiling'].includes(key)) {
          throw conflict('locked', `The brief was approved at gate P2; reopen to draft to change ${key}`);
        }
        if (key === 'max_attempts') throw badRequest('owner_only', 'max_attempts is changed through the Owner budget action');
      }
      const prior = { ...bundle.project, rev: r['rev'] } as Json & { id: string };
      this.snapshot(projectId, prior, 'brief edit');
      bundle.project = { ...bundle.project, ...patch } as Bundle['project'];
      if (patch['style']) this.invalidateAll(projectId, bundle, 'project style', r['rev'] + 1);
      this.save(projectId, bundle, 'brief edit');
    });
    return this.getProject(projectId);
  }

  setMaxAttempts(projectId: string, maxAttempts: number): ProjectView {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) throw badRequest('invalid', 'max_attempts must be 1-10');
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      bundle.project.max_attempts = maxAttempts;
      this.save(projectId, bundle, `max_attempts=${maxAttempts} (owner)`);
    });
    return this.getProject(projectId);
  }

  updateScreenplay(projectId: string, text: string, expectedRev: number): ProjectView {
    transaction(this.db, () => {
      const r = this.row(projectId);
      if (r['screenplay_rev'] !== expectedRev) throw conflict('stale_revision', `Screenplay is at rev ${r['screenplay_rev']}, you edited rev ${expectedRev}; reload and reapply`);
      const state = r['state'] as ProjectState;
      const idx = PROJECT_STATES.indexOf(state as MainProjectState);
      if (idx >= PROJECT_STATES.indexOf('screenplay_locked') || state === 'cancelled') {
        throw conflict('locked', 'The screenplay is locked by gate P4; reopen to screenplay_draft to edit it');
      }
      if (state === 'on_hold') throw conflict('on_hold', 'Project is on hold');
      this.snapshot(projectId, { id: `${projectId}:screenplay`, rev: r['screenplay_rev'], text: r['screenplay'] }, 'screenplay edit');
      this.db.prepare('UPDATE projects SET screenplay=?, screenplay_rev=screenplay_rev+1, updated_at=? WHERE id=?').run(text, nowIso(), projectId);
    });
    return this.getProject(projectId);
  }

  deleteProject(projectId: string): void {
    const r = this.row(projectId);
    if (!['draft', 'cancelled'].includes(r['state'])) throw conflict('project_active', 'Only draft or cancelled projects can be deleted; cancel it first');
    const active = this.db
      .prepare(`SELECT COUNT(*) n FROM generation_jobs WHERE project_id=? AND status IN ('pending','submitting','queued','in_progress','downloading','needs_reconciliation')`)
      .get(projectId) as { n: number };
    if (active.n > 0) throw conflict('jobs_active', 'Project has generation attempts in flight');
    this.db.prepare('DELETE FROM projects WHERE id=?').run(projectId);
    audit(this.db, 'project.delete', projectId);
  }

  history(projectId: string, entityId: string): Json[] {
    this.row(projectId);
    return (this.db.prepare('SELECT id, rev, summary, created_at FROM entity_revisions WHERE project_id=? AND entity_id=? ORDER BY id DESC').all(projectId, entityId) as Any[]).map((r) => ({
      ref: `rev:${r['id']}`,
      rev: r['rev'],
      summary: r['summary'],
      at: r['created_at'],
    }));
  }

  // ================================================================ entities

  private list(bundle: Bundle, collection: EntityCollection): Versioned[] {
    if (collection === 'costumes') return bundle.characters.flatMap((c) => (c.costumes ?? []) as Versioned[]);
    return bundle[collection] as Versioned[];
  }

  private find(bundle: Bundle, collection: EntityCollection, id: string): Versioned {
    const e = this.list(bundle, collection).find((x) => x.id === id);
    if (!e) throw notFound(`${COLLECTION_DEF[collection]} ${id}`);
    return e;
  }

  private allIds(projectId: string, bundle: Bundle): Set<string> {
    const ids = new Set<string>();
    for (const c of ['characters', 'costumes', 'voices', 'props', 'environments', 'scenes', 'shots'] as EntityCollection[]) for (const e of this.list(bundle, c)) ids.add(e.id);
    // IDs are never reused, even after retirement or history-only existence.
    for (const r of this.db.prepare('SELECT DISTINCT entity_id FROM entity_revisions WHERE project_id=?').all(projectId) as { entity_id: string }[]) ids.add(r.entity_id);
    return ids;
  }

  private assertOpen(bundle: Bundle): void {
    const s = bundle.project.state as ProjectState;
    if (s === 'cancelled' || s === 'released') throw conflict('project_closed', `Project is ${s}`);
    if (s === 'on_hold') throw conflict('on_hold', 'Project is on hold; resume it first');
  }

  private assertEditable(bundle: Bundle, collection: EntityCollection, entity?: Versioned): void {
    this.assertOpen(bundle);
    const { gate } = LOCK_GROUP[collection];
    const state = bundle.project.state as MainProjectState;
    const locked = PROJECT_STATES.indexOf(state) >= gateNumber(gate) - 1;
    const revising = collection === 'shots' && entity && SHOT_REVISABLE.includes(entity['state'] as ShotState);
    if (entity?.lock && !revising) throw conflict('locked', `${entity.id} is locked by gate ${entity.lock.gate}; reopen the project to change it`);
    if (locked && !revising) throw conflict('locked', `${COLLECTION_DEF[collection]} entries are locked by gate ${gate}; reopen the project to change them`);
  }

  createEntity(projectId: string, collection: EntityCollection, data: Json): Versioned {
    let created: Versioned | undefined;
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      this.assertEditable(bundle, collection);
      for (const f of SERVER_FIELDS) if (f !== 'id' && f in data) throw badRequest('server_field', `${f} is managed by the server`);
      const id = this.assignId(projectId, bundle, collection, data);
      const now = nowIso();
      const entity: Versioned = {
        ...data,
        id,
        rev: 1,
        history: [{ rev: 1, at: now, by: ACTOR, summary: 'created', snapshot_ref: null }],
        lock: null,
        status: 'active',
      } as Versioned;
      if (collection === 'shots') {
        const scene = this.find(bundle, 'scenes', String(data['scene_id']));
        Object.assign(entity, {
          environment_id: data['environment_id'] ?? scene['environment_id'],
          order: data['order'] ?? bundle.shots.filter((s) => s['scene_id'] === scene.id).length,
          state: 'planned',
          continuity_stale: false,
          stale_causes: [],
          approved_attempt_id: null,
        });
      }
      if (collection === 'scenes' && entity['order'] === undefined) entity['order'] = bundle.scenes.length;
      this.checkEntity(collection, entity);
      if (collection === 'costumes') {
        const owner = this.find(bundle, 'characters', String(data['character_id']));
        owner.costumes = [...((owner.costumes ?? []) as Versioned[]), entity];
      } else {
        (bundle[collection] as Versioned[]).push(entity);
      }
      this.save(projectId, bundle, `create ${id}`);
      created = entity;
    });
    return created!;
  }

  private assignId(projectId: string, bundle: Bundle, collection: EntityCollection, data: Json): string {
    const used = this.allIds(projectId, bundle);
    const pattern = idPattern(ID_DEF[collection]);
    let id: string;
    if (collection === 'scenes') {
      id = data['id'] ? String(data['id']) : nextCode(used, (n) => `SC${pad3(n)}`);
    } else if (collection === 'shots') {
      const sceneId = String(data['scene_id'] ?? '');
      this.find(bundle, 'scenes', sceneId);
      id = data['id'] ? String(data['id']) : nextCode(used, (n) => `${sceneId}-SH${pad3(n)}`);
      if (!id.startsWith(`${sceneId}-`)) throw badRequest('invalid_id', `Shot ${id} must embed its scene ${sceneId}`);
    } else if (collection === 'costumes') {
      const owner = this.find(bundle, 'characters', String(data['character_id'] ?? ''));
      const token = owner.id.slice('CHR-'.length);
      id = data['id'] ? String(data['id']) : nextSeq(used, (n) => `CST-${token}-${String(n).padStart(2, '0')}`);
    } else {
      if (!data['id']) throw badRequest('id_required', `Propose an ID for the ${COLLECTION_DEF[collection]} (e.g. ${examples[collection]}); it is frozen once created`);
      id = String(data['id']);
    }
    if (!pattern.test(id)) throw badRequest('invalid_id', `${id} does not match the ${COLLECTION_DEF[collection]} ID pattern ${pattern.source}`);
    if (used.has(id)) throw conflict('duplicate_id', `${id} is already used in this project (IDs are never reused, including retired ones)`);
    return id;
  }

  private checkEntity(collection: EntityCollection, entity: Versioned): void {
    const errors = defSchemaErrors(COLLECTION_DEF[collection], entity, `/${collection}/${entity.id}`);
    const maxWords = ANCHOR_WORDS[collection];
    if (maxWords && typeof entity['anchor_description'] === 'string') {
      const words = (entity['anchor_description'] as string).trim().split(/\s+/).length;
      if (words > maxWords) errors.push(`/${collection}/${entity.id}/anchor_description: ${words} words; the contract allows at most ${maxWords}`);
    }
    for (const field of ['anchor_description', 'action', 'performance', 'negative', 'name']) {
      const text = entity[field];
      if (typeof text === 'string' && DENY_LIST.some((re) => re.test(text))) errors.push(`/${collection}/${entity.id}/${field}: contains denied wording (real people, lookalikes, trademarks)`);
    }
    if (errors.length) throw new AppError(422, 'schema_invalid', `${entity.id} does not satisfy the creative contract`, errors);
  }

  updateEntity(projectId: string, collection: EntityCollection, id: string, patch: Json, expectedRev: number, summary = 'edit'): Versioned {
    let updated: Versioned | undefined;
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      const entity = this.find(bundle, collection, id);
      this.assertEditable(bundle, collection, entity);
      if (entity.status === 'retired') throw conflict('retired', `${id} is retired`);
      if (entity.rev !== expectedRev) throw conflict('stale_revision', `${id} is at rev ${entity.rev}, you edited rev ${expectedRev}; reload and reapply`);
      for (const f of SERVER_FIELDS) if (f in patch) throw badRequest('server_field', `${f} is managed by the server`);
      if (collection === 'shots' && 'scene_id' in patch && patch['scene_id'] !== entity['scene_id']) {
        throw badRequest('reparent', 'A shot cannot move scenes; retire it and create a new shot with derived_from');
      }
      if (collection === 'costumes' && 'character_id' in patch && patch['character_id'] !== entity['character_id']) {
        throw badRequest('reparent', 'A costume belongs to one character for life');
      }
      const candidate = { ...structuredClone(entity), ...patch } as Versioned;
      this.checkEntity(collection, candidate);
      this.bump(projectId, entity, summary);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null && !['owner_character', 'match_from', 'start_frame', 'end_frame', 'preferred_model', 'provider_voice_ref'].includes(k)) delete entity[k];
        else entity[k] = v;
      }
      if (collection === 'shots' && this.latestPrompt(bundle, id)) {
        // The prompt package (and every take made from it) no longer depicts this shot (§3.4).
        entity['continuity_stale'] = true;
        entity['stale_causes'] = [...((entity['stale_causes'] ?? []) as Any[]).filter((c) => c['entity_id'] !== id), { entity_id: id, rev: entity.rev }];
      }
      if (collection === 'shots' && entity['state'] === 'approved') this.moveShot(projectId, bundle, entity, 'creative_review', 'edited after approval');
      if (collection !== 'shots') this.invalidate(projectId, bundle, collection, entity);
      this.save(projectId, bundle, `${summary} ${id}`);
      updated = entity;
    });
    return updated!;
  }

  retireEntity(projectId: string, collection: EntityCollection, id: string, reason: string): Versioned {
    if (!reason.trim()) throw badRequest('reason_required', 'Give a reason for retiring');
    let retired: Versioned | undefined;
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      const entity = this.find(bundle, collection, id);
      this.assertEditable(bundle, collection, entity);
      if (collection === 'shots') {
        const open = this.db
          .prepare(`SELECT COUNT(*) n FROM generation_jobs WHERE project_id=? AND shot_id=? AND status IN ('pending','submitting','queued','in_progress','downloading','needs_reconciliation')`)
          .get(projectId, id) as { n: number };
        if (open.n) throw conflict('jobs_active', `${id} has a generation attempt in flight`);
      }
      this.bump(projectId, entity, `retired: ${reason}`);
      entity.status = 'retired';
      if (collection !== 'shots') this.invalidate(projectId, bundle, collection, entity);
      this.save(projectId, bundle, `retire ${id}`);
      retired = entity;
    });
    return retired!;
  }

  /** §3.4 downstream invalidation: dependent shots become continuity_stale; approved ones go back to review. */
  private invalidate(projectId: string, bundle: Bundle, collection: EntityCollection, entity: Versioned): void {
    const id = entity.id;
    const dependents = bundle.shots.filter((sh) => {
      if ((sh.status ?? 'active') !== 'active') return false;
      switch (collection) {
        case 'characters':
          return ((sh['characters'] ?? []) as Any[]).some((c) => c['character_id'] === id);
        case 'costumes':
          return ((sh['costumes'] ?? []) as string[]).includes(id);
        case 'props':
          return ((sh['props'] ?? []) as Any[]).some((p) => p['prop_id'] === id);
        case 'environments':
          return sh['environment_id'] === id;
        case 'voices':
          return ((sh['voice_ids'] ?? []) as string[]).includes(id);
        case 'scenes':
          return sh['scene_id'] === id;
        default:
          return false;
      }
    });
    for (const sh of dependents) this.markStale(projectId, bundle, sh, id, entity.rev);
  }

  private invalidateAll(projectId: string, bundle: Bundle, cause: string, rev: number): void {
    for (const sh of bundle.shots.filter((s) => (s.status ?? 'active') === 'active')) this.markStale(projectId, bundle, sh, bundle.project_id, rev, cause);
  }

  private markStale(projectId: string, bundle: Bundle, shot: Versioned, entityId: string, rev: number, label = entityId): void {
    const causes = ((shot['stale_causes'] ?? []) as Any[]).filter((c) => c['entity_id'] !== entityId);
    this.bump(projectId, shot, `continuity stale: ${label} rev ${rev}`, 'system');
    shot['continuity_stale'] = true;
    shot['stale_causes'] = [...causes, { entity_id: entityId, rev }];
    if (shot['state'] === 'approved') this.moveShot(projectId, bundle, shot, 'creative_review', `upstream change ${label} rev ${rev}`, false);
  }

  // ================================================================ storyboard

  upsertWrittenBoard(projectId: string, board: Json): Json {
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      this.assertOpen(bundle);
      const shot = this.find(bundle, 'shots', String(board['shot_id']));
      if (PROJECT_STATES.indexOf(bundle.project.state as MainProjectState) >= PROJECT_STATES.indexOf('storyboard_approved')) {
        throw conflict('locked', 'Storyboards are locked by gate P7; reopen to change them');
      }
      const errors = defSchemaErrors('writtenBoard', board, '/storyboard/written_boards');
      if (errors.length) throw new AppError(422, 'schema_invalid', 'Written board does not satisfy the contract', errors);
      const boards = bundle.storyboard.written_boards.filter((b) => b['shot_id'] !== shot.id);
      bundle.storyboard.written_boards = [...boards, board].sort((a, b) => String(a['shot_id']).localeCompare(String(b['shot_id'])));
      this.save(projectId, bundle, `written board ${shot.id}`);
    });
    return board;
  }

  // ================================================================ prompt packages (§7)

  buildPromptPackage(projectId: string, shotId: string, input: { model?: string | null } = {}): Json {
    let pkg: Json = {};
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      this.assertOpen(bundle);
      const shot = this.find(bundle, 'shots', shotId);
      if (shot.status === 'retired') throw conflict('retired', `${shotId} is retired`);
      const state = shot['state'] as ShotState;
      if (!SHOT_PROMPT_BUILDABLE.includes(state)) throw conflict('invalid_state', `A prompt package cannot be built while ${shotId} is ${state}`);
      if (!bundle.project.style) throw conflict('gate_blocked', 'Set the project cinematic style (§6.6) before building prompts');
      const refErrors = referenceErrors(bundle).filter((e) => !isGateOnly(e) && (e.startsWith(shotId) || !/^SC\d/.test(e)));
      if (refErrors.length) throw new AppError(409, 'references_unresolved', 'Fix the continuity references for this shot first', refErrors);
      const assembled = assemblePrompt(bundle, shot);
      if (DENY_LIST.some((re) => re.test(assembled.prompt))) throw conflict('denied_wording', 'The assembled prompt contains denied wording (real people, lookalikes, trademarks)');

      const modelId = input.model ?? (shot['preferred_model'] as string | null) ?? autoModel(String(shot['generation_kind']));
      if (!modelId) throw conflict('no_model', `No verified catalog model supports ${String(shot['generation_kind'])}`);
      const model = getModel(modelId);
      const body = requestBodyFor(model, bundle, shot, assembled);

      const priorRevs = bundle.prompts.filter((p) => p['shot_id'] === shotId).map((p) => p['prompt_rev'] as number);
      const promptRev = priorRevs.length ? Math.max(...priorRevs) + 1 : 1;
      // Bump first so the package records the shot rev it was built from, not the one before.
      this.bump(projectId, shot, `prompt package rev ${promptRev} built (${model.id})`);
      const inputs = this.promptInputs(bundle, shot);
      pkg = {
        shot_id: shotId,
        prompt_rev: promptRev,
        generation_kind: shot['generation_kind'],
        inputs,
        sections: assembled.sections,
        prompt: assembled.prompt,
        negative_prompt: assembled.negative_prompt,
        reference_asset_ids: [],
        start_frame: shot['start_frame'] ?? null,
        end_frame: shot['end_frame'] ?? null,
        duration_s: (shot['camera'] as Any)['duration_s'],
        aspect_ratio: bundle.project.style?.aspect_ratio,
        model: {
          model_id: model.id,
          catalog_snapshot_date: CATALOG.verifiedAt,
          params: Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'prompt')),
          unit_cost: null,
          cost_unit: model.costUnit,
        },
        validated: true,
      };
      const errors = defSchemaErrors('promptPackage', pkg, '/prompts');
      if (errors.length) throw new AppError(422, 'schema_invalid', 'Prompt package does not satisfy the contract', errors);
      bundle.prompts.push(pkg);
      shot['continuity_stale'] = false;
      shot['stale_causes'] = [];
      this.moveShot(projectId, bundle, shot, 'prompt_ready', `prompt rev ${String(pkg['prompt_rev'])}`, false);
      this.save(projectId, bundle, `prompt ${shotId} rev ${String(pkg['prompt_rev'])}`);
    });
    return pkg;
  }

  private promptInputs(bundle: Bundle, shot: Versioned): { entity_id: string; rev: number }[] {
    const scene = this.find(bundle, 'scenes', String(shot['scene_id']));
    const ids = new Set<string>([shot.id, scene.id, String(shot['environment_id'])]);
    for (const c of (shot['characters'] ?? []) as Any[]) ids.add(c['character_id']);
    for (const c of (shot['costumes'] ?? []) as string[]) ids.add(c);
    for (const p of (shot['props'] ?? []) as Any[]) ids.add(p['prop_id']);
    const out: { entity_id: string; rev: number }[] = [];
    for (const id of ids) {
      for (const col of ['shots', 'scenes', 'environments', 'characters', 'costumes', 'props'] as EntityCollection[]) {
        const e = this.list(bundle, col).find((x) => x.id === id);
        if (e) {
          out.push({ entity_id: id, rev: e.rev });
          break;
        }
      }
    }
    return out;
  }

  latestPrompt(bundle: Bundle, shotId: string): Json | undefined {
    return bundle.prompts.filter((p) => p['shot_id'] === shotId).sort((a, b) => (b['prompt_rev'] as number) - (a['prompt_rev'] as number))[0];
  }

  /** The exact provider request for the shot's current prompt package (validated against the verified schema). */
  providerRequest(projectId: string, shotId: string): { model: CatalogModel; body: Record<string, unknown>; promptRev: number } {
    const bundle = this.bundle(projectId);
    const shot = this.find(bundle, 'shots', shotId);
    const pkg = this.latestPrompt(bundle, shotId);
    if (!pkg) throw conflict('no_prompt', `${shotId} has no prompt package`);
    const stored = pkg['model'] as { model_id: string; params: Record<string, unknown> } | null;
    if (!stored) throw conflict('no_model', `${shotId} prompt package has no validated model`);
    const model = getModel(stored.model_id);
    // Shot state moves bump the shot rev, so the contract's latest-package check can see a package as
    // stale. Every content edit marks the shot continuity_stale, so a non-stale shot's package must
    // still be its deterministic assembly: never send a package that is not.
    if (shot['continuity_stale']) throw conflict('stale', `${shotId} is continuity-stale; rebuild its prompt package`);
    const fresh = assemblePrompt(bundle, shot);
    if (pkg['prompt'] !== fresh.prompt) throw conflict('prompt_integrity', `${shotId} prompt rev ${String(pkg['prompt_rev'])} is not the deterministic assembly (§7); rebuild it`);
    // The exact body validated at build time, re-checked against the current verified schema.
    const body = buildRequestBody(model, { prompt: pkg['prompt'], ...stored.params });
    return { model, body, promptRev: pkg['prompt_rev'] as number };
  }

  // ================================================================ shot state (pipeline + reviews)

  /** Moves a shot along a permitted edge, recording history. Caller holds the transaction and saves. */
  private moveShot(projectId: string, _bundle: Bundle, shot: Versioned, to: ShotState, summary: string, bump = true): void {
    const from = shot['state'] as ShotState;
    if (from === to && to !== 'prompt_ready') return;
    if (!SHOT_EDGES[from]?.includes(to)) throw conflict('invalid_transition', `${shot.id} cannot move from ${from} to ${to}`);
    if (bump) this.bump(projectId, shot, `state ${from} -> ${to}: ${summary}`, 'pipeline');
    else shot.history[shot.history.length - 1]!.summary += `; state ${from} -> ${to}`;
    shot['state'] = to;
    this.bus.emit({ type: 'shot', projectId, shotId: shot.id, status: to });
  }

  /** Pipeline entry point (generation service). */
  pipelineShotState(projectId: string, shotId: string, to: ShotState, summary: string, extra: { approvedAttemptId?: string } = {}): void {
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      const shot = this.find(bundle, 'shots', shotId);
      this.moveShot(projectId, bundle, shot, to, summary);
      if (to === 'media_verified') this.moveShot(projectId, bundle, shot, 'creative_review', 'automatic after verification');
      if (extra.approvedAttemptId) shot['latest_verified_attempt'] = undefined;
      // §4 P11 is automatic: the first verified shot opens dailies review.
      if (to === 'media_verified' && bundle.project.state === 'in_generation') {
        bundle.project.state = 'dailies_review';
        this.snapshot(projectId, { ...bundle.project, rev: (this.row(projectId)['rev'] as number) } as Json & { id: string }, 'P11 automatic: first shot verified');
        this.bus.emit({ type: 'project', projectId, status: 'dailies_review' });
      }
      this.save(projectId, bundle, `pipeline ${shotId} -> ${to}`);
    });
  }

  shotState(projectId: string, shotId: string): { state: ShotState; stale: boolean; status: string } {
    const shot = this.find(this.bundle(projectId), 'shots', shotId);
    return { state: shot['state'] as ShotState, stale: Boolean(shot['continuity_stale']), status: shot.status ?? 'active' };
  }

  reviewShot(projectId: string, shotId: string, input: { decision: 'approved' | 'revision_requested' | 'rejected'; role: Role; attemptId: string; rubric?: Json; findings?: Json[]; notes?: string }): Json {
    let review: Json = {};
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      this.assertOpen(bundle);
      const shot = this.find(bundle, 'shots', shotId);
      if (shot['state'] !== 'creative_review') throw conflict('invalid_state', `${shotId} is ${String(shot['state'])}, not in creative review`);
      const findings: Any[] = (input.findings ?? []).map((f) => ({ scene_id: shot['scene_id'], shot_id: shotId, attempt_id: input.attemptId, resolved: false, ...f }));
      const blocking = findings.filter((f) => ['critical', 'major'].includes(String(f['severity'])) && !f['resolved']);
      const rubricFails = Object.entries(input.rubric ?? {}).filter(([, v]) => v === 'fail');
      if (input.decision === 'approved') {
        if (shot['continuity_stale']) throw conflict('stale', `${shotId} is continuity-stale; rebuild its prompt package or re-review after fixing ${JSON.stringify(shot['stale_causes'])}`);
        if (blocking.length) throw conflict('blocking_findings', 'Approval is blocked by critical or major findings');
        if (rubricFails.some(([k]) => ['identity', 'artifacts', 'technical'].includes(k))) throw conflict('blocking_findings', `Rubric failures block approval: ${rubricFails.map(([k]) => k).join(', ')}`);
        const attempt = this.db
          .prepare(`SELECT j.prompt_rev FROM generation_jobs j JOIN assets a ON a.attempt_id = j.attempt_id AND a.project_id = j.project_id WHERE j.project_id=? AND j.attempt_id=? AND j.shot_id=? AND a.verified=1`)
          .get(projectId, input.attemptId, shotId) as { prompt_rev: number } | undefined;
        if (!attempt) throw conflict('unverified', `${input.attemptId} has no verified media for ${shotId}`);
        const current = this.latestPrompt(bundle, shotId)?.['prompt_rev'];
        if (attempt.prompt_rev !== current) throw conflict('outdated_take', `${input.attemptId} was generated from prompt rev ${attempt.prompt_rev}, but ${shotId} is now at prompt rev ${String(current)}; approve a take of the current prompt`);
      }
      if (input.decision === 'revision_requested') {
        if (!findings.length) throw badRequest('finding_required', 'A revision request needs at least one finding');
        const vague = findings.filter((f) => String(f['correction'] ?? '').length < 15 || !REVISION_TOKENS.test(String(f['correction'])));
        if (vague.length) throw badRequest('vague_correction', 'Each correction must be at least 15 characters and name a prompt section or parameter (e.g. "lighting: key from camera left")');
      }
      review = {
        id: this.nextReviewId(bundle),
        kind: 'shot_dailies',
        target_id: shotId,
        target_rev: shot.rev,
        gate: null,
        reviewer: ACTOR,
        role: input.role,
        at: nowIso(),
        decision: input.decision,
        rubric: input.rubric ?? {},
        findings,
        notes: input.notes ?? '',
      };
      const errors = defSchemaErrors('review', review, '/reviews');
      if (errors.length) throw new AppError(422, 'schema_invalid', 'Review does not satisfy the contract', errors);
      bundle.reviews.push(review);
      this.moveShot(projectId, bundle, shot, input.decision, `${String(review['id'])} by ${input.role}`);
      if (input.decision === 'approved') shot['approved_attempt_id'] = input.attemptId;
      this.save(projectId, bundle, `review ${shotId} ${input.decision}`);
    });
    return review;
  }

  /** Rough-cut and final-QA reviews (§11.3, §11.4) target a render. */
  reviewRender(projectId: string, input: { kind: 'rough_cut' | 'final_qa'; targetId: string; decision: 'approved' | 'revision_requested' | 'rejected'; role: Role; findings?: Json[]; notes?: string }): Json {
    if (input.kind === 'final_qa' && input.role !== 'qa') throw badRequest('qa_only', 'Final QA is performed in the qa role, not by the creative director (§11.4)');
    let review: Json = {};
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      const render = this.db.prepare(`SELECT r.*, a.verified FROM renders r LEFT JOIN assets a ON a.id = r.asset_id WHERE r.id=? AND r.project_id=?`).get(input.targetId, projectId) as Any | undefined;
      if (!render || render['status'] !== 'completed' || render['verified'] !== 1) throw conflict('no_render', 'Review a completed, verified render');
      const findings = (input.findings ?? []).map((f) => ({ resolved: false, shot_id: null, ...f }));
      review = {
        id: this.nextReviewId(bundle),
        kind: input.kind,
        target_id: input.targetId,
        target_rev: 1,
        gate: null,
        reviewer: ACTOR,
        role: input.role,
        at: nowIso(),
        decision: input.decision,
        findings,
        notes: input.notes ?? '',
      };
      const errors = defSchemaErrors('review', review, '/reviews');
      if (errors.length) throw new AppError(422, 'schema_invalid', 'Review does not satisfy the contract', errors);
      bundle.reviews.push(review);
      this.save(projectId, bundle, `${input.kind} review ${input.targetId}`);
    });
    return review;
  }

  private nextReviewId(bundle: Bundle): string {
    const n = bundle.reviews.map((r) => Number(String(r['id']).slice(4))).filter(Number.isFinite);
    return `RVW-${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, '0')}`;
  }

  // ================================================================ project gates (§4)

  gateBlockers(projectId: string, to: MainProjectState): string[] {
    const r = this.row(projectId);
    const bundle = JSON.parse(r['bundle']) as Bundle;
    const screenplay = r['screenplay'] as string;
    const blockers: string[] = [];
    const add = (ok: unknown, msg: string) => {
      if (!ok) blockers.push(msg);
    };
    const active = <T extends Versioned>(xs: T[]) => xs.filter((x) => (x.status ?? 'active') === 'active');
    const scenes = active(bundle.scenes);
    const shots = active(bundle.shots);
    const refs = referenceErrors(bundle);
    const proj = bundle.project as Any;
    if (proj['illustrative'] && ['budget_requested', 'budget_approved', 'in_generation'].includes(to)) blockers.push('Illustrative example projects can never request budget or generate (§1.2)');

    blockers.push(...(this.ctx.openTasks?.(projectId) ?? []));
    switch (gateFor(to)) {
      case 'P2':
        add(proj['title'] && proj['runtime_target_s'] && (proj['genre'] ?? []).length && proj['audience'] && proj['visual_style'], 'Brief needs title, runtime target, genre, audience and visual style');
        add(typeof proj['budget_ceiling'] === 'number', 'Set budget_ceiling (may be 0)');
        break;
      case 'P3':
        add(String(proj['logline'] ?? '').trim(), 'Write the logline');
        add(String(proj['synopsis'] ?? '').trim(), 'Write the synopsis');
        break;
      case 'P4':
        add(scenes.length, 'Add at least one scene');
        for (const s of scenes) {
          add(((s['characters'] ?? []) as string[]).length, `${s.id}: list the characters in the scene`);
          add(screenplay.includes(`[${s.id}]`), `${s.id}: the screenplay must contain its heading tagged [${s.id}] (§12)`);
        }
        blockers.push(...refs.filter((e) => e.endsWith('(gate P4)')));
        break;
      case 'P5': {
        add(proj['style'], 'Define the project cinematic style block (§6.6)');
        blockers.push(...refs.filter((e) => !isGateOnly(e) && !e.startsWith('prompt')));
        for (const c of active(bundle.characters)) {
          const views = new Set(((c['reference_requests'] ?? []) as Any[]).map((x) => x['view']));
          for (const v of ['front', 'three_quarter', 'profile']) add(views.has(v), `${c.id}: needs a ${v} reference request (§6.1)`);
        }
        for (const p of active(bundle.props)) if (p['hero']) add(((p['reference_requests'] ?? []) as unknown[]).length, `${p.id}: hero props need a reference request (§6.3)`);
        break;
      }
      case 'P6':
        for (const s of scenes) add(shots.some((sh) => sh['scene_id'] === s.id), `${s.id}: needs at least one shot`);
        blockers.push(...refs.filter((e) => !e.endsWith('(gate P4)') && !e.startsWith('prompt')));
        break;
      case 'P7':
        for (const sh of shots) {
          const board = bundle.storyboard.written_boards.some((b) => b['shot_id'] === sh.id) || (bundle.storyboard.frames as Any[]).some((f) => f['shot_id'] === sh.id && f['source'] !== 'none');
          add(board, `${sh.id}: needs a written board or storyboard frame (§8)`);
          // Approved shots keep their approval through a reopen, as long as nothing made them stale.
          add(['prompt_ready', 'approved'].includes(String(sh['state'])) && this.latestPrompt(bundle, sh.id), `${sh.id}: needs a prompt package at prompt_ready (now ${String(sh['state'])})`);
          add(!sh['continuity_stale'], `${sh.id}: continuity stale; rebuild its prompt package`);
        }
        break;
      case 'P8':
        add(r['estimate'], 'Compute the generation estimate (§10)');
        break;
      case 'P9': {
        const b = this.ctx.budget(projectId);
        const est = r['estimate'] ? (JSON.parse(r['estimate']) as Estimate) : null;
        add(b.capCredits > 0, 'The Owner must approve a credit cap greater than zero');
        add(b.approvedNote.trim(), 'Record the Owner approval note (who, when, amount)');
        add(b.generationEnabled, 'Enable generation for this project in the Budget panel');
        if (est && !b.pilot) add(b.capCredits >= est.total_expected, `Approved cap ${b.capCredits} is below the expected estimate ${est.total_expected}; approve more or mark it a pilot subset`);
        if (est?.incomplete && !b.pilot) blockers.push('Estimate has unknown prices; approve an explicit capped pilot (§10) or enter costs');
        break;
      }
      case 'P10': {
        const p = this.ctx.pipelineReady();
        blockers.push(...p.problems);
        break;
      }
      case 'P11':
        add(shots.some((s) => ['media_verified', 'creative_review', 'approved', 'revision_requested'].includes(String(s['state']))), 'Automatic once the first shot is media_verified');
        break;
      case 'P12':
        for (const sh of shots) add(sh['state'] === 'approved', `${sh.id}: not approved (${String(sh['state'])})`);
        add(this.ctx.render(projectId, 'rough_cut'), 'Assemble a verified rough cut (Deliverables)');
        break;
      case 'P13': {
        const rc = this.ctx.render(projectId, 'rough_cut');
        const reviews = (bundle.reviews as Any[]).filter((rv) => rv['kind'] === 'rough_cut' && rc && rv['target_id'] === rc.id);
        add(reviews.some((rv) => rv['decision'] === 'approved'), 'Record an approved rough-cut review of the latest rough cut (§11.3)');
        const open = reviews.flatMap((rv) => rv['findings'] as Any[]).filter((f) => ['critical', 'major'].includes(f['severity']) && !f['resolved']);
        add(!open.length, `${open.length} open critical/major rough-cut findings`);
        break;
      }
      case 'P14':
        add(this.ctx.render(projectId, 'final'), 'Render and verify the final export (Deliverables)');
        break;
      case 'P15': {
        const fin = this.ctx.render(projectId, 'final');
        const reviews = (bundle.reviews as Any[]).filter((rv) => rv['kind'] === 'final_qa' && fin && rv['target_id'] === fin.id);
        add(reviews.some((rv) => rv['decision'] === 'approved' && rv['role'] === 'qa'), 'QA must approve the exact final export (§11.4)');
        // Every review here comes from the single Owner login (reviewer 'owner').
        if (!reviews.some((rv) => rv['decision'] === 'approved' && rv['role'] === 'qa' && rv['reviewer'] !== ACTOR)) blockers.push(NO_INDEPENDENT_QA);
        const open = reviews.flatMap((rv) => rv['findings'] as Any[]).filter((f) => ['critical', 'major'].includes(f['severity']) && !f['resolved']);
        add(!open.length, `${open.length} open critical/major QA findings`);
        break;
      }
      default:
        break;
    }
    return blockers;
  }

  transition(projectId: string, input: TransitionInput): ProjectView {
    transaction(this.db, () => {
      const r = this.row(projectId);
      const bundle = JSON.parse(r['bundle']) as Bundle;
      const current = bundle.project.state as ProjectState;
      const reason = (input.reason ?? '').trim();
      if (current === 'cancelled' || current === 'released') throw conflict('project_closed', `Project is ${current}`);

      if (input.to === 'on_hold') {
        if (!reason) throw badRequest('reason_required', 'Give a reason for putting the project on hold');
        this.db.prepare('UPDATE projects SET held_from=? WHERE id=?').run(current, projectId);
        this.setState(projectId, bundle, 'on_hold', `on hold: ${reason}`);
        return;
      }
      if (input.to === 'cancelled') {
        if (!reason) throw badRequest('reason_required', 'Give a reason for cancelling');
        this.ctx.cancelOpenJobs(projectId);
        this.setState(projectId, bundle, 'cancelled', `cancelled: ${reason}`);
        return;
      }
      if (current === 'on_hold') {
        if (input.to !== r['held_from']) throw conflict('invalid_transition', `Resume to the exact prior state ${String(r['held_from'])}`);
        this.db.prepare('UPDATE projects SET held_from=NULL WHERE id=?').run(projectId);
        this.setState(projectId, bundle, input.to, `resumed${reason ? `: ${reason}` : ''}`);
        return;
      }
      const next = nextProjectState(current);
      if (input.to !== next) {
        throw conflict('invalid_transition', `From ${current} the next state is ${String(next)}; backward moves use reopen`, { next });
      }
      const gate = gateFor(next);
      if (input.ownerOverride && gate !== 'P15') throw badRequest('override_scope', 'An Owner override only applies to the release gate P15');
      const approvers = GATE_APPROVERS[gate];
      if (approvers === 'automatic') throw conflict('automatic_gate', `${gate} happens automatically when the first shot is media_verified`);
      const roles = new Set(input.roles ?? []);
      const missing = (approvers ?? []).filter((role) => !roles.has(role));
      if (missing.length) throw conflict('approval_required', `${gate} needs approval in role(s): ${missing.join(', ')}`);
      if (gate === 'P14') {
        const a = input.attestations ?? {};
        const lacking = (['mix', 'subtitles', 'titles', 'credits'] as const).filter((k) => !a[k]);
        if (lacking.length) throw conflict('attestation_required', `P14 requires the executive producer to confirm final ${lacking.join(', ')} are rendered and verified`);
      }
      const override = gate === 'P15' && input.ownerOverride === true;
      if (override && !reason) throw badRequest('reason_required', 'An Owner release override needs a reason');
      const blockers = this.gateBlockers(projectId, next).filter((b) => !(override && b === NO_INDEPENDENT_QA));
      if (blockers.length) throw new AppError(409, 'gate_blocked', `${gate} (${current} -> ${next}) is blocked`, blockers);

      for (const role of approvers ?? []) {
        bundle.reviews.push({
          id: this.nextReviewId(bundle),
          kind: 'gate',
          target_id: projectId,
          target_rev: r['rev'],
          gate,
          reviewer: ACTOR,
          role,
          at: nowIso(),
          decision: 'approved',
          findings: [],
          notes: override ? `OWNER OVERRIDE, not independent QA: ${reason}` : reason,
        });
      }
      if (override) {
        this.db.prepare("UPDATE projects SET release_basis='owner_override' WHERE id=?").run(projectId);
        audit(this.db, 'release.owner_override', projectId, reason);
      }
      for (const group of GATE_LOCKS[gate] ?? []) this.lockGroup(bundle, group, gate);
      if (gate === 'P8' || gate === 'P9') void 0;
      this.setState(projectId, bundle, next, `${gate} passed${reason ? `: ${reason}` : ''}`);
    });
    return this.getProject(projectId);
  }

  /** §3.2 reopen: back to an earlier state with a reason; unlocks later gates' locks. */
  reopen(projectId: string, to: MainProjectState, reason: string, role: Role): ProjectView {
    if (!reason.trim()) throw badRequest('reason_required', 'Reopening requires a reason');
    transaction(this.db, () => {
      const bundle = this.bundle(projectId);
      const current = bundle.project.state as ProjectState;
      if (!reopenTargets(current).includes(to)) throw conflict('invalid_reopen', `Cannot reopen ${current} to ${to}`, { allowed: reopenTargets(current) });
      const keepUpTo = gateNumber(gateFor(to));
      const unlock = (e: Versioned) => {
        if (e.lock && gateNumber(e.lock.gate) > keepUpTo) {
          this.bump(projectId, e, `reopened (${role}): ${reason}`);
          e.lock = null;
        }
      };
      for (const col of ['characters', 'costumes', 'voices', 'props', 'environments', 'scenes', 'shots'] as EntityCollection[]) this.list(bundle, col).forEach(unlock);
      // Every render and render review made before this reopen stops counting for gates P12-P15.
      this.db.prepare('UPDATE projects SET reopen_epoch = reopen_epoch + 1 WHERE id=?').run(projectId);
      if (PROJECT_STATES.indexOf(to) < PROJECT_STATES.indexOf('budget_approved')) {
        this.db.prepare('UPDATE projects SET estimate=NULL WHERE id=?').run(projectId);
      }
      this.setState(projectId, bundle, to, `reopened by ${role}: ${reason}`);
    });
    return this.getProject(projectId);
  }

  private lockGroup(bundle: Bundle, group: 'scenes' | 'bible' | 'shots', gate: string): void {
    const cols: EntityCollection[] = group === 'bible' ? ['characters', 'costumes', 'voices', 'props', 'environments'] : [group];
    const lock = { locked_at: nowIso(), locked_by: ACTOR, gate };
    for (const c of cols) for (const e of this.list(bundle, c)) if ((e.status ?? 'active') === 'active') e.lock = lock;
  }

  private setState(projectId: string, bundle: Bundle, to: ProjectState, summary: string): void {
    const r = this.row(projectId);
    this.snapshot(projectId, { ...bundle.project, rev: r['rev'] } as Json & { id: string }, summary);
    bundle.project.state = to;
    this.save(projectId, bundle, summary);
    audit(this.db, 'project.state', projectId, summary);
    this.bus.emit({ type: 'project', projectId, status: to });
  }

  // ================================================================ estimate (§10)

  computeEstimate(projectId: string, costs: Map<string, number>, creditUnit = 'credits'): Estimate {
    const bundle = this.bundle(projectId);
    const maxAttempts = bundle.project.max_attempts ?? 3;
    const expectedAttempts = 2;
    const lines: EstimateLine[] = [];
    for (const shot of bundle.shots.filter((s) => (s.status ?? 'active') === 'active')) {
      const pkg = this.latestPrompt(bundle, shot.id);
      const modelId = ((pkg?.['model'] as { model_id?: string } | null)?.model_id ?? null) ?? (shot['preferred_model'] as string | null) ?? autoModel(String(shot['generation_kind']));
      let units = 0;
      let unitCost: number | null = null;
      if (modelId) {
        const model = CATALOG.models.find((m) => m.id === modelId);
        if (model) {
          units = costUnits(model, { [model.durationField ?? 'duration']: (shot['camera'] as Any)['duration_s'], batch_size: 1 });
          const c = costs.get(model.id);
          unitCost = c === undefined ? null : ceilCredits(c * units);
        }
      }
      lines.push({
        shot_id: shot.id,
        scene_id: String(shot['scene_id']),
        model: modelId,
        units,
        unit_cost: unitCost,
        expected: unitCost === null ? null : ceilCredits(unitCost * expectedAttempts),
        ceiling: unitCost === null ? null : ceilCredits(unitCost * maxAttempts),
      });
    }
    const sum = (xs: (number | null)[]) => fromCenti(xs.reduce<number>((a, b) => a + toCenti(b ?? 0), 0));
    const sceneIds = [...new Set(lines.map((l) => l.scene_id))];
    const estimate: Estimate = {
      computed_at: nowIso(),
      catalog_snapshot_date: CATALOG.verifiedAt,
      credit_unit: creditUnit,
      expected_attempts: expectedAttempts,
      max_attempts: maxAttempts,
      lines,
      total_expected: sum(lines.map((l) => l.expected)),
      total_ceiling: sum(lines.map((l) => l.ceiling)),
      incomplete: lines.some((l) => l.unit_cost === null),
      scenes: sceneIds.map((sid) => {
        const ls = lines.filter((l) => l.scene_id === sid);
        return { scene_id: sid, expected: sum(ls.map((l) => l.expected)), ceiling: sum(ls.map((l) => l.ceiling)), incomplete: ls.some((l) => l.unit_cost === null) };
      }),
    };
    this.db.prepare('UPDATE projects SET estimate=?, updated_at=? WHERE id=?').run(JSON.stringify(estimate), nowIso(), projectId);
    audit(this.db, 'estimate.compute', projectId, { total_expected: estimate.total_expected, incomplete: estimate.incomplete });
    return estimate;
  }

  getProjectState(projectId: string): ProjectState {
    return this.row(projectId)['state'] as ProjectState;
  }

  isGenerationState(projectId: string): boolean {
    return GENERATION_STATES.includes(this.row(projectId)['state'] as ProjectState);
  }

  maxAttempts(projectId: string): number {
    return this.bundle(projectId).project.max_attempts ?? 3;
  }
}

// ================================================================ helpers

const examples: Record<EntityCollection, string> = {
  characters: 'CHR-MARA',
  costumes: 'CST-MARA-01',
  voices: 'VOC-MARA',
  props: 'PRP-BRASS-KEY',
  environments: 'ENV-LAMP-ROOM',
  scenes: 'SC010',
  shots: 'SC010-SH010',
};

const pad3 = (n: number) => String(n).padStart(3, '0');

/** Next free code in steps of 10 (§2). */
function nextCode(used: Set<string>, make: (n: number) => string): string {
  for (let n = 10; n <= 990; n += 10) if (!used.has(make(n))) {
    const later = [...used].some((u) => {
      for (let m = n + 10; m <= 990; m += 10) if (u === make(m)) return true;
      return false;
    });
    if (!later) return make(n);
  }
  throw conflict('ids_exhausted', 'No free code left; insert with an explicit ID (e.g. SC015 or SC015A)');
}

function nextSeq(used: Set<string>, make: (n: number) => string): string {
  for (let n = 1; n <= 99; n++) if (!used.has(make(n))) return make(n);
  throw conflict('ids_exhausted', 'No free costume number left');
}

export function projectIdFromTitle(title: string): string {
  const token = title
    .normalize('NFKD')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-$/, '');
  return `PRJ-${token || 'UNTITLED'}`;
}

/** §7 model selection among verified catalog models for a generation kind. */
export function autoModel(kind: string): string | null {
  const want = kind === 'text_to_image' ? 'image' : 'video';
  const m = CATALOG.models.find((x) => x.kind === want && (kind !== 'image_to_video' || 'image_url' in x.fields) && (kind !== 'text_to_video' || !('image_url' in x.fields)));
  return m?.id ?? null;
}

/** Maps a prompt package onto the model's documented request fields; unknown fields are never sent. */
function requestBodyFor(model: CatalogModel, bundle: Bundle, shot: Json, assembled: { prompt: string; negative_prompt: string | null }): Record<string, unknown> {
  const cam = shot['camera'] as Any;
  const want = { text_to_image: 'image', text_to_video: 'video', image_to_video: 'video' }[String(shot['generation_kind'])];
  if (model.kind !== want) throw badRequest('model_kind', `${model.name} produces ${model.kind}, but the shot needs ${String(shot['generation_kind'])}`);
  const params: Record<string, unknown> = { prompt: assembled.prompt };
  const durField = model.fields['duration'];
  if (durField) {
    const d = cam['duration_s'] as number;
    if (durField.max !== undefined && d > durField.max) throw conflict('split_shot', `${String(shot['id'])}: ${d}s exceeds ${model.name}'s maximum ${durField.max}s; split the shot at the creative stage (§7)`);
    if (durField.enum && !durField.enum.includes(d)) throw conflict('duration_unsupported', `${model.name} supports durations ${durField.enum.join(', ')}s; adjust the shot duration`);
    params['duration'] = d;
  }
  const ar = model.fields['aspect_ratio'];
  const style = bundle.project.style;
  if (ar && style?.aspect_ratio) {
    if (ar.enum && !ar.enum.includes(style.aspect_ratio)) throw conflict('aspect_unsupported', `${model.name} does not support aspect ratio ${style.aspect_ratio}`);
    params['aspect_ratio'] = style.aspect_ratio;
  }
  if (assembled.negative_prompt && model.fields['negative_prompt']) params['negative_prompt'] = assembled.negative_prompt;
  if (model.fields['image_url']) {
    throw conflict(
      'start_frame_unavailable',
      `${model.name} needs a public https start-frame URL. Uploading storyboard frames to Higgsfield is not implemented yet (file-upload API not verified); use a text-to-video model or wait for that integration.`,
    );
  }
  const prompt = params['prompt'] as string;
  const max = model.fields['prompt']?.maxLength;
  if (max && prompt.length > max) {
    throw conflict('prompt_too_long', `Assembled prompt is ${prompt.length} characters; ${model.name} allows ${max}. Shorten the longest sections (anchors, action, environment) — prompts are never truncated (§7)`);
  }
  return buildRequestBody(model, params);
}
