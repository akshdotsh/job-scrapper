import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { login } from '@/lib/actions/auth';
import { isAuthed } from '@/lib/auth';
import { authConfig, safeNextPath } from '@/lib/session';

export const metadata: Metadata = { title: 'Log in' };

const ERRORS: Record<string, string> = {
  wrong: 'That password is not right.',
  too_many: 'Too many wrong attempts. Wait a few minutes and try again.',
  not_configured:
    'Login is switched off: APP_PASSWORD and SESSION_SECRET must both be set in the environment before anyone can sign in.',
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const next = safeNextPath(first(params.next));
  if (await isAuthed()) redirect(next);

  const configured = authConfig() !== null;
  const errorKey = configured ? first(params.error) : 'not_configured';
  const error = errorKey ? ERRORS[errorKey] : undefined;

  return (
    <main id="main" className="mx-auto w-full max-w-[440px] flex-1 px-4 py-12 md:py-20">
      <div className="card flex flex-col gap-5 p-7">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-display text-[28px] font-semibold leading-tight">Log in</h1>
          <p className="text-[15px] text-ink-3">
            BranchRoles is a private tool. Enter the password to continue.
          </p>
        </div>
        {error ? (
          <p role="alert" className="rounded-lg bg-danger-soft px-3.5 py-3 text-[15px] text-danger">
            {error}
          </p>
        ) : null}
        <form action={login} className="flex flex-col gap-4">
          <input type="hidden" name="next" value={next} />
          <div>
            <label htmlFor="password" className="field-label">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              autoFocus
              disabled={!configured}
              className="field"
            />
          </div>
          <button type="submit" disabled={!configured} className="btn btn-primary">
            Log in
          </button>
        </form>
      </div>
    </main>
  );
}
