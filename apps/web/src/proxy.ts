// Request interceptor (Next 16 "proxy", formerly middleware; runs on the Node.js runtime).
// Private tool: everything except /login, /bot and static assets needs a valid session.
// Pages, server actions and route handlers check the session again themselves.
import { NextResponse, type NextRequest } from 'next/server';
import { connect, type DbHandle } from '@branchroles/db';
import { isJobGone } from './lib/queries/job';
import { SESSION_COOKIE, isPublicPath, verifySession } from './lib/session';
import { publicIdFromSlug } from './lib/urls';

// The interceptor is bundled apart from the pages, so it keeps its own small connection.
let handle: DbHandle | undefined;

async function jobIsGone(publicId: string): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false;
  try {
    handle ??= connect(process.env.DATABASE_URL, { max: 2 });
    return await isJobGone(handle.db, publicId);
  } catch {
    // The page reports database trouble; the interceptor must not turn it into a 410.
    return false;
  }
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!verifySession(token, process.env.SESSION_SECRET)) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }
    const login = request.nextUrl.clone();
    login.pathname = '/login';
    login.search = '';
    if (pathname !== '/') login.searchParams.set('next', `${pathname}${search}`);
    return NextResponse.redirect(login);
  }

  // A job closed more than 30 days ago answers 410 Gone. Pages cannot set that status, so the
  // interceptor rewrites to the "gone" page with it.
  const job = pathname.match(/^\/job\/[^/]+\/([^/]+)$/);
  if (job && request.method === 'GET') {
    const publicId = publicIdFromSlug(job[1] ?? '');
    if (publicId && (await jobIsGone(publicId))) {
      const gone = request.nextUrl.clone();
      gone.pathname = '/job-gone';
      gone.search = '';
      return NextResponse.rewrite(gone, { status: 410 });
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
