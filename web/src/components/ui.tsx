import type { ReactNode } from 'react';
import type { ApiError } from '../lib/api';

export function ErrorNote({ error, title }: { error: ApiError | null; title?: string }) {
  if (!error) return null;
  const list = error.list;
  return (
    <div className="note error" role="alert">
      <strong>{title ?? error.message}</strong>
      {title && <span>{error.message}</span>}
      {list.length > 0 && (
        <ul>
          {list.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Blockers({ items, title = 'Not possible yet' }: { items: string[]; title?: string }) {
  if (!items.length) return null;
  return (
    <div className="note warn">
      <strong>{title}</strong>
      <ul>
        {items.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
    </div>
  );
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div>{children}</div>
      {action}
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return <p className="muted">Loading {what}…</p>;
}

const OK = new Set(['approved', 'delivered', 'completed', 'media_verified', 'released', 'ok', 'success', 'verified', 'available']);
const BAD = new Set(['failed', 'verification_failed', 'rejected', 'provider_failed', 'nsfw', 'cancelled', 'canceled', 'abandoned', 'failure', 'not_submitted']);
const WARN = new Set(['ambiguous', 'refused', 'imported', 'created', 'needs_reconciliation', 'revision_requested', 'creative_review', 'running', 'queued', 'in_progress', 'submitting', 'downloading', 'pending', 'budget_reserved', 'submitted', 'working']);

export function StateBadge({ state }: { state: string }) {
  const cls = OK.has(state) ? 'ok' : BAD.has(state) ? 'bad' : WARN.has(state) ? 'warn' : '';
  return <span className={`badge ${cls}`}>{state.replace(/_/g, ' ')}</span>;
}

export function MockBadge() {
  return (
    <span className="badge mock" title="Produced by the development mock provider. Not real generated media.">
      Development mock
    </span>
  );
}

export function credits(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
