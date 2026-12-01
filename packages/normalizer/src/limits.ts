// Visa sponsorship and country limits ("US only", "must be authorised to work in the UK").
import { CODE_ALIASES } from './geo-data';
import { isIsoCountry, isRegionWord, lookupArea, lookupCity } from './places';

export interface LimitsResult {
  visaSponsorship: boolean | null;
  countryLimit: string[];
  limitEvidence: string | null;
  /** Limit-like wording is present but the rules could not say what it means. */
  unresolved: boolean;
}

export const MAX_EVIDENCE = 200;

const VISA_CONTEXT =
  /\bvisas?\b|work (?:permit|authori[sz]ation)|immigration|h-?1b|employment (?:visa|authori[sz]ation)|sponsor/i;
const NOT_VISA = /\b(?:events?|conference|brand|sports?|sponsorship (?:deals?|packages?|sales))\b/i;
const NO_SPONSOR =
  /\b(?:do(?:es)? not|don[’']t|doesn[’']t|cannot|can[’']t|can not|unable to|not able to|won[’']t|will not|are not|is not|aren[’']t|isn[’']t|not)\s+(?:\w+\s+){0,4}?(?:sponsor(?:ing)?\b|(?:offer|provid)(?:e|ing)?\s+(?:\w+\s+){0,2}?sponsorship)|\b(?:no|without)\s+(?:\w+\s+){0,3}?sponsorship\b|\bsponsorship\s+(?:is\s+|are\s+)?(?:not|un)\s*(?:available|offered|provided|possible|supported)|\bnot\s+(?:eligible|available)\s+for\s+(?:\w+\s+){0,2}?sponsorship/i;
const YES_SPONSOR =
  /\b(?:visa|h-?1b|work permit|immigration)\s+(?:sponsorship|support|assistance)\s+(?:is\s+|are\s+|will be\s+|can be\s+)?(?:available|offered|provided|possible|included)|\b(?:we|company|employer)\s+(?:do\s+|will\s+|can\s+|may\s+|(?:are|is)\s+(?:happy|able|willing|open)\s+to\s+|gladly\s+)?(?:offer|provide|sponsor|support)s?\s+(?:\w+\s+){0,3}?(?:visas?|sponsorship|h-?1bs?|work permits?)\b|\bsponsorship\s+(?:is\s+)?available|\bvisa sponsorship:\s*(?:yes|available)|\b(?:will|can|able to|happy to)\s+sponsor\b|\boffer(?:s|ing)?\s+(?:visa|relocation and visa)\s+(?:sponsorship|support)/i;

// Each trigger ends where the place begins.
const PLACE_TRIGGERS: RegExp[] = [
  /\b(?:authori[sz]ed|authori[sz]ation|eligible|eligibility|legally (?:able|permitted|entitled|allowed)|permitted|entitled|permission|right)\s+to\s+(?:live and\s+)?work\s+(?:lawfully\s+|legally\s+)?(?:with)?in\s+/gi,
  /\b(?:must|need(?:s)? to|should|required to|have to|has to)\s+(?:currently\s+)?(?:be\s+)?(?:physically\s+)?(?:based|located|living|residing|reside|live|a resident)\s+(?:with)?in\s+/gi,
  /\b(?:only|exclusively)\s+(?:open|available|hiring|considering|accepting|consider|accept|hire|able to (?:hire|consider))\b[^.]{0,60}?\b(?:in|from|within)\s+/gi,
  /\b(?:open|available|limited|restricted)\s+(?:only\s+)?to\s+(?:candidates|applicants|residents|people|individuals|those|persons)\b[^.]{0,40}?\b(?:in|from|of|within)\s+/gi,
  /\b(?:must|need(?:s)? to|required to)\s+be\s+(?:an?\s+)?(?:legal\s+|permanent\s+)?(?:residents?|citizens?)\s+of\s+/gi,
  /\bremote(?:ly)?\s+(?:from\s+)?(?:anywhere\s+)?(?:with)?in\s+/gi,
  /\b(?:work(?:ing)?|located|based)\s+(?:remotely\s+)?(?:from\s+)?anywhere\s+in\s+/gi,
];
const PLACE_ONLY =
  /\b((?:[A-Z][A-Za-z.]*)(?:\s[A-Z][A-Za-z.]*){0,2})[- ](?:based\s+)?(?:only|residents only|citizens only|candidates only|applicants only)\b/g;
const CITIZEN =
  /\b(US|USA|American|Canadian|UK|British|Indian|Australian|EU|European)\s+(?:citizens?|citizenship|nationals?)\b/;
const CITIZEN_COUNTRY: Record<string, string> = {
  US: 'US',
  USA: 'US',
  American: 'US',
  Canadian: 'CA',
  UK: 'GB',
  British: 'GB',
  Indian: 'IN',
  Australian: 'AU',
};
const REQUIRED = /\b(?:must|only|required|requires?|need(?:s|ed)?|eligib)/i;
const LOCAL_PLACE =
  /^(?:the\s+)?(?:country|location|region|jurisdiction|city)\b(?:\s+(?:in which|where|of|you|they|for which)\b)?/i;
const LIMIT_LIKE =
  /\bvisa\b.{0,40}\bsponsor|\bsponsor\w*\b.{0,40}\bvisa|work authori[sz]ation|authori[sz]ed to work|right to work|eligible to work|legally (?:authori[sz]ed|permitted|entitled|able) to work|\bwork permit\b|\bmust (?:be )?(?:based|located|reside|live)\b|\bcitizens? only\b|\bcitizenship\b.{0,30}\brequired|\bsecurity clearance\b/i;
// Identity-check boilerplate mentions work authorisation without limiting who may apply.
const BOILERPLATE = /e-?verify|form i-?9|\bverify\b|without regard to/i;

type Place = { country: string } | { region: true } | null;

function resolvePlace(text: string): Place {
  const t = text.replace(/[.,;:!?)]+$/, '').trim();
  if (!t || !/^[A-Z]/.test(t)) return null;
  if (/^[A-Z]{2,5}$/.test(t)) {
    if (isRegionWord(t)) return { region: true };
    const alias = CODE_ALIASES[t];
    if (alias) return { country: alias };
    // Bare two-letter codes are too ambiguous in running text, except the common ones.
    if ((t === 'US' || t === 'NZ' || t === 'GB') && isIsoCountry(t)) return { country: t };
    return null;
  }
  if (isRegionWord(t)) return { region: true };
  const area = lookupArea(t);
  if (area && area.candidates.length === 1) return { country: area.candidates[0] ?? '' };
  const city = lookupCity(t);
  return city ? { country: city.country } : null;
}

/** Reads the list of places a phrase starts with: "the US, Canada or the UK and …". */
function readPlaces(rest: string): { countries: string[]; region: boolean } {
  const countries: string[] = [];
  let region = false;
  const items = rest.split(/\s*(?:,|\/|&|\bor\b|\band\b)\s*/).slice(0, 12);
  for (const item of items) {
    const words = item
      .replace(/^(?:the|either|one of)\s+/i, '')
      .split(/\s+/)
      .filter(Boolean);
    let used = 0;
    for (let n = Math.min(4, words.length); n >= 1 && used === 0; n -= 1) {
      const place = resolvePlace(words.slice(0, n).join(' '));
      if (!place) continue;
      if ('region' in place) region = true;
      else if (!countries.includes(place.country)) countries.push(place.country);
      used = n;
    }
    // The list ends at the first item that is not a place, or that runs on into other words.
    if (used === 0 || used < words.length) break;
  }
  return { countries, region };
}

function clip(sentence: string): string {
  const s = sentence.trim();
  return s.length <= MAX_EVIDENCE ? s : `${s.slice(0, MAX_EVIDENCE - 1).trimEnd()}…`;
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\bU\.S\.A\.?/g, 'USA')
    .replace(/\bU\.S\.?(?![A-Za-z])/g, 'US')
    .replace(/\bU\.K\.?(?![A-Za-z])/g, 'UK')
    .split(/\n|(?<=[.!?])\s+(?=[A-Z("“'])/)
    .map((s) => s.replace(/^- /, '').trim())
    .filter(Boolean);
}

/**
 * Finds sponsorship and country-limit statements. `jobCountries` resolves wording such as
 * "authorised to work in the country where the role is based".
 */
export function detectLimits(texts: (string | null)[], jobCountries: string[]): LimitsResult {
  let visaYes: string | null = null;
  let visaNo: string | null = null;
  const countryLimit: string[] = [];
  let limitSentence: string | null = null;
  let undecided = false;
  let placeUndecided = false;

  const sentences = texts.flatMap((t) => (t ? splitSentences(t) : []));
  for (const sentence of sentences) {
    if (BOILERPLATE.test(sentence)) continue;

    if (VISA_CONTEXT.test(sentence) && !NOT_VISA.test(sentence)) {
      if (NO_SPONSOR.test(sentence)) visaNo ??= sentence;
      else if (YES_SPONSOR.test(sentence)) visaYes ??= sentence;
    }

    const found: string[] = [];
    let vague = false;
    for (const trigger of PLACE_TRIGGERS) {
      for (const m of sentence.matchAll(trigger)) {
        const rest = sentence.slice(m.index + m[0].length);
        if (LOCAL_PLACE.test(rest)) {
          if (jobCountries.length > 0) found.push(...jobCountries);
          else vague = true;
          continue;
        }
        const places = readPlaces(rest);
        // "the US and Europe": a region in the list cannot be written as ISO codes, and
        // keeping only the countries would wrongly shut out the rest.
        if (places.region) vague = true;
        else found.push(...places.countries);
      }
    }
    for (const m of sentence.matchAll(PLACE_ONLY)) {
      const words = (m[1] ?? '').split(' ');
      for (let n = words.length; n >= 1; n -= 1) {
        const place = resolvePlace(words.slice(words.length - n).join(' '));
        if (!place) continue;
        if ('region' in place) vague = true;
        else found.push(place.country);
        break;
      }
    }
    const citizen = CITIZEN.exec(sentence);
    if (citizen?.[1] && REQUIRED.test(sentence)) {
      const country = CITIZEN_COUNTRY[citizen[1]];
      if (country) found.push(country);
      else vague = true;
    }

    if (found.length > 0) {
      limitSentence ??= sentence;
      for (const c of found) if (!countryLimit.includes(c)) countryLimit.push(c);
    } else if (vague) {
      placeUndecided = true;
    } else if (
      LIMIT_LIKE.test(sentence) &&
      !NO_SPONSOR.test(sentence) &&
      !YES_SPONSOR.test(sentence)
    ) {
      undecided = true;
    }
  }

  // Both "we sponsor" and "we do not sponsor" in one posting: the rules cannot tell which holds.
  const conflict = visaYes !== null && visaNo !== null;
  const visaSponsorship = conflict
    ? null
    : visaNo !== null
      ? false
      : visaYes !== null
        ? true
        : null;
  const visaSentence = conflict ? null : (visaNo ?? visaYes);
  const decided = visaSponsorship !== null || countryLimit.length > 0;

  let evidence: string | null = null;
  if (decided) {
    const first = sentences.find((s) => s === visaSentence || s === limitSentence) ?? null;
    evidence = first ? clip(first) : null;
  }

  return {
    visaSponsorship,
    countryLimit,
    limitEvidence: evidence,
    // A limit to a region ("must be based in Europe") stays open even when the sponsorship
    // question was settled: the fallback can still name the countries.
    unresolved:
      conflict || (placeUndecided && countryLimit.length === 0) || (!decided && undecided),
  };
}
