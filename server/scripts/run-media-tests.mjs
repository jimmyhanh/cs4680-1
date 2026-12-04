// `npm run test:media`: Vitest media tests, including the real ffmpeg/ffprobe smoke test.
// With REQUIRE_MEDIA_TOOLS=1 missing tools or missing tests FAIL instead of skipping.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const files = ['server/test/media.test.ts', 'server/test/media-smoke.test.ts'];
const required = process.env.REQUIRE_MEDIA_TOOLS === '1';
const missing = files.filter((f) => !existsSync(f));
if (missing.length) {
  console.error(`test:media: missing ${missing.join(', ')}`);
  process.exit(1);
}
if (required) {
  for (const key of ['FFMPEG_PATH', 'FFPROBE_PATH']) {
    if (!process.env[key] || !existsSync(process.env[key])) {
      console.error(`test:media FAILED: REQUIRE_MEDIA_TOOLS=1 but ${key} (${process.env[key] || 'unset'}) is not an existing file`);
      process.exit(1);
    }
  }
} else if (!process.env.FFMPEG_PATH || !process.env.FFPROBE_PATH) {
  console.info('test:media: FFMPEG_PATH/FFPROBE_PATH unset, so the real-tools smoke test is SKIPPED (set REQUIRE_MEDIA_TOOLS=1 to fail instead)');
}
const vitest = 'node_modules/vitest/vitest.mjs';
const result = spawnSync(process.execPath, [vitest, 'run', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
