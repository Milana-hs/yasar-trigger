// Read-only check that the real commit would work: talks to GitHub with GITHUB_TOKEN,
// confirms push access and reports exactly which files would be committed. Writes nothing.
//   GITHUB_TOKEN=... npm run verify-setup
import { runCommit } from '../functions/_lib/github.js';
import { targetFrom } from '../functions/_lib/config.js';
import { PAYLOAD } from '../functions/_lib/payload.generated.js';

const target = targetFrom(process.env);
console.log(`Target:  ${target.repo}@${target.branch}`);
console.log(`Payload: ${PAYLOAD.files.map((f) => f.path).join(', ')}`);

const result = await runCommit({ env: process.env, target, mode: 'dry-run', payload: PAYLOAD });
console.log(`Result:  ${result.status.toUpperCase()} - ${result.summary}`);
process.exit(result.status === 'succeeded' ? 0 : 1);
