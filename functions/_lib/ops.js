// Operation state machine over a D1-shaped db. Every transition is a single
// conditional UPDATE, so exactly one of cancel / claim can win a race.

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

export function serialize(r) {
  return {
    id: r.id,
    operationType: r.operation_type,
    repository: r.repository,
    target: r.target,
    mode: r.mode,
    status: r.status,
    createdAt: iso(r.created_at),
    executeAt: iso(r.execute_at),
    cancelledAt: iso(r.cancelled_at),
    startedAt: iso(r.started_at),
    completedAt: iso(r.completed_at),
    resultSummary: r.result_summary,
    externalOperationId: r.external_operation_id,
  };
}

const newId = () => 'op_' + [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('');

// Runs the UPDATE and, only if it changed a row, records the audit event, in one batch.
async function transition(db, id, now, event, detail, sql, params) {
  const [res] = await db.batch([
    db.prepare(sql).bind(...params),
    db
      .prepare('INSERT INTO events (operation_id, at, event, detail) SELECT ?, ?, ?, ? WHERE changes() = 1')
      .bind(id, now, event, detail ?? null),
  ]);
  return res.meta.changes === 1;
}

export async function get(db, id) {
  return db.prepare('SELECT * FROM operations WHERE id = ?').bind(id).first();
}

export async function list(db, limit = 20) {
  const { results } = await db.prepare('SELECT * FROM operations ORDER BY created_at DESC LIMIT ?').bind(limit).all();
  return results;
}

export async function events(db, id) {
  const { results } = await db
    .prepare('SELECT at, event, detail FROM events WHERE operation_id = ? ORDER BY id')
    .bind(id)
    .all();
  return results.map((e) => ({ at: iso(e.at), event: e.event, detail: e.detail }));
}

export async function create(db, { type, repository, target, mode, now, delayMs }) {
  const id = newId();
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO operations (id, operation_type, repository, target, mode, status, created_at, execute_at)
           VALUES (?, ?, ?, ?, ?, 'scheduled', ?, ?)`,
        )
        .bind(id, type, repository, target, mode, now, now + delayMs),
      db
        .prepare('INSERT INTO events (operation_id, at, event, detail) VALUES (?, ?, ?, ?)')
        .bind(id, now, 'requested', `mode=${mode}`),
    ]);
  } catch (e) {
    if (/UNIQUE constraint failed/i.test(String(e?.message ?? e))) {
      const active = await db
        .prepare("SELECT * FROM operations WHERE target = ? AND status IN ('scheduled','executing')")
        .bind(target)
        .first();
      return { conflict: active };
    }
    throw e;
  }
  return { operation: await get(db, id) };
}

export function cancel(db, id, now) {
  return transition(
    db, id, now, 'cancelled', null,
    "UPDATE operations SET status = 'cancelled', cancelled_at = ? WHERE id = ? AND status = 'scheduled'",
    [now, id],
  );
}

// Only claims once the server-owned deadline has passed.
export function claim(db, id, now) {
  return transition(
    db, id, now, 'execution_started', null,
    "UPDATE operations SET status = 'executing', started_at = ? WHERE id = ? AND status = 'scheduled' AND execute_at <= ?",
    [now, id, now],
  );
}

export function complete(db, id, { status, summary, externalId }, now) {
  return transition(
    db, id, now, status, summary,
    "UPDATE operations SET status = ?, completed_at = ?, result_summary = ?, external_operation_id = ? WHERE id = ? AND status = 'executing'",
    [status, now, summary ?? null, externalId ?? null, id],
  );
}

export async function dueIds(db, now) {
  const { results } = await db
    .prepare("SELECT id FROM operations WHERE status = 'scheduled' AND execute_at <= ?")
    .bind(now)
    .all();
  return results.map((r) => r.id);
}

// An operation stuck in "executing" (instance died mid-run) is surfaced as unknown, never silently failed.
export async function markStale(db, now, staleMs) {
  const { results } = await db
    .prepare("SELECT id FROM operations WHERE status = 'executing' AND started_at < ?")
    .bind(now - staleMs)
    .all();
  for (const { id } of results) {
    await complete(db, id, { status: 'unknown', summary: 'Outcome not confirmed: execution did not report back.' }, now);
  }
}
