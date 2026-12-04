import type { StudioConfig } from '../config.js';
import { DisabledProvider, LiveHiggsfieldProvider, type GenerationProvider } from './client.js';
import { MockProvider } from './mock.js';

/**
 * Picks the generation provider from server configuration. Live mode needs server-side
 * credentials; every live dispatch then reserves Higgsfield's authoritative USD estimate against
 * the Owner-approved USD cap before anything is sent (see GenerationService.submit).
 */
export function selectProvider(config: StudioConfig): GenerationProvider {
  switch (config.higgsfield.mode) {
    case 'live':
      if (!config.higgsfield.keyId || !config.higgsfield.keySecret) {
        return new DisabledProvider('HIGGSFIELD_MODE=live but HF_API_KEY_ID / HF_API_KEY_SECRET are not configured on the server');
      }
      return new LiveHiggsfieldProvider(config.higgsfield.baseUrl, config.higgsfield.keyId, config.higgsfield.keySecret);
    case 'mock':
      console.warn('HIGGSFIELD_MODE=mock: DEVELOPMENT MOCK provider active; no real media will be produced');
      return new MockProvider();
    default:
      return new DisabledProvider('Higgsfield integration is disabled (HIGGSFIELD_MODE=disabled); no credentials or approved budget are configured');
  }
}
