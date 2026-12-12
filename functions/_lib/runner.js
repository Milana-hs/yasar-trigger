import * as ops from './ops.js';
import { runCommit } from './github.js';
import { PAYLOAD } from './payload.generated.js';
import { STALE_EXECUTING_MS, modeFrom, targetFrom, weakerMode } from './config.js';

// unref so a pending deadline timer never keeps a Node process (tests, scripts) alive
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)?.unref?.());

const defaultExecute = (env, op) =>
  runCommit({
    env,
    target: targetFrom(env),
    mode: weakerMode(op.mode, modeFrom(env)),
    payload: PAYLOAD,
  });

/**
 * Claim then run. Safe to call from many places at once (timer, status polls):
 * the atomic claim means the operation executes at most once, and never before its deadline.
 */
export async function executeOperation(env, id, { now = Date.now, execute = defaultExecute } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await ops.claim(env.DB, id, now())) {
      const op = await ops.get(env.DB, id);
      let result;
      try {
        result = await execute(env, op);
      } catch {
        result = { status: 'failed', summary: 'Unexpected internal error during execution.' };
      }
      await ops.complete(env.DB, id, result, now());
      return result.status;
    }
    const op = await ops.get(env.DB, id);
    if (!op || op.status !== 'scheduled') return null; // cancelled, or someone else claimed it
    await sleep(Math.max(50, op.execute_at - now() + 10)); // deadline not reached yet
  }
  return null;
}

// Fires at the deadline even if the browser is closed. Best effort - reconcile() is the backstop.
export function scheduleExecution(env, id, executeAt, waitUntil, deps) {
  waitUntil(
    sleep(Math.max(0, executeAt - Date.now()) + 50)
      .then(() => executeOperation(env, id, deps))
      .catch(() => {}),
  );
}

// Run on every read: picks up anything due whose timer was lost, and flags stuck executions.
export async function reconcile(env, waitUntil, deps) {
  const now = (deps?.now ?? Date.now)();
  await ops.markStale(env.DB, now, STALE_EXECUTING_MS);
  for (const id of await ops.dueIds(env.DB, now)) {
    waitUntil(executeOperation(env, id, deps).catch(() => {}));
  }
}
