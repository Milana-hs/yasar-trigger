import { fail, json } from '../../../_lib/http.js';
import * as ops from '../../../_lib/ops.js';

const MESSAGES = {
  already_executing: 'The operation has already started and can no longer be cancelled.',
  already_finished: 'The operation has already finished.',
  already_cancelled: 'The operation was already cancelled.',
};

export async function onRequestPost({ env, params }) {
  const id = params.id;
  const won = await ops.cancel(env.DB, id, Date.now());

  const row = await ops.get(env.DB, id);
  if (!row) return fail(404, 'not_found', 'No such operation.');
  const operation = ops.serialize(row);

  // Cancel counts only if the conditional UPDATE actually changed the row; the response
  // reports what the database says, not what the browser hoped for.
  if (won) return json({ result: 'cancelled', operation });
  if (row.status === 'cancelled') return json({ result: 'already_cancelled', message: MESSAGES.already_cancelled, operation });
  const result = row.status === 'executing' ? 'already_executing' : 'already_finished';
  return json({ result, message: MESSAGES[result], operation }, 409);
}
