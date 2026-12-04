import type { StudioConfig } from '../config.js';
import { LIVE_SPEND_BLOCKED } from '../jobs/generation.js';
import { DisabledProvider, type GenerationProvider } from './client.js';
import { MockProvider } from './mock.js';

export function selectProvider(config: StudioConfig): GenerationProvider {
  switch (config.higgsfield.mode) {
    case 'live':
      // Owner-entered credit rates cannot enforce a real cost cap. Paid submission stays off until
      // reservations use Higgsfield's authoritative USD estimate (docs/concepts/billing-and-retention).
      return new DisabledProvider(LIVE_SPEND_BLOCKED);
    case 'mock':
      console.warn('HIGGSFIELD_MODE=mock: DEVELOPMENT MOCK provider active; no real media will be produced');
      return new MockProvider();
    default:
      return new DisabledProvider('Higgsfield integration is disabled (HIGGSFIELD_MODE=disabled); no credentials or approved budget are configured');
  }
}
