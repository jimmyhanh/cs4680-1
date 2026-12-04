import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { CreativeService } from '../creative/service.js';
import { nowIso, transaction, type Db } from '../db/database.js';
import type { HerdrAdapter } from '../integrations/herdr.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import type { EventBus } from '../lib/events.js';

/**
 * Studio task dispatch to the Herdr agent team.
 *
 * A task is a fixed kind with a fixed registered role (never a free-form command). The server writes
 * a task pack (TASK.md + context.json) to local storage, verifies the role's live agent metadata,
 * and sends ONE server-built notice with `hc send --if idle` (never --force). Every delivery outcome
 * is persisted as a receipt. An ambiguous delivery is never retried automatically; only the Owner
 * can resend it, explicitly. The agent's result.json is imported only through a kind-specific
 * validator, and nothing reaches the project until the Owner approves the imported artifact.
 * Open tasks block the project's next gate.
 */

export const TASK_KINDS = {
  story_development: {
    title: 'Logline and synopsis',
    role: 'Creative Director',
    states: ['draft', 'brief_approved'],
    result: z.object({ logline: z.string().trim().min(10).max(400), synopsis: z.string().trim().min(50).max(4000) }).strict(),
    resultDoc: '{ "logline": "<10-400 characters>", "synopsis": "<50-4000 characters>" }',
  },
  screenplay: {
    title: 'Screenplay draft',
    role: 'Creative Director',
    states: ['screenplay_draft'],
    result: z
      .object({ screenplay: z.string().min(200).max(200_000).refine((s) => ![...s].some((c) => c.charCodeAt(0) < 32 && !['\t', '\n', '\r'].includes(c)), 'control characters are not allowed') })
      .strict(),
    resultDoc: '{ "screenplay": "<the full screenplay; tag each scene heading with its scene ID, e.g. [SC010]>" }',
  },
} as const;
export type TaskKind = keyof typeof TASK_KINDS;

export type TaskStatus = 'created' | 'delivered' | 'refused' | 'ambiguous' | 'imported' | 'approved' | 'rejected' | 'cancelled';
const OPEN: TaskStatus[] = ['created', 'delivered', 'refused', 'ambiguous', 'imported'];

export interface Receipt {
  at: string;
  outcome: 'delivered' | 'refused' | 'ambiguous' | 'target_rejected' | 'marked_delivered';
  address: string | null;
  detail: string;
}

export interface StudioTask {
  id: string;
  projectId: string;
  kind: TaskKind;
  title: string;
  role: string;
  stage: string;
  instructions: string;
  status: TaskStatus;
  packDir: string;
  receipts: Receipt[];
  artifact: unknown;
  importErrors: string[];
  decisionNote: string;
  createdAt: string;
  updatedAt: string;
}

const MAX_RESULT_BYTES = 1_000_000;

export class TaskService {
  constructor(
    private readonly db: Db,
    private readonly creative: CreativeService,
    private readonly herdr: HerdrAdapter,
    private readonly bus: EventBus,
    private readonly tasksDir: string,
  ) {}

  /** Why dispatch is unavailable, or null. Shown in the UI as an explicit blocker. */
  blocker(): string | null {
    if (!this.herdr.available) return `Agent dispatch unavailable: ${this.herdr.unavailableReason || 'Herdr is not configured'}`;
    return null;
  }

  kinds() {
    return Object.entries(TASK_KINDS).map(([kind, k]) => ({ kind, title: k.title, role: k.role, states: [...k.states], registered: this.herdr.roles.includes(k.role) }));
  }

  list(projectId: string): StudioTask[] {
    return (this.db.prepare('SELECT * FROM agent_tasks WHERE project_id=? ORDER BY created_at DESC').all(projectId) as Record<string, unknown>[]).map(map);
  }

  get(projectId: string, id: string): StudioTask {
    const r = this.db.prepare('SELECT * FROM agent_tasks WHERE id=? AND project_id=?').get(id, projectId) as Record<string, unknown> | undefined;
    if (!r) throw notFound('Task');
    return map(r);
  }

  /** Open tasks block the next gate until their artifact is approved, rejected or the task cancelled. */
  gateBlockers(projectId: string): string[] {
    return this.list(projectId)
      .filter((t) => OPEN.includes(t.status))
      .map((t) => `Agent task ${t.id} (${t.title}, ${t.role}) is ${t.status}: import and approve or reject its result, or cancel it`);
  }

  create(projectId: string, kind: TaskKind, instructions: string): StudioTask {
    const spec = TASK_KINDS[kind];
    if (!spec) throw badRequest('invalid_kind', 'Unknown task kind');
    const project = this.creative.getProject(projectId);
    if (!(spec.states as readonly string[]).includes(project.state)) throw conflict('invalid_state', `${spec.title} tasks are for projects in ${spec.states.join(' or ')} (now ${project.state})`);
    if (!this.herdr.roles.includes(spec.role)) throw conflict('role_unregistered', `${spec.role} is not in the studio registry`);
    const open = this.list(projectId).find((t) => t.kind === kind && OPEN.includes(t.status));
    if (open) throw conflict('task_open', `Task ${open.id} (${spec.title}) is still open`);
    const id = `tsk_${crypto.randomBytes(6).toString('hex')}`;
    const packDir = path.join(this.tasksDir, projectId, id);
    fs.mkdirSync(packDir, { recursive: true });
    const context = {
      project: { id: project.id, title: project.title, state: project.state, brief: project.bundle.project },
      scenes: project.bundle.scenes.filter((s) => (s.status ?? 'active') === 'active').map((s) => ({ id: s.id, heading: s['heading'], summary: s['summary'] })),
      screenplay: project.screenplay,
    };
    fs.writeFileSync(path.join(packDir, 'context.json'), JSON.stringify(context, null, 2));
    fs.writeFileSync(
      path.join(packDir, 'TASK.md'),
      [
        `# AI Cinema Studio task ${id}: ${spec.title}`,
        '',
        `- Project: ${project.id} (${project.title}), stage ${project.state}`,
        `- Assigned role: ${spec.role}`,
        `- Context: context.json in this folder (brief, scenes, current screenplay).`,
        '',
        '## Deliverable',
        '',
        `Write \`result.json\` in this folder, exactly this shape and nothing else:`,
        '',
        '```json',
        spec.resultDoc,
        '```',
        '',
        'The Owner reviews and approves it in the studio before it changes the project.',
        'Do not call any paid service, do not spend credits, and do not change files outside this folder.',
        '',
        '## Owner instructions (verbatim)',
        '',
        instructions.trim() ? instructions.trim() : '(none)',
        '',
      ].join('\n'),
    );
    const now = nowIso();
    this.db
      .prepare(`INSERT INTO agent_tasks (id, project_id, kind, role, stage, instructions, status, pack_dir, receipts, created_at, updated_at) VALUES (?,?,?,?,?,?, 'created', ?, '[]', ?, ?)`)
      .run(id, projectId, kind, spec.role, project.state, instructions, packDir, now, now);
    audit(this.db, 'task.create', projectId, { id, kind, role: spec.role });
    this.emit(projectId, id, 'created');
    return this.get(projectId, id);
  }

  /**
   * Delivers the task notice. First delivery, or a retry after a refusal, needs nothing more; a task
   * whose earlier delivery was ambiguous is resent only with `confirmResend` (the Owner's decision).
   */
  async deliver(projectId: string, id: string, opts: { confirmResend?: boolean } = {}): Promise<StudioTask> {
    const task = this.get(projectId, id);
    if (!['created', 'refused', 'ambiguous'].includes(task.status)) throw conflict('invalid_state', `Task ${id} is ${task.status}`);
    if (task.status === 'ambiguous' && !opts.confirmResend) {
      throw conflict('ambiguous_delivery', 'The last delivery may have reached the agent. Check the agent first; resend only by confirming explicitly');
    }
    const blocker = this.blocker();
    if (blocker) throw conflict('herdr_unavailable', blocker);
    const target = await this.herdr.checkTarget(task.role);
    if (!target.ok) {
      this.receipt(task, { outcome: 'target_rejected', address: this.herdr.addressFor(task.role), detail: target.reason }, task.status === 'ambiguous' ? 'ambiguous' : 'refused');
      return this.get(projectId, id);
    }
    // Claim the delivery atomically so two clicks cannot send twice.
    const claimed = transaction(this.db, () => {
      const cur = this.get(projectId, id);
      if (cur.status !== task.status) return false;
      this.db.prepare("UPDATE agent_tasks SET status='ambiguous', updated_at=? WHERE id=?").run(nowIso(), id);
      return true;
    });
    if (!claimed) throw conflict('concurrent', 'Another delivery of this task is in progress');
    const notice = `[AI Cinema Studio] Task ${id} for ${task.role}: read ${path.join(task.packDir, 'TASK.md')} and write ${path.join(task.packDir, 'result.json')} as it describes.`;
    const sent = await this.herdr.sendTaskNotice(target.address, notice);
    const next: TaskStatus = sent.outcome === 'delivered' ? 'delivered' : sent.outcome === 'refused' ? 'refused' : 'ambiguous';
    this.receipt(task, { outcome: sent.outcome, address: target.address, detail: sent.detail }, next);
    return this.get(projectId, id);
  }

  /** After checking the agent, the Owner can record that an ambiguous delivery did arrive. */
  markDelivered(projectId: string, id: string, note: string): StudioTask {
    const task = this.get(projectId, id);
    if (task.status !== 'ambiguous') throw conflict('invalid_state', 'Only an ambiguous delivery can be marked delivered');
    if (!note.trim()) throw badRequest('reason_required', 'Say how the delivery was confirmed');
    this.receipt(task, { outcome: 'marked_delivered', address: this.herdr.addressFor(task.role), detail: `Owner: ${note.slice(0, 300)}` }, 'delivered');
    return this.get(projectId, id);
  }

  /** Reads result.json from the task pack and validates it for the task kind. Nothing is applied. */
  importResult(projectId: string, id: string): StudioTask {
    const task = this.get(projectId, id);
    if (!['delivered', 'imported'].includes(task.status)) throw conflict('invalid_state', `Task ${id} is ${task.status}; import follows a confirmed delivery`);
    const file = path.join(task.packDir, 'result.json');
    let st: fs.Stats;
    try {
      st = fs.lstatSync(file);
    } catch {
      throw conflict('no_result', `No result.json yet in the task pack (${task.packDir})`);
    }
    if (!st.isFile()) throw conflict('invalid_result', 'result.json must be a regular file (links are refused)');
    if (fs.realpathSync(file) !== path.join(fs.realpathSync(task.packDir), 'result.json')) throw conflict('invalid_result', 'result.json resolves outside the task pack');
    if (st.size > MAX_RESULT_BYTES) throw conflict('invalid_result', `result.json is larger than ${MAX_RESULT_BYTES} bytes`);
    let errors: string[] = [];
    let artifact: unknown = null;
    try {
      const parsed = TASK_KINDS[task.kind].result.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
      if (parsed.success) artifact = parsed.data;
      else errors = parsed.error.issues.map((i) => `${i.path.join('.') || 'result'}: ${i.message}`);
    } catch (err) {
      errors = [`result.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`];
    }
    if (!errors.length && task.kind === 'screenplay') {
      const text = (artifact as { screenplay: string }).screenplay;
      const missing = this.creative.getProject(projectId).bundle.scenes.filter((s) => (s.status ?? 'active') === 'active' && !text.includes(`[${s.id}]`)).map((s) => s.id);
      if (missing.length) errors.push(`screenplay is missing scene headings tagged ${missing.map((m) => `[${m}]`).join(', ')}`);
    }
    this.db
      .prepare('UPDATE agent_tasks SET status=?, artifact=?, import_errors=?, updated_at=? WHERE id=?')
      .run(errors.length ? task.status : 'imported', errors.length ? null : JSON.stringify(artifact), JSON.stringify(errors), nowIso(), id);
    audit(this.db, 'task.import', projectId, { id, ok: !errors.length, errors });
    this.emit(projectId, id, errors.length ? 'import_failed' : 'imported');
    return this.get(projectId, id);
  }

  /** The Owner approves (applies) or rejects an imported artifact. */
  decide(projectId: string, id: string, decision: 'approved' | 'rejected', note: string): StudioTask {
    const task = this.get(projectId, id);
    if (task.status !== 'imported') throw conflict('invalid_state', `Task ${id} is ${task.status}; only an imported, validated result can be decided`);
    if (decision === 'approved') {
      const project = this.creative.getProject(projectId);
      if (project.state !== task.stage) throw conflict('stage_moved', `The project moved from ${task.stage} to ${project.state} since this task was created; reject it and create a new one`);
      if (task.kind === 'story_development') {
        const a = task.artifact as { logline: string; synopsis: string };
        this.creative.updateBrief(projectId, { logline: a.logline, synopsis: a.synopsis }, project.rev);
      } else {
        this.creative.updateScreenplay(projectId, (task.artifact as { screenplay: string }).screenplay, project.screenplayRev);
      }
    }
    this.db.prepare('UPDATE agent_tasks SET status=?, decision_note=?, updated_at=? WHERE id=?').run(decision, note.slice(0, 1000), nowIso(), id);
    audit(this.db, `task.${decision}`, projectId, { id, kind: task.kind, role: task.role, note });
    this.emit(projectId, id, decision);
    return this.get(projectId, id);
  }

  cancel(projectId: string, id: string, note: string): StudioTask {
    const task = this.get(projectId, id);
    if (!OPEN.includes(task.status)) throw conflict('invalid_state', `Task ${id} is ${task.status}`);
    this.db.prepare("UPDATE agent_tasks SET status='cancelled', decision_note=?, updated_at=? WHERE id=?").run(note.slice(0, 1000), nowIso(), id);
    audit(this.db, 'task.cancel', projectId, { id, note });
    this.emit(projectId, id, 'cancelled');
    return this.get(projectId, id);
  }

  private receipt(task: StudioTask, r: Omit<Receipt, 'at'>, status: TaskStatus): void {
    const receipts = [...this.get(task.projectId, task.id).receipts, { at: nowIso(), ...r }];
    this.db.prepare('UPDATE agent_tasks SET status=?, receipts=?, updated_at=? WHERE id=?').run(status, JSON.stringify(receipts), nowIso(), task.id);
    audit(this.db, `task.delivery.${r.outcome}`, task.projectId, { id: task.id, address: r.address, detail: r.detail });
    this.emit(task.projectId, task.id, status);
  }

  private emit(projectId: string, taskId: string, status: string): void {
    this.bus.emit({ type: 'task', projectId, taskId, status });
  }
}

function map(r: Record<string, unknown>): StudioTask {
  const kind = r['kind'] as TaskKind;
  return {
    id: r['id'] as string,
    projectId: r['project_id'] as string,
    kind,
    title: TASK_KINDS[kind]?.title ?? kind,
    role: r['role'] as string,
    stage: r['stage'] as string,
    instructions: r['instructions'] as string,
    status: r['status'] as TaskStatus,
    packDir: r['pack_dir'] as string,
    receipts: JSON.parse((r['receipts'] as string) || '[]') as Receipt[],
    artifact: r['artifact'] ? (JSON.parse(r['artifact'] as string) as unknown) : null,
    importErrors: JSON.parse((r['import_errors'] as string) || '[]') as string[],
    decisionNote: (r['decision_note'] as string) ?? '',
    createdAt: r['created_at'] as string,
    updatedAt: r['updated_at'] as string,
  };
}
