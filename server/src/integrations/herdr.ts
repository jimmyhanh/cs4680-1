import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { badRequest } from '../lib/errors.js';

/**
 * Read-only Herdr adapter (herdr-core `hc` 0.1.x, verified 2026-12-04 with `hc --help`, `hc ls --json`,
 * `hc get <t> --json`, `hc read <t> --json`).
 *
 * Security: the executable path comes only from server configuration, arguments are a fixed
 * allow-list built here (never from request text), execFile runs without a shell, output is
 * size- and time-bounded, and terminal addresses are validated. The website can observe agents
 * but cannot send keystrokes or commands to any terminal.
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
  role?: string;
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

type Runner = (args: string[]) => Promise<string>;

export class HerdrAdapter {
  private readonly run: Runner | null;
  private readonly reason: string;
  private cache: { at: number; snapshot: HerdrSnapshot } | null = null;

  constructor(hcPath: string, runner?: Runner) {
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
        execFile(hcPath, args, { timeout: 5000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, shell: false }, (err, stdout) => {
          if (err) reject(new Error(`hc ${args[0]} failed: ${err.message.split('\n')[0]}`));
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
      const agentTerminals = terminals.filter((t) => ADDRESS.test(t.address) && t.agent && !SHELLS.has(t.agent.toLowerCase()));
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
              ...(g.labels?.['role'] ? { role: g.labels['role'] } : {}),
              ...(t.where ? { where: t.where } : {}),
              ...(t.turn !== undefined ? { turn: t.turn } : {}),
              ...(g.status_ms ? { statusAt: new Date(g.status_ms).toISOString() } : {}),
            };
          } catch (err) {
            return { address: t.address, app: t.agent ?? 'unknown', state: 'unknown', message: err instanceof Error ? err.message : String(err) };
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

  /** Last screen of an agent terminal (read-only). Shell terminals are not readable through the website. */
  async screen(address: string): Promise<{ address: string; text: string }> {
    if (!ADDRESS.test(address)) throw badRequest('invalid_address', 'Invalid terminal address');
    if (!this.run) throw badRequest('herdr_unavailable', this.reason);
    const snap = await this.snapshot();
    if (!snap.agents.some((a) => a.address === address)) throw badRequest('not_an_agent', 'Only agent terminals can be viewed');
    const out = JSON.parse(await this.run(['read', address, '--json'])) as { text?: string };
    const text = (out.text ?? '').split('\n').slice(-60).join('\n');
    return { address, text: text.slice(-12000) };
  }
}
