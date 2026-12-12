import { fail, json } from '../../../_lib/http.js';
import * as ops from '../../../_lib/ops.js';
import { reconcile } from '../../../_lib/runner.js';

export async function onRequestGet(context) {
  const { env, params } = context;
  await reconcile(env, (p) => context.waitUntil(p));
  const row = await ops.get(env.DB, params.id);
  if (!row) return fail(404, 'not_found', 'No such operation.');
  return json({
    operation: ops.serialize(row),
    events: await ops.events(env.DB, row.id),
    serverNow: new Date().toISOString(),
  });
}
