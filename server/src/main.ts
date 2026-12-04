import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.js';
import { loadConfig, type StudioConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { DisabledProvider, LiveHiggsfieldProvider, type GenerationProvider } from './higgsfield/client.js';
import { MockProvider } from './higgsfield/mock.js';
import { unavailableMedia, type MediaPort } from './integrations/media-port.js';

function selectProvider(config: StudioConfig): GenerationProvider {
  switch (config.higgsfield.mode) {
    case 'live':
      return new LiveHiggsfieldProvider(config.higgsfield.baseUrl, config.higgsfield.keyId, config.higgsfield.keySecret);
    case 'mock':
      console.warn('HIGGSFIELD_MODE=mock: DEVELOPMENT MOCK provider active; no real media will be produced');
      return new MockProvider();
    default:
      return new DisabledProvider('Higgsfield integration is disabled (HIGGSFIELD_MODE=disabled)');
  }
}

/**
 * Adapts the Production Engineer's media library (server/src/media, owned by t1m) to the MediaPort.
 * Loaded dynamically so the application runs, with an explicit blocker, before it is delivered.
 */
async function loadMedia(config: StudioConfig): Promise<MediaPort> {
  if (!config.ffmpegPath || !config.ffprobePath) return unavailableMedia('FFMPEG_PATH and FFPROBE_PATH are not configured');
  for (const p of [config.ffmpegPath, config.ffprobePath]) {
    if (!path.isAbsolute(p) || !fs.existsSync(p)) return unavailableMedia(`Media tool not found: ${p}`);
  }
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const candidate = ['media/index.js', 'media/index.ts'].map((f) => path.join(here, f)).find((f) => fs.existsSync(f));
  if (!candidate) return unavailableMedia('The media pipeline module (server/src/media, Production Engineer) is not installed yet');
  try {
    const spec = new URL(`file:///${candidate.replace(/\\/g, '/')}`).href;
    const lib = (await import(spec)) as Record<string, unknown>;
    const { downloadMedia, inspectMedia, assembleMovie } = lib as Record<string, ((o: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined>;
    if (typeof downloadMedia !== 'function' || typeof inspectMedia !== 'function' || typeof assembleMovie !== 'function') {
      return unavailableMedia('The media module does not export downloadMedia, inspectMedia and assembleMovie');
    }
    const mediaRoot = config.mediaDir;
    fs.mkdirSync(mediaRoot, { recursive: true });
    return {
      available: true,
      reason: '',
      downloadMedia: async (o) => (await downloadMedia({ ...o, mediaRoot })) as never,
      inspectMedia: async (o) => (await inspectMedia({ ...o, mediaRoot, ffprobePath: config.ffprobePath, ffmpegPath: config.ffmpegPath })) as never,
      assembleMovie: async (o) => (await assembleMovie({ ...o, mediaRoot, ffmpegPath: config.ffmpegPath, ffprobePath: config.ffprobePath })) as never,
    };
  } catch (err) {
    return unavailableMedia(`Media module failed to load: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  const media = await loadMedia(config);
  const { app, services } = await buildApp({ config, db, provider: selectProvider(config), media, webDir: path.resolve('dist/web') });
  services.generation.start();
  if (!config.ownerPasswordHash) app.log.warn('STUDIO_OWNER_PASSWORD_HASH is not set: sign-in is disabled until it is configured (npm run hash-password)');
  if (!media.available) app.log.warn(`Media pipeline unavailable: ${media.reason}`);
  const shutdown = async () => {
    services.generation.stop();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  await app.listen({ port: config.port, host: config.host });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
