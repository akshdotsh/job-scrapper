// Lookups over the built-in place tables: country, state, region and city by name or code.
import {
  AMBIGUOUS_AREA_NAMES,
  AREA_NAME_ROWS,
  AU_STATES,
  CA_PROVINCES,
  CITY_ROWS,
  CODE_ALIASES,
  COUNTRY_ROWS,
  IN_STATES,
  NOT_A_COUNTRY_CODE,
  REGION_WORDS,
  US_STATES,
} from './geo-data';

const LETTER_FOLDS: Record<string, string> = {
  ł: 'l',
  ø: 'o',
  đ: 'd',
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ı: 'i',
  þ: 'th',
};

/** Lower-case, accent-free, punctuation-light key so 'São Paulo' and 'sao paulo' meet. */
export function foldKey(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[łøđßæœıþ]/g, (c) => LETTER_FOLDS[c] ?? c)
    .replace(/[’'`.]/g, '')
    .replace(/[-‐‑–—_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface AreaHit {
  /** Countries this name or code can mean. More than one = ambiguous ('CA', 'Georgia'). */
  candidates: string[];
  /** The upper-case code as written, when the match was a code. */
  code: string | null;
  /** True when a US state is among the meanings of a code. */
  usState: boolean;
  /** True when the token names a whole country rather than a part of one. */
  isCountry: boolean;
}

export interface CityHit {
  /** Spelling to report: as listed in the table, or the canonical name for shorthand. */
  name: string;
  country: string;
}

const ISO_CODES = new Set<string>();
const COUNTRY_BY_NAME = new Map<string, string>();
const AREA_BY_NAME = new Map<string, string[]>();
const CITY_BY_NAME = new Map<string, CityHit>();
/** Short upper-case city shorthand ('NYC', 'SF'), matched case-sensitively. */
const CITY_BY_CODE = new Map<string, CityHit>();
const REGION_KEYS = new Set<string>();
const REGION_CODES = new Set<string>();

function splitRow(row: string): [string, string[]] {
  const at = row.indexOf(':');
  return [row.slice(0, at), row.slice(at + 1).split('|')];
}

for (const row of COUNTRY_ROWS) {
  const [iso, names] = splitRow(row);
  ISO_CODES.add(iso);
  for (const name of names) COUNTRY_BY_NAME.set(foldKey(name), iso);
}

function addArea(name: string, country: string): void {
  const key = foldKey(name);
  const known = AREA_BY_NAME.get(key);
  if (!known) AREA_BY_NAME.set(key, [country]);
  else if (!known.includes(country)) known.push(country);
}
for (const name of Object.values(US_STATES)) addArea(name, 'US');
for (const name of Object.values(CA_PROVINCES)) addArea(name, 'CA');
for (const name of Object.values(IN_STATES)) addArea(name, 'IN');
for (const name of Object.values(AU_STATES)) addArea(name, 'AU');
for (const row of AREA_NAME_ROWS) {
  const [iso, names] = splitRow(row);
  for (const name of names) addArea(name, iso);
}
for (const [name, countries] of Object.entries(AMBIGUOUS_AREA_NAMES)) {
  AREA_BY_NAME.set(foldKey(name), countries);
}

for (const row of CITY_ROWS) {
  const [country, names] = splitRow(row);
  const canonical = (names[0] ?? '').replace(/^~/, '');
  for (const raw of names) {
    const shorthand = raw.startsWith('~');
    const name = shorthand ? raw.slice(1) : raw;
    const hit: CityHit = { name: shorthand ? canonical : name, country };
    if (/^[A-Z]{2,4}$/.test(name)) CITY_BY_CODE.set(name, hit);
    else if (!CITY_BY_NAME.has(foldKey(name))) CITY_BY_NAME.set(foldKey(name), hit);
  }
}

for (const word of REGION_WORDS) {
  // Three letters or fewer ('NA', 'EU', 'SEA') only count in upper case.
  if (/^[A-Z&]{2,3}$/.test(word)) REGION_CODES.add(word);
  else REGION_KEYS.add(foldKey(word));
}

export function isIsoCountry(code: string): boolean {
  return ISO_CODES.has(code);
}

export function isRegionWord(token: string): boolean {
  const t = token.trim();
  if (REGION_CODES.has(t)) return true;
  const key = foldKey(t);
  return REGION_KEYS.has(key) || REGION_KEYS.has(key.replace(/^the /, ''));
}

/** Meanings of an upper-case 2-3 letter code: ISO country, US/CA/IN/AU state, or alias. */
function codeHit(code: string): AreaHit | null {
  const candidates: string[] = [];
  const add = (c: string) => {
    if (!candidates.includes(c)) candidates.push(c);
  };
  let isCountry = false;
  const alias = CODE_ALIASES[code];
  if (alias) {
    add(alias);
    isCountry = true;
  }
  const usState = code in US_STATES;
  if (usState) add('US');
  if (ISO_CODES.has(code) && !NOT_A_COUNTRY_CODE.has(code)) {
    add(code);
    isCountry = true;
  }
  if (code in CA_PROVINCES) add('CA');
  if (code in IN_STATES) add('IN');
  if (code in AU_STATES) add('AU');
  return candidates.length > 0 ? { candidates, code, usState, isCountry } : null;
}

/** A country, state or province by name or upper-case code. */
export function lookupArea(token: string): AreaHit | null {
  const t = token.trim();
  if (/^[A-Z]{2,3}$/.test(t)) return codeHit(t);
  const key = foldKey(t);
  if (!key) return null;
  for (const k of [key, key.replace(/^the /, '')]) {
    const ambiguous = AMBIGUOUS_AREA_NAMES[k];
    if (ambiguous)
      return { candidates: [...ambiguous], code: null, usState: false, isCountry: false };
    const iso = COUNTRY_BY_NAME.get(k);
    if (iso) return { candidates: [iso], code: null, usState: false, isCountry: true };
    const area = AREA_BY_NAME.get(k);
    if (area) return { candidates: [...area], code: null, usState: false, isCountry: false };
  }
  return null;
}

const CITY_PREFIX = /^(?:greater|downtown|central|metro|city of|the) /;
const CITY_SUFFIX =
  / (?:metropolitan area|metro area|bay area|area|metro|city centre|city center)$/;

/** A city from the built-in table, tolerating 'Greater X', 'X Area' and 'X Metro'. */
export function lookupCity(token: string): CityHit | null {
  const t = token.trim();
  const byCode = CITY_BY_CODE.get(t);
  if (byCode) return byCode;
  const key = foldKey(t);
  if (!key) return null;
  const direct = CITY_BY_NAME.get(key);
  if (direct) {
    // "Zürich" and "Zurich" share a key: report the spelling the posting used.
    const asWritten = /^\p{Lu}/u.test(t) && t !== t.toUpperCase() && foldKey(direct.name) === key;
    return asWritten ? { ...direct, name: t } : direct;
  }
  const trimmed = key.replace(CITY_PREFIX, '').replace(CITY_SUFFIX, '');
  if (trimmed !== key) {
    const hit = CITY_BY_NAME.get(trimmed) ?? CITY_BY_NAME.get(trimmed.replace(CITY_SUFFIX, ''));
    if (hit) return hit;
  }
  return null;
}

/** ISO code for a country written as a code or a name; null for regions and unknown text. */
export function countryFromText(text: string | null | undefined): string | null {
  const t = text?.trim();
  if (!t) return null;
  const dotted = t.replace(/\./g, '');
  const upper = /^[A-Za-z]{2,3}$/.test(dotted) ? dotted.toUpperCase() : null;
  if (upper) {
    const alias = CODE_ALIASES[upper];
    if (alias) return alias;
    if (ISO_CODES.has(upper)) return upper;
  }
  const area = lookupArea(t);
  return area && area.isCountry && area.candidates.length === 1
    ? (area.candidates[0] ?? null)
    : null;
}
