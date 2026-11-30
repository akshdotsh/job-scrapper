// Where private files live (resume, form screenshots) and the guard for serving them.
import { existsSync } from 'node:fs';
import path from 'node:path';

/** The monorepo root: the nearest parent directory holding pnpm-workspace.yaml. */
export function repoRoot(start: string = process.cwd()): string {
  let dir = path.resolve(start);
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start);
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

/**
 * Turns the path stored on an application into a file inside the screenshots directory, or
 * null. A stored path may be absolute, or relative to the screenshots dir, the data dir or the
 * repo root; anything that lands outside the screenshots directory is refused.
 */
export function resolveScreenshotPath(
  stored: string,
  dirs: { screenshots: string; data: string; root: string },
): string | null {
  if (!stored || stored.includes('\0')) return null;
  if (!imageContentType(stored)) return null;
  const screenshots = path.resolve(dirs.screenshots);
  const candidates = path.isAbsolute(stored)
    ? [path.resolve(stored)]
    : [
        path.resolve(screenshots, stored),
        path.resolve(dirs.data, stored),
        path.resolve(dirs.root, stored),
      ];
  return candidates.find((candidate) => isInside(screenshots, candidate)) ?? null;
}

export { isInside as isPathInside };
