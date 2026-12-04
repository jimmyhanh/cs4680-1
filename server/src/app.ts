import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { StudioConfig } from './config.js';
import { CreativeService } from './creative/service.js';
import type { Db } from './db/database.js';
import type { GenerationProvider } from './higgsfield/client.js';
import { GithubAdapter } from './integrations/github.js';
import { HerdrAdapter, rosterFromRegistry } from './integrations/herdr.js';
import { TaskService } from './services/tasks.js';
import { SCHEMA_PATH } from './creative/schema.js';
import type { MediaPort } from './integrations/media-port.js';
import { GenerationService } from './jobs/generation.js';
import { SessionStore, verifyPassword } from './lib/auth.js';
import { AppError } from './lib/errors.js';
import { EventBus } from './lib/events.js';
import { registerRoutes } from './routes/api.js';
import { BudgetService } from './services/budget.js';
import { RenderService } from './services/render.js';

export interface AppDeps {
  config: StudioConfig;
  db: Db;
  provider: GenerationProvider;
  media: MediaPort;
  herdr?: HerdrAdapter;
  github?: GithubAdapter;
  webDir?: string | null;
}

export interface Services {
  config: StudioConfig;
  db: Db;
  bus: EventBus;
  creative: CreativeService;
  budget: BudgetService;
  generation: GenerationService;
  renders: RenderService;
  herdr: HerdrAdapter;
  tasks: TaskService;
  github: GithubAdapter;
  media: MediaPort;
  sessions: SessionStore;
}

export const SESSION_COOKIE = 'studio_session';
const CSRF_HEADER = 'x-studio-request';

export function createServices(deps: AppDeps): Services {
  const bus = new EventBus();
  const creative = new CreativeService(deps.db, bus);
  const budget = new BudgetService(deps.db);
  const generation = new GenerationService(deps.db, creative, budget, deps.provider, deps.media, bus, { mediaDir: deps.config.mediaDir });
  const renders = new RenderService(deps.db, creative, deps.media, bus, deps.config.mediaDir);
  const herdr = deps.herdr ?? new HerdrAdapter(deps.config.herdrPath, { roster: rosterFromRegistry(REGISTRY_PATH), workspace: deps.config.herdrWorkspace });
  const tasks = new TaskService(deps.db, creative, herdr, bus, path.join(deps.config.dataDir, 'tasks'));
  creative.setGateContext({
    budget: (projectId) => budget.summary(projectId),
    pipelineReady: () => generation.readiness(),
    render: (projectId, kind) => renders.latestVerified(projectId, kind),
    cancelOpenJobs: (projectId) => generation.cancelOpenForProject(projectId),
    openTasks: (projectId) => tasks.gateBlockers(projectId),
  });
  return {
    config: deps.config,
    db: deps.db,
    bus,
    creative,
    budget,
    generation,
    renders,
    herdr,
    tasks,
    github: deps.github ?? new GithubAdapter(deps.config.github.repository, deps.config.github.token),
    media: deps.media,
    sessions: new SessionStore(deps.db),
  };
}

/** The Executive Producer's studio registry, at the repository root next to templates/. */
const REGISTRY_PATH = path.join(path.dirname(SCHEMA_PATH), '..', '..', 'output', 'registry.json');

export async function buildApp(deps: AppDeps): Promise<{ app: FastifyInstance; services: Services }> {
  const services = createServices(deps);
  const { config } = deps;
  const app = Fastify({
    logger: config.env === 'test' ? false : { level: 'info', redact: ['req.headers.cookie', 'req.headers.authorization'] },
    bodyLimit: 5 * 1024 * 1024,
    trustProxy: false,
  });

  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  // Security headers on every response.
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (!reply.hasHeader('Content-Security-Policy')) {
      reply.header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      );
    }
    return payload;
  });

  // Authentication + CSRF for the API. Public: health, login, session probe.
  const PUBLIC = new Set(['/api/health', '/api/auth/login', '/api/auth/session']);
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const url = req.url.split('?')[0] ?? '';
    if (!url.startsWith('/api/')) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // Cross-site forms cannot set custom headers; together with SameSite=Strict cookies this blocks CSRF.
      if (req.headers[CSRF_HEADER] !== '1') return reply.code(403).send({ error: 'csrf', message: 'Missing request header' });
    }
    if (PUBLIC.has(url)) return;
    if (!services.sessions.valid(req.cookies[SESSION_COOKIE])) return reply.code(401).send({ error: 'unauthenticated', message: 'Sign in as the Studio Owner' });
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.code(err.statusCode).send({ error: err.code, message: err.message, details: err.details });
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: 'invalid_input', message: 'Request validation failed', details: err.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`) });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: 'bad_request', message: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: 'internal', message: 'Internal error; see server log' });
  });

  // ---------------------------------------------------------------- auth routes
  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const body = (req.body ?? {}) as { password?: unknown };
    if (!config.ownerPasswordHash) {
      throw new AppError(503, 'auth_not_configured', 'Owner login is not configured: set STUDIO_OWNER_PASSWORD_HASH (npm run hash-password) and restart');
    }
    if (typeof body.password !== 'string' || body.password.length > 1024 || !verifyPassword(body.password, config.ownerPasswordHash)) {
      throw new AppError(401, 'invalid_credentials', 'Incorrect password');
    }
    const session = services.sessions.create();
    reply.setCookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: config.env === 'production',
      path: '/',
      expires: new Date(session.expiresAt),
    });
    return { ok: true, expiresAt: session.expiresAt };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    services.sessions.destroy(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/session', async (req) => ({
    authenticated: services.sessions.valid(req.cookies[SESSION_COOKIE]),
    loginConfigured: Boolean(config.ownerPasswordHash),
  }));

  app.get('/api/health', async () => {
    const db = services.db.prepare('SELECT COUNT(*) n FROM projects').get() as { n: number };
    return { ok: true, service: 'ai-cinema-studio', database: 'ok', projects: db.n, time: new Date().toISOString() };
  });

  await registerRoutes(app, services);

  // ---------------------------------------------------------------- web UI
  const webDir = deps.webDir === undefined ? path.resolve('dist/web') : deps.webDir;
  if (webDir && fs.existsSync(path.join(webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: webDir, prefix: '/', index: ['index.html'], wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.method !== 'GET') return reply.code(404).send({ error: 'not_found', message: 'Not found' });
      return reply.type('text/html').sendFile('index.html');
    });
  }

  return { app, services };
}
