import { readFile, realpath } from 'node:fs/promises';
import { getDb } from '@branchroles/db';
import { isAuthed } from '@/lib/auth';
import {
  dataDir,
  imageContentType,
  isPathInside,
  repoRoot,
  screenshotCandidates,
  screenshotsDir,
} from '@/lib/paths';
import { getScreenshotPath } from '@/lib/queries/queue';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

/**
 * The filled-form screenshot of one application. Private: needs a session, and only ever reads
 * a file inside ${DATA_DIR}/screenshots, whatever path the database row holds.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!(await isAuthed())) return text('Unauthorized', 401);
  const { id } = await params;
  if (!/^\d{1,12}$/.test(id)) return text('Not found', 404);

  const stored = await getScreenshotPath(getDb(), Number(id));
  if (!stored) return text('This application has no screenshot.', 404);

  const data = dataDir();
  const screenshots = screenshotsDir(data);
  // Relative to the repo root first: that is how the worker, which runs there, stores it.
  const candidates = screenshotCandidates(stored, { screenshots, data, root: repoRoot() });
  if (candidates.length === 0) {
    return text('The screenshot path is outside the screenshots directory.', 404);
  }

  for (const file of candidates) {
    try {
      // Resolve symlinks and check again, so a link inside the directory cannot point out of it.
      const [realFile, realDir] = await Promise.all([realpath(file), realpath(screenshots)]);
      if (!isPathInside(realDir, realFile)) continue;
      const bytes = await readFile(realFile);
      return new Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': imageContentType(realFile) ?? 'application/octet-stream',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      // Not at this candidate: try the next reading of the stored path.
    }
  }
  // Missing file, or a host where DATA_DIR does not exist (serverless): say so plainly.
  return text('The screenshot file is not on this server.', 404);
}
