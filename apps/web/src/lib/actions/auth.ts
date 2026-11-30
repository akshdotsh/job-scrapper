'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  authConfig,
  createAttemptLimiter,
  passwordMatches,
  safeNextPath,
  signSession,
} from '../session';

const limiter = createAttemptLimiter();

function back(error: string, next: string): never {
  const params = new URLSearchParams({ error });
  if (next !== '/') params.set('next', next);
  redirect(`/login?${params.toString()}`);
}

export async function login(formData: FormData): Promise<void> {
  const next = safeNextPath(String(formData.get('next') ?? ''));
  const config = authConfig();
  // Not configured means closed, never open.
  if (!config) back('not_configured', next);
  if (limiter.blocked()) back('too_many', next);

  const password = String(formData.get('password') ?? '');
  if (!passwordMatches(password, config.password)) {
    limiter.fail();
    back('wrong', next);
  }
  limiter.reset();

  const proto = (await headers()).get('x-forwarded-proto')?.split(',')[0]?.trim();
  (await cookies()).set(SESSION_COOKIE, signSession(config.secret), {
    httpOnly: true,
    sameSite: 'lax',
    // Plain http only happens on localhost; anything served over https gets a Secure cookie.
    secure: proto === 'https',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
  redirect(next);
}

export async function logout(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/login');
}
