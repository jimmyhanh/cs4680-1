import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, type Services } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { SCHEMA_PATH } from '../src/creative/schema.js';
import type { Bundle } from '../src/creative/types.js';
import { openDatabase } from '../src/db/database.js';
import { ProviderError, type GenerationProvider, type StatusResult, type SubmitResult } from '../src/higgsfield/client.js';
import type { MediaPort } from '../src/integrations/media-port.js';
import { HerdrAdapter } from '../src/integrations/herdr.js';
import { GithubAdapter } from '../src/integrations/github.js';
import { hashPassword } from '../src/lib/auth.js';

export const FIXTURE_PATH = path.join(path.dirname(SCHEMA_PATH), '..', 'fixtures', 'illustrative-project.json');
export const PASSWORD = 'correct horse battery staple';
const PASSWORD_HASH = hashPassword(PASSWORD, { N: 2 ** 10, r: 8, p: 1 });

export type SubmitBehaviour = () => Promise<SubmitResult>;

/** Scriptable provider: queue outcomes for submit/status; records every call. */
export class FakeProvider implements GenerationProvider {
  mode: 'live' | 'mock' | 'disabled' = 'live';
  submits: { apiPath: string; body: Record<string, unknown>; idempotencyKey: string }[] = [];
  statusCalls: string[] = [];
  submitQueue: SubmitBehaviour[] = [];
  statusQueue: (() => Promise<StatusResult>)[] = [];
  cancelResult = true;
  estimates: { apiPath: string; body: Record<string, unknown> }[] = [];
  /** Default fake estimate ($0.094, as in the official docs example); queue overrides it. */
  estimateQueue: (() => Promise<{ usd: string }>)[] = [];

  async estimate(input: { apiPath: string; body: Record<string, unknown> }): Promise<{ usd: string }> {
    this.estimates.push(input);
    const next = this.estimateQueue.shift();
    return next ? next() : { usd: '0.094' };
  }

  async submit(input: { apiPath: string; body: Record<string, unknown>; idempotencyKey: string }): Promise<SubmitResult> {
    this.submits.push(input);
    const next = this.submitQueue.shift();
    if (!next) return { requestId: `req-${crypto.randomUUID()}`, status: 'queued' };
    return next();
  }

  async status(requestId: string): Promise<StatusResult> {
    this.statusCalls.push(requestId);
    const next = this.statusQueue.shift();
    if (!next) return { status: 'in_progress', outputUrls: [] };
    return next();
  }

  async cancel(): Promise<boolean> {
    return this.cancelResult;
  }
}

export const safeFail = (msg = 'could not connect (ECONNREFUSED)') => async (): Promise<SubmitResult> => {
  throw new ProviderError('safe', msg);
};
export const ambiguousFail = (msg = 'timed out waiting for a response') => async (): Promise<SubmitResult> => {
  throw new ProviderError('ambiguous', msg);
};
export const permanentFail = (msg = 'HTTP 422') => async (): Promise<SubmitResult> => {
  throw new ProviderError('permanent', msg, 422);
};

/** Fake media library: writes a small file and reports verification as configured. */
export function fakeMedia(mediaDir: string, opts: { inspectOk?: boolean } = {}): MediaPort & { downloads: string[] } {
  const downloads: string[] = [];
  return {
    available: true,
    reason: '',
    downloads,
    async downloadMedia(o) {
      downloads.push(o.url);
      const dir = path.join(mediaDir, o.relDir);
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, `${o.baseName}.mp4`);
      fs.writeFileSync(filePath, `fake media for ${o.url}`);
      return { filePath, bytes: fs.statSync(filePath).size, sha256: crypto.createHash('sha256').update(o.url).digest('hex'), mime: 'video/mp4' };
    },
    async inspectMedia() {
      return opts.inspectOk === false ? { ok: false, errors: ['duration 2s, expected 5s'] } : { ok: true, errors: [], durationS: 5, width: 1920, height: 1080, fps: 24, videoCodec: 'h264' };
    },
    async assembleMovie(o) {
      fs.mkdirSync(path.dirname(o.outputPath), { recursive: true });
      fs.writeFileSync(o.outputPath, `movie of ${o.inputs.length} shots`);
      return { outputPath: o.outputPath, bytes: fs.statSync(o.outputPath).size, sha256: 'f'.repeat(64), durationS: 5 * o.inputs.length };
    },
  };
}

export interface TestEnv {
  services: Services;
  app: Awaited<ReturnType<typeof buildApp>>['app'];
  provider: FakeProvider;
  media: ReturnType<typeof fakeMedia>;
  dataDir: string;
  dbPath: string;
  close(): Promise<void>;
}

export async function makeEnv(opts: { inspectOk?: boolean; dbPath?: string; dataDir?: string; mediaAvailable?: boolean; mediaPort?: (mediaDir: string) => MediaPort; herdr?: HerdrAdapter } = {}): Promise<TestEnv> {
  const dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
  const config = loadConfig({ NODE_ENV: 'test', STUDIO_DATA_DIR: dataDir, STUDIO_OWNER_PASSWORD_HASH: PASSWORD_HASH, STUDIO_SESSION_SECRET: 'x'.repeat(40) });
  const dbPath = opts.dbPath ?? config.dbPath;
  const db = openDatabase(dbPath);
  const provider = new FakeProvider();
  const media = opts.mediaPort ? Object.assign(opts.mediaPort(config.mediaDir), { downloads: [] as string[] }) : fakeMedia(config.mediaDir, { inspectOk: opts.inspectOk ?? true });
  if (opts.mediaAvailable === false) (media as { available: boolean }).available = false;
  const herdr = opts.herdr ?? new HerdrAdapter('', { roster: [{ address: 't1q', role: 'Full-Stack Engineer' }], workspace: '' }, async (args) => {
    if (args[0] === 'ls') return JSON.stringify({ terminals: [{ address: 't1q', agent: 'claude.exe', where: 'x' }, { address: 't1', agent: 'powershell.exe' }] });
    if (args[0] === 'get') return JSON.stringify({ status: { app: 'claude-code', state: 'working', msg: 'building' }, labels: { role: 'lead-engineer' }, title: 'AI Cinema Studio' });
    if (args[0] === 'read') return JSON.stringify({ text: 'screen text' });
    throw new Error('unexpected');
  });
  const github = new GithubAdapter('jimmyhanh/cs4680-1', '', async () => new Response('[]', { status: 200 }));
  const { app, services } = await buildApp({ config, db, provider, media, herdr, github, webDir: null });
  return {
    services,
    app,
    provider,
    media,
    dataDir,
    dbPath,
    async close() {
      services.generation.stop();
      await app.close();
      db.close();
    },
  };
}

/** A real (non-illustrative) copy of the fixture under a new project ID. */
export function fixtureBundle(id = 'PRJ-LAMPLIGHT'): Bundle {
  const raw = fs.readFileSync(FIXTURE_PATH, 'utf8');
  const fixture = JSON.parse(raw) as Bundle;
  const bundle = JSON.parse(raw.split(fixture.project_id).join(id)) as Bundle;
  bundle.project.illustrative = false;
  bundle.project.title = 'Lamplight';
  return bundle;
}

/**
 * Test-only shortcut into the generation states: imports the fixture, switches SC010-SH020 to
 * text-to-video (Kling 3.0 Pro), builds its prompt package, records a cost and an approved budget,
 * then sets the project state directly. Gate logic itself is covered by creative.test.ts.
 */
export function readyForGeneration(env: TestEnv, opts: { cap?: number; cost?: number; enabled?: boolean; allShots?: boolean; capUsdCents?: number } = {}): { projectId: string; shotId: string; shotIds: string[] } {
  const { creative, budget, db } = env.services;
  const projectId = 'PRJ-LAMPLIGHT';
  const shotId = 'SC010-SH020';
  creative.importBundle(fixtureBundle(projectId));
  const shotIds = opts.allShots ? creative.bundle(projectId).shots.map((s) => s.id) : [shotId];
  for (const id of shotIds) {
    const shot = creative.bundle(projectId).shots.find((s) => s.id === id)!;
    creative.updateEntity(projectId, 'shots', id, { generation_kind: 'text_to_video', requirements: { needs_start_frame: false, needs_end_frame: false, needs_audio: false, needs_character_reference: false, max_duration_s: 15 } }, shot.rev);
    creative.buildPromptPackage(projectId, id, { model: 'kling-3-pro-t2v' });
  }
  budget.setModelCost('kling-3-pro-t2v', opts.cost ?? 2, 'test fixture figure');
  budget.setBudget(projectId, { capCredits: opts.cap ?? 100, capUsdCents: opts.capUsdCents ?? 1000, generationEnabled: opts.enabled ?? true, pilot: true, approvedNote: 'Owner approved in test' });
  const bundle = creative.bundle(projectId);
  bundle.project.state = 'in_generation';
  db.prepare("UPDATE projects SET bundle=?, state='in_generation' WHERE id=?").run(JSON.stringify(bundle), projectId);
  return { projectId, shotId, shotIds };
}

export async function login(env: TestEnv): Promise<string> {
  const res = await env.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-studio-request': '1' }, payload: { password: PASSWORD } });
  const cookie = res.cookies.find((c) => c.name === 'studio_session');
  if (!cookie) throw new Error(`login failed: ${res.body}`);
  return `studio_session=${cookie.value}`;
}
