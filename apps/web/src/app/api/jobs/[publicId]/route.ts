import { NextResponse } from 'next/server';
import { getDb } from '@branchroles/db';
import { isAuthed } from '@/lib/auth';
import { toJobPreview } from '@/lib/job-preview';
import { getOpenJob } from '@/lib/queries/job';

/** The preview pane's data for one open job (used when a job node is picked in the graph). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ publicId: string }> },
): Promise<Response> {
  if (!(await isAuthed())) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const { publicId } = await params;
  const job = /^[A-Za-z0-9_]{4,40}$/.test(publicId) ? await getOpenJob(getDb(), publicId) : null;
  if (!job) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json(toJobPreview(job), { headers: { 'Cache-Control': 'no-store' } });
}
