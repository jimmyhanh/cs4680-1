import { ErrorNote, Loading, StateBadge, when } from '../components/ui';
import { useResource } from '../lib/hooks';

interface Activity {
  available: boolean;
  repository: string;
  reason?: string;
  commits: { sha: string; message: string; author: string; date: string; url: string }[];
  pulls: { number: number; title: string; state: string; draft: boolean; merged: boolean; author: string; branch: string; updated: string; url: string }[];
  runs: { id: number; name: string; branch: string; status: string; conclusion: string | null; sha: string; updated: string; url: string }[];
  fetchedAt: string;
}

export default function Github() {
  const act = useResource<Activity>('/api/github');
  const d = act.data;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Development</h1>
          <p>Recent work on the studio's own source in {d?.repository ?? 'the authorized repository'}. Read-only.</p>
        </div>
        <button onClick={() => void act.reload()} disabled={act.loading}>
          Refresh
        </button>
      </div>
      <ErrorNote error={act.error} />
      {act.loading && !d && <Loading what="repository activity" />}
      {d && !d.available && <div className="note warn">{d.reason ?? 'GitHub could not be reached.'}</div>}
      {d?.available && (
        <div className="grid-2">
          <div className="panel table-wrap">
            <h3>Pull requests</h3>
            {d.pulls.length === 0 ? (
              <p className="muted">No pull requests.</p>
            ) : (
              <table>
                <tbody>
                  {d.pulls.map((p) => (
                    <tr key={p.number}>
                      <td>
                        <a href={p.url} target="_blank" rel="noreferrer">
                          #{p.number} {p.title}
                        </a>
                        <div className="faint">
                          {p.branch} · {p.author} · {when(p.updated)}
                        </div>
                      </td>
                      <td>
                        <StateBadge state={p.merged ? 'merged' : p.draft ? 'draft' : p.state} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <h3 style={{ marginTop: 24 }}>Checks</h3>
            {d.runs.length === 0 ? (
              <p className="muted">No workflow runs.</p>
            ) : (
              <table>
                <tbody>
                  {d.runs.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <a href={r.url} target="_blank" rel="noreferrer">
                          {r.name}
                        </a>
                        <div className="faint">
                          {r.branch} · {r.sha.slice(0, 7)} · {when(r.updated)}
                        </div>
                      </td>
                      <td>
                        <StateBadge state={r.conclusion ?? r.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="panel table-wrap">
            <h3>Commits on main</h3>
            <table>
              <tbody>
                {d.commits.map((c) => (
                  <tr key={c.sha}>
                    <td>
                      <a href={c.url} target="_blank" rel="noreferrer">
                        {c.sha.slice(0, 7)}
                      </a>
                    </td>
                    <td>
                      {c.message.split('\n')[0]}
                      <div className="faint">
                        {c.author} · {when(c.date)}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {d && <p className="faint" style={{ marginTop: 12 }}>Fetched {when(d.fetchedAt)}; cached for a minute.</p>}
    </>
  );
}
