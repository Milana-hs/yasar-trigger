import { COOKIE, checkSession, readCookie } from '../_lib/auth.js';
import { fail } from '../_lib/http.js';

// Health and the auth endpoints are reachable signed-out; everything else needs a valid session.
const isOpen = (path) => path === '/api/health' || path.startsWith('/api/auth/');

function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

export async function onRequest({ request, env, next }) {
  const path = new URL(request.url).pathname;

  // CSRF: state-changing calls need a custom header (not sendable cross-site without CORS) and a matching Origin.
  if (!['GET', 'HEAD'].includes(request.method)) {
    if (request.headers.get('x-gitguard') !== '1' || !sameOrigin(request)) {
      return fail(403, 'csrf', 'Request rejected.');
    }
  }

  if (!isOpen(path)) {
    const ok = await checkSession(env.SESSION_SECRET, readCookie(request, COOKIE), Date.now());
    if (!ok) return fail(401, 'unauthorized', 'Sign in required.');
  }
  return next();
}
