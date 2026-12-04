// Prints a STUDIO_OWNER_PASSWORD_HASH value. Reads the password from stdin so it never lands in shell history.
import { createInterface } from 'node:readline';
import { hashPassword } from '../src/lib/auth.js';

const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
process.stderr.write('Owner password (min 12 characters): ');
rl.once('line', (pw) => {
  rl.close();
  if (pw.length < 12) {
    console.error('\nPassword must be at least 12 characters.');
    process.exit(1);
  }
  console.info(`\nSTUDIO_OWNER_PASSWORD_HASH=${hashPassword(pw)}`);
});
