import { describe, expect, it } from 'vitest';
import {
  SESSION_TTL_MS,
  authConfig,
  createAttemptLimiter,
  isPublicPath,
  passwordMatches,
  safeNextPath,
  signSession,
  verifySession,
} from '../src/lib/session';

const SECRET = 'test-secret-not-a-real-one';
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

describe('session cookie', () => {
  it('verifies a token it signed', () => {
    const token = signSession(SECRET, NOW);
    expect(token.split('.')).toHaveLength(3);
    expect(verifySession(token, SECRET, NOW)).toBe(true);
    expect(verifySession(token, SECRET, NOW + SESSION_TTL_MS - 1000)).toBe(true);
  });

  it('rejects a token after it expires', () => {
    const token = signSession(SECRET, NOW, 60_000);
    expect(verifySession(token, SECRET, NOW + 59_000)).toBe(true);
    expect(verifySession(token, SECRET, NOW + 60_000)).toBe(false);
    expect(verifySession(token, SECRET, NOW + SESSION_TTL_MS)).toBe(false);
  });

  it('rejects a tampered expiry or signature', () => {
    const token = signSession(SECRET, NOW, 60_000);
    const [version, expiry, signature] = token.split('.') as [string, string, string];
    const later = `${version}.${Number(expiry) + 86_400_000}.${signature}`;
    expect(verifySession(later, SECRET, NOW)).toBe(false);
    const flipped = signature.startsWith('A') ? `B${signature.slice(1)}` : `A${signature.slice(1)}`;
    expect(verifySession(`${version}.${expiry}.${flipped}`, SECRET, NOW)).toBe(false);
    expect(verifySession(`v2.${expiry}.${signature}`, SECRET, NOW)).toBe(false);
    expect(verifySession(`${version}.${expiry}`, SECRET, NOW)).toBe(false);
    expect(verifySession(`${version}.${expiry}.`, SECRET, NOW)).toBe(false);
    expect(verifySession('garbage', SECRET, NOW)).toBe(false);
  });

  it('rejects a token signed with another secret', () => {
    const token = signSession('some-other-secret', NOW);
    expect(verifySession(token, SECRET, NOW)).toBe(false);
  });

  it('never signs or accepts anything without a secret', () => {
    expect(() => signSession(undefined, NOW)).toThrow(/SESSION_SECRET/);
    expect(() => signSession('', NOW)).toThrow(/SESSION_SECRET/);
    const token = signSession(SECRET, NOW);
    expect(verifySession(token, undefined, NOW)).toBe(false);
    expect(verifySession(token, '', NOW)).toBe(false);
    expect(verifySession(undefined, SECRET, NOW)).toBe(false);
    expect(verifySession(null, SECRET, NOW)).toBe(false);
    expect(verifySession('', SECRET, NOW)).toBe(false);
  });
});

describe('login configuration', () => {
  it('is closed unless both the password and the secret are set', () => {
    expect(authConfig({})).toBeNull();
    expect(authConfig({ APP_PASSWORD: 'x' })).toBeNull();
    expect(authConfig({ SESSION_SECRET: 'y' })).toBeNull();
    expect(authConfig({ APP_PASSWORD: '', SESSION_SECRET: 'y' })).toBeNull();
    expect(authConfig({ APP_PASSWORD: 'x', SESSION_SECRET: 'y' })).toEqual({
      password: 'x',
      secret: 'y',
    });
  });

  it('compares passwords exactly, whatever their lengths', () => {
    expect(passwordMatches('correct horse', 'correct horse')).toBe(true);
    expect(passwordMatches('correct hors', 'correct horse')).toBe(false);
    expect(passwordMatches('', 'correct horse')).toBe(false);
    expect(passwordMatches('anything', undefined)).toBe(false);
    expect(passwordMatches('', '')).toBe(false);
  });

  it('slows down repeated wrong passwords', () => {
    const limiter = createAttemptLimiter(3, 60_000);
    expect(limiter.blocked(NOW)).toBe(false);
    limiter.fail(NOW);
    limiter.fail(NOW + 1);
    expect(limiter.blocked(NOW + 2)).toBe(false);
    limiter.fail(NOW + 2);
    expect(limiter.blocked(NOW + 3)).toBe(true);
    expect(limiter.blocked(NOW + 60_003)).toBe(false);
  });
});

describe('where login may send you', () => {
  it('keeps paths on this site', () => {
    expect(safeNextPath('/jobs?q=backend&remote=remote')).toBe('/jobs?q=backend&remote=remote');
    expect(safeNextPath('/job/kestrel/senior-abc12345')).toBe('/job/kestrel/senior-abc12345');
  });

  it('falls back to the home page for anything else', () => {
    expect(safeNextPath(undefined)).toBe('/');
    expect(safeNextPath('')).toBe('/');
    expect(safeNextPath('https://evil.example/')).toBe('/');
    expect(safeNextPath('//evil.example/')).toBe('/');
    expect(safeNextPath('/\\evil.example')).toBe('/');
    expect(safeNextPath('jobs')).toBe('/');
    expect(safeNextPath('/login')).toBe('/');
    expect(safeNextPath('/login?next=/jobs')).toBe('/');
  });

  it('only /login and /bot are public', () => {
    expect(isPublicPath('/login')).toBe(true);
    expect(isPublicPath('/bot')).toBe(true);
    for (const path of ['/', '/jobs', '/bot/x', '/login/x', '/api/graph', '/out/abc', '/queue']) {
      expect(isPublicPath(path)).toBe(false);
    }
  });
});
