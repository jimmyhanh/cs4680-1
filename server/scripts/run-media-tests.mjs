// Runs the Production Engineer's dependency-free media tests (node:test, native TS stripping).
// Until the media module is delivered this reports a skip instead of a false pass.
import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const collect = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true })
        .map(String)
        .filter((f) => f.endsWith('.node-test.ts'))
        .map((f) => path.posix.join(dir, f.split(path.sep).join('/')))
    : [];

const files = [...collect('server/src/media'), ...collect('server/test')];
if (files.length === 0) {
  console.info('test:media SKIPPED: no *.node-test.ts files yet (media module owned by Production t1m)');
  process.exit(0);
}
const result = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);

STUDIO_OWNER_PASSWORD_HASH=<printed scrypt hash>
