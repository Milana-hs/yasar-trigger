import { COOKIE, checkSession, readCookie } from '../../_lib/auth.js';
import { json } from '../../_lib/http.js';

export async function onRequestGet({ request, env }) {
  const authenticated = await checkSession(env.SESSION_SECRET, readCookie(request, COOKIE), Date.now());
  return json({ authenticated });
}
