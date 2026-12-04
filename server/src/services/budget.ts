import { nowIso, transaction, type Db } from '../db/database.js';
import { CATALOG, costUnits, getModel, type CatalogModel } from '../higgsfield/catalog.js';
import { audit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';

/**
 * Credit accounting. Amounts are handled as integer hundredths of a credit ("centi") and
 * every estimate is rounded UP, so a tiny positive cost can never round to zero.
 *
 * Liability is conservative: refunds for failed/canceled/moderated generations are not
 * confirmed for our account, so once the provider may have accepted a request its estimate
 * stays committed. Only attempts that certainly never reached the provider release credits.
 */
export const RESERVED_STATUSES = ['pending', 'submitting'] as const;
export const COMMITTED_STATUSES = ['queued', 'in_progress', 'downloading', 'needs_reconciliation', 'completed', 'verification_failed', 'failed', 'canceled', 'nsfw', 'abandoned'] as const;
/** Never accepted by the provider: safe failures after bounded retries, local cancellation, or a 4xx refusal at submission. */
export const RELEASED_STATUSES = ['not_submitted', 'rejected'] as const;

export const toCenti = (credits: number): number => Math.round(credits * 100);
export const fromCenti = (centi: number): number => centi / 100;
/**
 * Round a credit amount up to the next hundredth. Any positive amount costs at least 0.01, so a
 * tiny rate can never be treated as free; the epsilon only absorbs float noise above whole centi.
 */
export const ceilCredits = (credits: number): number => {
  if (!Number.isFinite(credits) || credits < 0) throw new RangeError(`invalid credit amount ${credits}`);
  if (credits === 0) return 0;
  return fromCenti(Math.max(1, Math.ceil(credits * 100 - 1e-9)));
};

/** Higgsfield documents automatic refunds for these outcomes; until a refund is confirmed they stay committed. */
export const REFUND_EXPECTED_STATUSES = ['failed', 'nsfw', 'canceled'] as const;

export interface BudgetSummary {
  projectId: string;
  /**
   * Authoritative spending cap in integer USD cents, approved by the Owner. Live attempts reserve
   * Higgsfield's own estimate for the exact request against it at dispatch. All USD figures here
   * are ESTIMATES: actual charges are not read from Higgsfield, so no amount is ever a confirmed charge.
   */
  capUsdCents: number;
  reservedUsdCents: number;
  committedUsdCents: number;
  /** Part of committed that Higgsfield says is refunded automatically (failed/nsfw/canceled); not yet confirmed. */
  refundExpectedUsdCents: number;
  remainingUsdCents: number;
  /** Owner-entered planning figures (credits); they do not bind live spending. */
  capCredits: number;
  generationEnabled: boolean;
  pilot: boolean;
  approvedNote: string;
  reservedCredits: number;
  committedCredits: number;
  remainingCredits: number;
  mockAttempts: number;
  updatedAt: string;
}

export interface ModelCost {
  modelId: string;
  creditsPerUnit: number;
  unit: string;
  sourceNote: string;
  updatedAt: string;
}

const inList = (xs: readonly string[]) => xs.map((s) => `'${s}'`).join(',');

export class BudgetService {
  constructor(private readonly db: Db) {}

  summary(projectId: string): BudgetSummary {
    const b = this.db.prepare('SELECT * FROM budgets WHERE project_id=?').get(projectId) as Record<string, unknown> | undefined;
    if (!b) throw notFound('Budget');
    const sumCenti = (statuses: readonly string[]) =>
      (
        this.db
          .prepare(`SELECT COALESCE(SUM(CAST(ROUND(estimated_credits * 100) AS INTEGER)),0) s FROM generation_jobs WHERE project_id=? AND is_mock=0 AND status IN (${inList(statuses)})`)
          .get(projectId) as { s: number }
      ).s;
    const reserved = sumCenti(RESERVED_STATUSES);
    const committed = sumCenti(COMMITTED_STATUSES);
    const usd = (statuses: readonly string[]) =>
      (
        this.db
          .prepare(`SELECT COALESCE(SUM(estimate_usd_cents),0) s FROM generation_jobs WHERE project_id=? AND is_mock=0 AND estimate_usd_cents IS NOT NULL AND status IN (${inList(statuses)})`)
          .get(projectId) as { s: number }
      ).s;
    const capUsd = (b['cap_usd_cents'] as number) ?? 0;
    const reservedUsd = usd(RESERVED_STATUSES);
    const committedUsd = usd(COMMITTED_STATUSES);
    const mock = (this.db.prepare('SELECT COUNT(*) n FROM generation_jobs WHERE project_id=? AND is_mock=1').get(projectId) as { n: number }).n;
    const cap = toCenti(b['cap_credits'] as number);
    return {
      projectId,
      capUsdCents: capUsd,
      reservedUsdCents: reservedUsd,
      committedUsdCents: committedUsd,
      refundExpectedUsdCents: usd(REFUND_EXPECTED_STATUSES),
      remainingUsdCents: Math.max(0, capUsd - reservedUsd - committedUsd),
      capCredits: fromCenti(cap),
      generationEnabled: b['generation_enabled'] === 1,
      pilot: b['pilot'] === 1,
      approvedNote: b['approved_note'] as string,
      reservedCredits: fromCenti(reserved),
      committedCredits: fromCenti(committed),
      remainingCredits: fromCenti(Math.max(0, cap - reserved - committed)),
      mockAttempts: mock,
      updatedAt: b['updated_at'] as string,
    };
  }

  /** True when `estimate` more credits fit under the cap (integer comparison). */
  fits(projectId: string, estimate: number): boolean {
    const s = this.summary(projectId);
    return toCenti(s.reservedCredits) + toCenti(s.committedCredits) + toCenti(estimate) <= toCenti(s.capCredits);
  }

  /**
   * USD cents already reserved or committed for the project, excluding one attempt (the one being
   * dispatched). Call inside the dispatch transaction.
   */
  usdInUse(projectId: string, exceptJobId: string): number {
    return (
      this.db
        .prepare(
          `SELECT COALESCE(SUM(estimate_usd_cents),0) s FROM generation_jobs WHERE project_id=? AND id<>? AND is_mock=0 AND estimate_usd_cents IS NOT NULL AND status IN (${inList([...RESERVED_STATUSES, ...COMMITTED_STATUSES])})`,
        )
        .get(projectId, exceptJobId) as { s: number }
    ).s;
  }

  setBudget(projectId: string, input: { capCredits: number; capUsdCents?: number; generationEnabled: boolean; pilot: boolean; approvedNote: string }): BudgetSummary {
    const capUsd = input.capUsdCents ?? this.summary(projectId).capUsdCents;
    if (!Number.isSafeInteger(capUsd) || capUsd < 0 || capUsd > 10_000_000) throw badRequest('invalid_usd_cap', 'The USD cap must be a whole number of cents between $0 and $100,000');
    if (!Number.isFinite(input.capCredits) || input.capCredits < 0 || input.capCredits > 1_000_000) throw badRequest('invalid_cap', 'Cap must be between 0 and 1,000,000 credits');
    if (input.generationEnabled && input.capCredits > 0 && !input.approvedNote.trim()) {
      throw badRequest('approval_note_required', 'Record who approved this budget and when before enabling generation');
    }
    transaction(this.db, () => {
      const cur = this.summary(projectId);
      const used = toCenti(cur.reservedCredits) + toCenti(cur.committedCredits);
      if (toCenti(input.capCredits) < used) {
        throw badRequest('cap_below_usage', `Cap cannot be lower than credits already reserved or committed (${fromCenti(used)})`);
      }
      const usedUsd = cur.reservedUsdCents + cur.committedUsdCents;
      if (capUsd < usedUsd) throw badRequest('cap_below_usage', `The USD cap cannot be lower than the estimates already reserved or committed ($${(usedUsd / 100).toFixed(2)})`);
      this.db.prepare('UPDATE budgets SET cap_usd_cents=? WHERE project_id=?').run(capUsd, projectId);
      this.db
        .prepare('UPDATE budgets SET cap_credits=?, generation_enabled=?, pilot=?, approved_note=?, updated_at=? WHERE project_id=?')
        .run(fromCenti(toCenti(input.capCredits)), input.generationEnabled ? 1 : 0, input.pilot ? 1 : 0, input.approvedNote.slice(0, 500), nowIso(), projectId);
      audit(this.db, 'budget.set', projectId, input);
    });
    return this.summary(projectId);
  }

  listModelCosts(): ModelCost[] {
    return (this.db.prepare('SELECT * FROM model_costs ORDER BY model_id').all() as Record<string, unknown>[]).map((r) => ({
      modelId: r['model_id'] as string,
      creditsPerUnit: r['credits_per_unit'] as number,
      unit: r['unit'] as string,
      sourceNote: r['source_note'] as string,
      updatedAt: r['updated_at'] as string,
    }));
  }

  setModelCost(modelId: string, creditsPerUnit: number, sourceNote: string): ModelCost {
    const model = getModel(modelId);
    if (!Number.isFinite(creditsPerUnit) || creditsPerUnit <= 0 || creditsPerUnit > 100_000) throw badRequest('invalid_cost', 'Cost must be a positive number of credits');
    if (!sourceNote.trim()) throw badRequest('source_required', 'Cite the source of this figure (e.g. the official Higgsfield pricing page URL and date)');
    this.db
      .prepare(
        `INSERT INTO model_costs (model_id, credits_per_unit, unit, source_note, updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(model_id) DO UPDATE SET credits_per_unit=excluded.credits_per_unit, unit=excluded.unit, source_note=excluded.source_note, updated_at=excluded.updated_at`,
      )
      .run(model.id, creditsPerUnit, model.costUnit, sourceNote.slice(0, 500), nowIso());
    audit(this.db, 'model_cost.set', model.id, { creditsPerUnit, sourceNote });
    return this.listModelCosts().find((c) => c.modelId === model.id)!;
  }

  costMap(): Map<string, number> {
    return new Map(this.listModelCosts().map((c) => [c.modelId, c.creditsPerUnit]));
  }

  /** Estimated credits for one request, rounded up; throws if no cost has been recorded for the model. */
  estimate(model: CatalogModel, body: Record<string, unknown>): number {
    const cost = this.db.prepare('SELECT credits_per_unit FROM model_costs WHERE model_id=?').get(model.id) as { credits_per_unit: number } | undefined;
    if (!cost) {
      throw badRequest('cost_unknown', `No credit cost recorded for ${model.name}. Enter it in Budget from the official Higgsfield pricing page (Production verifies the cost unit) before generating.`);
    }
    return ceilCredits(cost.credits_per_unit * costUnits(model, body));
  }

  catalogWithCosts() {
    const costs = new Map(this.listModelCosts().map((c) => [c.modelId, c]));
    return CATALOG.models.map((m) => ({ ...m, cost: costs.get(m.id) ?? null }));
  }
}
