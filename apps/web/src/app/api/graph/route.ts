import { NextResponse, type NextRequest } from 'next/server';
import { getDb, parseJobFilters } from '@branchroles/db';
import { isAuthed } from '@/lib/auth';
import { GraphRequestError, getGraphLevel, parseGraphGroup } from '@/lib/queries/graph';

/**
 * One level of the graph explorer:
 * GET /api/graph?group=skill|company|salary|distance&parent=<node id>&offset=10 plus the same
 * filter params as /jobs. Returns at most 10 children and, when there are more, a "more" node.
 */
export async function GET(request: NextRequest): Promise<Response> {
  if (!(await isAuthed())) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const params = request.nextUrl.searchParams;
  const filters = parseJobFilters(params);
  delete filters.page;
  const offset = Number(params.get('offset') ?? '0');
  try {
    const level = await getGraphLevel(getDb(), filters, {
      group: parseGraphGroup(params.get('group')),
      parent: params.get('parent'),
      offset: Number.isSafeInteger(offset) && offset > 0 ? offset : 0,
    });
    return NextResponse.json(level, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof GraphRequestError) {
      return NextResponse.json({ error: err.code, message: err.message }, { status: 400 });
    }
    throw err;
  }
}
