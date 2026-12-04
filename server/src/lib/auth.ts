import crypto from 'node:crypto';
import { nowIso, type Db } from '../db/database.js';

/**
 * Single-owner authentication. Password hashes use scrypt in the format
 * scrypt$N$r$p$<salt b64>$<hash b64> (generate with `npm run hash-password`).
 * Sessions are random 256-bit tokens; only their SHA-256 is stored.
 */
const SESSION_HOURS = 12;

export function hashPassword(password: string, params = { N: 2 ** 15, r: 8, p: 1 }): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32, { N: params.N, r: params.r, p: params.p, maxmem: 128 * params.N * params.r * 2 });
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const N = Number(n);
  const R = Number(r);
  const P = Number(p);
  if (![N, R, P].every((x) => Number.isInteger(x) && x > 0) || N > 2 ** 20) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N, r: R, p: P, maxmem: 128 * N * R * 2 });
  return expected.length > 0 && crypto.timingSafeEqual(expected, actual);
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export class SessionStore {
  constructor(private readonly db: Db) {}

  create(): { token: string; expiresAt: string } {
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString();
    this.db.prepare('INSERT INTO sessions (id_hash, created_at, expires_at) VALUES (?,?,?)').run(sha(token), nowIso(), expiresAt);
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
    return { token, expiresAt };
  }

  valid(token: string | undefined): boolean {
    if (!token || token.length > 200) return false;
    const row = this.db.prepare('SELECT expires_at FROM sessions WHERE id_hash=?').get(sha(token)) as { expires_at: string } | undefined;
    return Boolean(row && row.expires_at > nowIso());
  }

  destroy(token: string | undefined): void {
    if (token) this.db.prepare('DELETE FROM sessions WHERE id_hash=?').run(sha(token));
  }
}
