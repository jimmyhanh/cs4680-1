import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Herdr adapter (herdr-core `hc` 0.1.x, verified 2026-12-04 with `hc --help`, `hc send --help`,
 * `hc ls --json`, `hc get <t> --json`).
 *
 * Security: the executable path comes only from server configuration, arguments are a fixed
 * allow-list built here (never from request text), execFile runs without a shell, output is
 * size- and time-bounded, and terminal addresses are validated. Terminal screens are never read.
 * The only input ever sent is a server-built task notice (`sendTaskNotice`) to a registered role's
 * agent, with `--if idle` and never `--force`, so nothing is typed into a blocked or approval prompt.
 */

const ADDRESS = /^t[0-9a-z]{1,8}$/;
const SHELLS = new Set(['powershell.exe', 'pwsh.exe', 'cmd.exe', 'bash', 'bash.exe', 'zsh', 'sh', 'nu', 'nu.exe']);

export interface AgentStatus {
  address: string;
  app: string;
  state: string;
  kind?: string;
  message?: string;
  title?: string;
  role: string;
  where?: string;
  cwd?: string;
  turn?: number;
  statusAt?: string;
}

export interface HerdrSnapshot {
  available: boolean;
  reason?: string;
  agents: AgentStatus[];
  terminals: number;
  at: string;
}

/** Runs `hc` with fixed arguments. On a non-zero exit it rejects with an error carrying stdout. */
type Runner = (args: string[]) => Promise<string>;

export type DeliveryOutcome = 'delivered' | 'refused' | 'ambiguous';

/** Characters a task notice may contain: no control characters, bounded length. */
const NOTICE = /^[\x20-\x7e]{1,600}$/;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Which terminals the studio may observe: the registered roster, optionally within one workspace. */
export interface HerdrScope {
  roster: { address: string; role: string }[];
  /** Herdr workspace prefix (e.g. "Outbreak agency / 2"); empty = any workspace. */
  workspace: string;
}

/** Reads the Executive Producer's registry (output/registry.json) into a roster. */
export function rosterFromRegistry(registryPath: string): HerdrScope['roster'] {
  try {
    const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8')) as { agents?: { role?: unknown; herdr_id?: unknown }[] };
    return (reg.agents ?? [])
      .filter((a) => typeof a.herdr_id === 'string' && ADDRESS.test(a.herdr_id) && typeof a.role === 'string')
      .map((a) => ({ address: a.herdr_id as string, role: (a.role as string).slice(0, 80) }));
  } catch {
    return [];
  }
}

export class HerdrAdapter {
  private readonly run: Runner | null;
  private readonly reason: string;
  private cache: { at: number; snapshot: HerdrSnapshot } | null = null;

  constructor(
    hcPath: string,
    private readonly scope: HerdrScope,
    runner?: Runner,
  ) {
    if (!scope.roster.length) {
      this.run = null;
      this.reason = 'No studio roster: output/registry.json lists no Herdr agents';
      return;
    }
    if (runner) {
      this.run = runner;
      this.reason = '';
      return;
    }
    if (!hcPath) {
      this.run = null;
      this.reason = 'HERDR_HC_PATH is not configured';
      return;
    }
    if (!path.isAbsolute(hcPath) || !fs.existsSync(hcPath)) {
      this.run = null;
      this.reason = `Herdr CLI not found at ${hcPath}`;
      return;
    }
    this.reason = '';
    this.run = (args) =>
      new Promise((resolve, reject) => {
        execFile(hcPath, args, { timeout: args[0] === 'send' ? 15_000 : 5000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, shell: false }, (err, stdout) => {
          if (err) reject(Object.assign(new Error(`hc ${args[0]} failed: ${err.message.split('\n')[0]}`), { stdout: String(stdout ?? ''), timedOut: Boolean(err.killed) }));
          else resolve(stdout);
        });
      });
  }

  get available(): boolean {
    return this.run !== null;
  }

  async snapshot(): Promise<HerdrSnapshot> {
    if (this.cache && Date.now() - this.cache.at < 3000) return this.cache.snapshot;
    const at = new Date().toISOString();
    if (!this.run) return { available: false, reason: this.reason, agents: [], terminals: 0, at };
    try {
      const ls = JSON.parse(await this.run(['ls', '--json'])) as { terminals?: { address: string; agent?: string; cwd?: string; turn?: number; where?: string }[] };
      const terminals = ls.terminals ?? [];
      // Only registered studio roles, in the studio workspace, running an agent program.
      const roles = new Map(this.scope.roster.map((r) => [r.address, r.role]));
      const agentTerminals = terminals.filter(
        (t) =>
          ADDRESS.test(t.address) &&
          roles.has(t.address) &&
          Boolean(t.agent) &&
          !SHELLS.has(t.agent!.toLowerCase()) &&
          (!this.scope.workspace || (t.where ?? '').startsWith(this.scope.workspace)),
      );
      const agents = await Promise.all(
        agentTerminals.map(async (t): Promise<AgentStatus> => {
          try {
            const g = JSON.parse(await this.run!(['get', t.address, '--json'])) as {
              status?: { app?: string; state?: string; kind?: string; msg?: string };
              labels?: Record<string, string>;
              title?: string;
              status_ms?: number;
            };
            return {
              address: t.address,
              app: g.status?.app ?? t.agent ?? 'unknown',
              state: g.status?.state ?? 'unknown',
              ...(g.status?.kind ? { kind: g.status.kind } : {}),
              ...(g.status?.msg ? { message: g.status.msg.slice(0, 300) } : {}),
              ...(g.title ? { title: g.title.slice(0, 200) } : {}),
              role: roles.get(t.address)!,
              ...(t.where ? { where: t.where } : {}),
              ...(t.turn !== undefined ? { turn: t.turn } : {}),
              ...(g.status_ms ? { statusAt: new Date(g.status_ms).toISOString() } : {}),
            };
          } catch (err) {
            return { address: t.address, app: t.agent ?? 'unknown', state: 'unknown', role: roles.get(t.address)!, message: err instanceof Error ? err.message : String(err) };
          }
        }),
      );
      const snapshot: HerdrSnapshot = { available: true, agents, terminals: terminals.length, at };
      this.cache = { at: Date.now(), snapshot };
      return snapshot;
    } catch (err) {
      return { available: false, reason: err instanceof Error ? err.message : String(err), agents: [], terminals: 0, at };
    }
  }

  /** The registered role's terminal address (from the registry, never from a request). */
  addressFor(role: string): string | null {
    return this.scope.roster.find((r) => r.role === role)?.address ?? null;
  }

  get roles(): string[] {
    return this.scope.roster.map((r) => r.role);
  }

  get unavailableReason(): string {
    return this.reason;
  }

  /**
   * Fresh metadata check before any send: the terminal must be the registered role's live agent
   * (not a shell), in the studio workspace, with a matching role label, reporting status and idle.
   */
  async checkTarget(role: string): Promise<{ ok: true; address: string; app: string } | { ok: false; reason: string }> {
    if (!this.run) return { ok: false, reason: this.reason };
    const address = this.addressFor(role);
    if (!address || !ADDRESS.test(address)) return { ok: false, reason: `${role} is not a registered studio role` };
    let g: { state?: string; exit_code?: unknown; finished_ms?: unknown; reported?: boolean; foreground?: { name?: string }; labels?: Record<string, string>; status?: { app?: string; state?: string } };
    try {
      g = JSON.parse(await this.run(['get', address, '--json'])) as typeof g;
    } catch (err) {
      return { ok: false, reason: `could not read ${address} metadata: ${err instanceof Error ? err.message : String(err)}` };
    }
    const fg = (g.foreground?.name ?? '').toLowerCase();
    if (g.state !== 'live' || g.exit_code != null || g.finished_ms != null) return { ok: false, reason: `${address} is not a live terminal (stale target)` };
    if (g.reported !== true || !g.status?.app) return { ok: false, reason: `${address} reports no agent status (stale or unknown program)` };
    if (!fg || SHELLS.has(fg)) return { ok: false, reason: `${address} is running a shell, not an agent` };
    const where = g.labels?.['where'] ?? '';
    if (this.scope.workspace && !where.startsWith(this.scope.workspace)) return { ok: false, reason: `${address} is in workspace "${where}", not "${this.scope.workspace}"` };
    const label = g.labels?.['role'];
    if (!label || slug(label) !== slug(role)) return { ok: false, reason: `${address} is labelled role "${label ?? 'none'}", not ${role}` };
    if (g.status.state !== 'idle') return { ok: false, reason: `${address} is ${g.status.state ?? 'unknown'}, not idle (never typed into a busy, blocked or approval state)` };
    return { ok: true, address, app: g.status.app };
  }

  /**
   * Sends a server-built notice with `hc send --if idle --json` (never --force). Outcomes:
   * delivered = hc confirmed the send; refused = hc reported nothing was typed; ambiguous = anything
   * else (timeout, unparseable output, unknown error) and must never be retried automatically.
   */
  async sendTaskNotice(address: string, notice: string): Promise<{ outcome: DeliveryOutcome; detail: string }> {
    if (!this.run) return { outcome: 'refused', detail: this.reason };
    if (!ADDRESS.test(address) || !this.scope.roster.some((r) => r.address === address)) return { outcome: 'refused', detail: 'not a registered studio agent' };
    if (!NOTICE.test(notice)) return { outcome: 'refused', detail: 'notice contains characters that are not allowed' };
    let stdout: string;
    try {
      stdout = await this.run(['send', '--if', 'idle', '--json', address, notice]);
    } catch (err) {
      const e = err as { stdout?: string; timedOut?: boolean; message?: string };
      const parsed = parseJson(e.stdout ?? '');
      const kind = (parsed?.['error'] as { kind?: string; hint?: string } | undefined)?.kind;
      const hint = (parsed?.['error'] as { kind?: string; hint?: string } | undefined)?.hint ?? '';
      if (!e.timedOut && kind === 'status_mismatch' && /nothing was typed/i.test(hint)) return { outcome: 'refused', detail: `not idle; nothing was typed (${kind})` };
      return { outcome: 'ambiguous', detail: (e.timedOut ? 'hc send timed out; delivery unknown' : `hc send failed: ${e.message ?? 'unknown'}`).slice(0, 500) };
    }
    const parsed = parseJson(stdout);
    if (!parsed) return { outcome: 'ambiguous', detail: 'hc send returned no readable receipt' };
    const error = parsed['error'] as { kind?: string; hint?: string } | undefined;
    if (error) {
      if (error.kind === 'status_mismatch' && /nothing was typed/i.test(error.hint ?? '')) return { outcome: 'refused', detail: `not idle; nothing was typed (${error.kind})` };
      return { outcome: 'ambiguous', detail: `hc send reported ${error.kind ?? 'an error'}; delivery unknown` };
    }
    return { outcome: 'delivered', detail: JSON.stringify(parsed).slice(0, 500) };
  }
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
