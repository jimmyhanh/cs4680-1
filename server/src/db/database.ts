import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

/**
 * Versioned schema migrations. Append new entries; never edit an applied one.
 *
 * Creative data (docs/creative-workflow.md) lives in one JSON bundle per project, validated
 * against templates/schemas/creative.schema.json on every save. Contract IDs (PRJ-, CHR-,
 * SC010-SH020, attempts SC010-SH020-T01 ...) are the keys. Every prior entity version is kept
 * in entity_revisions (referenced from history[].snapshot_ref); nothing is overwritten.
 * Operational records (attempts, assets, budgets, renders) are relational.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    state TEXT NOT NULL,
    held_from TEXT,
    illustrative INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL DEFAULT 1,
    bundle TEXT NOT NULL,
    screenplay TEXT NOT NULL DEFAULT '',
    screenplay_rev INTEGER NOT NULL DEFAULT 1,
    estimate TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE entity_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    rev INTEGER NOT NULL,
    snapshot TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (project_id, entity_id, rev)
  );

  CREATE TABLE generation_jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    shot_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    prompt_rev INTEGER NOT NULL,
    kind TEXT NOT NULL,
    model_id TEXT NOT NULL,
    model_path TEXT NOT NULL,
    request_body TEXT NOT NULL,
    intent_hash TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    provider_request_id TEXT,
    output_urls TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL,
    submit_attempts INTEGER NOT NULL DEFAULT 0,
    max_submit_attempts INTEGER NOT NULL DEFAULT 3,
    poll_failures INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    last_error TEXT,
    estimated_credits REAL NOT NULL,
    is_mock INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    UNIQUE (project_id, attempt_id)
  );
  CREATE INDEX idx_jobs_status ON generation_jobs(status, next_attempt_at);
  -- Duplicate prevention: at most one unresolved attempt per shot.
  CREATE UNIQUE INDEX uq_jobs_active_shot ON generation_jobs(project_id, shot_id)
    WHERE status IN ('pending', 'submitting', 'queued', 'in_progress', 'downloading', 'needs_reconciliation');

  CREATE TABLE job_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE assets (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    shot_id TEXT,
    attempt_id TEXT,
    kind TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    file_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    source TEXT NOT NULL,
    source_url TEXT,
    verified INTEGER NOT NULL DEFAULT 0,
    verification TEXT NOT NULL DEFAULT '{}',
    is_mock INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE budgets (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    cap_credits REAL NOT NULL DEFAULT 0,
    generation_enabled INTEGER NOT NULL DEFAULT 0,
    pilot INTEGER NOT NULL DEFAULT 0,
    approved_note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE model_costs (
    model_id TEXT PRIMARY KEY,
    credits_per_unit REAL NOT NULL,
    unit TEXT NOT NULL,
    source_note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE renders (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
    shot_ids TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE sessions (
    id_hash TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT ''
  );
  `,
  // 2: one asset per attempt output, so retries after a crash reuse rather than duplicate.
  `
  CREATE UNIQUE INDEX IF NOT EXISTS uq_assets_attempt_output ON assets (project_id, attempt_id, label) WHERE attempt_id IS NOT NULL;
  `,
  // 3: renders record the exact cut (shot -> approved take) and reopen epoch they were made from;
  // projects record how a release was authorised. Older renders (empty cut_key) are never current.
  `
  ALTER TABLE renders ADD COLUMN cut_key TEXT NOT NULL DEFAULT '';
  ALTER TABLE renders ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE projects ADD COLUMN reopen_epoch INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE projects ADD COLUMN release_basis TEXT;
  `,
  // 4: authoritative USD ledger (integer cents). The Owner approves a USD cap; each live dispatch
  // records Higgsfield's estimate for the exact request before anything is sent.
  `
  ALTER TABLE budgets ADD COLUMN cap_usd_cents INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE generation_jobs ADD COLUMN estimate_usd TEXT;
  ALTER TABLE generation_jobs ADD COLUMN estimate_usd_cents INTEGER;
  `,
  // 5: Herdr task dispatch with persisted delivery receipts and validated, Owner-approved results.
  `
  CREATE TABLE agent_tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    role TEXT NOT NULL,
    stage TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    pack_dir TEXT NOT NULL,
    receipts TEXT NOT NULL DEFAULT '[]',
    artifact TEXT,
    import_errors TEXT NOT NULL DEFAULT '[]',
    decision_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_agent_tasks_project ON agent_tasks (project_id, created_at);
  `,
];

export function openDatabase(dbPath: string): Db {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  let version = row?.version ?? 0;
  if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version]!;
    transaction(db, () => {
      db.exec(sql);
      db.prepare('UPDATE schema_version SET version = ?').run(version + 1);
    });
    version += 1;
  }
}

/** Nesting depth per connection, so nested calls join the outer transaction on the same db only. */
const txDepth = new WeakMap<Db, number>();

/** Runs fn inside BEGIN IMMEDIATE so check-then-write sequences (budget, dedupe) are atomic. Nested calls on the same connection join the outer transaction. */
export function transaction<T>(db: Db, fn: () => T): T {
  const depth = txDepth.get(db) ?? 0;
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth.set(db, 1);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    txDepth.delete(db);
  }
}

export const nowIso = (): string => new Date().toISOString();
