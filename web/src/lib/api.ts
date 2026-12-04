/** Typed client for the studio API. Credentials never reach the browser: everything goes through /api. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
  get list(): string[] {
    return Array.isArray(this.details) ? (this.details as unknown[]).map(String) : [];
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'x-studio-request': '1' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event('studio:unauthenticated'));
    throw new ApiError(res.status, String(data['error'] ?? 'error'), String(data['message'] ?? res.statusText), data['details']);
  }
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body: unknown = {}) => request<T>('POST', url, body),
  put: <T>(url: string, body: unknown) => request<T>('PUT', url, body),
  patch: <T>(url: string, body: unknown) => request<T>('PATCH', url, body),
  del: <T>(url: string) => request<T>('DELETE', url),
};

export type Json = Record<string, unknown>;

export interface Versioned extends Json {
  id: string;
  rev: number;
  history: { rev: number; at: string; by: string; summary: string; snapshot_ref?: string | null }[];
  lock?: { gate: string; locked_at: string } | null;
  status?: 'active' | 'retired';
}

export interface Bundle {
  project_id: string;
  project: Json & { id: string; title: string; state: string; runtime_target_s: number; max_attempts?: number; illustrative?: boolean; style?: Json & { palette?: { name: string; hex: string }[] } };
  characters: (Versioned & { costumes?: Versioned[] })[];
  voices: Versioned[];
  props: Versioned[];
  environments: Versioned[];
  scenes: Versioned[];
  shots: Versioned[];
  storyboard: { written_boards: Json[]; frames: Json[]; reference_requests: Json[] };
  prompts: Json[];
  reviews: Json[];
}

export interface ProjectSummary {
  id: string;
  title: string;
  state: string;
  illustrative: boolean;
  rev: number;
  screenplayRev: number;
  updatedAt: string;
  counts: { scenes: number; shots: number; approvedShots: number; characters: number };
  /** 'owner_override' when the Owner released without independent QA. */
  releaseBasis: 'owner_override' | null;
}

export interface Budget {
  /** Authoritative USD figures in integer cents; all are Higgsfield ESTIMATES, never confirmed charges. */
  capUsdCents: number;
  reservedUsdCents: number;
  committedUsdCents: number;
  refundExpectedUsdCents: number;
  remainingUsdCents: number;
  capCredits: number;
  generationEnabled: boolean;
  pilot: boolean;
  approvedNote: string;
  reservedCredits: number;
  committedCredits: number;
  remainingCredits: number;
  mockAttempts: number;
}

export interface Estimate {
  computed_at: string;
  catalog_snapshot_date: string;
  total_expected: number;
  total_ceiling: number;
  incomplete: boolean;
  lines: { shot_id: string; model: string | null; units: number; unit_cost: number | null; expected: number | null; ceiling: number | null }[];
  scenes: { scene_id: string; expected: number; ceiling: number; incomplete: boolean }[];
}

export interface Project extends ProjectSummary {
  bundle: Bundle;
  screenplay: string;
  warnings: string[];
  next: { state: string; gate: string; approvers: string[] | 'automatic'; blockers: string[] } | null;
  reopenTargets: string[];
  estimate: Estimate | null;
  budget: Budget;
  heldFrom: string | null;
}

export interface Job {
  id: string;
  projectId: string;
  shotId: string;
  attemptId: string;
  promptRev: number;
  modelId: string;
  status: string;
  submitAttempts: number;
  maxSubmitAttempts: number;
  providerRequestId: string | null;
  lastError: string | null;
  estimatedCredits: number;
  estimateUsd: string | null;
  estimateUsdCents: number | null;
  isMock: boolean;
  createdAt: string;
  updatedAt: string;
  idempotencyKey: string;
  events?: { at: string; status: string; message: string }[];
}

export interface Asset {
  id: string;
  project_id: string;
  shot_id: string | null;
  attempt_id: string | null;
  kind: string;
  label: string;
  mime: string;
  bytes: number;
  sha256: string;
  source: string;
  verified: boolean;
  is_mock: boolean;
  verification: Json;
  created_at: string;
  url: string;
}

export interface Render {
  id: string;
  kind: 'rough_cut' | 'final';
  status: string;
  error: string | null;
  createdAt: string;
  shotIds: string[];
  /** False once the approved takes changed or the project was reopened after this render. */
  current: boolean;
  asset: { id: string; bytes: number; sha256: string; verified: boolean } | null;
}

export interface StudioStatus {
  higgsfield: { mode: string; ready: boolean; problems: string[]; catalogVerifiedAt: string; models: number; credentialsConfigured: boolean };
  media: { available: boolean; reason: string; ffmpegConfigured: boolean; ffprobeConfigured: boolean };
  herdr: { available: boolean };
  github: { repository: string; tokenConfigured: boolean };
  textGeneration: { available: boolean; reason: string };
  environment: string;
}

export const GATES = [
  ['draft', 'Brief'],
  ['brief_approved', 'Brief approved'],
  ['screenplay_draft', 'Screenplay draft'],
  ['screenplay_locked', 'Screenplay locked'],
  ['bible_locked', 'Bible locked'],
  ['shotlist_locked', 'Shot list locked'],
  ['storyboard_approved', 'Storyboard approved'],
  ['budget_requested', 'Budget requested'],
  ['budget_approved', 'Budget approved'],
  ['in_generation', 'In generation'],
  ['dailies_review', 'Dailies'],
  ['rough_cut', 'Rough cut'],
  ['picture_lock', 'Picture lock'],
  ['final_qa', 'Final QA'],
  ['released', 'Released'],
] as const;

export const stateLabel = (s: string): string => GATES.find(([k]) => k === s)?.[1] ?? s.replace(/_/g, ' ');
