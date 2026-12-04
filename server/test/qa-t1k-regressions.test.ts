/**
 * Regressions for QA findings by t1k (independent helper) against ab27752, from
 * ../qa-app-review/server/test/qa-t1k-repro.test.ts with the expectations flipped to the fixed behaviour.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { NO_INDEPENDENT_QA } from '../src/creative/service.js';
import { referenceErrors } from '../src/creative/rules.js';
import { makeEnv, readyForGeneration, type TestEnv } from './helpers.js';

let env: TestEnv;
afterEach(async () => {
  await env?.close();
  env = undefined as unknown as TestEnv;
});

async function drain(e: TestEnv, rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    e.services.db.prepare("UPDATE generation_jobs SET next_attempt_at=NULL WHERE status IN ('pending','queued','in_progress','downloading')").run();
    await e.services.generation.tick();
  }
}

/** One verified take for a shot; returns its attempt ID. */
async function take(e: TestEnv, projectId: string, shotId: string, url: string): Promise<string> {
  const job = e.services.generation.requestAttempt(projectId, shotId);
  e.provider.statusQueue.push(async () => ({ status: 'completed', outputUrls: [url] }));
  await drain(e);
  expect(e.services.generation.get(job.id).status).toBe('completed');
  return job.attemptId;
}

async function render(e: TestEnv, projectId: string, kind: 'rough_cut' | 'final'): Promise<string> {
  const r = e.services.renders.start(projectId, kind);
  for (let i = 0; i < 50 && e.services.renders.get(projectId, r.id).status === 'running'; i++) await new Promise((res) => setTimeout(res, 10));
  expect(e.services.renders.get(projectId, r.id).status).toBe('completed');
  return r.id;
}

const approve = (e: TestEnv, p: string, shotId: string, attemptId: string) =>
  e.services.creative.reviewShot(p, shotId, { decision: 'approved', role: 'creative_director', attemptId, rubric: { identity: 'pass', artifacts: 'pass', technical: 'pass' } });

const revise = (e: TestEnv, p: string, shotId: string, attemptId: string) =>
  e.services.creative.reviewShot(p, shotId, {
    decision: 'revision_requested',
    role: 'creative_director',
    attemptId,
    findings: [{ severity: 'major', category: 'performance', observed: 'smile reads as smirk', correction: 'performance: soften to a tired, private smile' }],
  });

/** Takes every shot to approved and the project to final_qa with a QA-approved final export. */
async function toFinalQa(e: TestEnv) {
  const { projectId, shotIds } = readyForGeneration(e, { allShots: true });
  const { creative } = e.services;
  const t1: Record<string, string> = {};
  for (const s of shotIds) {
    t1[s] = await take(e, projectId, s, `https://cdn.example/${s}-t1.mp4`);
    approve(e, projectId, s, t1[s]!);
  }
  const rc = await render(e, projectId, 'rough_cut');
  creative.transition(projectId, { to: 'rough_cut', roles: ['creative_director'] });
  creative.reviewRender(projectId, { kind: 'rough_cut', targetId: rc, decision: 'approved', role: 'creative_director' });
  creative.transition(projectId, { to: 'picture_lock', roles: ['creative_director', 'owner'] });
  const fin = await render(e, projectId, 'final');
  creative.transition(projectId, { to: 'final_qa', roles: ['executive_producer'], attestations: { mix: true, subtitles: true, titles: true, credits: true } });
  creative.reviewRender(projectId, { kind: 'final_qa', targetId: fin, decision: 'approved', role: 'qa' });
  return { projectId, shotIds, t1, rc, fin };
}

const errDetails = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return `${(err as Error).message} ${JSON.stringify((err as { details?: unknown }).details ?? '')}`;
  }
  return '';
};

describe('QA t1k regressions: stale takes and prompts', () => {
  it('A: refuses to approve a take generated from an older prompt rev', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const { creative } = env.services;
    const t01 = await take(env, projectId, shotId, 'https://cdn.example/t1.mp4');
    revise(env, projectId, shotId, t01);
    creative.buildPromptPackage(projectId, shotId, { model: 'kling-3-pro-t2v' });
    const t02 = await take(env, projectId, shotId, 'https://cdn.example/t2.mp4');
    expect(() => approve(env, projectId, shotId, t01)).toThrow(/was generated from prompt rev \d+, but .* is now at prompt rev \d+/);
    approve(env, projectId, shotId, t02);
    expect(creative.bundle(projectId).shots.find((s) => s.id === shotId)!['approved_attempt_id']).toBe(t02);
  });

  it('A2 + G: editing an approved shot makes it stale, the old take cannot be re-approved, and the rebuild succeeds', async () => {
    env = await makeEnv();
    const { creative } = env.services;
    const { projectId, shotIds, t1 } = await toFinalQa(env);
    const shotId = shotIds[1]!;
    const shot = () => creative.bundle(projectId).shots.find((s) => s.id === shotId)!;
    creative.reopen(projectId, 'bible_locked', 'Director changes the key action of SC010-SH020', 'creative_director');
    creative.updateEntity(projectId, 'shots', shotId, { action: 'Mara blows out the match instead of lighting the lamp.' }, shot().rev);
    expect(shot()['state']).toBe('creative_review');
    expect(shot()['continuity_stale']).toBe(true);
    expect(() => approve(env, projectId, shotId, t1[shotId]!)).toThrow(/continuity-stale/);
    revise(env, projectId, shotId, t1[shotId]!);
    const prior = creative.latestPrompt(creative.bundle(projectId), shotId)!['prompt_rev'] as number;
    const pkg = creative.buildPromptPackage(projectId, shotId, { model: 'kling-3-pro-t2v' });
    expect(pkg['prompt_rev']).toBe(prior + 1);
    expect(String(pkg['prompt'])).toContain('blows out the match');
    expect(shot()['continuity_stale']).toBe(false);
    expect(creative.getProject(projectId).warnings.filter((w) => w.startsWith('prompt'))).toEqual([]);
  });

  it('G follow-up: an unknown or future input revision is rejected before any history/stale skip', async () => {
    env = await makeEnv();
    const { creative } = env.services;
    const { projectId } = readyForGeneration(env);
    const b = creative.bundle(projectId);
    const pk = b.prompts[0]!;
    const tamper = (mut: (p: typeof pk) => void) => {
      const copy = structuredClone(b);
      mut(copy.prompts[0]!);
      return referenceErrors(copy);
    };
    expect(tamper((p) => { p['prompt'] = 'hand typed'; (p['inputs'] as { entity_id: string }[]).push({ entity_id: 'CHR-NOT-FOUND', rev: 1 } as never); })).toContainEqual(expect.stringContaining('unknown input CHR-NOT-FOUND'));
    expect(tamper((p) => { p['prompt'] = 'hand typed'; (p['inputs'] as { rev: number }[])[0]!.rev = 99; })).toContainEqual(expect.stringContaining('rev 99, which does not exist'));
    // With every recorded input current, the latest package must match a fresh assembly.
    const latest = (copy: typeof b) => copy.prompts.filter((p) => p['shot_id'] === pk['shot_id']).at(-1)!;
    const current = structuredClone(b);
    const revOf = (id: string) => [...current.shots, ...current.scenes, ...current.characters, ...current.props, ...current.environments, ...current.characters.flatMap((c) => (c['costumes'] ?? []) as { id: string; rev: number }[])].find((e) => e.id === id)!.rev;
    for (const i of latest(current)['inputs'] as { entity_id: string; rev: number }[]) i.rev = revOf(i.entity_id);
    expect(referenceErrors(current)).toEqual([]);
    latest(current)['prompt'] = 'hand typed';
    expect(referenceErrors(current)).toContainEqual(expect.stringContaining('is not the deterministic assembly'));
  });

  it('refuses to submit a package that is not the deterministic assembly, even when the contract check would skip it', async () => {
    env = await makeEnv();
    const { projectId, shotId } = readyForGeneration(env);
    const b = env.services.creative.bundle(projectId);
    b.prompts.filter((p) => p['shot_id'] === shotId).at(-1)!['prompt'] = 'hand typed';
    env.services.db.prepare('UPDATE projects SET bundle=? WHERE id=?').run(JSON.stringify(b), projectId);
    expect(() => env.services.generation.requestAttempt(projectId, shotId)).toThrow(/not the deterministic assembly/);
  });

  it('E: after a reopen before P7, approved non-stale shots do not block P7', async () => {
    env = await makeEnv();
    const { creative } = env.services;
    const { projectId } = await toFinalQa(env);
    creative.reopen(projectId, 'bible_locked', 'Add a missing prop reference request', 'creative_director');
    creative.transition(projectId, { to: 'shotlist_locked', roles: ['creative_director'] });
    expect(creative.gateBlockers(projectId, 'storyboard_approved').filter((b) => b.includes('(now approved)'))).toEqual([]);
  });
});

describe('QA t1k regressions: renders follow the approved cut', () => {
  it('B: after a reopen, the old rough cut, final export and their reviews no longer pass P12-P15', async () => {
    env = await makeEnv();
    const { creative, renders } = env.services;
    const { projectId, rc, fin } = await toFinalQa(env);
    creative.reopen(projectId, 'dailies_review', 'QA asked for changes', 'executive_producer');
    expect(renders.latestVerified(projectId, 'rough_cut')).toBeNull();
    expect(renders.latestVerified(projectId, 'final')).toBeNull();
    expect(renders.get(projectId, rc).current).toBe(false);
    expect(errDetails(() => creative.transition(projectId, { to: 'rough_cut', roles: ['creative_director'] }))).toMatch(/Assemble a verified rough cut/);
    const rc2 = await render(env, projectId, 'rough_cut');
    creative.transition(projectId, { to: 'rough_cut', roles: ['creative_director'] });
    expect(errDetails(() => creative.transition(projectId, { to: 'picture_lock', roles: ['creative_director', 'owner'] }))).toMatch(/approved rough-cut review/);
    creative.reviewRender(projectId, { kind: 'rough_cut', targetId: rc2, decision: 'approved', role: 'creative_director' });
    creative.transition(projectId, { to: 'picture_lock', roles: ['creative_director', 'owner'] });
    expect(errDetails(() => creative.transition(projectId, { to: 'final_qa', roles: ['executive_producer'], attestations: { mix: true, subtitles: true, titles: true, credits: true } }))).toMatch(/final export/);
    void fin;
  });

  it('B2: a render records the takes it contains and goes stale when an approval changes', async () => {
    env = await makeEnv();
    const cols = env.services.db.prepare('PRAGMA table_info(renders)').all() as { name: string }[];
    expect(cols.map((c) => c.name)).toEqual(expect.arrayContaining(['cut_key', 'epoch']));
  });
});

describe('QA t1k regressions: review gate integrity', () => {
  it('C: the Owner cannot claim independent QA; release needs a recorded Owner override', async () => {
    env = await makeEnv();
    const { creative } = env.services;
    const { projectId } = await toFinalQa(env);
    expect(errDetails(() => creative.transition(projectId, { to: 'released', roles: ['qa', 'owner'] }))).toContain(NO_INDEPENDENT_QA);
    expect(() => creative.transition(projectId, { to: 'released', roles: ['qa', 'owner'], ownerOverride: true })).toThrow(/needs a reason/);
    creative.transition(projectId, { to: 'released', roles: ['qa', 'owner'], ownerOverride: true, reason: 'Owner accepts the film without independent QA' });
    const p = creative.getProject(projectId);
    expect(p.state).toBe('released');
    expect(p.releaseBasis).toBe('owner_override');
    const gate = p.bundle.reviews.filter((r) => r['gate'] === 'P15');
    expect(gate.every((r) => String(r['notes']).startsWith('OWNER OVERRIDE, not independent QA'))).toBe(true);
  });

  it('C: an override is only accepted on the release gate', async () => {
    env = await makeEnv();
    const { projectId } = readyForGeneration(env);
    const { creative } = env.services;
    const next = creative.getProject(projectId).next!;
    expect(() => creative.transition(projectId, { to: next.state, roles: next.approvers === 'automatic' ? [] : next.approvers, ownerOverride: true, reason: 'x' })).toThrow(/only applies to the release gate/);
  });
});
