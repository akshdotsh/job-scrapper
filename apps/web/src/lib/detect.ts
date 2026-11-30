// The one place the site reaches the crawler: live ATS detection for /add-company.
// The fetcher honours robots.txt, spaces requests two seconds apart per domain and stops on
// 403/429, so a detection takes a few seconds per page it looks at.
import { createRegistry, type Registry } from '@branchroles/adapters';
import {
  createPoliteFetcher,
  detectSourceForWebsite,
  type DetectionResult,
} from '@branchroles/crawler';

let registry: Registry | undefined;

function sharedRegistry(): Registry {
  registry ??= createRegistry();
  return registry;
}

export type { DetectionResult };

export async function detectAts(companyName: string, website: string): Promise<DetectionResult> {
  return detectSourceForWebsite(website, {
    fetcher: createPoliteFetcher(),
    registry: sharedRegistry(),
    companyName,
  });
}

/** True when `provider` names a company ATS adapter we can actually fetch from. */
export function isKnownAtsProvider(provider: string): boolean {
  return sharedRegistry().get(provider)?.kind === 'ats';
}
