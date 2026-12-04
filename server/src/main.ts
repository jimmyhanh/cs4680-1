import path from 'node:path';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { selectProvider } from './higgsfield/select.js';
import { createMediaPort } from './integrations/media-adapter.js';
import * as mediaLibrary from './media/index.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  const media = createMediaPort(mediaLibrary, { mediaRoot: config.mediaDir, ffmpegPath: config.ffmpegPath, ffprobePath: config.ffprobePath, allowedHosts: config.mediaDownloadHosts });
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
