import { Empty, ErrorNote, Loading, StateBadge, when } from '../components/ui';
import { useResource } from '../lib/hooks';

interface Agent {
  address: string;
  app: string;
  state: string;
  message?: string;
  title?: string;
  role: string;
  statusAt?: string;
}
interface Snapshot {
  available: boolean;
  reason?: string;
  agents: Agent[];
  terminals: number;
  at: string;
}

/** Read-only view of the Herdr agent team. The website never types into an agent's terminal. */
export default function Agents() {
  const snap = useResource<Snapshot>('/api/agents');
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Studio agents</h1>
          <p>The studio roles registered by the Executive Producer, as Herdr reports them. Only status is shown: terminal screens can contain credentials, so the website never reads them, and it cannot send input to any terminal.</p>
        </div>
        <button onClick={() => void snap.reload()} disabled={snap.loading}>
          Refresh
        </button>
      </div>
      <ErrorNote error={snap.error} />
      {snap.loading && !snap.data && <Loading what="agents" />}
      {snap.data && !snap.data.available && <div className="note warn">{snap.data.reason ?? 'Herdr is not available on this server.'}</div>}
      {snap.data?.available && snap.data.agents.length === 0 && <Empty>None of the registered studio roles is running in Herdr right now.</Empty>}
      {snap.data?.available && snap.data.agents.length > 0 && (
        <div>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {snap.data.agents.map((a) => (
                  <tr key={a.address}>
                    <td>
                      <b>{a.role}</b>
                      <div className="faint">
                        {a.address} · {a.app}
                      </div>
                    </td>
                    <td>
                      <StateBadge state={a.state} />
                      {a.message && <div className="faint">{a.message}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="faint" style={{ marginTop: 10 }}>
              Snapshot {when(snap.data.at)}
            </p>
          </div>
        </div>
      )}
    </>
  );
}
