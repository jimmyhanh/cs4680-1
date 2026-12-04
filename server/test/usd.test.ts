/**
 * Authoritative USD estimate (docs/concepts/billing-and-retention): fake provider and fake fetch only.
 * No credentials, no network, no spend.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { LiveHiggsfieldProvider, ProviderError, usdToCentsCeil } from '../src/higgsfield/client.js';
import { makeEnv, readyForGeneration, type TestEnv } from './helpers.js';

let env: TestEnv | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

async function drain(e: TestEnv, rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    e.services.db.prepare("UPDATE generation_jobs SET next_attempt_at=NULL WHERE status IN ('pending','queued','in_progress','downloading')").run();
    await e.services.generation.tick();
  }
}

describe('USD amounts', () => {
  it('round up to whole cents without floating point, and any positive amount costs a cent', () => {
    expect(usdToCentsCeil('0.094')).toBe(10);
    expect(usdToCentsCeil('0.09')).toBe(9);
    expect(usdToCentsCeil('0')).toBe(0);
    expect(usdToCentsCeil('0.000')).toBe(0);
    expect(usdToCentsCeil('0.000000000001')).toBe(1);
    expect(usdToCentsCeil('1.5')).toBe(150);
    expect(usdToCentsCeil('12.345')).toBe(1235);
    expect(usdToCentsCeil('0.29')).toBe(29); // 0.29 * 100 is 28.999... in floating point
    for (const bad of ['', '-1', '1e3', '.5', '1.', ' 1', 'NaN', '0x10']) expect(() => usdToCentsCeil(bad)).toThrow(RangeError);
  });
});

describe('Higgsfield estimate client', () => {
  const make = (handler: (url: string, init: RequestInit) => Response | Promise<Response>) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return handler(url, init);
    }) as unknown as typeof fetch;
    return { client: new LiveHiggsfieldProvider('https://api.higgsfield.ai', 'kid', 'ksecret', fetchImpl), calls };
  };

  it('POSTs the exact generation body to /estimate/<model path> on the official origin', async () => {
    const { client, calls } = make(() => Response.json({ usd: '0.094' }));
    const body = { prompt: 'Editorial portrait in soft daylight', aspect_ratio: '16:9' };
    expect(await client.estimate({ apiPath: 'higgsfield-ai/soul/standard', body })).toEqual({ usd: '0.094' });
    expect(calls[0]!.url).toBe('https://api.higgsfield.ai/estimate/higgsfield-ai/soul/standard');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual(body);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Key kid:ksecret');
    expect(headers['Idempotency-Key']).toBeUndefined();
    expect(calls[0]!.init.redirect).toBe('error');
  });

  it('treats every estimate failure as safe (no work created) except refusals', async () => {
    const cases: [() => Response, string][] = [
      [() => Response.json({ usd: 0.094 }), 'safe'],
      [() => Response.json({ usd: '-1' }), 'safe'],
      [() => Response.json({}), 'safe'],
      [() => new Response('oops', { status: 503 }), 'safe'],
      [() => new Response('{}', { status: 429 }), 'safe'],
      [() => new Response('{}', { status: 401 }), 'permanent'],
      [() => Response.json({ detail: 'bad param' }, { status: 422 }), 'permanent'],
    ];
    for (const [res, failure] of cases) {
      const { client } = make(res);
      await expect(client.estimate({ apiPath: 'higgsfield-ai/soul/standard', body: {} })).rejects.toMatchObject({ failure });
    }
    const timeout = make(() => {
      throw Object.assign(new Error('t'), { name: 'TimeoutError' });
    });
    await expect(timeout.client.estimate({ apiPath: 'higgsfield-ai/soul/standard', body: {} })).rejects.toMatchObject({ failure: 'safe' });
  });

  it('refuses unsafe model paths before sending credentials', async () => {
    const { client, calls } = make(() => Response.json({ usd: '1' }));
    for (const apiPath of ['../requests/x', 'https://evil.example/x', 'higgsfield-ai/soul?x=1']) {
      await expect(client.estimate({ apiPath, body: {} })).rejects.toBeInstanceOf(ProviderError);
    }
    expect(calls).toHaveLength(0);
  });
});

describe('USD reservation at dispatch', () => {
  it('reserves the authoritative estimate for the exact request before sending, then commits it', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env, { capUsdCents: 1000 });
    const job = env.services.generation.requestAttempt(projectId, shotId);
    expect(env.services.budget.summary(projectId).reservedUsdCents).toBe(0); // nothing known before dispatch
    await drain(env, 1);
    const j = env.services.generation.get(job.id);
    expect(env.provider.estimates).toHaveLength(1);
    expect(env.provider.estimates[0]!.body).toEqual(env.provider.submits[0]!.body);
    expect(env.provider.estimates[0]!.apiPath).toBe(env.provider.submits[0]!.apiPath);
    expect(j.estimateUsd).toBe('0.094');
    expect(j.estimateUsdCents).toBe(10);
    const s = env.services.budget.summary(projectId);
    expect(s.committedUsdCents).toBe(10);
    expect(s.remainingUsdCents).toBe(990);
  });

  it('refuses to request paid generation without an Owner-approved USD cap', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env, { capUsdCents: 0 });
    expect(() => env!.services.generation.requestAttempt(projectId, shotId)).toThrow(/USD cap/);
  });

  it('does not send when the estimate exceeds the remaining USD cap, and releases the attempt', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env, { capUsdCents: 50 });
    env.provider.estimateQueue.push(async () => ({ usd: '0.51' }));
    const job = env.services.generation.requestAttempt(projectId, shotId);
    await drain(env, 1);
    const j = env.services.generation.get(job.id);
    expect(j.status).toBe('not_submitted');
    expect(j.lastError).toMatch(/exceeds the remaining USD cap \$0\.50/);
    expect(env.provider.submits).toHaveLength(0);
    expect(env.services.budget.summary(projectId).reservedUsdCents + env.services.budget.summary(projectId).committedUsdCents).toBe(0);
  });

  it('counts other attempts against the cap: the second shot does not fit', async () => {
    env = await makeEnv();
    const { projectId, shotIds } = readyForGeneration(env, { capUsdCents: 15, allShots: true });
    const a = env.services.generation.requestAttempt(projectId, shotIds[0]!);
    const b = env.services.generation.requestAttempt(projectId, shotIds[1]!);
    await drain(env, 1);
    const statuses = [env.services.generation.get(a.id).status, env.services.generation.get(b.id).status].sort();
    expect(statuses).toEqual(['not_submitted', 'queued']);
    expect(env.provider.submits).toHaveLength(1);
    expect(env.services.budget.summary(projectId).committedUsdCents).toBe(10);
  });

  it('rechecks revocation after the estimate and before the POST', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const { budget } = env.services;
    env.provider.estimateQueue.push(async () => {
      // The Owner withdraws approval while the estimate is in flight.
      budget.setBudget(projectId, { capCredits: 100, generationEnabled: false, pilot: true, approvedNote: 'withdrawn' });
      return { usd: '0.094' };
    });
    const job = env.services.generation.requestAttempt(projectId, shotId);
    await drain(env, 1);
    expect(env.provider.submits).toHaveLength(0);
    expect(env.services.generation.get(job.id).status).toBe('not_submitted');
    expect(env.services.generation.get(job.id).lastError).toMatch(/withdrew generation approval/);
  });

  it('rechecks the USD cap after the estimate when the Owner lowers it meanwhile', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env, { capUsdCents: 1000 });
    env.provider.estimateQueue.push(async () => {
      env!.services.db.prepare('UPDATE budgets SET cap_usd_cents=5 WHERE project_id=?').run(projectId);
      return { usd: '0.094' };
    });
    const job = env.services.generation.requestAttempt(projectId, shotId);
    await drain(env, 1);
    expect(env.provider.submits).toHaveLength(0);
    expect(env.services.generation.get(job.id).status).toBe('not_submitted');
  });

  it('retries a failed estimate a bounded number of times and never submits without one', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    for (let i = 0; i < 3; i++) env.provider.estimateQueue.push(async () => Promise.reject(new ProviderError('safe', 'estimate 503')));
    const job = env.services.generation.requestAttempt(projectId, shotId);
    await drain(env, 3);
    expect(env.provider.estimates).toHaveLength(3);
    expect(env.provider.submits).toHaveLength(0);
    expect(env.services.generation.get(job.id).status).toBe('not_submitted');
  });

  it('recovers when a later estimate succeeds', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    env.provider.estimateQueue.push(async () => Promise.reject(new ProviderError('safe', 'estimate 503')));
    const job = env.services.generation.requestAttempt(projectId, shotId);
    await drain(env, 2);
    expect(env.services.generation.get(job.id).status).toBe('queued');
    expect(env.provider.submits).toHaveLength(1);
  });

  it('keeps a failed generation committed but shows the refund Higgsfield documents as expected, not confirmed', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.statusQueue.push(async () => ({ status: 'failed', outputUrls: [], error: 'boom' }));
    await drain(env, 2);
    expect(env.services.generation.get(job.id).status).toBe('failed');
    const s = env.services.budget.summary(projectId);
    expect(s.committedUsdCents).toBe(10);
    expect(s.refundExpectedUsdCents).toBe(10);
    expect(s.remainingUsdCents).toBe(990);
  });

  it('never estimates or charges USD for DEVELOPMENT MOCK attempts', async () => {
    env = await makeEnv();
    env.provider.mode = 'mock';
    const { projectId, shotId } = readyForGeneration(env, { capUsdCents: 0 });
    env.services.generation.requestAttempt(projectId, shotId);
    await drain(env, 1);
    expect(env.provider.estimates).toHaveLength(0);
  });
});
