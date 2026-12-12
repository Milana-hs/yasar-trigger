import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as ops from '../functions/_lib/ops.js';
import { executeOperation } from '../functions/_lib/runner.js';
import { createDb } from './helpers/d1.mjs';

const base = { type: 'github_commit', repository: 'o/r', target: 'o/r@main', mode: 'dry-run', delayMs: 10_000 };
const T0 = 1_000_000;
const ok = { status: 'succeeded', summary: 'done' };

async function scheduled(db, now = T0) {
  const { operation } = await ops.create(db, { ...base, now });
  return operation;
}
const status = async (db, id) => (await ops.get(db, id)).status;

test('deadline is owned by the server: created_at + 10s', async () => {
  const db = createDb();
  const op = await scheduled(db);
  assert.equal(op.status, 'scheduled');
  assert.equal(op.execute_at - op.created_at, 10_000);
});

test('a second operation for the same target is refused while one is pending', async () => {
  const db = createDb();
  const first = await scheduled(db);
  const second = await ops.create(db, { ...base, now: T0 + 1 });
  assert.equal(second.operation, undefined);
  assert.equal(second.conflict.id, first.id);
});

test('a new operation is allowed once the previous one is finished', async () => {
  const db = createDb();
  const first = await scheduled(db);
  await ops.cancel(db, first.id, T0 + 1);
  assert.ok((await ops.create(db, { ...base, now: T0 + 2 })).operation);
});

test('cannot be claimed before the deadline', async () => {
  const db = createDb();
  const op = await scheduled(db);
  assert.equal(await ops.claim(db, op.id, op.execute_at - 1), false);
  assert.equal(await status(db, op.id), 'scheduled');
  assert.equal(await ops.claim(db, op.id, op.execute_at), true);
});

test('cancel before the deadline wins and the operation can never be claimed afterwards', async () => {
  const db = createDb();
  const op = await scheduled(db);
  assert.equal(await ops.cancel(db, op.id, T0 + 3000), true);
  assert.equal(await ops.claim(db, op.id, op.execute_at + 5000), false);
  assert.equal(await status(db, op.id), 'cancelled');
});

test('cancel after the claim loses', async () => {
  const db = createDb();
  const op = await scheduled(db);
  await ops.claim(db, op.id, op.execute_at);
  assert.equal(await ops.cancel(db, op.id, op.execute_at + 1), false);
  assert.equal(await status(db, op.id), 'executing');
});

test('cancel and claim racing at the deadline: exactly one wins', async () => {
  for (let i = 0; i < 20; i++) {
    const db = createDb();
    const op = await scheduled(db);
    const [cancelled, claimed] = await Promise.all([
      ops.cancel(db, op.id, op.execute_at),
      ops.claim(db, op.id, op.execute_at),
    ]);
    assert.equal(cancelled !== claimed, true, 'exactly one of cancel/claim must succeed');
    assert.equal(await status(db, op.id), cancelled ? 'cancelled' : 'executing');
  }
});

test('cancelling twice reports the current state instead of failing silently', async () => {
  const db = createDb();
  const op = await scheduled(db);
  assert.equal(await ops.cancel(db, op.id, T0 + 1), true);
  assert.equal(await ops.cancel(db, op.id, T0 + 2), false);
  assert.equal(await status(db, op.id), 'cancelled');
});

test('terminal states cannot be re-executed or overwritten', async () => {
  const db = createDb();
  const op = await scheduled(db);
  await ops.claim(db, op.id, op.execute_at);
  assert.equal(await ops.complete(db, op.id, ok, op.execute_at + 1), true);
  assert.equal(await ops.complete(db, op.id, { status: 'failed', summary: 'x' }, op.execute_at + 2), false);
  assert.equal(await ops.claim(db, op.id, op.execute_at + 3), false);
  assert.equal(await status(db, op.id), 'succeeded');
});

test('audit events are written only for transitions that really happened', async () => {
  const db = createDb();
  const op = await scheduled(db);
  await ops.cancel(db, op.id, T0 + 1);
  await ops.cancel(db, op.id, T0 + 2); // loses -> must not log
  await ops.claim(db, op.id, op.execute_at + 1); // loses -> must not log
  assert.deepEqual((await ops.events(db, op.id)).map((e) => e.event), ['requested', 'cancelled']);
});

test('an operation stuck in executing is surfaced as unknown, not failed', async () => {
  const db = createDb();
  const op = await scheduled(db);
  await ops.claim(db, op.id, op.execute_at);
  await ops.markStale(db, op.execute_at + 89_000, 90_000);
  assert.equal(await status(db, op.id), 'executing');
  await ops.markStale(db, op.execute_at + 91_000, 90_000);
  assert.equal(await status(db, op.id), 'unknown');
});

test('runner: a cancelled operation never runs the executor', async () => {
  const db = createDb();
  const op = await scheduled(db, Date.now());
  await ops.cancel(db, op.id, Date.now());
  let calls = 0;
  const result = await executeOperation({ DB: db }, op.id, {
    now: () => op.execute_at + 1,
    execute: async () => (calls++, ok),
  });
  assert.equal(result, null);
  assert.equal(calls, 0);
});

test('runner: concurrent triggers (timer + status poll) execute exactly once', async () => {
  const db = createDb();
  const op = await scheduled(db, Date.now());
  let calls = 0;
  const deps = { now: () => op.execute_at + 1, execute: async () => (calls++, ok) };
  await Promise.all([1, 2, 3, 4].map(() => executeOperation({ DB: db }, op.id, deps)));
  assert.equal(calls, 1);
  assert.equal(await status(db, op.id), 'succeeded');
});

test('runner: an executor that throws ends as failed with a generic message', async () => {
  const db = createDb();
  const op = await scheduled(db, Date.now());
  await executeOperation({ DB: db }, op.id, {
    now: () => op.execute_at + 1,
    execute: async () => {
      throw new Error('secret-ish internals');
    },
  });
  const row = await ops.get(db, op.id);
  assert.equal(row.status, 'failed');
  assert.ok(!row.result_summary.includes('secret-ish'));
});
