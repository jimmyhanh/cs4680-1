/**
 * TypeScript port of templates/tools/creative_tools.py (reference implementation by t1k):
 * referenceErrors() mirrors reference_errors() and assemblePrompt() mirrors assemble_prompt().
 * assemblePrompt must reproduce the fixture's stored sections and prompt byte for byte
 * (docs/creative-workflow.md §7, §12); see server/test/creative.test.ts.
 */
import type { Bundle, Json } from './types.js';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function costumesOf(bundle: Bundle): Any[] {
  return (bundle.characters ?? []).flatMap((c) => (c.costumes ?? []) as Any[]);
}

const byId = <T extends Any>(xs: T[] | undefined): Map<string, T> => new Map((xs ?? []).map((x) => [x['id'] as string, x]));

/** Runtime checks are gate checks (P4/P6), not save errors. */
export const isGateOnly = (message: string): boolean => /\(gate P[0-9]+\)$/.test(message);

/** Every declared ID with the group it was declared in, read from the raw arrays (mirrors raw_ids). */
function rawIds(bundle: Bundle): [string, string][] {
  const sb = (bundle.storyboard ?? {}) as Any;
  const refsOf = (xs: Any[]) => xs.flatMap((e) => (e['reference_requests'] ?? []) as Any[]);
  const groups: [string, Any[]][] = [
    ['characters', (bundle.characters ?? []) as Any[]],
    ['costumes', costumesOf(bundle)],
    ['voices', (bundle.voices ?? []) as Any[]],
    ['props', (bundle.props ?? []) as Any[]],
    ['environments', (bundle.environments ?? []) as Any[]],
    ['scenes', (bundle.scenes ?? []) as Any[]],
    ['shots', (bundle.shots ?? []) as Any[]],
    ['storyboard.frames', (sb['frames'] ?? []) as Any[]],
    [
      'reference_requests',
      [
        ...refsOf([...((bundle.characters ?? []) as Any[]), ...((bundle.props ?? []) as Any[]), ...((bundle.environments ?? []) as Any[])]),
        ...refsOf(costumesOf(bundle)),
        ...((sb['reference_requests'] ?? []) as Any[]),
      ],
    ],
    ['reviews', (bundle.reviews ?? []) as Any[]],
  ];
  return groups.flatMap(([group, items]) => items.map((item): [string, string] => [item['id'] as string, group]));
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Mirrors duplicate_errors: duplicate IDs across every group, duplicate written boards and prompt packages. */
export function duplicateErrors(bundle: Bundle): string[] {
  const errs: string[] = [];
  const seen = new Map<string, string[]>();
  for (const [id, group] of rawIds(bundle)) seen.set(id, [...(seen.get(id) ?? []), group]);
  for (const [id, groups] of [...seen.entries()].sort((a, b) => cmp(a[0], b[0]))) if (groups.length > 1) errs.push(`duplicate id ${id} (${groups.join(', ')})`);
  const boards = ((bundle.storyboard?.written_boards ?? []) as Any[]).map((b) => b['shot_id'] as string);
  for (const s of [...new Set(boards.filter((x) => boards.filter((y) => y === x).length > 1))].sort(cmp)) errs.push(`duplicate written board for ${s}`);
  const pkgs = ((bundle.prompts ?? []) as Any[]).map((p) => [p['shot_id'] as string, p['prompt_rev'] as number] as const);
  const dupPkgs = new Map<string, readonly [string, number]>();
  for (const k of pkgs) if (pkgs.filter((o) => o[0] === k[0] && o[1] === k[1]).length > 1) dupPkgs.set(`${k[0]} rev ${k[1]}`, k);
  for (const [s, r] of [...dupPkgs.values()].sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1])) errs.push(`duplicate prompt package ${s} rev ${r}`);
  return errs;
}

/** Mirrors safe_reference_errors: malformed input yields a message instead of a crash. */
export function safeReferenceErrors(bundle: Bundle): string[] {
  try {
    return referenceErrors(bundle);
  } catch (err) {
    return [`malformed bundle, reference checks aborted: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`];
  }
}

export function referenceErrors(bundle: Bundle): string[] {
  const errs: string[] = [];
  const chars = byId(bundle.characters as Any[]);
  const costumes = byId(costumesOf(bundle));
  const voices = new Set((bundle.voices ?? []).map((v) => v.id));
  const props = new Set((bundle.props ?? []).map((p) => p.id));
  const envs = new Set((bundle.environments ?? []).map((e) => e.id));
  const scenes = byId(bundle.scenes as Any[]);
  const shots = byId(bundle.shots as Any[]);
  const frames = new Set(((bundle.storyboard?.frames ?? []) as Any[]).map((f) => f['id'] as string));

  errs.push(...duplicateErrors(bundle));

  const need = (ref: unknown, pool: { has(k: string): boolean }, where: string) => {
    if (ref !== null && ref !== undefined && !pool.has(ref as string)) errs.push(`${where}: unknown reference ${String(ref)}`);
  };

  for (const [cid, c] of chars) {
    need(c['voice_id'], voices, cid);
    for (const cst of (c['costumes'] ?? []) as Any[]) {
      if (cst['character_id'] !== cid) errs.push(`${cst['id']}: character_id ${cst['character_id']} but nested under ${cid}`);
    }
  }
  for (const v of (bundle.voices ?? []) as Any[]) need(v['character_id'], chars, v['id']);

  for (const [sid, s] of scenes) {
    need(s['environment_id'], envs, sid);
    const wardrobe = (s['wardrobe'] ?? {}) as Record<string, string>;
    for (const ch of (s['characters'] ?? []) as string[]) {
      need(ch, chars, sid);
      if (!(ch in wardrobe)) errs.push(`${sid}: character ${ch} has no wardrobe entry`);
    }
    for (const [ch, cst] of Object.entries(wardrobe)) {
      need(cst, costumes, sid);
      const owner = costumes.get(cst);
      if (owner && owner['character_id'] !== ch) errs.push(`${sid}: ${cst} belongs to ${owner['character_id']}, not ${ch}`);
    }
    for (const p of (s['props'] ?? []) as string[]) need(p, props, sid);
    ((s['dialogue'] ?? []) as Any[]).forEach((line, i) => {
      need(line['character_id'], chars, `${sid}.dialogue[${i}]`);
      need(line['voice_id'], voices, `${sid}.dialogue[${i}]`);
    });
  }

  for (const [shid, sh] of shots) {
    const sc = scenes.get(sh['scene_id']);
    if (!sc) {
      errs.push(`${shid}: unknown scene ${sh['scene_id']}`);
      continue;
    }
    if (!shid.startsWith(`${sh['scene_id']}-`)) errs.push(`${shid}: id does not embed scene ${sh['scene_id']}`);
    if (sh['environment_id'] !== sc['environment_id']) errs.push(`${shid}: environment ${sh['environment_id']} differs from scene ${sc['environment_id']}`);
    const wardrobe = (sc['wardrobe'] ?? {}) as Record<string, string>;
    for (const c of (sh['characters'] ?? []) as Any[]) {
      if (!((sc['characters'] ?? []) as string[]).includes(c['character_id'])) errs.push(`${shid}: ${c['character_id']} not in scene ${sc['id']}`);
      else if (!((sh['costumes'] ?? []) as string[]).includes(wardrobe[c['character_id']] as string)) {
        errs.push(`${shid}: costume for ${c['character_id']} must be ${wardrobe[c['character_id']] ?? 'None'}`);
      }
    }
    for (const cst of (sh['costumes'] ?? []) as string[]) need(cst, costumes, shid);
    for (const p of (sh['props'] ?? []) as Any[]) {
      need(p['prop_id'], props, shid);
      need(p['held_by'], chars, shid);
    }
    for (const v of (sh['voice_ids'] ?? []) as string[]) need(v, voices, shid);
    for (const i of (sh['dialogue_refs'] ?? []) as number[]) {
      if (i >= ((sc['dialogue'] ?? []) as unknown[]).length) errs.push(`${shid}: dialogue_refs index ${i} out of range`);
    }
    need(sh['match_from'], shots, shid);
    for (const key of ['start_frame', 'end_frame']) need(sh[key], frames, shid);
    const cam = sh['camera'] as Any;
    const req = (sh['requirements'] ?? {}) as Any;
    if (req['max_duration_s'] && cam['duration_s'] > req['max_duration_s']) {
      errs.push(`${shid}: duration ${fmtNum(cam['duration_s'])}s exceeds max ${fmtNum(req['max_duration_s'])}s; split the shot`);
    }
    if (req['needs_start_frame'] && !sh['start_frame']) errs.push(`${shid}: needs_start_frame but no start_frame`);
    if (req['needs_end_frame'] && !sh['end_frame']) errs.push(`${shid}: needs_end_frame but no end_frame`);
  }

  for (const f of (bundle.storyboard?.frames ?? []) as Any[]) {
    need(f['shot_id'], shots, f['id']);
    if (!String(f['id']).startsWith(`SB-${f['shot_id']}-`)) errs.push(`${f['id']}: id does not embed shot ${f['shot_id']}`);
    if (f['source'] === 'owner_upload' && !f['rights_confirmed']) errs.push(`${f['id']}: owner upload without rights_confirmed`);
    if (f['source'] !== 'none' && !f['asset_id']) errs.push(`${f['id']}: source ${f['source']} without asset_id`);
    if (f['source'] === 'none' && f['approved']) errs.push(`${f['id']}: cannot approve a frame that does not exist`);
  }
  for (const wb of (bundle.storyboard?.written_boards ?? []) as Any[]) need(wb['shot_id'], shots, 'written_board');

  const proj = bundle.project as Any | undefined;
  if (proj && bundle.project_id !== proj['id']) errs.push('project_id does not match project.id');
  const active = (x: Any) => (x['status'] ?? 'active') === 'active';
  if (proj && scenes.size) {
    const total = [...scenes.values()].filter(active).reduce((a, s) => a + (s['est_duration_s'] as number), 0);
    if (Math.abs(total - proj['runtime_target_s']) > 0.15 * proj['runtime_target_s']) {
      errs.push(`scene runtime ${fmtNum(total)}s outside ±15% of target ${proj['runtime_target_s']}s (gate P4)`);
    }
  }
  if (proj && shots.size) {
    const total = [...shots.values()].filter(active).reduce((a, s) => a + ((s['camera'] as Any)['duration_s'] as number), 0);
    if (Math.abs(total - proj['runtime_target_s']) > 0.1 * proj['runtime_target_s']) {
      errs.push(`shot runtime ${fmtNum(total)}s outside ±10% of target ${proj['runtime_target_s']}s (gate P6)`);
    }
  }

  if (errs.length) {
    if ((bundle.prompts ?? []).length) errs.push('prompt packages not checked until reference errors are fixed');
    return errs;
  }
  errs.push(...promptErrors(bundle, shots));
  return errs;
}

/** Current rev of every versioned entity, by ID. */
function currentRevs(bundle: Bundle): Map<string, number> {
  const revs = new Map<string, number>();
  for (const coll of ['characters', 'voices', 'props', 'environments', 'scenes', 'shots'] as const) {
    for (const e of ((bundle as Any)[coll] ?? []) as Any[]) revs.set(e['id'], e['rev']);
  }
  for (const c of costumesOf(bundle)) revs.set(c['id'], c['rev']);
  return revs;
}

/**
 * §7 prompt integrity (t1k PR #7 plus its review follow-up).
 * Every package's recorded inputs must name existing entities at revs that have existed (never a
 * future rev); this runs BEFORE any skip, so a dangling or forged input cannot hide a tampered prompt.
 * Then only the LATEST package per shot is compared with a fresh assembly, and only while all its
 * inputs are current: older prompt_revs are history, and a stale latest package (inputs moved on) is
 * resolved by a rebuild, which this check must never block.
 */
function promptErrors(bundle: Bundle, shots: Map<string, Any>): string[] {
  if (!bundle.project) return [];
  const errs: string[] = [];
  const revs = currentRevs(bundle);
  const latest = new Map<string, Any>();
  for (const pk of (bundle.prompts ?? []) as Any[]) {
    const where = `prompt for ${pk['shot_id']} rev ${pk['prompt_rev']}`;
    for (const i of (pk['inputs'] ?? []) as Any[]) {
      const cur = revs.get(i['entity_id']);
      if (cur === undefined) errs.push(`${where} records unknown input ${i['entity_id']} (§7)`);
      else if (!(Number.isInteger(i['rev']) && i['rev'] >= 1 && i['rev'] <= cur)) errs.push(`${where} records ${i['entity_id']} rev ${i['rev']}, which does not exist (current rev ${cur}) (§7)`);
    }
    if (shots.has(pk['shot_id']) && pk['prompt_rev'] >= (latest.get(pk['shot_id'])?.['prompt_rev'] ?? 0)) latest.set(pk['shot_id'], pk);
  }
  if (errs.length) return errs;
  for (const [shotId, pk] of [...latest.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (((pk['inputs'] ?? []) as Any[]).some((i) => revs.get(i['entity_id']) !== i['rev'])) continue;
    const expected = assemblePrompt(bundle, shots.get(shotId) as Json);
    if (!sameSections(pk['sections'], expected.sections) || pk['prompt'] !== expected.prompt) {
      errs.push(`prompt for ${shotId} rev ${pk['prompt_rev']} is not the deterministic assembly (§7)`);
    }
  }
  return errs;
}

function sameSections(a: Any, b: Any): boolean {
  const ka = Object.keys(a ?? {}).sort();
  const kb = Object.keys(b ?? {}).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

/** Python str() of a number: ints without decimals, floats keep ".0". Used in messages only. */
function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(n);
}

/** Python's "{:g}" for the lens focal length (6 significant digits, no trailing zeros). */
export function formatG(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const exp = n === 0 ? 0 : Math.floor(Math.log10(Math.abs(n)));
  if (exp < -4 || exp >= 6) {
    const [mant, e] = n.toExponential(5).split('e');
    const m = (mant ?? '').replace(/\.?0+$/, '');
    const ev = Number(e);
    return `${m}e${ev < 0 ? '-' : '+'}${String(Math.abs(ev)).padStart(2, '0')}`;
  }
  return String(Number(n.toPrecision(6)));
}

/** Python str.rstrip(" .;") */
const rstrip = (s: string): string => s.replace(/[ .;]+$/, '');

export interface PromptSections {
  framing: string;
  subject: string;
  action: string;
  performance: string;
  environment: string;
  lighting: string;
  style: string;
  constraints: string;
}

export interface AssembledPrompt {
  sections: PromptSections;
  prompt: string;
  negative_prompt: string | null;
}

export function assemblePrompt(bundle: Bundle, shot: Json): AssembledPrompt {
  const proj = bundle.project as Any;
  const style = proj['style'] as Any;
  const scene = (bundle.scenes as Any[]).find((s) => s['id'] === shot['scene_id']);
  if (!scene) throw new Error(`scene ${String(shot['scene_id'])} not found`);
  const chars = byId(bundle.characters as Any[]);
  const costumes = byId(costumesOf(bundle));
  const props = byId(bundle.props as Any[]);
  const env = (bundle.environments as Any[]).find((e) => e['id'] === shot['environment_id']);
  if (!env) throw new Error(`environment ${String(shot['environment_id'])} not found`);
  const cam = shot['camera'] as Any;

  const subjects: string[] = [];
  for (const c of (shot['characters'] ?? []) as Any[]) {
    if (c['frame_position'] === 'off_screen') continue;
    const cid = c['character_id'] as string;
    const character = chars.get(cid);
    if (!character) throw new Error(`character ${cid} not found`);
    let part = character['anchor_description'] as string;
    const cst = (scene['wardrobe'] as Record<string, string>)[cid];
    if (cst) {
      const costume = costumes.get(cst);
      if (!costume) throw new Error(`costume ${cst} not found`);
      part += `, wearing ${costume['anchor_description']}`;
    }
    const held = ((shot['props'] ?? []) as Any[])
      .filter((p) => p['held_by'] === cid && props.get(p['prop_id'])?.['hero'])
      .map((p) => props.get(p['prop_id'])!['anchor_description'] as string);
    if (held.length) part += `, holding ${held.join(' and ')}`;
    subjects.push(part);
  }

  const envParts = [env['anchor_description'], scene['time_of_day'], scene['weather'] ?? '', scene['continuity_state'] ?? ''] as string[];
  const constraints = [...((style['forbidden'] ?? []) as string[]), ...(shot['negative'] ? [shot['negative'] as string] : [])];
  const sections: PromptSections = {
    framing: `${cam['framing']} ${cam['angle']} shot, ${formatG(cam['lens_mm'] as number)}mm lens, ${cam['movement']}`,
    subject: subjects.join('; '),
    action: shot['action'] as string,
    performance: (shot['performance'] as string | undefined) ?? '',
    environment: envParts.filter((p) => p).join(', '),
    lighting: cam['lighting'] as string,
    style: [
      style['look'] as string,
      `palette ${((style['palette'] ?? []) as Any[]).map((c) => c['name'] as string).join(', ')}`,
      style['grain'] ? `${style['grain']} grain` : '',
      style['contrast'] ? `${style['contrast']} contrast` : '',
    ]
      .filter((p) => p)
      .join(', '),
    constraints: constraints.join(', '),
  };
  const order: (keyof PromptSections)[] = ['framing', 'subject', 'action', 'performance', 'environment', 'lighting', 'style'];
  const prompt = `${order
    .filter((k) => sections[k])
    .map((k) => rstrip(sections[k]))
    .join('. ')}.`;
  return { sections, prompt, negative_prompt: sections.constraints || null };
}
