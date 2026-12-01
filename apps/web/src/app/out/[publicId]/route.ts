import { NextResponse, type NextRequest } from 'next/server';
import { getDb } from '@branchroles/db';
import { isAuthed } from '@/lib/auth';
import { getOutTarget, recordOutClick } from '@/lib/queries/job';
import { buildOutUrl } from '@/lib/urls';

/**
 * Counts an apply click, then sends the visitor to the employer's own posting. The target is
 * always the apply_url stored for the job; nothing from the request decides where this goes.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ publicId: string }> },
): Promise<Response> {
  const { publicId } = await params;
  if (!(await isAuthed())) {
    const login = request.nextUrl.clone();
    login.pathname = '/login';
    login.search = '';
    return NextResponse.redirect(login);
  }
  if (!/^[A-Za-z0-9_]{4,40}$/.test(publicId)) return new Response('Not found', { status: 404 });

  const db = getDb();
  const job = await getOutTarget(db, publicId);
  const target = job && !job.optOut ? buildOutUrl(job.applyUrl) : null;
  if (!job || !target) return new Response('Not found', { status: 404 });

  await recordOutClick(db, job.id);
  return new Response(null, {
    status: 302,
    headers: { Location: target, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}
