import { afterEach, describe, expect, it } from 'vitest';
import { ambiguousFail, makeEnv, permanentFail, readyForGeneration, safeFail, type TestEnv } from './helpers.js';

let env: TestEnv;
afterEach(async () => {
  await env?.close();
});

/** Advance the worker: process every job, treating all scheduled retries as due. */
async function drain(e: TestEnv, rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    e.services.db.prepare("UPDATE generation_jobs SET next_attempt_at=NULL WHERE status IN ('pending','queued','in_progress','downloading')").run();
    await e.services.generation.tick();
  }
}

describe('generation: budget gate and single paid path', () => {
  it('refuses generation outside in_generation/dailies_review even with budget', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    env.services.db.prepare("UPDATE projects SET state='budget_approved' WHERE id=?").run(projectId);
    expect(() => env.services.generation.requestAttempt(projectId, shotId)).toThrow(/budget gate invariant/);
    expect(env.provider.submits).toHaveLength(0);
  });

  it('refuses when generation is not enabled or the cap would be exceeded (zero budget by default)', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env, { enabled: false });
    expect(() => env.services.generation.requestAttempt(projectId, shotId)).toThrow(/not enabled/);
    env.services.budget.setBudget(projectId, { capCredits: 9.99, generationEnabled: true, pilot: true, approvedNote: 'owner' });
    // Kling 5s x 2 credits/s = 10 credits > 9.99
    expect(() => env.services.generation.requestAttempt(projectId, shotId)).toThrow(/needs 10 credits; 9.99 remain/);
    expect(env.provider.submits).toHaveLength(0);
  });

  it('refuses to spend when media verification is unavailable', async () => {
    env = await makeEnv({ mediaAvailable: false });
    const { projectId, shotId } = readyForGeneration(env);
    expect(() => env.services.generation.requestAttempt(projectId, shotId)).toThrow(/cannot be verified/);
  });

  it('rounds tiny costs up so they never become free', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env, { cost: 0.0001 });
    const job = env.services.generation.requestAttempt(projectId, shotId);
    expect(job.estimatedCredits).toBe(0.01);
    expect(env.services.budget.summary(projectId).reservedCredits).toBe(0.01);
  });

  it('never lets reservations across shots exceed the cap', async () => {
    env = await makeEnv();
    // Cap 15 fits one 10-credit attempt but not two.
    const { projectId, shotId, shotIds } = readyForGeneration(env, { cap: 15, allShots: true });
    const other = { id: shotIds.find((id) => id !== shotId)! };
    env.services.generation.requestAttempt(projectId, shotId);
    expect(() => env.services.generation.requestAttempt(projectId, other.id)).toThrow(/remain/);
    expect(env.services.budget.summary(projectId).reservedCredits).toBe(10);
  });

  it('keeps the attempt limit across a restart', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    env.services.creative.setMaxAttempts(projectId, 1);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.statusQueue.push(async () => ({ status: 'failed', outputUrls: [] }));
    await drain(env);
    expect(env.services.generation.get(job.id).status).toBe('failed');
    const { dataDir, dbPath } = env;
    await env.close();
    env = await makeEnv({ dataDir, dbPath });
    env.services.creative.buildPromptPackage(projectId, shotId, { model: 'kling-3-pro-t2v' });
    expect(() => env.services.generation.requestAttempt(projectId, shotId)).toThrow(/attempt/i);
    expect(env.provider.submits).toHaveLength(0);
  });

  it('prevents duplicate attempts for the same shot and enforces max_attempts', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    expect(job.attemptId).toBe('SC010-SH020-T01');
    expect(job.idempotencyKey).toBe('PRJ-LAMPLIGHT:SC010-SH020:SC010-SH020-T01:r2');
    expect(() => env.services.generation.requestAttempt(projectId, shotId)).toThrow(/must be prompt_ready|in flight/);
    expect(env.services.budget.summary(projectId).reservedCredits).toBe(10);
  });
});

describe('generation: submission, retries and reconciliation', () => {
  it('submits once with the persisted Idempotency-Key, polls, downloads, verifies and moves the shot to review', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.statusQueue.push(async () => ({ status: 'in_progress', outputUrls: [] }));
    env.provider.statusQueue.push(async () => ({ status: 'completed', outputUrls: ['https://cdn.example/v.mp4'] }));
    await drain(env);
    expect(env.provider.submits).toHaveLength(1);
    expect(env.provider.submits[0]!.idempotencyKey).toBe(job.idempotencyKey);
    expect(env.provider.submits[0]!.apiPath).toBe('kling-video/v3.0/pro/text-to-video');
    expect(env.provider.submits[0]!.body).toMatchObject({ duration: 5, aspect_ratio: '16:9', sound: 'on', cfg_scale: 0.5 });
    const done = env.services.generation.get(job.id);
    expect(done.status).toBe('completed');
    expect(env.media.downloads).toEqual(['https://cdn.example/v.mp4']);
    expect(env.services.creative.shotState(projectId, shotId).state).toBe('creative_review');
    expect(env.services.creative.getProject(projectId).state).toBe('dailies_review'); // P11 automatic
    expect(env.services.budget.summary(projectId)).toMatchObject({ reservedCredits: 0, committedCredits: 10 });
  });

  it('never auto-resubmits an ambiguous failure; owner resubmission reuses the same key', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.submitQueue.push(ambiguousFail());
    await drain(env);
    expect(env.provider.submits).toHaveLength(1);
    expect(env.services.generation.get(job.id).status).toBe('needs_reconciliation');
    expect(env.services.creative.shotState(projectId, shotId).state).toBe('needs_reconciliation');
    // Committed, not released: the provider may have accepted it.
    expect(env.services.budget.summary(projectId).committedCredits).toBe(10);
    await drain(env);
    expect(env.provider.submits).toHaveLength(1);

    env.services.generation.reconcile(job.id, 'resubmit', 'checked dashboard, nothing visible');
    await drain(env, 1);
    expect(env.provider.submits).toHaveLength(2);
    expect(env.provider.submits[1]!.idempotencyKey).toBe(env.provider.submits[0]!.idempotencyKey);
    expect(env.provider.submits[1]!.body).toEqual(env.provider.submits[0]!.body);
    expect(env.services.generation.get(job.id).status).toBe('queued');
  });

  it('retries safe failures a bounded number of times, then releases the reservation', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.submitQueue.push(safeFail(), safeFail(), safeFail(), safeFail());
    await drain(env, 8);
    expect(env.provider.submits).toHaveLength(3);
    const j = env.services.generation.get(job.id);
    expect(j.status).toBe('not_submitted');
    expect(env.services.budget.summary(projectId)).toMatchObject({ reservedCredits: 0, committedCredits: 0 });
    expect(env.services.creative.shotState(projectId, shotId).state).toBe('prompt_ready');
    // A never-submitted attempt does not consume one of the shot's max_attempts, but its ID is not reused.
    const next = env.services.generation.requestAttempt(projectId, shotId);
    expect(next.attemptId).toBe('SC010-SH020-T02');
  });

  it('treats a provider refusal as final and failed generations as committed liability', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const a = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.submitQueue.push(permanentFail());
    await drain(env);
    expect(env.services.generation.get(a.id).status).toBe('rejected');
    expect(env.services.budget.summary(projectId).committedCredits).toBe(0);
    expect(env.services.creative.shotState(projectId, shotId).state).toBe('provider_failed');

    env.services.creative.buildPromptPackage(projectId, shotId, { model: 'kling-3-pro-t2v' });
    const b = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.statusQueue.push(async () => ({ status: 'failed', outputUrls: [], error: 'Generation failed' }));
    await drain(env);
    expect(env.services.generation.get(b.id).status).toBe('failed');
    expect(env.services.budget.summary(projectId).committedCredits).toBe(10);
  });

  it('recovers a crash during submission as needs_reconciliation (attempt count persisted first)', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    // Simulate the process dying after the attempt counter was persisted but before the response.
    env.services.db.prepare("UPDATE generation_jobs SET status='submitting', submit_attempts=1 WHERE id=?").run(job.id);
    const { dataDir, dbPath } = env;
    await env.close();
    env = await makeEnv({ dataDir, dbPath });
    env.services.generation.recover();
    const j = env.services.generation.get(job.id);
    expect(j.status).toBe('needs_reconciliation');
    expect(j.submitAttempts).toBe(1);
    await drain(env);
    expect(env.provider.submits).toHaveLength(0);
  });

  it('does not count a take as complete when verification fails', async () => {
    env = await makeEnv({ inspectOk: false });
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.statusQueue.push(async () => ({ status: 'completed', outputUrls: ['https://cdn.example/v.mp4'] }));
    await drain(env);
    const j = env.services.generation.get(job.id);
    expect(j.status).toBe('verification_failed');
    expect(j.lastError).toContain('duration 2s, expected 5s');
    expect(env.services.creative.shotState(projectId, shotId).state).toBe('provider_failed');
    const asset = env.services.db.prepare('SELECT verified FROM assets WHERE attempt_id=?').get(job.attemptId) as { verified: number };
    expect(asset.verified).toBe(0);
    // Delivered output was charged: it stays committed.
    expect(env.services.budget.summary(projectId)).toMatchObject({ reservedCredits: 0, committedCredits: 10 });
  });

  it('re-checks approval at dispatch: withdrawn approval or a lowered cap sends nothing and releases', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const a = env.services.generation.requestAttempt(projectId, shotId);
    env.services.budget.setBudget(projectId, { capCredits: 100, generationEnabled: false, pilot: true, approvedNote: 'withdrawn' });
    await drain(env);
    expect(env.provider.submits).toHaveLength(0);
    expect(env.services.generation.get(a.id)).toMatchObject({ status: 'not_submitted' });
    expect(env.services.generation.get(a.id).lastError).toContain('withdrew generation approval');
    expect(env.services.creative.shotState(projectId, shotId).state).toBe('prompt_ready');
    expect(env.services.budget.summary(projectId).reservedCredits).toBe(0);

    env.services.budget.setBudget(projectId, { capCredits: 100, generationEnabled: true, pilot: true, approvedNote: 'again' });
    const b = env.services.generation.requestAttempt(projectId, shotId);
    // setBudget refuses a cap below current usage; lower it underneath to prove dispatch re-checks anyway.
    expect(() => env.services.budget.setBudget(projectId, { capCredits: 5, generationEnabled: true, pilot: true, approvedNote: 'cap lowered' })).toThrow(/already reserved/);
    env.services.db.prepare('UPDATE budgets SET cap_credits=5 WHERE project_id=?').run(projectId);
    await drain(env);
    expect(env.provider.submits).toHaveLength(0);
    expect(env.services.generation.get(b.id).status).toBe('not_submitted');
  });

  it('re-checks approval before every safe retry', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.submitQueue.push(safeFail());
    await env.services.generation.tick();
    expect(env.provider.submits).toHaveLength(1);
    expect(env.services.generation.get(job.id).status).toBe('pending');
    env.services.budget.setBudget(projectId, { capCredits: 100, generationEnabled: false, pilot: true, approvedNote: 'withdrawn' });
    await drain(env);
    expect(env.provider.submits).toHaveLength(1);
    expect(env.services.generation.get(job.id).status).toBe('not_submitted');
  });

  it('holds dispatch while the project is on hold and resumes afterwards', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.services.creative.transition(projectId, { to: 'on_hold', reason: 'owner pause' });
    await drain(env);
    expect(env.provider.submits).toHaveLength(0);
    expect(env.services.generation.get(job.id).status).toBe('pending');
    expect(env.services.budget.summary(projectId).reservedCredits).toBe(10);
    env.services.creative.transition(projectId, { to: 'in_generation', reason: 'resume' });
    await drain(env, 1);
    expect(env.provider.submits).toHaveLength(1);
  });

  it('never releases credits for an attempt that was ambiguous, even if the resend is blocked or refused', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    env.provider.submitQueue.push(ambiguousFail());
    await drain(env);
    env.services.generation.reconcile(job.id, 'resubmit', 'nothing visible in dashboard');
    env.services.budget.setBudget(projectId, { capCredits: 100, generationEnabled: false, pilot: true, approvedNote: 'withdrawn' });
    await drain(env);
    expect(env.provider.submits).toHaveLength(1);
    expect(env.services.generation.get(job.id).status).toBe('needs_reconciliation');
    expect(env.services.budget.summary(projectId).committedCredits).toBe(10);

    env.services.budget.setBudget(projectId, { capCredits: 100, generationEnabled: true, pilot: true, approvedNote: 'again' });
    env.services.generation.reconcile(job.id, 'resubmit', 'retry');
    env.provider.submitQueue.push(safeFail());
    await drain(env);
    expect(env.services.generation.get(job.id).status).toBe('needs_reconciliation');
    expect(env.services.budget.summary(projectId).committedCredits).toBe(10);
  });

  it('cancels a pending attempt locally and releases its reservation', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const job = env.services.generation.requestAttempt(projectId, shotId);
    await env.services.generation.cancel(job.id);
    expect(env.services.generation.get(job.id).status).toBe('not_submitted');
    expect(env.services.budget.summary(projectId).reservedCredits).toBe(0);
    expect(env.provider.submits).toHaveLength(0);
  });
});
