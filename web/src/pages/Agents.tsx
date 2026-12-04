import { useState } from 'react';
import { Empty, ErrorNote, Loading, StateBadge, when } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useResource } from '../lib/hooks';

interface Agent {
  address: string;
  app: string;
  state: string;
  message?: string;
  title?: string;
  role?: string;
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
  const [screen, setScreen] = useState<{ address: string; text: string } | null>(null);
  const [screenError, setScreenError] = useState<ApiError | null>(null);
  const view = async (address: string) => {
    setScreenError(null);
    try {
      setScreen(await api.get<{ address: string; text: string }>(`/api/agents/${address}/screen`));
    } catch (e) {
      setScreen(null);
      setScreenError(e as ApiError);
    }
  };
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Studio agents</h1>
          <p>The Herdr agent team working on this studio. This view only reads status; it cannot send input to any terminal.</p>
        </div>
        <button onClick={() => void snap.reload()} disabled={snap.loading}>
          Refresh
        </button>
      </div>
      <ErrorNote error={snap.error} />
      {snap.loading && !snap.data && <Loading what="agents" />}
      {snap.data && !snap.data.available && <div className="note warn">{snap.data.reason ?? 'Herdr is not available on this server.'}</div>}
      {snap.data?.available && snap.data.agents.length === 0 && <Empty>Herdr is running but reports no agent terminals.</Empty>}
      {snap.data?.available && snap.data.agents.length > 0 && (
        <div className="split">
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
                  <tr key={a.address} className={`clickable ${screen?.address === a.address ? 'selected' : ''}`} onClick={() => void view(a.address)}>
                    <td>
                      <b>{a.role ?? a.address}</b>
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
              Snapshot {when(snap.data.at)} · {snap.data.terminals} terminals
            </p>
          </div>
          <div className="panel">
            <ErrorNote error={screenError} />
            {screen ? (
              <>
                <h3>Recent screen of {screen.address}</h3>
                <pre className="terminal">{screen.text || '(empty)'}</pre>
              </>
            ) : (
              <p className="muted">Choose an agent to see the last lines of its terminal.</p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
