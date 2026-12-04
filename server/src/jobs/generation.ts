import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nowIso, transaction, type Db } from '../db/database.js';
import type { CreativeService } from '../creative/service.js';
import type { ShotState } from '../creative/states.js';
import { ProviderError, type GenerationProvider } from '../higgsfield/client.js';
import { mockSvg } from '../higgsfield/mock.js';
import type { MediaPort, MediaKind } from '../integrations/media-port.js';
import { audit } from '../lib/audit.js';
import { AppError, conflict, notFound } from '../lib/errors.js';
import type { EventBus } from '../lib/events.js';
import { newId } from '../lib/ids.js';
import type { BudgetService } from '../services/budget.js';

/**
 * The single path to paid generation (AGENTS.md). Every attempt:
 *  1. passes project-state, shot-state, attempt-limit, provider, media and budget checks and is
 *     inserted with its reservation inside one BEGIN IMMEDIATE transaction;
 *  2. is persisted with its Idempotency-Key (project:shot:attempt:prompt_rev) BEFORE submission;
 *  3. increments submit_attempts in the database BEFORE each network call, so a crash mid-call
 *     is recovered as needs_reconciliation, never silently resubmitted;
 *  4. retries automatically only failures that certainly never reached the provider, at most
 *     max_submit_attempts times; ambiguous failures stop for status lookup or a human decision.
 */

export type JobStatus =
  | 'pending'
  | 'submitting'
  | 'queued'
  | 'in_progress'
  | 'downloading'
  | 'needs_reconciliation'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'nsfw'
  | 'abandoned'
  | 'not_submitted'
  | 'rejected';

export const OPEN_STATUSES: JobStatus[] = ['pending', 'submitting', 'queued', 'in_progress', 'downloading', 'needs_reconciliation'];
/** Attempts that count toward a shot's max_attempts (everything that may have reached the provider). */
const COUNTED = "status NOT IN ('not_submitted')";

export interface Job {
  id: string;
  projectId: string;
  shotId: string;
  attemptId: string;
  promptRev: number;
  kind: string;
  modelId: string;
  modelPath: string;
  requestBody: Record<string, unknown>;
  idempotencyKey: string;
  providerRequestId: string | null;
  outputUrls: string[];
  status: JobStatus;
  submitAttempts: number;
  maxSubmitAttempts: number;
  pollFailures: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  estimatedCredits: number;
  isMock: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

type Row = Record<string, unknown>;

function mapJob(r: Row): Job {
  return {
    id: r['id'] as string,
    projectId: r['project_id'] as string,
    shotId: r['shot_id'] as string,
    attemptId: r['attempt_id'] as string,
    promptRev: r['prompt_rev'] as number,
    kind: r['kind'] as string,
    modelId: r['model_id'] as string,
    modelPath: r['model_path'] as string,
    requestBody: JSON.parse(r['request_body'] as string) as Record<string, unknown>,
    idempotencyKey: r['idempotency_key'] as string,
    providerRequestId: (r['provider_request_id'] as string | null) ?? null,
    outputUrls: JSON.parse((r['output_urls'] as string) || '[]') as string[],
    status: r['status'] as JobStatus,
    submitAttempts: r['submit_attempts'] as number,
    maxSubmitAttempts: r['max_submit_attempts'] as number,
    pollFailures: r['poll_failures'] as number,
    nextAttemptAt: (r['next_attempt_at'] as string | null) ?? null,
    lastError: (r['last_error'] as string | null) ?? null,
    estimatedCredits: r['estimated_credits'] as number,
    isMock: r['is_mock'] === 1,
    createdAt: r['created_at'] as string,
    updatedAt: r['updated_at'] as string,
    completedAt: (r['completed_at'] as string | null) ?? null,
  };
}

export interface GenerationOptions {
  mediaDir: string;
  maxDownloadBytes?: number;
  /** Poll failures tolerated before a job is parked for reconciliation. */
  maxPollFailures?: number;
  /** Polls after which a still-running job is parked for reconciliation (application timeout). */
  maxPollAgeMs?: number;
  now?: () => number;
}

export class GenerationService {
  private readonly maxDownloadBytes: number;
  private readonly maxPollFailures: number;
  private readonly maxPollAgeMs: number;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private readonly db: Db,
    private readonly creative: CreativeService,
    private readonly budget: BudgetService,
    private readonly provider: GenerationProvider,
    private readonly media: MediaPort,
    private readonly bus: EventBus,
    private readonly opts: GenerationOptions,
  ) {
    this.maxDownloadBytes = opts.maxDownloadBytes ?? 2 * 1024 * 1024 * 1024;
    this.maxPollFailures = opts.maxPollFailures ?? 30;
    this.maxPollAgeMs = opts.maxPollAgeMs ?? 3 * 60 * 60 * 1000;
    this.now = opts.now ?? Date.now;
  }

  // ------------------------------------------------------------------ readiness

  /** Concrete blockers for paid generation, shown in Settings and enforced at P10 and per attempt. */
  readiness(): { ok: boolean; problems: string[]; mode: string } {
    const problems: string[] = [];
    if (this.provider.mode === 'disabled') problems.push('Higgsfield integration is disabled (HIGGSFIELD_MODE=disabled); no credentials or approved budget are configured');
    if (this.provider.mode === 'mock') problems.push('Higgsfield is in DEVELOPMENT MOCK mode: attempts produce labelled placeholder cards, never real media');
    if (this.provider.mode !== 'mock' && !this.media.available) problems.push(`Media verification unavailable: ${this.media.reason}`);
    return { ok: this.provider.mode === 'live' && this.media.available, problems, mode: this.provider.mode };
  }

  // ------------------------------------------------------------------ queries

  get(jobId: string): Job & { events: Row[] } {
    const row = this.db.prepare('SELECT * FROM generation_jobs WHERE id=?').get(jobId) as Row | undefined;
    if (!row) throw notFound('Generation attempt');
    const events = this.db.prepare('SELECT at, status, message FROM job_events WHERE job_id=? ORDER BY id').all(jobId) as Row[];
    return { ...mapJob(row), events };
  }

  list(filter: { projectId?: string; shotId?: string; open?: boolean } = {}): Job[] {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.projectId) {
      where.push('project_id=?');
      args.push(filter.projectId);
    }
    if (filter.shotId) {
      where.push('shot_id=?');
      args.push(filter.shotId);
    }
    if (filter.open) where.push(`status IN (${OPEN_STATUSES.map((s) => `'${s}'`).join(',')})`);
    const sql = `SELECT * FROM generation_jobs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 500`;
    return (this.db.prepare(sql).all(...args) as Row[]).map(mapJob);
  }

  // ------------------------------------------------------------------ request

  requestAttempt(projectId: string, shotId: string): Job {
    const job = transaction(this.db, () => {
      if (!this.creative.isGenerationState(projectId)) {
        throw conflict('gate_blocked', 'Generation is only allowed while the project is in_generation or dailies_review (budget gate invariant §4)');
      }
      const shot = this.creative.shotState(projectId, shotId);
      if (shot.status !== 'active') throw conflict('retired', `${shotId} is retired`);
      if (shot.state !== 'prompt_ready') throw conflict('invalid_state', `${shotId} must be prompt_ready to generate (now ${shot.state})`);
      if (shot.stale) throw conflict('stale', `${shotId} is continuity-stale; rebuild its prompt package first`);

      const open = this.db.prepare(`SELECT attempt_id FROM generation_jobs WHERE project_id=? AND shot_id=? AND status IN (${OPEN_STATUSES.map((s) => `'${s}'`).join(',')})`).get(projectId, shotId) as Row | undefined;
      if (open) throw conflict('duplicate_request', `${shotId} already has attempt ${String(open['attempt_id'])} in flight`);

      const used = (this.db.prepare(`SELECT COUNT(*) n FROM generation_jobs WHERE project_id=? AND shot_id=? AND ${COUNTED}`).get(projectId, shotId) as { n: number }).n;
      const maxAttempts = this.creative.maxAttempts(projectId);
      if (used >= maxAttempts) throw conflict('attempts_exhausted', `${shotId} has used ${used}/${maxAttempts} attempts; only the Owner can raise max_attempts`);

      const isMock = this.provider.mode === 'mock';
      if (this.provider.mode === 'disabled') throw new AppError(423, 'provider_disabled', 'Higgsfield integration is disabled: no credentials or approved budget are configured');
      if (!isMock && !this.media.available) {
        throw new AppError(423, 'media_unavailable', `Refusing to spend credits on output that cannot be verified: ${this.media.reason}`);
      }

      const { model, body, promptRev } = this.creative.providerRequest(projectId, shotId);
      const estimate = this.budget.estimate(model, body);
      const budget = this.budget.summary(projectId);
      if (!isMock) {
        if (!budget.generationEnabled) throw new AppError(423, 'budget_disabled', 'Generation is not enabled for this project in the Budget panel');
        if (!this.budget.fits(projectId, estimate)) {
          throw new AppError(402, 'budget_exceeded', `Attempt needs ${estimate} credits; ${budget.remainingCredits} remain of the approved ${budget.capCredits}`);
        }
      }

      // Attempt IDs are never reused: next number after every attempt ever recorded for the shot.
      const allAttempts = (this.db.prepare('SELECT attempt_id FROM generation_jobs WHERE project_id=? AND shot_id=?').all(projectId, shotId) as Row[]).map((r) => Number(String(r['attempt_id']).slice(-2)));
      const n = (allAttempts.length ? Math.max(...allAttempts) : 0) + 1;
      if (n > 99) throw conflict('attempts_exhausted', 'Attempt numbers exhausted for this shot');
      const attemptId = `${shotId}-T${String(n).padStart(2, '0')}`;
      const idempotencyKey = `${projectId}:${shotId}:${attemptId}:r${promptRev}`;
      const id = newId('job');
      const now = nowIso();
      this.db
        .prepare(
          `INSERT INTO generation_jobs (id, project_id, shot_id, attempt_id, prompt_rev, kind, model_id, model_path, request_body, intent_hash, idempotency_key, status, estimated_credits, is_mock, next_attempt_at, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?, 'pending', ?, ?, ?, ?, ?)`,
        )
        .run(id, projectId, shotId, attemptId, promptRev, model.kind, model.id, model.apiPath, JSON.stringify(body), crypto.createHash('sha256').update(idempotencyKey).digest('hex'), idempotencyKey, estimate, isMock ? 1 : 0, now, now, now);
      this.event(id, 'pending', `reserved ${estimate} credits${isMock ? ' (DEVELOPMENT MOCK: not charged)' : ''}`);
      this.creative.pipelineShotState(projectId, shotId, 'budget_reserved', `${attemptId} reserved ${estimate} credits`);
      audit(this.db, 'attempt.request', attemptId, { projectId, model: model.id, estimate, isMock });
      return this.get(id);
    });
    this.emit(job);
    this.kick();
    return job;
  }

  // ------------------------------------------------------------------ owner actions

  /** Cancel: locally if not yet submitted; via the provider only while it reports queued. */
  async cancel(jobId: string): Promise<Job> {
    const job = this.get(jobId);
    if (job.status === 'pending') {
      this.finish(job, 'not_submitted', 'canceled by owner before submission', 'prompt_ready');
      return this.get(jobId);
    }
    if (job.status === 'queued' && job.providerRequestId) {
      const ok = await this.provider.cancel(job.providerRequestId);
      if (!ok) throw conflict('cancel_refused', 'Higgsfield refused the cancellation (processing may have started)');
      this.finish(job, 'canceled', 'canceled at provider while queued (credits stay committed: refund unconfirmed)', 'provider_failed');
      return this.get(jobId);
    }
    throw conflict('not_cancelable', `An attempt that is ${job.status} cannot be canceled`);
  }

  /**
   * Human resolution of needs_reconciliation (§5):
   *  - lookup: we hold a provider request id; resume status polling.
   *  - resubmit: re-send with the SAME Idempotency-Key and body; Higgsfield returns the original
   *    request instead of creating a second one (docs/concepts/idempotency).
   *  - abandon: give up; the estimate stays committed (the provider may have charged it).
   */
  reconcile(jobId: string, action: 'lookup' | 'resubmit' | 'abandon', note: string): Job {
    transaction(this.db, () => {
      const job = this.get(jobId);
      if (job.status !== 'needs_reconciliation') throw conflict('invalid_state', `${job.attemptId} is ${job.status}, not awaiting reconciliation`);
      if (action === 'lookup') {
        if (!job.providerRequestId) throw conflict('no_request_id', 'No provider request id was recorded; use resubmit (same idempotency key) or abandon');
        this.update(job.id, { status: 'queued', poll_failures: 0, next_attempt_at: nowIso(), last_error: null });
        this.event(job.id, 'queued', `owner: status lookup (${note})`);
        this.creative.pipelineShotState(job.projectId, job.shotId, 'submitted', `${job.attemptId} reconciliation: status lookup`);
      } else if (action === 'resubmit') {
        this.update(job.id, { status: 'pending', next_attempt_at: nowIso(), last_error: null, max_submit_attempts: job.submitAttempts + 1 });
        this.event(job.id, 'pending', `owner: resubmit with the same idempotency key (${note})`);
      } else {
        this.finish(job, 'abandoned', `owner abandoned (${note}); credits stay committed`, 'provider_failed');
      }
      audit(this.db, `attempt.reconcile.${action}`, job.attemptId, note);
    });
    this.kick();
    return this.get(jobId);
  }

  // ------------------------------------------------------------------ worker

  start(intervalMs = 2000): void {
    this.recover();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private kick(): void {
    if (this.timer) setImmediate(() => void this.tick());
  }

  /** Crash recovery: a job left in 'submitting' may or may not have reached the provider. */
  recover(): void {
    const stuck = this.db.prepare("SELECT * FROM generation_jobs WHERE status='submitting'").all() as Row[];
    for (const r of stuck) {
      const job = mapJob(r);
      this.update(job.id, { status: 'needs_reconciliation', last_error: 'Server stopped during submission; acceptance unknown' });
      this.event(job.id, 'needs_reconciliation', 'recovered after restart: submission outcome unknown (never auto-resubmitted)');
      this.creative.pipelineShotState(job.projectId, job.shotId, 'needs_reconciliation', `${job.attemptId} interrupted during submission`);
      this.emit(this.get(job.id));
    }
  }

  /** Processes every due job once. Exposed for tests. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const due = this.db
        .prepare(`SELECT * FROM generation_jobs WHERE status IN ('pending','queued','in_progress','downloading') AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at LIMIT 20`)
        .all(new Date(this.now()).toISOString()) as Row[];
      for (const r of due) {
        const job = mapJob(r);
        try {
          if (job.status === 'pending') await this.submit(job);
          else if (job.status === 'downloading') await this.download(job);
          else await this.poll(job);
        } catch (err) {
          this.update(job.id, { last_error: errorText(err), next_attempt_at: this.later(30_000) });
          this.event(job.id, job.status, `worker error: ${errorText(err)}`);
        }
        this.emit(this.get(job.id));
      }
    } finally {
      this.ticking = false;
    }
  }

  private async submit(job: Job): Promise<void> {
    // Persist the attempt counter BEFORE the network call (crash => needs_reconciliation).
    this.update(job.id, { status: 'submitting', submit_attempts: job.submitAttempts + 1 });
    this.event(job.id, 'submitting', `submission ${job.submitAttempts + 1}/${job.maxSubmitAttempts} with Idempotency-Key ${job.idempotencyKey}`);
    try {
      const res = await this.provider.submit({ apiPath: job.modelPath, body: job.requestBody, idempotencyKey: job.idempotencyKey });
      transaction(this.db, () => {
        this.update(job.id, { status: 'queued', provider_request_id: res.requestId, poll_failures: 0, next_attempt_at: this.later(2000), last_error: null });
        this.event(job.id, 'queued', `accepted: request ${res.requestId}`);
        const shot = this.creative.shotState(job.projectId, job.shotId);
        this.creative.pipelineShotState(job.projectId, job.shotId, 'submitted', `${job.attemptId} accepted as ${res.requestId}${shot.state === 'needs_reconciliation' ? ' (reconciled)' : ''}`);
      });
    } catch (err) {
      const e = err instanceof ProviderError ? err : new ProviderError('ambiguous', errorText(err));
      if (e.failure === 'safe') {
        if (job.submitAttempts + 1 < job.maxSubmitAttempts) {
          const delay = 5000 * 2 ** job.submitAttempts;
          this.update(job.id, { status: 'pending', last_error: e.message, next_attempt_at: this.later(delay) });
          this.event(job.id, 'pending', `not accepted (${e.message}); retry in ${Math.round(delay / 1000)}s`);
        } else {
          this.finish(job, 'not_submitted', `not accepted after ${job.submitAttempts + 1} tries: ${e.message}; reservation released`, 'prompt_ready');
        }
      } else if (e.failure === 'permanent') {
        this.finish(job, 'rejected', `provider refused the request: ${e.message}`, 'provider_failed');
      } else {
        this.update(job.id, { status: 'needs_reconciliation', last_error: e.message });
        this.event(job.id, 'needs_reconciliation', `ambiguous submission (${e.message}); not resubmitted automatically`);
        this.creative.pipelineShotState(job.projectId, job.shotId, 'needs_reconciliation', `${job.attemptId}: ${e.message}`);
      }
    }
  }

  private async poll(job: Job): Promise<void> {
    if (!job.providerRequestId) {
      this.update(job.id, { status: 'needs_reconciliation', last_error: 'No provider request id recorded' });
      return;
    }
    if (this.now() - Date.parse(job.createdAt) > this.maxPollAgeMs) {
      this.update(job.id, { status: 'needs_reconciliation', last_error: 'Generation exceeded the application timeout; check status manually' });
      this.event(job.id, 'needs_reconciliation', 'application timeout');
      this.creative.pipelineShotState(job.projectId, job.shotId, 'needs_reconciliation', `${job.attemptId} timed out`);
      return;
    }
    try {
      const st = await this.provider.status(job.providerRequestId);
      if (st.status === 'queued' || st.status === 'in_progress') {
        const delay = Math.min(10_000, 2000 * 1.5 ** Math.min(job.pollFailures + this.pollCount(job.id), 6)) + Math.random() * 500;
        if (st.status !== job.status) this.event(job.id, st.status, `provider: ${st.status}`);
        this.update(job.id, { status: st.status, poll_failures: 0, next_attempt_at: this.later(delay) });
      } else if (st.status === 'completed') {
        if (!st.outputUrls.length) {
          this.finish(job, 'failed', 'provider reported completed without output URLs', 'provider_failed');
          return;
        }
        transaction(this.db, () => {
          this.update(job.id, { status: 'downloading', output_urls: JSON.stringify(st.outputUrls), next_attempt_at: nowIso(), poll_failures: 0 });
          this.event(job.id, 'downloading', `provider completed: ${st.outputUrls.length} output(s)`);
          this.creative.pipelineShotState(job.projectId, job.shotId, 'provider_complete', `${job.attemptId} completed at provider`);
        });
        await this.download(this.get(job.id));
      } else {
        const label = st.status === 'nsfw' ? 'rejected by content moderation' : st.status === 'canceled' ? 'canceled at provider' : `failed${st.error ? `: ${st.error}` : ''}`;
        this.finish(job, st.status === 'nsfw' ? 'nsfw' : st.status === 'canceled' ? 'canceled' : 'failed', `provider ${label}`, 'provider_failed');
      }
    } catch (err) {
      const e = err instanceof ProviderError ? err : new ProviderError('safe', errorText(err));
      const failures = job.pollFailures + 1;
      if (e.failure === 'permanent' || failures >= this.maxPollFailures) {
        this.update(job.id, { status: 'needs_reconciliation', poll_failures: failures, last_error: e.message });
        this.event(job.id, 'needs_reconciliation', `status unavailable: ${e.message}`);
        this.creative.pipelineShotState(job.projectId, job.shotId, 'needs_reconciliation', `${job.attemptId} status unavailable`);
      } else {
        this.update(job.id, { poll_failures: failures, last_error: e.message, next_attempt_at: this.later(Math.min(10_000, 2000 * 2 ** failures)) });
      }
    }
  }

  private pollCount(jobId: string): number {
    return (this.db.prepare("SELECT COUNT(*) n FROM job_events WHERE job_id=? AND status IN ('queued','in_progress')").get(jobId) as { n: number }).n;
  }

  private async download(job: Job): Promise<void> {
    const kind: MediaKind = job.kind === 'image' ? 'image' : 'video';
    const relDir = path.posix.join(job.projectId, 'attempts');
    const assets: string[] = [];
    let verified = 0;
    const problems: string[] = [];
    for (const [i, url] of job.outputUrls.entries()) {
      const baseName = job.outputUrls.length > 1 ? `${job.attemptId}-${i + 1}` : job.attemptId;
      if (url.startsWith('mock://')) {
        if (!job.isMock) throw new Error('mock output on a live attempt');
        assets.push(this.writeMockAsset(job, relDir, baseName));
        verified += 1;
        continue;
      }
      let dl;
      try {
        dl = await this.media.downloadMedia({ url, relDir, baseName, expectedKind: kind, maxBytes: this.maxDownloadBytes });
      } catch (err) {
        const tries = (this.db.prepare("SELECT COUNT(*) n FROM job_events WHERE job_id=? AND message LIKE 'download failed%'").get(job.id) as { n: number }).n + 1;
        this.event(job.id, 'downloading', `download failed (${tries}/5): ${errorText(err)}`);
        if (tries >= 5) {
          this.update(job.id, { status: 'needs_reconciliation', last_error: `download failed: ${errorText(err)}` });
          return;
        }
        this.update(job.id, { last_error: errorText(err), next_attempt_at: this.later(60_000 * tries) });
        return;
      }
      const shotSpec = this.creative.providerRequest(job.projectId, job.shotId);
      const expect = kind === 'video' && typeof shotSpec.body['duration'] === 'number' ? { durationS: shotSpec.body['duration'] as number } : {};
      const inspection = await this.media.inspectMedia({ filePath: dl.filePath, expectedKind: kind, expect });
      const id = newId('ast');
      this.db
        .prepare(
          `INSERT INTO assets (id, project_id, shot_id, attempt_id, kind, label, file_name, mime, bytes, sha256, source, source_url, verified, verification, is_mock, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?, 'generated', ?, ?, ?, 0, ?)`,
        )
        .run(id, job.projectId, job.shotId, job.attemptId, kind, baseName, path.relative(this.opts.mediaDir, dl.filePath), dl.mime, dl.bytes, dl.sha256, url, inspection.ok ? 1 : 0, JSON.stringify(inspection), nowIso());
      assets.push(id);
      if (inspection.ok) verified += 1;
      else problems.push(...inspection.errors);
    }
    transaction(this.db, () => {
      if (verified > 0) {
        this.finish(job, 'completed', `${verified}/${job.outputUrls.length} output(s) downloaded and verified`, 'media_verified');
      } else {
        this.finish(job, 'completed', `output failed verification: ${problems.join('; ') || 'unknown'}`, 'provider_failed');
      }
    });
  }

  private writeMockAsset(job: Job, relDir: string, baseName: string): string {
    const dir = path.join(this.opts.mediaDir, relDir);
    fs.mkdirSync(dir, { recursive: true });
    const svg = mockSvg(job.attemptId, `${job.modelId} - request ${job.providerRequestId ?? ''}`);
    const file = path.join(dir, `${baseName}.mock.svg`);
    fs.writeFileSync(file, svg);
    const id = newId('ast');
    this.db
      .prepare(
        `INSERT INTO assets (id, project_id, shot_id, attempt_id, kind, label, file_name, mime, bytes, sha256, source, verified, verification, is_mock, created_at)
         VALUES (?,?,?,?, 'image', ?, ?, 'image/svg+xml', ?, ?, 'mock', 1, ?, 1, ?)`,
      )
      .run(id, job.projectId, job.shotId, job.attemptId, `${baseName} (DEVELOPMENT MOCK)`, path.relative(this.opts.mediaDir, file), Buffer.byteLength(svg), crypto.createHash('sha256').update(svg).digest('hex'), JSON.stringify({ ok: true, mock: true, errors: [] }), nowIso());
    return id;
  }

  // ------------------------------------------------------------------ helpers

  private finish(job: Job, status: JobStatus, message: string, shotState: ShotState): void {
    transaction(this.db, () => {
      this.update(job.id, { status, completed_at: nowIso(), next_attempt_at: null, ...(status === 'completed' ? { last_error: null } : { last_error: message }) });
      this.event(job.id, status, message);
      const current = this.creative.shotState(job.projectId, job.shotId).state;
      if (current !== shotState) this.creative.pipelineShotState(job.projectId, job.shotId, shotState, `${job.attemptId}: ${message}`);
    });
    this.emit(this.get(job.id));
  }

  private update(jobId: string, fields: Record<string, string | number | null>): void {
    const keys = Object.keys(fields);
    this.db.prepare(`UPDATE generation_jobs SET ${keys.map((k) => `${k}=?`).join(', ')}, updated_at=? WHERE id=?`).run(...keys.map((k) => fields[k] ?? null), nowIso(), jobId);
  }

  private event(jobId: string, status: string, message: string): void {
    this.db.prepare('INSERT INTO job_events (job_id, at, status, message) VALUES (?,?,?,?)').run(jobId, nowIso(), status, message.slice(0, 1000));
  }

  private emit(job: Job): void {
    this.bus.emit({ type: 'job', projectId: job.projectId, jobId: job.id, status: job.status, takeCode: job.attemptId, message: job.lastError ?? undefined });
  }

  private later(ms: number): string {
    return new Date(this.now() + ms).toISOString();
  }

  cancelOpenForProject(projectId: string): void {
    for (const job of this.list({ projectId, open: true })) {
      if (job.status === 'pending') this.finish(job, 'not_submitted', 'project cancelled before submission', 'prompt_ready');
      else this.event(job.id, job.status, 'project cancelled; attempt left to finish or reconcile (credits stay committed)');
    }
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
