// Single-user session: an HMAC-signed token in an httpOnly cookie. No next/* imports here, so
// the request interceptor, the pages and the tests all share one implementation.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'br_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const VERSION = 'v1';

function mac(payload: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(payload).digest();
}

/** A token valid until `now + ttl`. Throws when there is no secret: never sign with nothing. */
export function signSession(
  secret: string | undefined,
  now: number = Date.now(),
  ttlMs: number = SESSION_TTL_MS,
): string {
  if (!secret) throw new Error('SESSION_SECRET is not set');
  const payload = `${VERSION}.${Math.floor(now + ttlMs)}`;
  return `${payload}.${mac(payload, secret).toString('base64url')}`;
}

/** True only for an untampered, unexpired token signed with this secret. */
export function verifySession(
  token: string | undefined | null,
  secret: string | undefined,
  now: number = Date.now(),
): boolean {
  if (!token || !secret) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [version, expiry, signature] = parts as [string, string, string];
  if (version !== VERSION || !/^\d{1,16}$/.test(expiry)) return false;
  const expected = mac(`${version}.${expiry}`, secret);
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  return Number(expiry) > now;
}

/** Constant-time password check. Hashing first makes both sides the same length. */
export function passwordMatches(given: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export interface AuthConfig {
  password: string;
  secret: string;
}

/** Null when the site is not configured for login: it then refuses everyone, never opens up. */
export function authConfig(
  env: Record<string, string | undefined> = process.env,
): AuthConfig | null {
  const password = env.APP_PASSWORD;
  const secret = env.SESSION_SECRET;
  if (!password || !secret) return null;
  return { password, secret };
}

/** Where to go after login: only a path on this site, never another origin. */
export function safeNextPath(next: string | undefined | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return '/';
  // No control characters (tabs and newlines are stripped by browsers when parsing URLs).
  for (let i = 0; i < next.length; i += 1) {
    if (next.charCodeAt(i) < 32) return '/';
  }
  if (next === '/login' || next.startsWith('/login?')) return '/';
  return next;
}

/** Pages reachable without a session. Everything else is behind the login. */
export function isPublicPath(pathname: string): boolean {
  return pathname === '/login' || pathname === '/bot';
}

/** A small in-memory brake on password guessing. Resets when the server restarts. */
export function createAttemptLimiter(max = 8, windowMs = 15 * 60 * 1000) {
  let failures: number[] = [];
  return {
    blocked(now: number = Date.now()): boolean {
      failures = failures.filter((t) => now - t < windowMs);
      return failures.length >= max;
    },
    fail(now: number = Date.now()): void {
      failures.push(now);
    },
    reset(): void {
      failures = [];
    },
  };
}
