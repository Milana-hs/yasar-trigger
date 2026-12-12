import { SESSION_TTL_MS } from './config.js';

// Workers cap PBKDF2 at 100k iterations, so hashes made here must stay at or below that.
export const PBKDF2_ITERATIONS = 100_000;
export const COOKIE = 'gg_session';

const enc = new TextEncoder();
const dec = new TextDecoder();

const toB64 = (bytes) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const fromB64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
const toUrl = (s) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromUrl = (s) => s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);

export const encodeBase64 = toB64;
export const decodeBase64 = fromB64;

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

// Stored form: pbkdf2-sha256$<iterations>$<salt b64>$<hash b64>
export async function hashPassword(password, { iterations = PBKDF2_ITERATIONS, salt } = {}) {
  salt ??= crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, iterations);
  return `pbkdf2-sha256$${iterations}$${toB64(salt)}$${toB64(hash)}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, iter, saltB64, hashB64] = String(stored ?? '').split('$');
  const iterations = Number(iter);
  if (scheme !== 'pbkdf2-sha256' || !saltB64 || !hashB64) return false;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > PBKDF2_ITERATIONS) return false;
  try {
    const actual = await pbkdf2(password, fromB64(saltB64), iterations);
    return timingSafeEqual(actual, fromB64(hashB64));
  } catch {
    return false;
  }
}

export const secretUsable = (secret) => typeof secret === 'string' && secret.length >= 32;

async function sign(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

// Session token: <payload>.<hmac>, payload = {exp}. Stateless; expiry is checked server-side.
export async function createSession(secret, now, ttlMs = SESSION_TTL_MS) {
  const body = toUrl(toB64(enc.encode(JSON.stringify({ exp: now + ttlMs }))));
  return `${body}.${toUrl(toB64(await sign(secret, body)))}`;
}

export async function checkSession(secret, token, now) {
  if (!secretUsable(secret) || typeof token !== 'string') return false;
  const [body, sig] = token.split('.');
  if (!body || !sig) return false;
  try {
    const expected = toUrl(toB64(await sign(secret, body)));
    if (!timingSafeEqual(enc.encode(sig), enc.encode(expected))) return false;
    const { exp } = JSON.parse(dec.decode(fromB64(fromUrl(body))));
    return Number.isFinite(exp) && exp > now;
  } catch {
    return false;
  }
}

export function readCookie(request, name) {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

const isLocal = (request) => ['localhost', '127.0.0.1'].includes(new URL(request.url).hostname);

export function sessionCookie(token, request, maxAgeSec = SESSION_TTL_MS / 1000) {
  const secure = isLocal(request) ? '' : '; Secure';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
}
