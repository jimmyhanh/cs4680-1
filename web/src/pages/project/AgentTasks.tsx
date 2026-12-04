import { useState } from 'react';
import { Blockers, ErrorNote, StateBadge, when } from '../../components/ui';
import { api } from '../../lib/api';
import { useAction, useResource, useStudioEvents } from '../../lib/hooks';
import type { TabProps } from './ProjectPage';

interface Receipt {
  at: string;
  outcome: string;
  address: string | null;
  detail: string;
}
interface Task {
  id: string;
  kind: string;
  title: string;
  role: string;
  stage: string;
  status: string;
  packDir: string;
  receipts: Receipt[];
  importErrors: string[];
  artifact: Record<string, string> | null;
  createdAt: string;
}
interface TaskList {
  blocker: string | null;
  kinds: { kind: string; title: string; role: string; states: string[]; registered: boolean }[];
  tasks: Task[];
}

/**
 * Hands a fixed piece of work to a registered studio agent through Herdr. The website writes a task
 * pack and sends one notice; the result comes back as a file that is validated, then applied only
 * when the Owner approves it.
 */
export default function AgentTasks({ project: p, reload }: TabProps) {
  const list = useResource<TaskList>(`/api/projects/${p.id}/tasks`);
  useStudioEvents((e) => {
    if (e['type'] === 'task' && e['projectId'] === p.id) void list.reload();
  });
  const [kind, setKind] = useState('');
  const [instructions, setInstructions] = useState('');
  const { busy, error, run } = useAction();
  const act = async (fn: () => Promise<unknown>) => {
    if (await run(fn)) {
      await list.reload();
      await reload();
    }
  };
  const data = list.data;
  const available = (data?.kinds ?? []).filter((k) => k.states.includes(p.state));
  const chosen = available.find((k) => k.kind === kind) ?? available[0];

  return (
    <div className="panel stack">
      <h3 style={{ margin: 0 }}>Agent tasks</h3>
      <ErrorNote error={list.error} />
      {data?.blocker && <div className="note warn">{data.blocker}. Tasks can still be written as packs, but none can be delivered until Herdr and the studio registry are configured on the server.</div>}
      {data && (
        <>
          {available.length === 0 ? (
            <p className="muted">No agent task applies at this stage ({p.state}).</p>
          ) : (
            <div className="form">
              <label>
                Task
                <select value={chosen?.kind ?? ''} onChange={(e) => setKind(e.target.value)}>
                  {available.map((k) => (
                    <option key={k.kind} value={k.kind}>
                      {k.title}, for {k.role}
                      {k.registered ? '' : ' (role not registered)'}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Instructions for the agent (optional, saved in the task pack)
                <textarea rows={3} maxLength={4000} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
              </label>
              <div>
                <button
                  disabled={busy || !chosen}
                  onClick={() =>
                    void act(async () => {
                      await api.post(`/api/projects/${p.id}/tasks`, { kind: chosen!.kind, instructions });
                      setInstructions('');
                    })
                  }
                >
                  Write task pack
                </button>
              </div>
            </div>
          )}
          <ErrorNote error={error} />
          {data.tasks.length === 0 ? (
            <p className="faint">No tasks yet.</p>
          ) : (
            data.tasks.map((t) => <TaskRow key={t.id} task={t} projectId={p.id} busy={busy} act={act} canDeliver={!data.blocker} />)
          )}
        </>
      )}
    </div>
  );
}

function TaskRow({ task: t, projectId, busy, act, canDeliver }: { task: Task; projectId: string; busy: boolean; act: (fn: () => Promise<unknown>) => Promise<void>; canDeliver: boolean }) {
  const base = `/api/projects/${projectId}/tasks/${t.id}`;
  const last = t.receipts.at(-1);
  return (
    <div className="task">
      <div className="spread">
        <span>
          <b>{t.title}</b> <span className="faint">for {t.role} · {t.id}</span>
        </span>
        <StateBadge state={t.status} />
      </div>
      <p className="faint" style={{ margin: '4px 0' }}>
        Task pack: <code>{t.packDir}</code>
      </p>
      {last && (
        <p className="faint" style={{ margin: '4px 0' }}>
          Last delivery {when(last.at)}: {last.outcome.replace('_', ' ')}
          {last.address ? ` to ${last.address}` : ''}. {last.detail}
        </p>
      )}
      {t.status === 'ambiguous' && <div className="note warn">The notice may or may not have reached the agent. Check the agent before doing anything; it is never resent automatically.</div>}
      {t.importErrors.length > 0 && <Blockers title="The result did not validate" items={t.importErrors} />}
      {t.status === 'imported' && t.artifact && (
        <details>
          <summary>Imported result (not applied yet)</summary>
          <pre className="terminal">{JSON.stringify(t.artifact, null, 2).slice(0, 4000)}</pre>
        </details>
      )}
      <div className="row" style={{ marginTop: 8 }}>
        {['created', 'refused'].includes(t.status) && (
          <button disabled={busy || !canDeliver} onClick={() => void act(() => api.post(`${base}/deliver`, {}))}>
            Deliver to {t.role}
          </button>
        )}
        {t.status === 'ambiguous' && (
          <>
            <button
              disabled={busy}
              onClick={() => {
                const note = window.prompt('How did you confirm the agent received it?');
                if (note) void act(() => api.post(`${base}/mark-delivered`, { note }));
              }}
            >
              It arrived
            </button>
            <button disabled={busy || !canDeliver} onClick={() => window.confirm('Send the notice again? The agent may already have it.') && void act(() => api.post(`${base}/deliver`, { confirmResend: true }))}>
              Resend
            </button>
          </>
        )}
        {['delivered', 'imported'].includes(t.status) && (
          <button disabled={busy} onClick={() => void act(() => api.post(`${base}/import`, {}))}>
            Import result
          </button>
        )}
        {t.status === 'imported' && (
          <>
            <button className="primary" disabled={busy} onClick={() => void act(() => api.post(`${base}/decision`, { decision: 'approved', note: '' }))}>
              Approve and apply
            </button>
            <button disabled={busy} onClick={() => void act(() => api.post(`${base}/decision`, { decision: 'rejected', note: '' }))}>
              Reject
            </button>
          </>
        )}
        {['created', 'delivered', 'refused', 'ambiguous', 'imported'].includes(t.status) && (
          <button className="danger" disabled={busy} onClick={() => window.confirm('Cancel this task?') && void act(() => api.post(`${base}/cancel`, { note: 'cancelled by owner' }))}>
            Cancel task
          </button>
        )}
      </div>
    </div>
  );
}
