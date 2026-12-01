// Where private files live (resume, form screenshots) and the guard for serving them.
import { existsSync } from 'node:fs';
import path from 'node:path';

/** The monorepo root: the nearest parent directory holding pnpm-workspace.yaml. */
export function repoRoot(start: string = process.cwd()): string {
  let dir = path.resolve(/* turbopackIgnore: true */ start);
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(/* turbopackIgnore: true */ path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(/* turbopackIgnore: true */ start);
}

/** DATA_DIR (default ./data), resolved from the repo root so the site and worker agree. */
export function dataDir(
  env: Record<string, string | undefined> = process.env,
  root: string = repoRoot(),
): string {
  return path.resolve(root, env.DATA_DIR || './data');
}

export function screenshotsDir(data: string = dataDir()): string {
  return path.join(data, 'screenshots');
}

export function resumePath(data: string = dataDir()): string {
  return path.join(data, 'resume.pdf');
}

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export function imageContentType(file: string): string | null {
  return IMAGE_TYPES[path.extname(file).toLowerCase()] ?? null;
}

function isInside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export interface ScreenshotDirs {
  screenshots: string;
  data: string;
  root: string;
}

/**
 * Every place the path stored on an application could mean, limited to files inside the
 * screenshots directory. The worker runs from the repo root and stores the path as it built it
 * from DATA_DIR ("./data/screenshots/application-7.png" or an absolute path), so a relative path
 * is read from the repo root first, then from the data dir, then from the screenshots dir.
 * Anything that lands outside the screenshots directory is dropped.
 */
export function screenshotCandidates(stored: string, dirs: ScreenshotDirs): string[] {
  if (!stored || stored.includes(String.fromCharCode(0))) return [];
  if (!imageContentType(stored)) return [];
  // The worker never writes ".." into a path; one that has it is not worth interpreting.
  if (stored.split(/[\\/]+/).includes('..')) return [];
  const screenshots = path.resolve(dirs.screenshots);
  const candidates = path.isAbsolute(stored)
    ? [path.resolve(stored)]
    : [
        path.resolve(dirs.root, stored),
        path.resolve(dirs.data, stored),
        path.resolve(screenshots, stored),
      ];
  return [...new Set(candidates.filter((candidate) => isInside(screenshots, candidate)))];
}

/** The first candidate, or null when the stored path cannot be a file in the screenshots dir. */
export function resolveScreenshotPath(stored: string, dirs: ScreenshotDirs): string | null {
  return screenshotCandidates(stored, dirs)[0] ?? null;
}

export { isInside as isPathInside };
