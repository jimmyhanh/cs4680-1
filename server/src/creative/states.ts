/** Project and shot state machines from docs/creative-workflow.md §4 and §5. */

export const PROJECT_STATES = [
  'draft',
  'brief_approved',
  'screenplay_draft',
  'screenplay_locked',
  'bible_locked',
  'shotlist_locked',
  'storyboard_approved',
  'budget_requested',
  'budget_approved',
  'in_generation',
  'dailies_review',
  'rough_cut',
  'picture_lock',
  'final_qa',
  'released',
] as const;
export type MainProjectState = (typeof PROJECT_STATES)[number];
export type ProjectState = MainProjectState | 'on_hold' | 'cancelled';

export type Role = 'owner' | 'executive_producer' | 'creative_director' | 'qa';
export const ROLES: Role[] = ['owner', 'executive_producer', 'creative_director', 'qa'];

/** Gate Pn leads into PROJECT_STATES[n-1]. */
export const gateFor = (to: MainProjectState): string => `P${PROJECT_STATES.indexOf(to) + 1}`;
export const gateNumber = (gate: string): number => Number(gate.slice(1));

/** Approver roles per gate. 'automatic' gates are performed by the server. */
export const GATE_APPROVERS: Record<string, Role[] | 'automatic'> = {
  P2: ['owner'],
  P3: ['creative_director'],
  P4: ['creative_director', 'owner'],
  P5: ['creative_director'],
  P6: ['creative_director'],
  P7: ['creative_director', 'owner'],
  P8: ['executive_producer'],
  P9: ['owner'],
  P10: ['executive_producer'],
  P11: 'automatic',
  P12: ['creative_director'],
  P13: ['creative_director', 'owner'],
  P14: ['executive_producer'],
  P15: ['qa', 'owner'],
};

/** Locks applied when a gate passes: collection groups frozen by that gate. */
export const GATE_LOCKS: Record<string, ('scenes' | 'bible' | 'shots')[]> = {
  P4: ['scenes'],
  P5: ['bible'],
  P6: ['shots'],
};

export function nextProjectState(current: ProjectState): MainProjectState | null {
  const i = PROJECT_STATES.indexOf(current as MainProjectState);
  if (i < 0) return null;
  return PROJECT_STATES[i + 1] ?? null;
}

/** States a project may reopen to (§4 backward moves): earlier states whose artifact can change. */
export function reopenTargets(current: ProjectState): MainProjectState[] {
  const i = PROJECT_STATES.indexOf(current as MainProjectState);
  if (i <= 0 || current === 'released') return [];
  return PROJECT_STATES.slice(0, i).filter((s) => ['draft', 'screenplay_draft', 'screenplay_locked', 'bible_locked', 'shotlist_locked', 'storyboard_approved', 'in_generation', 'dailies_review'].includes(s));
}

export const GENERATION_STATES: ProjectState[] = ['in_generation', 'dailies_review'];

// ---------------------------------------------------------------- shots

export const SHOT_STATES = [
  'planned',
  'prompt_ready',
  'budget_reserved',
  'submitted',
  'provider_complete',
  'provider_failed',
  'needs_reconciliation',
  'media_verified',
  'creative_review',
  'approved',
  'revision_requested',
  'rejected',
] as const;
export type ShotState = (typeof SHOT_STATES)[number];

/**
 * Every permitted shot edge. Pipeline edges (budget_reserved onward) are performed only by
 * the generation service; creative edges only through the review and prompt-build actions.
 * Edges beyond the §5 table: budget_reserved -> prompt_ready (submission definitely never
 * reached the provider; reservation released), budget_reserved -> provider_failed/needs_reconciliation
 * (rejected / ambiguous submission), needs_reconciliation -> submitted/provider_complete/provider_failed
 * (resolved by status lookup or a human; prompt_ready only when a same-key resubmission certainly never reached the provider), provider_complete -> provider_failed (output failed verification).
 */
export const SHOT_EDGES: Record<ShotState, ShotState[]> = {
  planned: ['prompt_ready'],
  prompt_ready: ['prompt_ready', 'budget_reserved'],
  budget_reserved: ['submitted', 'prompt_ready', 'provider_failed', 'needs_reconciliation'],
  submitted: ['provider_complete', 'provider_failed', 'needs_reconciliation'],
  needs_reconciliation: ['submitted', 'provider_complete', 'provider_failed', 'prompt_ready'],
  provider_complete: ['media_verified', 'provider_failed'],
  provider_failed: ['prompt_ready'],
  media_verified: ['creative_review'],
  creative_review: ['approved', 'revision_requested', 'rejected'],
  approved: ['creative_review'],
  revision_requested: ['prompt_ready'],
  rejected: [],
};

/** States from which the shot's creative fields may be edited despite the P6 lock (applying a revision). */
export const SHOT_REVISABLE: ShotState[] = ['revision_requested', 'provider_failed'];
/** States from which a prompt package may be (re)built. */
export const SHOT_PROMPT_BUILDABLE: ShotState[] = ['planned', 'prompt_ready', 'revision_requested', 'provider_failed'];
