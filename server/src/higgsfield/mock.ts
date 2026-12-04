import crypto from 'node:crypto';
import type { GenerationProvider, StatusResult, SubmitResult } from './client.js';

/**
 * DEVELOPMENT MOCK. Never contacts Higgsfield and never produces real media.
 * Outputs use the mock:// scheme; the job worker turns them into SVG cards that
 * are stored with is_mock=1 and shown with a "DEVELOPMENT MOCK" badge everywhere.
 * Refused in production by loadConfig().
 */
export class MockProvider implements GenerationProvider {
  readonly mode = 'mock' as const;
  private readonly requests = new Map<string, { kind: string; polls: number; canceled: boolean }>();
  private readonly byKey = new Map<string, string>();

  async submit(input: { apiPath: string; body: Record<string, unknown>; idempotencyKey: string }): Promise<SubmitResult> {
    const existing = this.byKey.get(input.idempotencyKey);
    if (existing) return { requestId: existing, status: 'queued' };
    const requestId = `mock-${crypto.randomUUID()}`;
    this.byKey.set(input.idempotencyKey, requestId);
    this.requests.set(requestId, { kind: input.apiPath, polls: 0, canceled: false });
    return { requestId, status: 'queued' };
  }

  async status(requestId: string): Promise<StatusResult> {
    const r = this.requests.get(requestId);
    if (!r) return { status: 'failed', outputUrls: [], error: 'Mock request unknown (server restarted)' };
    if (r.canceled) return { status: 'canceled', outputUrls: [] };
    r.polls += 1;
    if (r.polls < 2) return { status: 'in_progress', outputUrls: [] };
    return { status: 'completed', outputUrls: [`mock://${requestId}`] };
  }

  async cancel(requestId: string): Promise<boolean> {
    const r = this.requests.get(requestId);
    if (!r || r.polls > 0) return false;
    r.canceled = true;
    return true;
  }
}

export function mockSvg(title: string, subtitle: string): string {
  const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
<rect width="1280" height="720" fill="#1a1414"/>
<rect x="24" y="24" width="1232" height="672" fill="none" stroke="#ff4d4d" stroke-width="6" stroke-dasharray="24 16"/>
<text x="640" y="320" fill="#ff4d4d" font-family="sans-serif" font-size="64" font-weight="700" text-anchor="middle">DEVELOPMENT MOCK</text>
<text x="640" y="390" fill="#f2e9e4" font-family="sans-serif" font-size="30" text-anchor="middle">Not a Higgsfield result</text>
<text x="640" y="450" fill="#b8a9a0" font-family="monospace" font-size="26" text-anchor="middle">${esc(title)}</text>
<text x="640" y="490" fill="#8a7d76" font-family="monospace" font-size="20" text-anchor="middle">${esc(subtitle)}</text>
</svg>`;
}
