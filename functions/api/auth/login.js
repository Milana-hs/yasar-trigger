import { createSession, secretUsable, sessionCookie, verifyPassword } from '../../_lib/auth.js';
import { LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS } from '../../_lib/config.js';
import { fail, json } from '../../_lib/http.js';

export async function onRequestPost({ request, env }) {
  if (!env.PASSWORD_HASH || !secretUsable(env.SESSION_SECRET)) {
    return fail(503, 'not_configured', 'Server auth is not configured.');
  }

  const ip = request.headers.get('cf-connecting-ip') ?? 'local';
  const now = Date.now();

  await env.DB.prepare('DELETE FROM login_attempts WHERE at < ?').bind(now - LOGIN_WINDOW_MS).run();
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ?').bind(ip).first();
  if (n >= LOGIN_MAX_FAILURES) {
    return fail(429, 'too_many_attempts', 'Too many attempts. Try again later.', { retryAfterSeconds: LOGIN_WINDOW_MS / 1000 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'bad_request', 'Expected JSON.');
  }
  const password = typeof body?.password === 'string' ? body.password.slice(0, 200) : '';

  if (!(await verifyPassword(password, env.PASSWORD_HASH))) {
    await env.DB.prepare('INSERT INTO login_attempts (ip, at) VALUES (?, ?)').bind(ip, now).run();
    return fail(401, 'invalid_credentials', 'Incorrect password.');
  }

  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
  const token = await createSession(env.SESSION_SECRET, now);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(token, request) });
}
