import { useState } from 'react';
import { Blockers, ErrorNote, credits, when } from '../../components/ui';
import { api, type Budget, type Estimate } from '../../lib/api';
import { useAction } from '../../lib/hooks';
import type { TabProps } from './ProjectPage';

export default function BudgetTab({ project: p, reload }: TabProps) {
  const b = p.budget;
  return (
    <div className="grid-2">
      <div className="stack">
        <UsdMeter budget={b} />
        <Meter budget={b} />
        <BudgetForm project={p} reload={reload} />
      </div>
      <EstimatePanel project={p} reload={reload} />
    </div>
  );
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** The binding cap: Higgsfield's authoritative USD estimate is reserved against it at dispatch. */
function UsdMeter({ budget: b }: { budget: Budget }) {
  const cap = b.capUsdCents || 1;
  const pct = (n: number) => `${Math.min(100, (n / cap) * 100)}%`;
  return (
    <div className="panel">
      <div className="spread">
        <h3 style={{ margin: 0 }}>Spending cap (USD)</h3>
        <span className={`badge ${b.capUsdCents > 0 ? 'ok' : 'warn'}`}>{b.capUsdCents > 0 ? `${usd(b.capUsdCents)} approved` : 'No USD cap: paid generation refused'}</span>
      </div>
      <div className="meter" style={{ marginTop: 16 }} role="img" aria-label={`${usd(b.committedUsdCents)} committed and ${usd(b.reservedUsdCents)} reserved of ${usd(b.capUsdCents)}`}>
        <span className="committed" style={{ width: pct(b.committedUsdCents) }} />
        <span className="reserved" style={{ width: pct(b.reservedUsdCents) }} />
      </div>
      <div className="figures">
        <div className="figure">
          <b>{usd(b.committedUsdCents)}</b>
          <span>Committed estimates (sent to Higgsfield)</span>
        </div>
        <div className="figure">
          <b>{usd(b.reservedUsdCents)}</b>
          <span>Reserved for attempts being sent</span>
        </div>
        <div className="figure">
          <b>{usd(b.refundExpectedUsdCents)}</b>
          <span>Of committed: failed or canceled, refund expected but not confirmed</span>
        </div>
        <div className="figure">
          <b>{usd(b.remainingUsdCents)}</b>
          <span>Remaining</span>
        </div>
      </div>
      <p className="faint" style={{ marginTop: 12 }}>
        Each attempt reserves Higgsfield&apos;s own estimate for its exact request, rounded up to the cent, before it is sent. These are estimates, not charges read from your Higgsfield account.
      </p>
    </div>
  );
}

function Meter({ budget: b }: { budget: Budget }) {
  const cap = b.capCredits || 1;
  const pct = (n: number) => `${Math.min(100, (n / cap) * 100)}%`;
  return (
    <div className="panel">
      <div className="spread">
        <h3 style={{ margin: 0 }}>Planning credits</h3>
        <span className={`badge ${b.generationEnabled ? 'ok' : 'warn'}`}>{b.generationEnabled ? 'Generation approved' : 'Generation not approved'}</span>
      </div>
      <div className="meter" style={{ marginTop: 16 }} role="img" aria-label={`${credits(b.committedCredits)} committed and ${credits(b.reservedCredits)} reserved of ${credits(b.capCredits)} credits`}>
        <span className="committed" style={{ width: pct(b.committedCredits) }} />
        <span className="reserved" style={{ width: pct(b.reservedCredits) }} />
      </div>
      <div className="figures">
        <div className="figure">
          <b>{credits(b.capCredits)}</b>
          <span>Approved cap</span>
        </div>
        <div className="figure">
          <b>{credits(b.committedCredits)}</b>
          <span>Committed (submitted, including failed takes)</span>
        </div>
        <div className="figure">
          <b>{credits(b.reservedCredits)}</b>
          <span>Reserved for attempts not yet sent</span>
        </div>
        <div className="figure">
          <b>{credits(b.remainingCredits)}</b>
          <span>Remaining</span>
        </div>
      </div>
      {b.mockAttempts > 0 && <p className="faint" style={{ marginTop: 12 }}>{b.mockAttempts} development-mock attempts were run; they cost nothing and are not counted.</p>}
      {b.approvedNote && <p className="faint" style={{ marginTop: 8 }}>Approval note: {b.approvedNote}</p>}
    </div>
  );
}

function BudgetForm({ project: p, reload }: TabProps) {
  const b = p.budget;
  const [cap, setCap] = useState(String(b.capCredits));
  const [capUsd, setCapUsd] = useState((b.capUsdCents / 100).toFixed(2));
  const usdCents = /^\d{1,6}(\.\d{1,2})?$/.test(capUsd.trim()) ? Math.round(Number(capUsd) * 100) : NaN;
  const [enabled, setEnabled] = useState(b.generationEnabled);
  const [pilot, setPilot] = useState(b.pilot);
  const [note, setNote] = useState(b.approvedNote);
  const { busy, error, run } = useAction();
  const save = async () => {
    if (!Number.isSafeInteger(usdCents)) return;
    if (enabled && !window.confirm(`Allow this project to spend up to $${(usdCents / 100).toFixed(2)} on Higgsfield? Paid generation can start as soon as shots are sent.`)) return;
    if (await run(() => api.put(`/api/projects/${p.id}/budget`, { capCredits: Number(cap), capUsdCents: usdCents, generationEnabled: enabled, pilot, approvedNote: note }))) await reload();
  };
  return (
    <div className="panel form">
      <h3>Owner budget approval</h3>
      <p className="muted">Only the Studio Owner sets the cap. Every attempt reserves its full estimated cost before it is sent; an attempt that would pass the cap is refused.</p>
      {p.illustrative && <div className="note warn">Example projects can never receive a budget.</div>}
      <label>
        USD cap (binding)
        <input inputMode="decimal" value={capUsd} onChange={(e) => setCapUsd(e.target.value)} aria-invalid={!Number.isSafeInteger(usdCents)} />
      </label>
      {!Number.isSafeInteger(usdCents) && <p className="faint">Enter dollars with at most two decimals, for example 12.50.</p>}
      <label>
        Planning credit cap
        <input type="number" min={0} step="any" value={cap} onChange={(e) => setCap(e.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={pilot} onChange={(e) => setPilot(e.target.checked)} /> Pilot budget (a small first batch to judge quality)
      </label>
      <label className="check">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Allow paid generation for this project
      </label>
      <label>
        Approval record
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Approved by the Owner on … for …" />
      </label>
      <ErrorNote error={error} />
      <div>
        <button className="primary" disabled={busy || p.illustrative} onClick={() => void save()}>
          Save budget
        </button>
      </div>
    </div>
  );
}

function EstimatePanel({ project: p, reload }: TabProps) {
  const { busy, error, run } = useAction();
  const est: Estimate | null = p.estimate;
  const compute = async () => {
    if (await run(() => api.post<Estimate>(`/api/projects/${p.id}/estimate`))) await reload();
  };
  return (
    <div className="panel">
      <div className="spread">
        <h3 style={{ margin: 0 }}>Cost estimate</h3>
        <button onClick={() => void compute()} disabled={busy}>
          {est ? 'Recalculate' : 'Calculate estimate'}
        </button>
      </div>
      <ErrorNote error={error} />
      {!est ? (
        <p className="muted" style={{ marginTop: 12 }}>
          The estimate multiplies each shot's prompt-package model and duration by the cost the Owner entered for that model. Gate P8 needs a complete estimate.
        </p>
      ) : (
        <>
          <p className="faint" style={{ margin: '8px 0 12px' }}>
            Calculated {when(est.computed_at)} with the catalog of {est.catalog_snapshot_date}. Ceiling assumes every allowed attempt is used.
          </p>
          {est.incomplete && <Blockers title="This estimate is incomplete" items={est.lines.filter((l) => l.expected === null).map((l) => `${l.shot_id}: ${l.model ? `no cost entered for ${l.model}` : 'no prompt package with a model'}`)} />}
          <div className="figures">
            <div className="figure">
              <b>{credits(est.total_expected)}</b>
              <span>Expected (one take per shot)</span>
            </div>
            <div className="figure">
              <b>{credits(est.total_ceiling)}</b>
              <span>Ceiling (all attempts)</span>
            </div>
          </div>
          <div className="table-wrap" style={{ marginTop: 16 }}>
            <table>
              <thead>
                <tr>
                  <th>Shot</th>
                  <th>Model</th>
                  <th className="num">Units</th>
                  <th className="num">Expected</th>
                  <th className="num">Ceiling</th>
                </tr>
              </thead>
              <tbody>
                {est.lines.map((l) => (
                  <tr key={l.shot_id}>
                    <td>{l.shot_id}</td>
                    <td>{l.model ?? '—'}</td>
                    <td className="num">{l.units}</td>
                    <td className="num">{credits(l.expected)}</td>
                    <td className="num">{credits(l.ceiling)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
