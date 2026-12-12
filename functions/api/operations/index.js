import { DELAY_MS, OPERATION_TYPES, modeFrom, targetFrom } from '../../_lib/config.js';
import { fail, json } from '../../_lib/http.js';
import * as ops from '../../_lib/ops.js';
import { reconcile, scheduleExecution } from '../../_lib/runner.js';

export async function onRequestGet(context) {
  const { env } = context;
  await reconcile(env, (p) => context.waitUntil(p));
  const target = targetFrom(env);
  return json({
    serverNow: new Date().toISOString(),
    config: { repository: target.repo, branch: target.branch, mode: modeFrom(env), delaySeconds: DELAY_MS / 1000 },
    operations: (await ops.list(env.DB)).map(ops.serialize),
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let body = {};
  try {
    body = await request.json();
  } catch {
    // an empty body is fine; the type defaults below
  }
  // Only the operation *type* comes from the browser, and only from an allowlist.
  // Repository, branch, files and the delay are all decided server-side.
  const type = body?.operationType ?? OPERATION_TYPES[0];
  if (!OPERATION_TYPES.includes(type)) return fail(400, 'bad_operation', 'Unknown operation type.');

  const target = targetFrom(env);
  const now = Date.now();
  const result = await ops.create(env.DB, {
    type,
    repository: target.repo,
    target: `${target.repo}@${target.branch}`,
    mode: modeFrom(env),
    now,
    delayMs: DELAY_MS,
  });

  if (result.conflict) {
    return fail(409, 'operation_in_progress', 'An operation is already pending for this target.', {
      operation: ops.serialize(result.conflict),
      serverNow: new Date().toISOString(),
    });
  }

  scheduleExecution(env, result.operation.id, result.operation.execute_at, (p) => context.waitUntil(p));
  return json({ operation: ops.serialize(result.operation), serverNow: new Date(now).toISOString() }, 201);
}
