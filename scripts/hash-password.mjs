// Prints the PBKDF2 hash to store as the PASSWORD_HASH secret. The password itself is never stored.
//   GG_PASSWORD='...' npm run hash-password     (or run without it to be prompted)
import { createInterface } from 'node:readline/promises';
import { hashPassword } from '../functions/_lib/auth.js';

let password = process.env.GG_PASSWORD;
if (!password) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  password = await rl.question('Password: ');
  rl.close();
}
if (!password) {
  console.error('No password given.');
  process.exit(1);
}
console.log(await hashPassword(password));
