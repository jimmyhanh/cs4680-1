import { AUTHORIZED_REPOSITORY } from '../config.js';

/**
 * Read-only GitHub activity for the single authorized repository (REST API v3).
 * The repository is fixed by policy; an optional token is used only server-side.
 */
export interface GithubActivity {
  available: boolean;
  repository: string;
  reason?: string;
  commits: { sha: string; message: string; author: string; date: string; url: string }[];
  pulls: { number: number; title: string; state: string; draft: boolean; merged: boolean; author: string; branch: string; updated: string; url: string }[];
  runs: { id: number; name: string; branch: string; status: string; conclusion: string | null; sha: string; updated: string; url: string }[];
  fetchedAt: string;
}

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export class GithubAdapter {
  private cache: { at: number; data: GithubActivity } | null = null;

  constructor(
    private readonly repository: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (repository !== AUTHORIZED_REPOSITORY) throw new Error(`Only ${AUTHORIZED_REPOSITORY} is authorized`);
  }

  private async get(path: string): Promise<J[] | J> {
    const res = await this.fetchImpl(`https://api.github.com/repos/${this.repository}/${path}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ai-cinema-studio',
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`GitHub ${path.split('?')[0]}: HTTP ${res.status}`);
    return (await res.json()) as J[] | J;
  }

  async activity(): Promise<GithubActivity> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.data;
    const fetchedAt = new Date().toISOString();
    try {
      const [commits, pulls, runs] = await Promise.all([this.get('commits?per_page=15'), this.get('pulls?state=all&per_page=15&sort=updated&direction=desc'), this.get('actions/runs?per_page=10')]);
      const data: GithubActivity = {
        available: true,
        repository: this.repository,
        commits: (commits as J[]).map((c) => ({
          sha: String(c['sha']).slice(0, 7),
          message: String(c['commit']?.['message'] ?? '').split('\n')[0]!.slice(0, 160),
          author: String(c['commit']?.['author']?.['name'] ?? c['author']?.['login'] ?? ''),
          date: String(c['commit']?.['author']?.['date'] ?? ''),
          url: String(c['html_url'] ?? ''),
        })),
        pulls: (pulls as J[]).map((p) => ({
          number: Number(p['number']),
          title: String(p['title'] ?? '').slice(0, 160),
          state: String(p['state']),
          draft: Boolean(p['draft']),
          merged: Boolean(p['merged_at']),
          author: String(p['user']?.['login'] ?? ''),
          branch: String(p['head']?.['ref'] ?? ''),
          updated: String(p['updated_at'] ?? ''),
          url: String(p['html_url'] ?? ''),
        })),
        runs: (((runs as J)['workflow_runs'] ?? []) as J[]).map((r) => ({
          id: Number(r['id']),
          name: String(r['name'] ?? ''),
          branch: String(r['head_branch'] ?? ''),
          status: String(r['status'] ?? ''),
          conclusion: (r['conclusion'] as string | null) ?? null,
          sha: String(r['head_sha'] ?? '').slice(0, 7),
          updated: String(r['updated_at'] ?? ''),
          url: String(r['html_url'] ?? ''),
        })),
        fetchedAt,
      };
      this.cache = { at: Date.now(), data };
      return data;
    } catch (err) {
      return { available: false, repository: this.repository, reason: err instanceof Error ? err.message : String(err), commits: [], pulls: [], runs: [], fetchedAt };
    }
  }
}
