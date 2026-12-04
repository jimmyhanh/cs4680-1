import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assemblePrompt, formatG, referenceErrors, safeReferenceErrors } from '../src/creative/rules.js';
import { bundleSchemaErrors } from '../src/creative/schema.js';
import type { Bundle } from '../src/creative/types.js';
import { FIXTURE_PATH, fixtureBundle, makeEnv, type TestEnv } from './helpers.js';

const fixture = (): Bundle => JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as Bundle;

describe('creative contract port (templates/tools/creative_tools.py)', () => {
  it('reproduces every stored fixture prompt package byte for byte', () => {
    const b = fixture();
    expect(b.prompts.length).toBeGreaterThan(0);
    for (const pkg of b.prompts) {
      const shot = b.shots.find((s) => s.id === pkg['shot_id'])!;
      const out = assemblePrompt(b, shot);
      expect(out.prompt).toBe(pkg['prompt']);
      expect(out.sections).toEqual(pkg['sections']);
      expect(out.negative_prompt).toBe(pkg['negative_prompt']);
    }
  });

  it('validates the fixture against the JSON Schema and reference rules', () => {
    const b = fixture();
    expect(bundleSchemaErrors(b)).toEqual([]);
    expect(referenceErrors(b)).toEqual([]);
  });

  it('reports dangling references and wardrobe mismatches like the reference implementation', () => {
    const b = fixture();
    (b.shots[0] as Record<string, unknown>)['costumes'] = ['CST-NOBODY-01'];
    const errs = referenceErrors(b);
    expect(errs).toContain(`${b.shots[0]!.id}: unknown reference CST-NOBODY-01`);
    expect(errs.some((e) => e.includes('costume for CHR-MARA must be'))).toBe(true);
  });

  it('matches duplicate detection of the reference implementation (t1k 637ec80)', () => {
    const dup = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
    const a = fixture();
    a.characters.push(dup(a.characters[0]!));
    const ma = referenceErrors(a).join(' | ');
    expect(ma).toContain('duplicate id CHR-MARA');
    expect(ma).toContain('duplicate id CST-MARA-01');
    const b = fixture();
    b.shots.push(dup(b.shots[0]!));
    expect(referenceErrors(b).join(' | ')).toContain('duplicate id SC010-SH010 (shots, shots)');
    const c = fixture();
    c.storyboard.frames.push(dup(c.storyboard.frames[0]!));
    c.storyboard.reference_requests.push(dup((c.characters[0]!['reference_requests'] as Record<string, unknown>[])[0]!));
    c.prompts.push(dup(c.prompts[0]!));
    const mc = referenceErrors(c).join(' | ');
    expect(mc).toContain('duplicate id SB-SC010-SH010-START');
    expect(mc).toContain('duplicate id REF-CHR-MARA-01');
    expect(mc).toContain('duplicate prompt package SC010-SH020 rev 1');
  });

  it('never crashes on malformed bundles and checks references only after the schema passes', async () => {
    const b = fixture();
    delete (b.shots[0] as Record<string, unknown>)['camera'];
    (b.scenes[0] as Record<string, unknown>)['wardrobe'] = null;
    const out = safeReferenceErrors(b);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('malformed bundle');
    const env = await makeEnv();
    try {
      const bad = fixtureBundle();
      delete (bad.shots[0] as Record<string, unknown>)['camera'];
      try {
        env.services.creative.importBundle(bad);
        expect.unreachable();
      } catch (err) {
        const details = (err as { details: string[] }).details;
        expect(details.some((d) => d.includes('camera'))).toBe(true);
        expect(details).toContain('reference/continuity checks skipped until schema errors are fixed');
      }
    } finally {
      await env.close();
    }
  });

  it('formats lens lengths like Python {:g}', () => {
    expect(formatG(85)).toBe('85');
    expect(formatG(35.0)).toBe('35');
    expect(formatG(50.5)).toBe('50.5');
    expect(formatG(24.123456789)).toBe('24.1235');
  });
});

describe('CreativeService', () => {
  let env: TestEnv;
  beforeEach(async () => {
    env = await makeEnv();
  });
  afterEach(async () => {
    await env.close();
  });

  const brief = { title: 'The Last Signal', runtime_target_s: 60, genre: ['Science fiction'], audience: 'Adults', visual_style: 'Photorealistic, cold' };

  it('creates a project with a contract ID, zero budget and draft state, persisted across reopen', async () => {
    const p = env.services.creative.createProject(brief);
    expect(p.id).toBe('PRJ-THE-LAST-SIGNAL');
    expect(p.state).toBe('draft');
    expect(p.bundle.project.budget_ceiling).toBe(0);
    expect(env.services.budget.summary(p.id).capCredits).toBe(0);
    expect(() => env.services.creative.createProject(brief)).toThrow(/never reused/);

    const dataDir = env.dataDir;
    const dbPath = env.dbPath;
    await env.close();
    env = await makeEnv({ dataDir, dbPath });
    expect(env.services.creative.getProject('PRJ-THE-LAST-SIGNAL').bundle.project.title).toBe('The Last Signal');
  });

  it('rejects malformed IDs and requires proposed bible IDs', () => {
    const { creative } = env.services;
    const p = creative.createProject(brief);
    expect(() => creative.createEntity(p.id, 'characters', { name: 'Ada' })).toThrow(/Propose an ID/);
    expect(() => creative.createEntity(p.id, 'characters', { id: 'CHR-ada', name: 'Ada' })).toThrow(/does not match/);
  });

  it('enforces optimistic concurrency, keeps every prior version, and never reuses retired IDs', () => {
    const { creative } = env.services;
    creative.importBundle(fixtureBundle());
    const id = 'PRJ-LAMPLIGHT';
    const env1 = creative.bundle(id).environments[0]!;
    const updated = creative.updateEntity(id, 'environments', env1.id, { layout_notes: 'Stair opening south; lens centre.' }, env1.rev);
    expect(updated.rev).toBe(env1.rev + 1);
    expect(() => creative.updateEntity(id, 'environments', env1.id, { layout_notes: 'x' }, env1.rev)).toThrow(/edited rev/);
    const last = updated.history.at(-1)!;
    expect(last.snapshot_ref).toMatch(/^rev:\d+$/);
    expect(creative.getSnapshot(id, last.snapshot_ref!)['layout_notes']).toBe(env1['layout_notes']);
    expect(() => creative.updateEntity(id, 'environments', env1.id, { id: 'ENV-OTHER' }, updated.rev)).toThrow(/managed by the server/);
  });

  it('marks dependent shots continuity-stale when a bible entity changes (§3.4)', () => {
    const { creative } = env.services;
    creative.importBundle(fixtureBundle());
    const id = 'PRJ-LAMPLIGHT';
    const mara = creative.bundle(id).characters.find((c) => c.id === 'CHR-MARA')!;
    creative.updateEntity(id, 'characters', 'CHR-MARA', { speech_style: 'Very few words.' }, mara.rev);
    const shots = creative.bundle(id).shots.filter((s) => (s['characters'] as { character_id: string }[]).some((c) => c.character_id === 'CHR-MARA'));
    expect(shots.length).toBeGreaterThan(0);
    for (const s of shots) {
      expect(s['continuity_stale']).toBe(true);
      expect(s['stale_causes']).toContainEqual({ entity_id: 'CHR-MARA', rev: mara.rev + 1 });
    }
  });

  it('builds a validated prompt package identical to the deterministic assembly and clears staleness', () => {
    const { creative } = env.services;
    creative.importBundle(fixtureBundle());
    const id = 'PRJ-LAMPLIGHT';
    const shot = creative.bundle(id).shots.find((s) => s.id === 'SC010-SH020')!;
    // image_to_video needs a hosted start frame, which is an explicit, honest blocker.
    expect(() => creative.buildPromptPackage(id, 'SC010-SH020')).toThrow(/start-frame URL/);
    creative.updateEntity(id, 'shots', 'SC010-SH020', { generation_kind: 'text_to_video' }, shot.rev);
    const pkg = creative.buildPromptPackage(id, 'SC010-SH020', { model: 'kling-3-pro-t2v' });
    const expected = fixture().prompts.find((p) => p['shot_id'] === 'SC010-SH020')!;
    expect(pkg['prompt']).toBe(expected['prompt']);
    expect(pkg['model']).toMatchObject({ model_id: 'kling-3-pro-t2v', catalog_snapshot_date: '2026-12-04', params: { duration: 5, aspect_ratio: '16:9' } });
    expect(pkg['validated']).toBe(true);
    const after = creative.bundle(id).shots.find((s) => s.id === 'SC010-SH020')!;
    expect(after['state']).toBe('prompt_ready');
    expect(after['continuity_stale']).toBe(false);
    expect(referenceErrors(creative.bundle(id))).toEqual([]);
  });

  it('refuses unknown models and fields not in the verified catalog', () => {
    const { creative } = env.services;
    creative.importBundle(fixtureBundle());
    const shot = creative.bundle('PRJ-LAMPLIGHT').shots.find((s) => s.id === 'SC010-SH020')!;
    creative.updateEntity('PRJ-LAMPLIGHT', 'shots', shot.id, { generation_kind: 'text_to_video' }, shot.rev);
    expect(() => creative.buildPromptPackage('PRJ-LAMPLIGHT', shot.id, { model: 'made-up-model' })).toThrow(/not in the verified Higgsfield catalog/);
  });

  it('walks gates with concrete blockers and required approver roles, and locks scenes at P4', () => {
    const { creative } = env.services;
    const p = creative.createProject(brief);
    expect(() => creative.transition(p.id, { to: 'brief_approved', roles: [] })).toThrow(/role\(s\): owner/);
    creative.transition(p.id, { to: 'brief_approved', roles: ['owner'] });
    try {
      creative.transition(p.id, { to: 'screenplay_draft', roles: ['creative_director'] });
      expect.unreachable();
    } catch (err) {
      expect((err as { details: string[] }).details).toEqual(['Write the logline', 'Write the synopsis']);
    }
    const view = creative.getProject(p.id);
    expect(view.next?.gate).toBe('P3');
    expect(view.next?.blockers).toHaveLength(2);
    const reviews = view.bundle.reviews.filter((r) => r['kind'] === 'gate');
    expect(reviews[0]).toMatchObject({ gate: 'P2', role: 'owner', decision: 'approved' });
    expect(() => creative.transition(p.id, { to: 'released', roles: ['owner', 'qa'] })).toThrow(/next state is screenplay_draft/);
  });

  it('enforces P4 screenplay tags and runtime, locks scenes, and reopen unlocks them', () => {
    const { creative } = env.services;
    const b = fixtureBundle();
    creative.importBundle(b);
    const id = 'PRJ-LAMPLIGHT';
    creative.transition(id, { to: 'brief_approved', roles: ['owner'] });
    creative.transition(id, { to: 'screenplay_draft', roles: ['creative_director'] });
    expect(creative.gateBlockers(id, 'screenplay_locked')).toContain('SC010: the screenplay must contain its heading tagged [SC010] (§12)');
    creative.updateScreenplay(id, 'INT. LAMP ROOM - NIGHT [SC010]\n\nMara climbs.', 1);
    expect(creative.gateBlockers(id, 'screenplay_locked')).toEqual([]);
    creative.transition(id, { to: 'screenplay_locked', roles: ['creative_director', 'owner'] });
    const scene = creative.bundle(id).scenes[0]!;
    expect(scene.lock?.gate).toBe('P4');
    expect(() => creative.updateEntity(id, 'scenes', scene.id, { weather: 'calm' }, scene.rev)).toThrow(/locked by gate P4/);
    expect(() => creative.updateScreenplay(id, 'x', 2)).toThrow(/locked by gate P4/);
    creative.reopen(id, 'screenplay_draft', 'Storm must start earlier', 'creative_director');
    const reopened = creative.bundle(id).scenes[0]!;
    expect(reopened.lock).toBeNull();
    expect(creative.updateEntity(id, 'scenes', scene.id, { weather: 'calm' }, reopened.rev)['weather']).toBe('calm');
  });

  it('keeps illustrative data out of real production (§1.2)', () => {
    const { creative } = env.services;
    expect(() => creative.importBundle(fixture())).toThrow(/load example/);
    const ex = creative.loadExample(FIXTURE_PATH);
    expect(ex.illustrative).toBe(true);
    expect(ex.title).toMatch(/ILLUSTRATIVE EXAMPLE/);
    expect(creative.gateBlockers(ex.id, 'budget_requested')).toContain('Illustrative example projects can never request budget or generate (§1.2)');
  });

  it('rejects a vague revision request and records reviews against an exact rev', async () => {
    const { creative } = env.services;
    creative.importBundle(fixtureBundle());
    const id = 'PRJ-LAMPLIGHT';
    const b = creative.bundle(id);
    const shot = b.shots.find((s) => s.id === 'SC010-SH020')!;
    shot['state'] = 'creative_review';
    env.services.db.prepare('UPDATE projects SET bundle=? WHERE id=?').run(JSON.stringify(b), id);
    const vague = { scene_id: 'SC010', severity: 'major', category: 'lighting', observed: 'looks wrong', correction: 'make it better please' };
    expect(() => creative.reviewShot(id, shot.id, { decision: 'revision_requested', role: 'creative_director', attemptId: 'SC010-SH020-T01', findings: [vague] })).toThrow(/name a prompt section or parameter/);
    expect(() => creative.reviewShot(id, shot.id, { decision: 'approved', role: 'creative_director', attemptId: 'SC010-SH020-T01' })).toThrow(/no verified media/);
    const r = creative.reviewShot(id, shot.id, {
      decision: 'revision_requested',
      role: 'creative_director',
      attemptId: 'SC010-SH020-T01',
      findings: [{ ...vague, correction: 'lighting: key light from camera left, warm 2700K' }],
    });
    expect(r['id']).toMatch(/^RVW-\d{4}$/);
    expect(r['target_rev']).toBe(shot.rev);
    expect(creative.shotState(id, shot.id).state).toBe('revision_requested');
  });
});
