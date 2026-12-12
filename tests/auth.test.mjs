import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSession, createSession, hashPassword, verifyPassword } from '../functions/_lib/auth.js';

const SECRET = 'x'.repeat(40);
const PASSWORD = 'correct horse battery'; // test-only value

test('password hash verifies the right password and nothing else', async () => {
  const stored = await hashPassword(PASSWORD);
  assert.ok(stored.startsWith('pbkdf2-sha256$100000$'));
  assert.ok(!stored.includes(PASSWORD));
  assert.equal(await verifyPassword(PASSWORD, stored), true);
  assert.equal(await verifyPassword(PASSWORD + '!', stored), false);
  assert.equal(await verifyPassword('', stored), false);
});

test('same password hashes differently each time (random salt)', async () => {
  assert.notEqual(await hashPassword(PASSWORD), await hashPassword(PASSWORD));
});

test('malformed or unsupported stored hashes never verify', async () => {
  for (const bad of [undefined, '', 'plaintext', 'pbkdf2-sha256$abc$AA$AA', 'pbkdf2-sha256$999999999$AA$AA', 'md5$1$AA$AA']) {
    assert.equal(await verifyPassword(PASSWORD, bad), false);
  }
});

test('session is valid before expiry, invalid after', async () => {
  const token = await createSession(SECRET, 1000, 5000);
  assert.equal(await checkSession(SECRET, token, 1001), true);
  assert.equal(await checkSession(SECRET, token, 6001), false);
});

test('tampered, foreign-secret and short-secret sessions are rejected', async () => {
  const token = await createSession(SECRET, 1000, 5000);
  const [body, sig] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ exp: 9e15 })).toString('base64url');
  assert.equal(await checkSession(SECRET, `${forged}.${sig}`, 1001), false);
  assert.equal(await checkSession(SECRET, `${body}.AAAA`, 1001), false);
  assert.equal(await checkSession('y'.repeat(40), token, 1001), false);
  assert.equal(await checkSession('short', await createSession('short', 1000), 1001), false);
  assert.equal(await checkSession(SECRET, undefined, 1001), false);
  assert.equal(await checkSession(SECRET, 'garbage', 1001), false);
});
