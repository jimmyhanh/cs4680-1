import { nowIso, type Db } from '../db/database.js';

export function audit(db: Db, action: string, target = '', detail: unknown = ''): void {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  db.prepare('INSERT INTO audit_log (at, action, target, detail) VALUES (?, ?, ?, ?)').run(nowIso(), action, target, text.slice(0, 4000));
}
