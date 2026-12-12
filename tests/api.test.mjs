import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { hashPassword } from '../functions/_lib/auth.js';
import { onRequest as middleware } from '../functions/api/_middleware.js';
import { onRequestPost as login } from '../functions/api/auth/login.js';
import { onRequestGet as me } from '../functions/api/auth/me.js';
import { onRequestPost as cancelOp } from '../functions/api/operations/[id]/cancel.js';
import { onRequestGet as listOps, onRequestPost as createOp } from '../functions/api/operations/index.js';
import { createDb } from './helpers/d1.mjs';

const PASSWORD = 'test-only-password';
const ORIGIN = 'https://gitguard.example';
let env;

before(async () => {
  env = {
    DB: createDb(),
    PASSWORD_HASH: await hashPassword(PASSWORD),
    SESSION_SECRET: 's'.repeat(48),
    EXECUTION_MODE: 'mock',
  };
});

const pending = [];
const waitUntil = (p) => pending.push(p);
const req = (path, { method = 'GET', body, cookie, headers = {} } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(method !== 'GET' ? { 'x-gitguard': '1' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

// Runs the request through the real middleware, then the handler if the middleware lets it through.
async function call(request, handler, params = {}) {
  return middleware({
    request, env, next: () => handler({ request, env, params, waitUntil }),
  });
}

async function signIn() {
  const res = await login({ request: req('/api/auth/login', { method: 'POST', body: { password: PASSWORD }, headers: { 'cf-connecting-ip': '9.9.9.9' } }), env });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie').split(';')[0];
}

test('operation endpoints reject requests with no session', async () => {
  assert.equal((await call(req('/api/operations'), listOps)).status, 401);
  assert.equal((await call(req('/api/operations', { method: 'POST', body: {} }), createOp)).status, 401);
  assert.equal((await call(req('/api/operations/op_1/cancel', { method: 'POST' }), cancelOp, { id: 'op_1' })).status, 401);
});

test('a forged session cookie is rejected', async () => {
  const res = await call(req('/api/operations', { cookie: 'gg_session=eyJleHAiOjk5OTk5OTk5OTk5OTl9.AAAA' }), listOps);
  assert.equal(res.status, 401);
});

test('wrong password: 401, no cookie; right password: 200 with a hardened cookie', async () => {
  const bad = await login({ request: req('/api/auth/login', { method: 'POST', body: { password: 'nope' }, headers: { 'cf-connecting-ip': '1.1.1.1' } }), env });
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.get('set-cookie'), null);

  const good = await login({ request: req('/api/auth/login', { method: 'POST', body: { password: PASSWORD }, headers: { 'cf-connecting-ip': '1.1.1.2' } }), env });
  assert.equal(good.status, 200);
  const cookie = good.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Secure/);
});

test('the password endpoint locks out an IP after 5 failures, even for the right password', async () => {
  const headers = { 'cf-connecting-ip': '2.2.2.2' };
  for (let i = 0; i < 5; i++) {
    const r = await login({ request: req('/api/auth/login', { method: 'POST', body: { password: 'x' + i }, headers }), env });
    assert.equal(r.status, 401);
  }
  const locked = await login({ request: req('/api/auth/login', { method: 'POST', body: { password: PASSWORD }, headers }), env });
  assert.equal(locked.status, 429);
});

test('auth is not configured -> login refuses instead of letting anyone in', async () => {
  const res = await login({ request: req('/api/auth/login', { method: 'POST', body: { password: '' } }), env: { ...env, PASSWORD_HASH: undefined } });
  assert.equal(res.status, 503);
});

test('/api/auth/me reflects the session', async () => {
  const cookie = await signIn();
  assert.deepEqual(await (await call(req('/api/auth/me', { cookie }), me)).json(), { authenticated: true });
  assert.deepEqual(await (await call(req('/api/auth/me'), me)).json(), { authenticated: false });
});

test('state-changing requests need the custom header and a same-origin Origin', async () => {
  const cookie = await signIn();
  const noHeader = new Request(`${ORIGIN}/api/operations`, { method: 'POST', headers: { cookie } });
  assert.equal((await call(noHeader, createOp)).status, 403);
  const foreign = req('/api/operations', { method: 'POST', body: {}, cookie, headers: { origin: 'https://evil.example' } });
  assert.equal((await call(foreign, createOp)).status, 403);
});

test('full flow: schedule -> duplicate refused -> cancel -> history shows cancelled', async () => {
  const cookie = await signIn();

  const created = await call(req('/api/operations', { method: 'POST', body: { operationType: 'github_commit' }, cookie }), createOp);
  assert.equal(created.status, 201);
  const { operation, serverNow } = await created.json();
  assert.equal(operation.status, 'scheduled');
  assert.equal(new Date(operation.executeAt) - new Date(operation.createdAt), 10_000);
  assert.ok(serverNow);

  const dup = await call(req('/api/operations', { method: 'POST', body: {}, cookie }), createOp);
  assert.equal(dup.status, 409);
  assert.equal((await dup.json()).operation.id, operation.id);

  const cancelled = await call(req(`/api/operations/${operation.id}/cancel`, { method: 'POST', cookie }), cancelOp, { id: operation.id });
  assert.equal((await cancelled.json()).result, 'cancelled');
  const again = await call(req(`/api/operations/${operation.id}/cancel`, { method: 'POST', cookie }), cancelOp, { id: operation.id });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).result, 'already_cancelled');

  const history = await (await call(req('/api/operations', { cookie }), listOps)).json();
  assert.equal(history.operations[0].status, 'cancelled');
  assert.equal(history.config.delaySeconds, 10);
});

test('the browser cannot choose the repository, the delay, or an unknown operation type', async () => {
  const cookie = await signIn();
  const bad = await call(req('/api/operations', { method: 'POST', body: { operationType: 'shell', command: 'rm -rf /' }, cookie }), createOp);
  assert.equal(bad.status, 400);

  const res = await call(
    req('/api/operations', { method: 'POST', body: { operationType: 'github_commit', repository: 'evil/repo', delaySeconds: 0, branch: 'x' }, cookie }),
    createOp,
  );
  const { operation } = await res.json();
  assert.equal(operation.repository, 'DivinaMiracline/study-planner-app');
  assert.equal(new Date(operation.executeAt) - new Date(operation.createdAt), 10_000);
  await call(req(`/api/operations/${operation.id}/cancel`, { method: 'POST', cookie }), cancelOp, { id: operation.id });
});

test('API responses never contain secrets', async () => {
  const cookie = await signIn();
  const text = await (await call(req('/api/operations', { cookie }), listOps)).text();
  for (const secret of [env.PASSWORD_HASH, env.SESSION_SECRET, PASSWORD]) assert.ok(!text.includes(secret));
});
