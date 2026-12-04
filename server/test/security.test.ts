import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { openDatabase, transaction } from '../src/db/database.js';
import { LiveHiggsfieldProvider, ProviderError, extractOutputUrls } from '../src/higgsfield/client.js';
import { GithubAdapter } from '../src/integrations/github.js';
import { hashPassword, verifyPassword } from '../src/lib/auth.js';
import { ceilCredits } from '../src/services/budget.js';
import { selectProvider } from '../src/higgsfield/select.js';
import { HerdrAdapter } from '../src/integrations/herdr.js';
import { fixtureBundle, login, makeEnv, type TestEnv } from './helpers.js';

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

const H = { 'x-studio-request': '1' };

describe('Higgsfield client', () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchOk = (body: unknown, status = 200) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

  it('sends the documented Key auth and Idempotency-Key headers to the official origin only', async () => {
    calls.length = 0;
    const p = new LiveHiggsfieldProvider('https://api.higgsfield.ai', 'kid', 'ksecret', fetchOk({ status: 'queued', request_id: 'd7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff' }));
    const res = await p.submit({ apiPath: 'kling-video/v3.0/pro/text-to-video', body: { prompt: 'x' }, idempotencyKey: 'PRJ-A:SC010-SH010:SC010-SH010-T01:r1' });
    expect(res.requestId).toBe('d7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff');
    expect(calls[0]!.url).toBe('https://api.higgsfield.ai/kling-video/v3.0/pro/text-to-video');
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h['Authorization']).toBe('Key kid:ksecret');
    expect(h['Idempotency-Key']).toBe('PRJ-A:SC010-SH010:SC010-SH010-T01:r1');
    expect(calls[0]!.init.redirect).toBe('error');
  });

  it('refuses any other origin and any path that could leave the host', async () => {
    expect(() => new LiveHiggsfieldProvider('https://evil.example', 'k', 's')).toThrow(/only talks to/);
    expect(() => new LiveHiggsfieldProvider('https://api.higgsfield.ai/v2', 'k', 's')).toThrow(/only talks to/);
    calls.length = 0;
    const p = new LiveHiggsfieldProvider('https://api.higgsfield.ai', 'k', 's', fetchOk({}));
    for (const bad of ['https://evil.example/x', '//evil.example/x', '/abs/path', 'a/../../x', 'kling-video/v3.0?x=1', 'a/./b', '@evil.example/x']) {
      await expect(p.submit({ apiPath: bad, body: {}, idempotencyKey: 'k1' })).rejects.toThrow(/unsafe API path/);
    }
    expect(calls).toHaveLength(0);
  });

  it('classifies failures: 429 safe, 4xx permanent, 5xx and timeouts ambiguous', async () => {
    const klass = async (status: number) => {
      const p = new LiveHiggsfieldProvider('https://api.higgsfield.ai', 'k', 's', fetchOk({ detail: 'x' }, status));
      try {
        await p.submit({ apiPath: 'higgsfield-ai/soul/standard', body: {}, idempotencyKey: 'k1' });
      } catch (e) {
        return (e as ProviderError).failure;
      }
      return 'none';
    };
    expect(await klass(429)).toBe('safe');
    expect(await klass(422)).toBe('permanent');
    expect(await klass(401)).toBe('permanent');
    expect(await klass(503)).toBe('ambiguous');
    const timeout = new LiveHiggsfieldProvider('https://api.higgsfield.ai', 'k', 's', (async () => {
      throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    }) as typeof fetch);
    await expect(timeout.submit({ apiPath: 'higgsfield-ai/soul/standard', body: {}, idempotencyKey: 'k1' })).rejects.toMatchObject({ failure: 'ambiguous' });
    const refused = new LiveHiggsfieldProvider('https://api.higgsfield.ai', 'k', 's', (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as typeof fetch);
    await expect(refused.submit({ apiPath: 'higgsfield-ai/soul/standard', body: {}, idempotencyKey: 'k1' })).rejects.toMatchObject({ failure: 'safe' });
  });

  it('extracts only https outputs from documented completed payload shapes', () => {
    expect(extractOutputUrls({ images: [{ url: 'https://a/1.jpg' }, { url: 'http://insecure' }], video: { url: 'https://a/v.mp4' } })).toEqual(['https://a/1.jpg', 'https://a/v.mp4']);
  });
});

describe('configuration and accounting', () => {
  it('pins the repository and the Higgsfield origin; forbids mock mode in production', () => {
    expect(() => loadConfig({ GITHUB_REPOSITORY: 'someone/else' })).toThrow();
    expect(() => loadConfig({ HIGGSFIELD_BASE_URL: 'https://evil.example' })).toThrow();
    expect(() => new GithubAdapter('someone/else', '')).toThrow(/authorized/);
    expect(() => loadConfig({ NODE_ENV: 'production', STUDIO_OWNER_PASSWORD_HASH: 'x', STUDIO_SESSION_SECRET: 'y'.repeat(40), HIGGSFIELD_MODE: 'mock' })).toThrow(/mock/);
    expect(() => loadConfig({ HIGGSFIELD_MODE: 'live' })).toThrow(/HF_API_KEY_ID/);
  });

  it('lists only rostered agents in the studio workspace (QA t1k finding D)', async () => {
    const reads: string[] = [];
    const herdr = new HerdrAdapter('', { roster: [{ address: 't1q', role: 'Full-Stack Engineer' }, { address: 't1k', role: 'Creative Director' }], workspace: 'Outbreak agency / 2' }, async (args) => {
      if (args[0] === 'ls')
        return JSON.stringify({
          terminals: [
            { address: 't1q', agent: 'claude-code', where: 'Outbreak agency / 2' },
            { address: 't1k', agent: 'claude-code', where: 'Personal / 1' },
            { address: 't9', agent: 'ssh', where: 'Outbreak agency / 2' },
            { address: 't7', agent: 'python', where: 'Personal / 1' },
          ],
        });
      if (args[0] === 'get') return JSON.stringify({ status: { state: 'running' }, labels: { role: 'qa' } });
      reads.push(args.join(' '));
      throw new Error('unexpected');
    });
    const snap = await herdr.snapshot();
    expect(snap.agents.map((a) => [a.address, a.role])).toEqual([['t1q', 'Full-Stack Engineer']]);
    expect(reads).toEqual([]);
    expect('screen' in herdr).toBe(false);
    const empty = new HerdrAdapter('', { roster: [], workspace: '' }, async () => '{}');
    expect(empty.available).toBe(false);
  });

  it('never enables paid live submission until authoritative USD estimates exist', async () => {
    const cfg = loadConfig({ HIGGSFIELD_MODE: 'live', HF_API_KEY_ID: 'id', HF_API_KEY_SECRET: 'secret' });
    const p = selectProvider(cfg);
    expect(p.mode).toBe('disabled');
    expect(p.disabledReason).toMatch(/authoritative USD estimate/);
    await expect(p.submit({ apiPath: 'higgsfield-ai/soul/standard', body: {}, idempotencyKey: 'k1' })).rejects.toThrow(/authoritative USD estimate/);
  });

  it('rounds credit amounts up to the next hundredth', () => {
    expect(ceilCredits(0.0001)).toBe(0.01);
    expect(ceilCredits(10)).toBe(10);
    expect(ceilCredits(0.1 + 0.2)).toBe(0.3);
    expect(ceilCredits(1.234)).toBe(1.24);
    // Any positive amount costs at least one hundredth, however small.
    expect(ceilCredits(1e-12)).toBe(0.01);
    expect(ceilCredits(Number.MIN_VALUE)).toBe(0.01);
    expect(ceilCredits(0)).toBe(0);
    expect(() => ceilCredits(-1)).toThrow();
  });

  it('scopes transaction nesting per database connection', () => {
    const a = openDatabase(':memory:');
    const b = openDatabase(':memory:');
    a.exec('CREATE TABLE t (x)');
    b.exec('CREATE TABLE t (x)');
    expect(() =>
      transaction(a, () => {
        a.prepare('INSERT INTO t VALUES (1)').run();
        transaction(b, () => {
          b.prepare('INSERT INTO t VALUES (1)').run();
          throw new Error('rollback b');
        });
      }),
    ).toThrow('rollback b');
    expect((a.prepare('SELECT COUNT(*) n FROM t').get() as { n: number }).n).toBe(0);
    expect((b.prepare('SELECT COUNT(*) n FROM t').get() as { n: number }).n).toBe(0);
  });

  it('verifies scrypt password hashes in constant time and rejects malformed ones', () => {
    const h = hashPassword('a long passphrase', { N: 1024, r: 8, p: 1 });
    expect(verifyPassword('a long passphrase', h)).toBe(true);
    expect(verifyPassword('wrong', h)).toBe(false);
    expect(verifyPassword('x', 'plaintext')).toBe(false);
  });
});

describe('HTTP API security', () => {
  it('serves health publicly but requires a session for everything else', async () => {
    env = await makeEnv();
    expect((await env.app.inject({ url: '/api/health' })).json()).toMatchObject({ ok: true, database: 'ok' });
    expect((await env.app.inject({ url: '/api/projects' })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { password: 'nope' } })).statusCode).toBe(401);
  });

  it('rejects state-changing requests without the anti-CSRF header', async () => {
    env = await makeEnv();
    const cookie = await login(env);
    const res = await env.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: {} });
    expect(res.statusCode).toBe(403);
  });

  it('sets a strict, HttpOnly session cookie and security headers', async () => {
    env = await makeEnv();
    const res = await env.app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { password: 'correct horse battery staple' } });
    const c = res.cookies.find((x) => x.name === 'studio_session')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('validates input and returns field-level errors', async () => {
    env = await makeEnv();
    const cookie = await login(env);
    const res = await env.app.inject({ method: 'POST', url: '/api/projects', headers: { ...H, cookie }, payload: { title: '', runtime_target_s: 2, extra: 1 } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_input');
    const bad = await env.app.inject({ url: '/api/projects/..%2F..%2Fetc', headers: { cookie } });
    expect(bad.statusCode).toBe(400);
  });

  it('creates and reads a project end to end through the API', async () => {
    env = await makeEnv();
    const cookie = await login(env);
    const created = await env.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { ...H, cookie },
      payload: { title: 'Signal', runtime_target_s: 60, genre: ['Sci-fi'], audience: 'Adults', visual_style: 'Photoreal' },
    });
    expect(created.statusCode).toBe(201);
    const got = await env.app.inject({ url: '/api/projects/PRJ-SIGNAL', headers: { cookie } });
    expect(got.json()).toMatchObject({ id: 'PRJ-SIGNAL', state: 'draft', budget: { capCredits: 0, generationEnabled: false } });
  });

  it('never serves files outside the media directory', async () => {
    env = await makeEnv();
    const cookie = await login(env);
    env.services.creative.importBundle(fixtureBundle());
    fs.writeFileSync(path.join(env.dataDir, 'secret.txt'), 'secret');
    env.services.db
      .prepare(`INSERT INTO assets (id, project_id, kind, file_name, mime, bytes, sha256, source, created_at) VALUES ('ast_${'0'.repeat(24)}', 'PRJ-LAMPLIGHT', 'image', '../secret.txt', 'text/plain', 6, 'x', 'generated', 'now')`)
      .run();
    const res = await env.app.inject({ url: `/api/assets/ast_${'0'.repeat(24)}/file`, headers: { cookie } });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain('secret');
  });

  it('refuses a symlink inside the media directory that points outside it, and serves byte ranges', async () => {
    env = await makeEnv();
    const cookie = await login(env);
    env.services.creative.importBundle(fixtureBundle());
    const media = env.services.config.mediaDir;
    fs.mkdirSync(media, { recursive: true });
    fs.writeFileSync(path.join(env.dataDir, 'outside.txt'), 'outside secret');
    fs.writeFileSync(path.join(media, 'take.mp4'), '0123456789');
    let linked = true;
    try {
      fs.symlinkSync(path.join(env.dataDir, 'outside.txt'), path.join(media, 'link.mp4'));
    } catch {
      linked = false; // Windows without symlink privilege: the escape cannot be created at all.
    }
    const insert = env.services.db.prepare(`INSERT INTO assets (id, project_id, kind, file_name, mime, bytes, sha256, source, created_at) VALUES (?, 'PRJ-LAMPLIGHT', 'video', ?, 'video/mp4', 10, 'x', 'generated', 'now')`);
    insert.run(`ast_${'1'.repeat(24)}`, 'link.mp4');
    insert.run(`ast_${'2'.repeat(24)}`, 'take.mp4');
    if (linked) {
      const res = await env.app.inject({ url: `/api/assets/ast_${'1'.repeat(24)}/file`, headers: { cookie } });
      expect(res.statusCode).toBe(400);
      expect(res.body).not.toContain('outside secret');
    }
    const ranged = await env.app.inject({ url: `/api/assets/ast_${'2'.repeat(24)}/file`, headers: { cookie, range: 'bytes=2-5' } });
    expect(ranged.statusCode).toBe(206);
    expect(ranged.body).toBe('2345');
    expect(ranged.headers['content-range']).toBe('bytes 2-5/10');
    const download = await env.app.inject({ url: `/api/assets/ast_${'2'.repeat(24)}/file?download=1`, headers: { cookie } });
    expect(download.headers['content-disposition']).toBe('attachment; filename="take.mp4"');
  });

  it('revokes the session on logout', async () => {
    env = await makeEnv();
    const cookie = await login(env);
    expect((await env.app.inject({ url: '/api/projects', headers: { cookie } })).statusCode).toBe(200);
    await env.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...H, cookie } });
    expect((await env.app.inject({ url: '/api/projects', headers: { cookie } })).statusCode).toBe(401);
  });

  it('exposes only registered studio roles, read-only, with no terminal screens', async () => {
    env = await makeEnv();
    const cookie = await login(env);
    const agents = (await env.app.inject({ url: '/api/agents', headers: { cookie } })).json();
    // The role comes from the studio registry, never from a self-set terminal label.
    expect(agents.agents).toEqual([expect.objectContaining({ address: 't1q', app: 'claude-code', role: 'Full-Stack Engineer' })]);
    // Raw screens cannot reliably exclude credentials, so the website exposes none.
    expect((await env.app.inject({ url: '/api/agents/t1q/screen', headers: { cookie } })).statusCode).toBe(404);
    // There is no route that sends input to a terminal.
    expect((await env.app.inject({ method: 'POST', url: '/api/agents/t1q/send', headers: { ...H, cookie }, payload: { text: 'ls' } })).statusCode).toBe(404);
  });

  it('reports integrations truthfully: disabled provider, no text generation', async () => {
    env = await makeEnv();
    const cookie = await login(env);
    const st = (await env.app.inject({ url: '/api/status', headers: { cookie } })).json();
    expect(st.textGeneration.available).toBe(false);
    expect(st.github.repository).toBe('jimmyhanh/cs4680-1');
  });
});
