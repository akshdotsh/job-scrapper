import { NextResponse, type NextRequest } from 'next/server';
import { getDb, suggestCities } from '@branchroles/db';
import { isAuthed } from '@/lib/auth';

/** City type-ahead: GET /api/cities?q=ben */
export async function GET(request: NextRequest): Promise<Response> {
  if (!(await isAuthed())) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const q = (request.nextUrl.searchParams.get('q') ?? '').slice(0, 80);
  const cities = await suggestCities(getDb(), q, 8);
  return NextResponse.json({ cities }, { headers: { 'Cache-Control': 'private, max-age=300' } });
}
