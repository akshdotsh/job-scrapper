// Remote scope: the source's flag first, then keywords in location, title and description.
import type { RawJob } from '@branchroles/adapters';
import { parseLocation, type LocationParse } from './location';
import type { RemoteScope } from './types';

export interface RemoteDecision {
  scope: RemoteScope;
  unresolved: boolean;
}

const TITLE_REMOTE =
  /\((?:[^)]*\b)?remote\b[^)]*\)|[-–—,|/]\s*(?:fully\s+|100%\s+)?remote\b|^remote\b(?!\s+(?:sensing|control|access|monitoring|support|desktop|patient|infrastructure|operations|sites?|sales|pilot))|\bremote\s*$|\bwork from home\b|\bwfh\b/i;
const TITLE_HYBRID = /\((?:[^)]*\b)?hybrid\b[^)]*\)|[-–—,|/]\s*hybrid\b|\bhybrid\s*$/i;
const TITLE_ONSITE =
  /\((?:[^)]*\b)?(?:on-?site|in[- ]office)\b[^)]*\)|[-–—,|/]\s*(?:on-?site|in[- ]office)\b/i;

// Only wording that states how the job is done counts in the description; a bare "remote"
// or "on-site" there is as likely to be about a benefit or an interview.
const TEXT_NOT_REMOTE =
  /\bnot (?:a |an )?(?:fully )?remote\b|\bno remote\b|\bnon-remote\b|\bnot (?:eligible|available|open) for remote\b|\bremote (?:work )?is not\b/i;
const TEXT_REMOTE =
  /\b(?:fully|100%|completely|entirely)[- ]remote\b|\bremote[- ]first\b|\b(?:this|the) (?:is a|role is|position is|job is|role can be|position can be)(?: \w+){0,3} remote\b|\bremote (?:position|role|job|opportunity)\b|\bwork(?:ing)? (?:remotely )?from (?:anywhere|home)\b|\bremotely (?:in|from|within|across)\b|\bremote (?:within|across|from anywhere)\b/i;
const TEXT_HYBRID =
  /\bhybrid (?:work|working|role|position|model|schedule|environment|arrangement|set-?up|policy|basis)\b|\b(?:this|the) (?:is a|role is|position is|job is)(?: \w+){0,3} hybrid\b|\b(?:\d|one|two|three|four)\+? days? (?:a|per|each) week (?:in|from|at) (?:the|our|an?) office\b|\bdays? (?:a|per) week in[- ](?:the[- ])?office\b/i;
const TEXT_ONSITE =
  /\b(?:this|the) (?:is an?|role is|position is|job is)(?: \w+){0,3} (?:on-?site|in[- ]office|in[- ]person)\b|\b(?:fully|100%) (?:on-?site|in[- ]office|office[- ]based)\b|\bon-?site (?:role|position|job)\b|\b(?:5|five) days (?:a|per) week (?:in|at) (?:the|our) office\b/i;

/** How much of the description is searched for workplace wording. */
const DESCRIPTION_WINDOW = 4000;

function remoteScopeFrom(loc: LocationParse, extra: LocationParse | null): RemoteDecision {
  const segments = [...loc.segments, ...(extra?.segments ?? [])];
  if (segments.some((s) => s.worldwide)) return { scope: 'worldwide', unresolved: false };

  // "New York (HQ); Remote (US)": the place written beside "remote" is the scope.
  const remoteParts = segments.filter((s) => s.remote && (s.region || s.countries.length > 0));
  if (remoteParts.some((s) => s.region)) return { scope: 'region', unresolved: false };
  if (remoteParts.length > 0) return { scope: 'country', unresolved: false };

  if (loc.hasRegion || extra?.hasRegion) return { scope: 'region', unresolved: false };
  if (loc.countries.length > 0 || (extra?.countries.length ?? 0) > 0) {
    return { scope: 'country', unresolved: false };
  }
  // Remote, but the place text could not be read: the scope is not known.
  if (loc.unresolved) return { scope: 'unknown', unresolved: true };
  return { scope: 'worldwide', unresolved: false };
}

export function decideRemoteScope(
  raw: Pick<RawJob, 'title' | 'workplaceType' | 'remoteHint'>,
  loc: LocationParse,
  descriptionText: string,
): RemoteDecision {
  if (raw.workplaceType === 'hybrid') return { scope: 'hybrid', unresolved: false };
  if (raw.workplaceType === 'onsite') return { scope: 'onsite', unresolved: false };

  const title = raw.title;
  const titleRemote = TITLE_REMOTE.exec(title);
  // "Engineer (Remote, US)": the bracket carries the scope when the location field does not.
  const titlePlace = titleRemote ? parseLocation(title.slice(titleRemote.index)) : null;
  const titleLoc = titlePlace && !titlePlace.unresolved ? titlePlace : null;

  const locRemote = loc.segments.some((s) => s.remote);
  if (raw.workplaceType === 'remote' || raw.remoteHint === true || locRemote || titleRemote) {
    return remoteScopeFrom(loc, titleLoc);
  }
  if (loc.segments.some((s) => s.hybrid) || TITLE_HYBRID.test(title)) {
    return { scope: 'hybrid', unresolved: false };
  }
  if (loc.segments.some((s) => s.onsite) || TITLE_ONSITE.test(title)) {
    return { scope: 'onsite', unresolved: false };
  }

  const head = descriptionText.slice(0, DESCRIPTION_WINDOW);
  const remote = TEXT_REMOTE.test(head) && !TEXT_NOT_REMOTE.test(head);
  const hybrid = TEXT_HYBRID.test(head);
  const onsite = TEXT_ONSITE.test(head);
  const signals = [remote, hybrid, onsite].filter(Boolean).length;
  if (signals === 1) {
    if (remote) return remoteScopeFrom(loc, null);
    return { scope: hybrid ? 'hybrid' : 'onsite', unresolved: false };
  }
  // The source says "not remote" but not whether that means hybrid or on-site.
  if (signals === 0 && raw.remoteHint === false) return { scope: 'onsite', unresolved: false };
  return { scope: 'unknown', unresolved: true };
}
