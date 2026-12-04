import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Services } from '../app.js';
import { SCHEMA_PATH } from '../creative/schema.js';
import { PROJECT_STATES, ROLES } from '../creative/states.js';
import { ENTITY_COLLECTIONS, type Bundle, type Json } from '../creative/types.js';
import { CATALOG } from '../higgsfield/catalog.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';

import { TASK_KINDS, type TaskKind } from '../services/tasks.js';
const ProjectIdParam = z.object({ id: z.string().regex(/^PRJ-[A-Z0-9]+(?:-[A-Z0-9]+)*$/) });
const ShotParam = ProjectIdParam.extend({ shotId: z.string().regex(/^SC[0-9]{3}[A-Z]?-SH[0-9]{3}[A-Z]?$/) });
const EntityParam = ProjectIdParam.extend({ collection: z.enum(ENTITY_COLLECTIONS), entityId: z.string().regex(/^[A-Z0-9-]{3,80}$/) });
const CollectionParam = ProjectIdParam.extend({ collection: z.enum(ENTITY_COLLECTIONS) });
const JobParam = z.object({ jobId: z.string().regex(/^job_[0-9a-f]{24}$/) });
const AssetParam = z.object({ assetId: z.string().regex(/^ast_[0-9a-f]{24}$/) });
const Role = z.enum(ROLES as [string, ...string[]]);
const JsonObject = z.record(z.string(), z.unknown());
const Rev = z.number().int().min(1);
const Reason = z.string().trim().max(1000);

const FIXTURE_PATH = path.join(path.dirname(SCHEMA_PATH), '..', 'fixtures', 'illustrative-project.json');

export async function registerRoutes(app: FastifyInstance, s: Services): Promise<void> {
  const { creative, budget, generation, renders } = s;

  // ------------------------------------------------------------------ studio status
  app.get('/api/status', async () => {
    const readiness = generation.readiness();
    return {
      higgsfield: {
        mode: readiness.mode,
        ready: readiness.ok,
        problems: readiness.problems,
        catalogVerifiedAt: CATALOG.verifiedAt,
        models: CATALOG.models.length,
        credentialsConfigured: Boolean(s.config.higgsfield.keyId && s.config.higgsfield.keySecret),
      },
      media: { available: s.media.available, reason: s.media.reason, ffmpegConfigured: Boolean(s.config.ffmpegPath), ffprobeConfigured: Boolean(s.config.ffprobePath) },
      herdr: { available: s.herdr.available },
      github: { repository: s.config.github.repository, tokenConfigured: Boolean(s.config.github.token) },
      textGeneration: { available: false, reason: 'No text-generation provider is configured or approved; screenplays, bibles and prompts are written by people (§1.1)' },
      environment: s.config.env,
    };
  });

  app.get('/api/audit', async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return s.db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
  });

  // ------------------------------------------------------------------ projects
  app.get('/api/projects', async () => creative.listProjects());

  app.post('/api/projects', async (req, reply) => {
    const body = z
      .object({
        id: z.string().optional(),
        title: z.string().trim().min(1).max(200),
        runtime_target_s: z.number().int().min(5).max(36000),
        genre: z.array(z.string().trim().min(1).max(60)).min(1).max(8),
        audience: z.string().trim().min(1).max(200),
        visual_style: z.string().trim().min(1).max(500),
        logline: z.string().max(300).optional(),
        synopsis: z.string().max(10000).optional(),
        budget_ceiling: z.number().min(0).optional(),
      })
      .strict()
      .parse(req.body);
    reply.code(201);
    return creative.createProject(body as Json & { title: string });
  });

  app.post('/api/projects/example', async (_req, reply) => {
    reply.code(201);
    return creative.loadExample(FIXTURE_PATH);
  });

  app.post('/api/projects/import', async (req, reply) => {
    const body = z.object({ bundle: JsonObject, screenplay: z.string().max(2_000_000).default('') }).parse(req.body);
    reply.code(201);
    return creative.importBundle(body.bundle as unknown as Bundle, body.screenplay);
  });

  app.get('/api/projects/:id', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    return { ...creative.getProject(id), budget: budget.summary(id) };
  });

  app.delete('/api/projects/:id', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    creative.deleteProject(id);
    return { ok: true };
  });

  app.patch('/api/projects/:id/brief', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    const body = z.object({ patch: JsonObject, rev: Rev }).parse(req.body);
    return creative.updateBrief(id, body.patch, body.rev);
  });

  app.put('/api/projects/:id/screenplay', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    const body = z.object({ text: z.string().max(2_000_000), rev: Rev }).parse(req.body);
    return creative.updateScreenplay(id, body.text, body.rev);
  });

  app.put('/api/projects/:id/max-attempts', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    const body = z.object({ maxAttempts: z.number().int().min(1).max(10) }).parse(req.body);
    return creative.setMaxAttempts(id, body.maxAttempts);
  });

  app.post('/api/projects/:id/transition', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    const body = z
      .object({
        to: z.enum([...PROJECT_STATES, 'on_hold', 'cancelled']),
        roles: z.array(Role).max(4).default([]),
        reason: Reason.default(''),
        attestations: z.object({ mix: z.boolean(), subtitles: z.boolean(), titles: z.boolean(), credits: z.boolean() }).partial().optional(),
        ownerOverride: z.boolean().optional(),
      })
      .parse(req.body);
    return creative.transition(id, body as Parameters<typeof creative.transition>[1]);
  });

  app.post('/api/projects/:id/reopen', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    const body = z.object({ to: z.enum(PROJECT_STATES), reason: Reason.min(5), role: Role }).parse(req.body);
    return creative.reopen(id, body.to, body.reason, body.role as never);
  });

  app.get('/api/projects/:id/export', async (req, reply) => {
    const { id } = ProjectIdParam.parse(req.params);
    reply.header('Content-Disposition', `attachment; filename="${id}.bundle.json"`);
    return creative.exportBundle(id);
  });

  app.get('/api/projects/:id/history/:entityId', async (req) => {
    const { id, entityId } = ProjectIdParam.extend({ entityId: z.string().regex(/^[A-Za-z0-9:-]{3,100}$/) }).parse(req.params);
    return creative.history(id, entityId);
  });

  app.get('/api/projects/:id/snapshots/:ref', async (req) => {
    const { id, ref } = ProjectIdParam.extend({ ref: z.string().regex(/^rev:\d+$/) }).parse(req.params);
    return creative.getSnapshot(id, ref);
  });

  // ------------------------------------------------------------------ entities
  app.post('/api/projects/:id/entities/:collection', async (req, reply) => {
    const { id, collection } = CollectionParam.parse(req.params);
    const body = z.object({ data: JsonObject }).parse(req.body);
    reply.code(201);
    return creative.createEntity(id, collection, body.data);
  });

  app.patch('/api/projects/:id/entities/:collection/:entityId', async (req) => {
    const { id, collection, entityId } = EntityParam.parse(req.params);
    const body = z.object({ patch: JsonObject, rev: Rev, summary: z.string().trim().min(1).max(200).default('edit') }).parse(req.body);
    return creative.updateEntity(id, collection, entityId, body.patch, body.rev, body.summary);
  });

  app.post('/api/projects/:id/entities/:collection/:entityId/retire', async (req) => {
    const { id, collection, entityId } = EntityParam.parse(req.params);
    const body = z.object({ reason: Reason.min(3) }).parse(req.body);
    return creative.retireEntity(id, collection, entityId, body.reason);
  });

  app.put('/api/projects/:id/storyboard/written-boards', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    const body = z.object({ board: JsonObject }).parse(req.body);
    return creative.upsertWrittenBoard(id, body.board);
  });

  // ------------------------------------------------------------------ prompts, reviews, estimate
  app.post('/api/projects/:id/shots/:shotId/prompt', async (req) => {
    const { id, shotId } = ShotParam.parse(req.params);
    const body = z.object({ model: z.string().regex(/^[a-z0-9-]+$/).nullable().optional() }).parse(req.body ?? {});
    return creative.buildPromptPackage(id, shotId, body.model === undefined ? {} : { model: body.model });
  });

  const Finding = JsonObject;
  app.post('/api/projects/:id/shots/:shotId/review', async (req) => {
    const { id, shotId } = ShotParam.parse(req.params);
    const body = z
      .object({
        decision: z.enum(['approved', 'revision_requested', 'rejected']),
        role: Role,
        attemptId: z.string().regex(/^SC[0-9]{3}[A-Z]?-SH[0-9]{3}[A-Z]?-T[0-9]{2}$/),
        rubric: z.record(z.string(), z.enum(['pass', 'fail', 'n/a'])).optional(),
        findings: z.array(Finding).max(50).optional(),
        notes: z.string().max(4000).optional(),
      })
      .parse(req.body);
    return creative.reviewShot(id, shotId, body as Parameters<typeof creative.reviewShot>[2]);
  });

  app.post('/api/projects/:id/reviews', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    const body = z
      .object({
        kind: z.enum(['rough_cut', 'final_qa']),
        targetId: z.string().regex(/^rnd_[0-9a-f]{24}$/),
        decision: z.enum(['approved', 'revision_requested', 'rejected']),
        role: Role,
        findings: z.array(Finding).max(100).optional(),
        notes: z.string().max(4000).optional(),
      })
      .parse(req.body);
    return creative.reviewRender(id, body as Parameters<typeof creative.reviewRender>[1]);
  });

  app.post('/api/projects/:id/estimate', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    return creative.computeEstimate(id, budget.costMap());
  });

  // ------------------------------------------------------------------ budget & models
  app.get('/api/projects/:id/budget', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    return budget.summary(id);
  });

  app.put('/api/projects/:id/budget', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    creative.getProject(id);
    const body = z
      .object({
        capCredits: z.number().min(0).max(1_000_000),
        capUsdCents: z.number().int().min(0).max(10_000_000).optional(),
        generationEnabled: z.boolean(),
        pilot: z.boolean().default(false),
        approvedNote: z.string().max(500).default(''),
      })
      .parse(req.body);
    return budget.setBudget(id, body);
  });

  app.get('/api/models', async () => ({ verifiedAt: CATALOG.verifiedAt, source: CATALOG.source, models: budget.catalogWithCosts() }));

  app.put('/api/models/:modelId/cost', async (req) => {
    const { modelId } = z.object({ modelId: z.string().regex(/^[a-z0-9-]+$/) }).parse(req.params);
    const body = z.object({ creditsPerUnit: z.number().positive().max(100_000), sourceNote: z.string().trim().min(3).max(500) }).parse(req.body);
    return budget.setModelCost(modelId, body.creditsPerUnit, body.sourceNote);
  });

  // ------------------------------------------------------------------ generation attempts
  app.post('/api/projects/:id/shots/:shotId/attempts', async (req, reply) => {
    const { id, shotId } = ShotParam.parse(req.params);
    reply.code(201);
    return generation.requestAttempt(id, shotId);
  });

  app.get('/api/jobs', async (req) => {
    const q = z.object({ projectId: z.string().optional(), shotId: z.string().optional(), open: z.enum(['1', '0']).optional() }).parse(req.query);
    return generation.list({ ...(q.projectId ? { projectId: q.projectId } : {}), ...(q.shotId ? { shotId: q.shotId } : {}), open: q.open === '1' });
  });

  app.get('/api/jobs/:jobId', async (req) => generation.get(JobParam.parse(req.params).jobId));

  app.post('/api/jobs/:jobId/cancel', async (req) => generation.cancel(JobParam.parse(req.params).jobId));

  app.post('/api/jobs/:jobId/reconcile', async (req) => {
    const { jobId } = JobParam.parse(req.params);
    const body = z.object({ action: z.enum(['lookup', 'resubmit', 'abandon']), note: Reason.min(3) }).parse(req.body);
    return generation.reconcile(jobId, body.action, body.note);
  });

  // ------------------------------------------------------------------ assets & renders
  app.get('/api/projects/:id/assets', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    return (s.db.prepare('SELECT * FROM assets WHERE project_id=? ORDER BY created_at DESC').all(id) as Json[]).map((a) => ({
      ...a,
      verified: a['verified'] === 1,
      is_mock: a['is_mock'] === 1,
      verification: JSON.parse(String(a['verification'] ?? '{}')),
      url: `/api/assets/${String(a['id'])}/file`,
    }));
  });

  app.get('/api/assets/:assetId/file', async (req, reply) => {
    const { assetId } = AssetParam.parse(req.params);
    const { download } = z.object({ download: z.enum(['1']).optional() }).parse(req.query);
    const a = s.db.prepare('SELECT * FROM assets WHERE id=?').get(assetId) as Json | undefined;
    if (!a) throw notFound('Asset');
    return sendFile(reply, s.config.mediaDir, String(a['file_name']), String(a['mime']), req.headers.range, download ? safeDownloadName(String(a['file_name'])) : null);
  });

  app.get('/api/projects/:id/timeline', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    return renders.timeline(id);
  });

  app.get('/api/projects/:id/renders', async (req) => renders.list(ProjectIdParam.parse(req.params).id));

  app.post('/api/projects/:id/renders', async (req, reply) => {
    const { id } = ProjectIdParam.parse(req.params);
    const body = z.object({ kind: z.enum(['rough_cut', 'final']) }).parse(req.body);
    reply.code(202);
    return renders.start(id, body.kind);
  });

  // ------------------------------------------------------------------ agents & GitHub
  app.get('/api/agents', async () => s.herdr.snapshot());

  // ------------------------------------------------------------------ agent tasks (fixed kinds and roles)
  const TaskParams = ProjectIdParam.extend({ taskId: z.string().regex(/^tsk_[0-9a-f]{12}$/) });
  app.get('/api/projects/:id/tasks', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    creative.getProject(id);
    return { blocker: s.tasks.blocker(), kinds: s.tasks.kinds(), tasks: s.tasks.list(id) };
  });
  app.post('/api/projects/:id/tasks', async (req) => {
    const { id } = ProjectIdParam.parse(req.params);
    const body = z.object({ kind: z.enum(Object.keys(TASK_KINDS) as [TaskKind, ...TaskKind[]]), instructions: z.string().max(4000).default('') }).strict().parse(req.body);
    return s.tasks.create(id, body.kind, body.instructions);
  });
  app.post('/api/projects/:id/tasks/:taskId/deliver', async (req) => {
    const { id, taskId } = TaskParams.parse(req.params);
    const body = z.object({ confirmResend: z.boolean().default(false) }).strict().parse(req.body ?? {});
    return s.tasks.deliver(id, taskId, body);
  });
  app.post('/api/projects/:id/tasks/:taskId/mark-delivered', async (req) => {
    const { id, taskId } = TaskParams.parse(req.params);
    const body = z.object({ note: Reason.min(1) }).strict().parse(req.body);
    return s.tasks.markDelivered(id, taskId, body.note);
  });
  app.post('/api/projects/:id/tasks/:taskId/import', async (req) => {
    const { id, taskId } = TaskParams.parse(req.params);
    return s.tasks.importResult(id, taskId);
  });
  app.post('/api/projects/:id/tasks/:taskId/decision', async (req) => {
    const { id, taskId } = TaskParams.parse(req.params);
    const body = z.object({ decision: z.enum(['approved', 'rejected']), note: Reason.default('') }).strict().parse(req.body);
    return s.tasks.decide(id, taskId, body.decision, body.note);
  });
  app.post('/api/projects/:id/tasks/:taskId/cancel', async (req) => {
    const { id, taskId } = TaskParams.parse(req.params);
    const body = z.object({ note: Reason.default('') }).strict().parse(req.body ?? {});
    return s.tasks.cancel(id, taskId, body.note);
  });

  app.get('/api/github', async () => s.github.activity());

  // ------------------------------------------------------------------ live events (SSE)
  app.get('/api/events', (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    });
    reply.raw.write('retry: 3000\n\n');
    const unsubscribe = s.bus.subscribe((event) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`));
    const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });
}

function safeDownloadName(fileName: string): string {
  return path.basename(fileName).replace(/[^A-Za-z0-9._-]/g, '_');
}

/** Streams a media file that must resolve inside the media directory, with HTTP Range support for video seeking. */
function sendFile(reply: FastifyReply, mediaDir: string, relName: string, mime: string, range: string | undefined, downloadName: string | null) {
  const root = path.resolve(mediaDir);
  const file = path.resolve(root, relName);
  if (!file.startsWith(root + path.sep)) throw badRequest('invalid_path', 'Asset path escapes the media directory');
  let stat: fs.Stats;
  try {
    // Resolve symlinks too: a link inside the media directory must not reach files outside it.
    const realRoot = fs.realpathSync(root);
    const realFile = fs.realpathSync(file);
    if (!realFile.startsWith(realRoot + path.sep)) throw badRequest('invalid_path', 'Asset path escapes the media directory');
    stat = fs.statSync(realFile);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw notFound('Media file');
  }
  if (!stat.isFile()) throw notFound('Media file');
  reply.header('Content-Type', mime);
  reply.header('Accept-Ranges', 'bytes');
  reply.header('Cache-Control', 'private, max-age=3600');
  // Media is never rendered as an active document (SVG mock cards included).
  reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
  if (downloadName) reply.header('Content-Disposition', `attachment; filename="${downloadName}"`);
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : stat.size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : stat.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, stat.size - 1);
    if (start > end || start >= stat.size) {
      reply.code(416).header('Content-Range', `bytes */${stat.size}`);
      return reply.send();
    }
    reply.code(206).header('Content-Range', `bytes ${start}-${end}/${stat.size}`).header('Content-Length', end - start + 1);
    return reply.send(fs.createReadStream(file, { start, end }));
  }
  reply.header('Content-Length', stat.size);
  return reply.send(fs.createReadStream(file));
}
