// Session checks for pages, server actions and route handlers. The request interceptor
// (src/proxy.ts) also checks, but nothing here relies on it having run.
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE, verifySession } from './session';

export async function isAuthed(): Promise<boolean> {
  const store = await cookies();
  return verifySession(store.get(SESSION_COOKIE)?.value, process.env.SESSION_SECRET);
}

/** For pages and server actions: sends anyone without a session to the login page. */
export async function requireSession(next?: string): Promise<void> {
  if (!(await isAuthed())) {
    redirect(next ? `/login?next=${encodeURIComponent(next)}` : '/login');
  }
}
