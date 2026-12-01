// Location text ("San Francisco, CA • Remote (US)") to cities and ISO country codes.
import {
  countryFromText,
  isRegionWord,
  lookupArea,
  lookupCity,
  type AreaHit,
  type CityHit,
} from './places';
import type { ParsedLocation } from './types';

/** What one `;`-separated part of the location text says. Drives the remote scope. */
export interface LocationSegment {
  remote: boolean;
  hybrid: boolean;
  onsite: boolean;
  /** 'anywhere', 'worldwide' or 'global' with no place beside it. */
  worldwide: boolean;
  region: boolean;
  countries: string[];
}

export interface LocationParse {
  locations: ParsedLocation[];
  countries: string[];
  /** A region word (EMEA, Europe) appeared in the text or the source's country hint. */
  hasRegion: boolean;
  /** Something in the text could not be placed. */
  unresolved: boolean;
  segments: LocationSegment[];
}

const REMOTE_WORD =
  /\bremote(?:ly)?\b|\bwork(?:ing)?[- ]from[- ]home\b|\bwfh\b|\bhome[- ]based\b|\btelecommut\w*|\bvirtual\b|\bdistributed\b|\banywhere\b|\bworld[- ]?wide\b/i;
const HYBRID_WORD = /\bhybrid\b/i;
const ONSITE_WORD = /\bon-?site\b|\bin[- ]office\b|\bin[- ]person\b|\boffice[- ]based\b/i;
const WORLDWIDE_WORD = /\banywhere\b|\bworld[- ]?wide\b|\bglobal(?:ly)?\b/i;

// Workplace words are removed before the places are read: "Remote - US" leaves "US".
const WORK_WORDS =
  /(?:\b(?:fully|full|primarily|partially|partly|flexible)\s+|100%\s*)?\b(?:remote(?:ly)?(?:[- ](?:first|friendly|only|eligible|ok|okay|optional|possible|work|working|position|role|job|based|option))?|hybrid(?:[- ](?:work|working|role|position|remote|model))?|on-?site|in[- ]office|in[- ]person|office[- ]based|work(?:ing)?[- ]from[- ]home|wfh|home[- ]based|telecommut\w*|virtual|distributed|anywhere(?:\s+in(?:\s+the\s+world)?)?|world[- ]?wide|global(?:ly)?)\b/gi;

const NOISE = new Set([
  'hq',
  'headquarters',
  'head office',
  'main office',
  'corporate office',
  'office',
  'offices',
]);
const TIME_ZONE =
  /^(?:[ECMP][SD]T|CES?T|EES?T|GMT|UTC|BST|IST|AEST)(?:\s?[+-]\s?\d{1,2})?(?:\s+(?:hours|time|time ?zone))?$/;
const NOT_A_PLACE =
  /\b(?:flexible|multiple|various|several|locations?|nationwide|field|tbd|tba|open|negotiable|travel|relocation|description|territory|time ?zones?|hours|utc|gmt|est|pst|cet|team|company|client|customer|site|sites|any|all|other|more)\b/i;
const PLACE_LIKE =
  /^\p{Lu}[\p{L}'’.-]*(?:\s+(?:\p{Lu}[\p{L}'’.-]*|de|del|la|le|van|der|den|am|an|of|on|upon|sur|di|da|do|dos|el|al))*$/u;

/** Standalone codes that are both a US state and a small country: the state is meant. */
const STANDALONE_US = new Set(['KY', 'MO', 'NE', 'SC', 'SD']);
/** Standalone codes where the country is meant although a state shares the code. */
const STANDALONE_ISO = new Set(['IN', 'DE', 'NL', 'SK', 'PE', 'HR']);
/** After a city, these stay undecided when the city is unknown: both readings are common. */
const CITY_CODE_UNDECIDED = new Set(['IN', 'DE']);
/** After a city, these mean the country even though a province or state shares the code. */
const CITY_CODE_ISO = new Set(['NL', 'SK', 'PE', 'HR']);

interface Entry {
  city: string | null;
  country: string | null;
  /** Possible countries when the text alone could not decide. */
  candidates: string[] | null;
  code: string | null;
  withCity: boolean;
  segment: number;
}

type Token =
  | { kind: 'noise' }
  | { kind: 'region' }
  | { kind: 'unknown'; text: string }
  | { kind: 'place'; text: string; city: CityHit | null; area: AreaHit | null };

/** Country codes some boards put in front of a place: "US-San Francisco", "CA-Toronto". */
const PREFIX_COUNTRY: Record<string, string> = {
  US: 'United States',
  USA: 'United States',
  CA: 'Canada',
  UK: 'United Kingdom',
  GB: 'United Kingdom',
  IE: 'Ireland',
  IN: 'India',
  DE: 'Germany',
  FR: 'France',
  NL: 'Netherlands',
  ES: 'Spain',
  SE: 'Sweden',
  CH: 'Switzerland',
  PL: 'Poland',
  AU: 'Australia',
  NZ: 'New Zealand',
  SG: 'Singapore',
  JP: 'Japan',
  BR: 'Brazil',
  MX: 'Mexico',
  IL: 'Israel',
  AE: 'United Arab Emirates',
};
const PREFIXED_PLACE = new RegExp(
  String.raw`(?<![A-Za-z-])(${Object.keys(PREFIX_COUNTRY).join('|')})-\s?([A-Za-z][A-Za-z .'-]*)`,
  'g',
);

/** "US-SF-HQ" -> "SF, United States"; "CA-Remote" -> "Remote, Canada". */
function expandCountryPrefix(text: string): string {
  return text.replace(PREFIXED_PLACE, (_m, code: string, rest: string) => {
    const place = rest
      .split('-')
      .map((part) => part.trim())
      .filter(
        (part) => part && !/^(?:hq|west|east|central|north|south|based|only|wide)$/i.test(part),
      )
      .join(' ');
    const country = PREFIX_COUNTRY[code] ?? code;
    return place ? `${place}, ${country}` : country;
  });
}

function prepare(text: string): string {
  return (
    expandCountryPrefix(text)
      // Non-breaking and thin spaces become plain ones; line breaks stay as separators.
      .replace(/[^\S\n]/g, ' ')
      .replace(/\bWashington,?\s+D\.?\s?C\.?(?![A-Za-z])/gi, 'Washington DC')
      .replace(
        /\b([A-Za-z])\.([A-Za-z])\.(?:([A-Za-z])\.?)?(?![A-Za-z])/g,
        (_m, a: string, b: string, c: string | undefined) => `${a}${b}${c ?? ''}`.toUpperCase(),
      )
      .replace(/\bn\/a\b/gi, ' ')
      .replace(/[([{]/g, ', ')
      .replace(/[)\]}]/g, ' ')
  );
}

function splitSegments(text: string): string[] {
  return text
    .split(/[;•·|\n/]|\s[-–—]\s|\s+or\s+|\s+and\/or\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

function cleanToken(raw: string): string {
  let t = raw.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i += 1) {
    const before = t;
    t = t
      .replace(/^[\s\-–—:.*#&+]+|[\s\-–—:*#&+]+$/g, '')
      .replace(/^(?:in|within|from|across|based in|located in|of|to|for|at|our)\s+/i, '')
      .replace(/\s+(?:based|only|region|office|offices|hq|headquarters|hub|campus)$/i, '')
      .replace(/\s+\d{4,6}(?:-\d{4})?$/, '');
    if (t === before) break;
  }
  return t.replace(/\.$/, '').trim();
}

function classify(text: string): Token {
  // Street numbers, postcodes and bare punctuation carry no place the tables can use.
  if (!text || /\d/.test(text) || /^\W+$/.test(text)) return { kind: 'noise' };
  if (NOISE.has(text.toLowerCase())) return { kind: 'noise' };
  if (isRegionWord(text)) return { kind: 'region' };
  const city = lookupCity(text);
  const area = lookupArea(text);
  if (city || area) return { kind: 'place', text, city, area };
  return { kind: 'unknown', text };
}

/** Splits "US & Canada" and "Austin TX" into parts the tables know. */
function expand(text: string): Token[] {
  const whole = classify(text);
  if (whole.kind !== 'unknown') return [whole];

  const pieces = text.split(/\s+(?:and|&|\+)\s+|\s*&\s*/).map(cleanToken);
  if (pieces.length > 1) {
    const parts = pieces.map(classify);
    if (parts.every((p) => p.kind === 'place' || p.kind === 'region')) return parts;
  }

  const words = text.split(' ');
  for (let k = Math.min(3, words.length - 1); k >= 1; k -= 1) {
    const head = cleanToken(words.slice(0, words.length - k).join(' '));
    const tail = words.slice(words.length - k).join(' ');
    if (!head) continue;
    if (isRegionWord(tail) && classify(head).kind !== 'unknown') {
      return [classify(head), { kind: 'region' }];
    }
    const area = lookupArea(tail);
    if (area && (area.isCountry || area.code || lookupCity(head))) {
      const headToken = classify(head);
      return [headToken, { kind: 'place', text: tail, city: null, area }];
    }
  }
  return [whole];
}

function isPlaceLike(text: string): boolean {
  return text.split(' ').length <= 4 && PLACE_LIKE.test(text) && !NOT_A_PLACE.test(text);
}

function intersect(a: string[], b: string[]): string[] {
  return a.filter((c) => b.includes(c));
}

/** Reads the state and country that follow a city: "…, CA, USA". */
function qualifier(
  tokens: Token[],
  from: number,
  allowSkip: boolean,
): { area: AreaHit | null; used: number } {
  const first = tokens[from];
  if (!first) return { area: null, used: 0 };
  if (first.kind === 'place' && first.area) {
    const second = tokens[from + 1];
    if (second?.kind === 'place' && second.area) {
      const both = intersect(first.area.candidates, second.area.candidates);
      if (both.length > 0) return { area: { ...second.area, candidates: both }, used: 2 };
    }
    return { area: first.area, used: 1 };
  }
  // "Leuven, Flemish Brabant, Belgium": an unknown middle part is a province.
  const second = tokens[from + 1];
  if (allowSkip && first.kind === 'unknown' && second?.kind === 'place' && second.area) {
    if (isPlaceLike(first.text) && !second.city) return { area: second.area, used: 2 };
  }
  return { area: null, used: 0 };
}

/** Countries that boards list among cities: "Bengaluru, Singapore, Dubai". */
const CITY_STATES = new Set(['SG', 'HK', 'LU', 'MC', 'MO']);

/**
 * "New York" and "Delhi" are a city and a state. After another city they are read as the
 * state only when the text makes that clear; otherwise "San Francisco, New York" would
 * lose a city.
 */
function cityQualifier(
  tokens: Token[],
  at: number,
  city: CityHit,
): { area: AreaHit | null; used: number } {
  const next = tokens[at + 1];
  if (next?.kind === 'place' && next.city && next.area && !next.area.isCountry) {
    const after = tokens[at + 2];
    const countryFollows = after?.kind === 'place' && !!after.area?.isCountry;
    if (next.city.name !== city.name && !countryFollows) return { area: null, used: 0 };
  }
  if (next?.kind === 'place' && next.area?.isCountry && next.area.candidates.length === 1) {
    const country = next.area.candidates[0] ?? '';
    if (CITY_STATES.has(country) && country !== city.country) return { area: null, used: 0 };
  }
  return qualifier(tokens, at + 1, true);
}

/** Null means undecided for now: the other places in the text may settle it later. */
function settle(area: AreaHit, cityCountry: string | null): string | null {
  const c = area.candidates;
  if (c.length === 1) return c[0] ?? null;
  if (cityCountry && c.includes(cityCountry)) return cityCountry;
  return null;
}

function fallbackFor(entry: Entry): string | null {
  const c = entry.candidates ?? [];
  if (entry.code) {
    if (entry.withCity) {
      if (CITY_CODE_UNDECIDED.has(entry.code)) return null;
      if (CITY_CODE_ISO.has(entry.code)) return entry.code;
      // "Springfield, IL": a code after a city is a US state far more often than a country.
      return c.includes('US') ? 'US' : (c[0] ?? null);
    }
    if (STANDALONE_ISO.has(entry.code)) return entry.code;
    if (STANDALONE_US.has(entry.code)) return 'US';
    return null;
  }
  return entry.withCity ? (c[0] ?? null) : null;
}

export function parseLocation(
  text: string | null | undefined,
  countryHint?: string | null,
): LocationParse {
  const hintCountry = countryFromText(countryHint);
  const hintIsRegion = !hintCountry && !!countryHint && isRegionWord(countryHint);

  const entries: Entry[] = [];
  const segments: (LocationSegment & { index: number })[] = [];
  let unresolved = false;
  let hasRegion = hintIsRegion;
  let firstUnknown: string | null = null;
  let sawTimeZone = false;

  splitSegments(prepare(text ?? '')).forEach((segmentText, index) => {
    const segment = {
      index,
      remote: REMOTE_WORD.test(segmentText),
      hybrid: HYBRID_WORD.test(segmentText),
      onsite: ONSITE_WORD.test(segmentText),
      worldwide: WORLDWIDE_WORD.test(segmentText),
      region: false,
      countries: [] as string[],
    };
    segments.push(segment);

    const tokens = segmentText
      .replace(WORK_WORDS, ' ')
      .split(',')
      .map((part) => {
        const whole = part.replace(/[\s:.-]+$/, '').trim();
        if (NOISE.has(whole.toLowerCase())) return '';
        // "Remote - US (PST)": a time zone beside a place adds nothing; alone it is unclear.
        if (TIME_ZONE.test(whole)) {
          sawTimeZone = true;
          return '';
        }
        return cleanToken(part);
      })
      .filter(Boolean)
      .flatMap(expand);

    let i = 0;
    while (i < tokens.length) {
      const token = tokens[i];
      if (!token || token.kind === 'noise') {
        i += 1;
      } else if (token.kind === 'region') {
        segment.region = true;
        hasRegion = true;
        i += 1;
      } else if (token.kind === 'place' && token.city) {
        const q = cityQualifier(tokens, i, token.city);
        if (q.area) {
          const country = settle(q.area, token.city.country);
          entries.push({
            city: token.city.name,
            country,
            candidates: country ? null : q.area.candidates,
            code: q.area.code,
            withCity: true,
            segment: index,
          });
        } else {
          entries.push({
            city: token.city.name,
            country: token.city.country,
            candidates: null,
            code: null,
            withCity: true,
            segment: index,
          });
        }
        i += 1 + q.used;
      } else if (token.kind === 'place' && token.area) {
        const next = tokens[i + 1];
        const nextArea = next?.kind === 'place' ? next.area : null;
        // "Lebanon, NH": a country name followed by a US state code is a town.
        if (token.area.isCountry && !token.area.code && nextArea?.code && nextArea.usState) {
          entries.push({
            city: token.text,
            country: 'US',
            candidates: null,
            code: null,
            withCity: true,
            segment: index,
          });
          i += 2;
          continue;
        }
        let area = token.area;
        let used = 1;
        if (next?.kind === 'place' && nextArea) {
          const both = intersect(area.candidates, nextArea.candidates);
          // "US, New York" lists a country and then a city, not a state of that country.
          if (both.length > 0 && !(next.city && !nextArea.isCountry)) {
            area = { ...area, candidates: both };
            used = 2;
          }
        }
        const country = settle(area, null);
        entries.push({
          city: null,
          country,
          candidates: country ? null : area.candidates,
          code: area.code,
          withCity: false,
          segment: index,
        });
        i += used;
      } else if (token.kind === 'unknown') {
        const q = qualifier(tokens, i + 1, true);
        const city = isPlaceLike(token.text) ? token.text : null;
        if (q.area) {
          const country = settle(q.area, null);
          entries.push({
            city,
            country,
            candidates: country ? null : q.area.candidates,
            code: q.area.code,
            withCity: true,
            segment: index,
          });
          i += 1 + q.used;
        } else {
          // The source's country describes the first place it lists.
          if (index === 0 && entries.length === 0 && firstUnknown === null && city && hintCountry) {
            firstUnknown = city;
            entries.push({
              city,
              country: hintCountry,
              candidates: null,
              code: null,
              withCity: true,
              segment: index,
            });
          } else {
            unresolved = true;
          }
          i += 1;
        }
      } else {
        i += 1;
      }
    }
  });

  // Second pass: ambiguous codes take the meaning the rest of the text supports.
  const settled = new Set(entries.map((e) => e.country).filter((c): c is string => c !== null));
  for (const entry of entries) {
    if (entry.country || !entry.candidates) continue;
    const supported = entry.candidates.filter((c) => settled.has(c));
    if (supported.length === 1) entry.country = supported[0] ?? null;
    else if (hintCountry && entry.candidates.includes(hintCountry)) entry.country = hintCountry;
    else entry.country = fallbackFor(entry);
    if (!entry.country) unresolved = true;
  }

  if (hintCountry && !entries.some((e) => e.country)) {
    entries.push({
      city: null,
      country: hintCountry,
      candidates: null,
      code: null,
      withCity: false,
      segment: 0,
    });
  }
  if (sawTimeZone && !hasRegion && !entries.some((e) => e.country)) unresolved = true;

  for (const entry of entries) {
    const segment = segments.find((s) => s.index === entry.segment);
    if (segment && entry.country && !segment.countries.includes(entry.country)) {
      segment.countries.push(entry.country);
    }
  }

  const locations: ParsedLocation[] = [];
  const seen = new Set<string>();
  const withCity = new Set(entries.filter((e) => e.city && e.country).map((e) => e.country));
  for (const entry of entries) {
    if (!entry.city && !entry.country) continue;
    // "Berlin - Germany": the bare country adds nothing to the city already listed.
    if (!entry.city && withCity.has(entry.country)) continue;
    const key = `${entry.city?.toLowerCase() ?? ''}|${entry.country ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    locations.push({ city: entry.city, country: entry.country });
  }

  return {
    locations,
    countries: distinctCountries(entries),
    hasRegion,
    unresolved,
    segments: segments.map(({ index: _index, ...rest }) => ({
      ...rest,
      // "Anywhere in the US" names a place, so it is not worldwide.
      worldwide: rest.worldwide && rest.countries.length === 0 && !rest.region,
    })),
  };
}

export function distinctCountries(locations: { country: string | null }[]): string[] {
  const out: string[] = [];
  for (const loc of locations) {
    if (loc.country && !out.includes(loc.country)) out.push(loc.country);
  }
  return out;
}
