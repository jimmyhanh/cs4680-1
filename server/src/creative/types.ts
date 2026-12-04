/** Loose TypeScript view of the creative bundle; the JSON Schema is authoritative. */
export type Json = Record<string, unknown>;

export interface HistoryEntry {
  rev: number;
  at: string;
  by: string;
  summary: string;
  snapshot_ref?: string | null;
}

export interface Lock {
  locked_at: string;
  locked_by: string;
  gate: string;
}

export interface Versioned extends Json {
  id: string;
  rev: number;
  history: HistoryEntry[];
  lock?: Lock | null;
  status?: 'active' | 'retired';
}

export interface Bundle {
  schema_version: string;
  project_id: string;
  project: Json & {
    id: string;
    title: string;
    state?: string;
    runtime_target_s: number;
    max_attempts?: number;
    illustrative?: boolean;
    style?: Json & { look: string; palette: { name: string; hex: string }[]; forbidden: string[]; grain?: string; contrast?: string; aspect_ratio: string; fps: number; resolution: string };
  };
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

export const BIBLE_COLLECTIONS = ['characters', 'costumes', 'voices', 'props', 'environments'] as const;
export const ENTITY_COLLECTIONS = [...BIBLE_COLLECTIONS, 'scenes', 'shots'] as const;
export type EntityCollection = (typeof ENTITY_COLLECTIONS)[number];
