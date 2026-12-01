// Salary: structured fields from the source first, then careful regexes. Never a guess.
import type { RawJob } from '@branchroles/adapters';
import type { StoredSalaryPeriod } from './types';

export interface SalaryResult {
  min: number | null;
  max: number | null;
  currency: string | null;
  period: StoredSalaryPeriod | null;
  /** The text the figures were read from, for display. */
  text: string | null;
}

export const NO_SALARY: SalaryResult = {
  min: null,
  max: null,
  currency: null,
  period: null,
  text: null,
};

type AnyPeriod = StoredSalaryPeriod | 'week' | 'day';

// Rough units per US dollar. Only used to reject implausible figures, never to convert.
const UNITS_PER_USD: Record<string, number> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  CHF: 0.9,
  CAD: 1.37,
  AUD: 1.5,
  NZD: 1.65,
  SGD: 1.35,
  HKD: 7.8,
  INR: 84,
  JPY: 150,
  CNY: 7.2,
  KRW: 1350,
  TWD: 32,
  SEK: 10.5,
  NOK: 10.7,
  DKK: 6.9,
  PLN: 4,
  CZK: 23,
  HUF: 360,
  RON: 4.6,
  AED: 3.67,
  ILS: 3.7,
  ZAR: 18.5,
  BRL: 5.5,
  MXN: 18,
  PHP: 57,
  IDR: 16000,
  MYR: 4.5,
  THB: 35,
  TRY: 34,
  VND: 25000,
};

const PLAUSIBLE_USD: Record<StoredSalaryPeriod, [number, number]> = {
  year: [1_000, 3_000_000],
  month: [80, 250_000],
  hour: [1, 2_000],
};
/** An "up to" figure below this (in dollars) is a benefit cap, whatever wording surrounds it. */
const BENEFIT_CAP_USD: Record<StoredSalaryPeriod, number> = { year: 10_000, month: 800, hour: 5 };
/** Without a stated period, only a figure this large (in dollars) is read as yearly. */
const YEARLY_WITHOUT_PERIOD_USD = 10_000;
/** "Hourly base pay rate stated below … $46": how far back a period word is looked for. */
const PERIOD_LOOKBACK = 300;

const CODES = Object.keys(UNITS_PER_USD).join('|');
const CUR = String.raw`(?:US\$|CA\$|C\$|AU\$|A\$|NZ\$|S\$|HK\$|R\$|MX\$|(?<![A-Za-z])(?:${CODES}|RMB|Rs\.?|kr|zł)(?![A-Za-z])\s?\$?|\$|€|£|₹|¥|₪|₩|₱)`;
const NUM = String.raw`\d{1,2}(?:,\d{2})+,\d{3}|\d{1,3}(?:[,.' ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?`;
const SUF = String.raw`(?:\s?(?:lpa|lakhs?|lacs?|crores?|cr|million|billion|mn|bn|k)|[lmb])(?![A-Za-z])`;
const SEP = String.raw`\s*(?:-|–|—|‐|to|and|bis)\s*`;
const AMOUNT = new RegExp(
  String.raw`(?<![\w.,])(?:(${CUR})\s?)?(${NUM})(${SUF})?(?:\s?(${CUR}))?(?:${SEP}(?:(${CUR})\s?)?(${NUM})(${SUF})?(?:\s?(${CUR}))?)?`,
  'dgi',
);

// The period right after a figure: "/hr", "per year", "a month", "annually", "p.a.".
const PERIOD_AFTER =
  /^\s*(?:\(?(?:gross|brutto|base|fixed|ctc|ote|usd|eur|gbp|cad|aud|inr)\)?\s*){0,2}(?:(?:\/\s?|per\s+|a\s+|an\s+|each\s+|pro\s+)?(hour|hourly|hr|year|yearly|yr|annum|annual|annually|month|monthly|mo|mth|week|weekly|wk|day|daily|jahr|monat|stunde)|\/\s?(h)|(p\.?\s?a\.?))(?![A-Za-z])/i;
const PERIOD_ANYWHERE =
  /(?:\/\s?|\bper\s+|\ba\s+|\ban\s+)(hour|hr|year|yr|annum|month|mo|week|wk|day)\b|\b(hourly|annually|annual|yearly|monthly|weekly|daily)\b|\b(p\.a\.)/i;
const WORDING_AFTER =
  /^[\s(]*(?:ote|base|salary|ctc|gross|brutto|annual salary|base salary|in salary|compensation|doe|depending on experience|negotiable)\b|^\s*(?:\+|plus|and)\s*(?:bonus|equity|benefits|commission|stock|super|esops?)\b/i;
const PERIOD_BEFORE: [RegExp, AnyPeriod][] = [
  [/\b(?:annual(?:ly|ized|ised)?|yearly|per year|per annum|a year)\b/i, 'year'],
  [/\b(?:hourly|per hour|an hour)\b/i, 'hour'],
  [/\b(?:monthly|per month|a month)\b/i, 'month'],
];

const POSITIVE =
  /salar(?:y|ies)|compensation|\bpay\b|\bpaid\b|\bbase\b|\bote\b|on[- ]target|\bctc\b|remuneration|\bwages?\b|\brate\b|\bearn|package|\brange\b|gehalt|vergütung|rémunération|salaire/i;
const NEGATIVE_BEFORE =
  /rais(?:e[ds]?|ing)|fund(?:ing|ed|s)?\b|series [a-f]\b|valu(?:ation|ed)|revenue|\barr\b|\bgmv\b|invest|backed|budget|bonus|allowance|reimburs|\bgrants?\b|saved?\b|saving|processed|transactions|quota|portfolio|assets|donat|prize|discount|401|pipeline|customers|users|sales of|\bhra\b|coverage|insurance|tuition|lifetime|wellness|fertility|childcare|commuter|relocation|\bmatch(?:es|ing)?\b|retirement|contribut|pension|eligible pay/i;
const NEGATIVE_AFTER =
  /^\s*(?:(?:per|a|an|\/)\s*\w+\s+|annual\s+|yearly\s+|monthly\s+)?(?:in\s+|of\s+|worth of\s+)?(?:(?:sign(?:ing)?[- ]on|signing|referral|retention|performance|annual|joining|welcome|relocation|wellness|learning|education|development|home[- ]office|remote[- ]work|equipment|tech|travel|co-?working|lunch|meal|health|fitness|gym|training|conference|book|internet|phone|commuter|childcare)\s+){0,2}(?:bonus|equity|stock|rsus?|options|stipend|allowance|budget|reimbursement|credits?|funding|revenue|arr|quota|grant|deals?|discount|match)/i;

function parseNumber(raw: string): number {
  if (/^\d{1,2}(?:,\d{2})+,\d{3}$/.test(raw)) return Number(raw.replace(/,/g, ''));
  const grouped = /^(\d{1,3}(?:[,.' ]\d{3})+)(?:[.,](\d{1,2}))?$/.exec(raw);
  if (grouped) return Number(`${(grouped[1] ?? '').replace(/[,.' ]/g, '')}.${grouped[2] ?? '0'}`);
  return Number(raw.replace(',', '.'));
}

/** Multiplier for "k", "lakh", "Cr". Zero marks millions and billions: never a salary. */
function multiplier(suffix: string | undefined): { times: number; inr: boolean } {
  const s = suffix?.trim().toLowerCase();
  if (!s) return { times: 1, inr: false };
  if (s === 'k') return { times: 1_000, inr: false };
  if (s === 'cr' || s.startsWith('crore')) return { times: 10_000_000, inr: true };
  if (s === 'l' || s === 'lpa' || s.startsWith('lakh') || s.startsWith('lac')) {
    return { times: 100_000, inr: true };
  }
  return { times: 0, inr: false };
}

const DOLLAR_BY_COUNTRY: Record<string, string> = {
  CA: 'CAD',
  AU: 'AUD',
  NZ: 'NZD',
  SG: 'SGD',
  HK: 'HKD',
};
/** Countries whose own currency is written "$" but where dollar pay is also common. */
const PESO_COUNTRIES = new Set(['MX', 'AR', 'CO', 'CL', 'UY']);
const KRONA_BY_COUNTRY: Record<string, string> = { SE: 'SEK', NO: 'NOK', DK: 'DKK' };

/** ISO code for a currency symbol or code. Null when the symbol alone cannot say. */
export function currencyFromToken(token: string, countries: string[] = []): string | null {
  const t = token.replace(/\s/g, '').replace(/\.$/, '');
  const upper = t.toUpperCase().replace(/\$$/, '');
  if (upper in UNITS_PER_USD) return upper;
  const only = countries.length === 1 ? (countries[0] ?? '') : '';
  switch (upper) {
    case 'US':
      return 'USD';
    case 'CA':
    case 'C':
      return 'CAD';
    case 'AU':
    case 'A':
      return 'AUD';
    case 'NZ':
      return 'NZD';
    case 'S':
      return 'SGD';
    case 'HK':
      return 'HKD';
    case 'R':
      return 'BRL';
    case 'MX':
      return 'MXN';
    case 'RMB':
      return 'CNY';
    case 'RS':
      return ['PK', 'LK', 'NP'].includes(only) ? null : 'INR';
    case 'KR':
      return KRONA_BY_COUNTRY[only] ?? null;
    case 'ZŁ':
      return 'PLN';
    default:
      break;
  }
  switch (t) {
    case '$':
      // A lone "$" on a job that is only in Canada or Australia is the local dollar.
      if (PESO_COUNTRIES.has(only)) return null;
      return DOLLAR_BY_COUNTRY[only] ?? 'USD';
    case '€':
      return 'EUR';
    case '£':
      return 'GBP';
    case '₹':
      return 'INR';
    case '¥':
      return only === 'CN' ? 'CNY' : only === 'JP' || only === '' ? 'JPY' : null;
    case '₪':
      return 'ILS';
    case '₩':
      return 'KRW';
    case '₱':
      return 'PHP';
    default:
      return null;
  }
}

function normalisePeriodWord(word: string): AnyPeriod {
  const w = word.toLowerCase().replace(/[.\s]/g, '');
  if (w === 'pa') return 'year';
  if (w.startsWith('h') || w === 'stunde') return 'hour';
  if (w.startsWith('mo') || w === 'mth') return 'month';
  if (w.startsWith('w')) return 'week';
  if (w.startsWith('d')) return 'day';
  return 'year';
}

/**
 * Stored periods are year, month and hour. A weekly figure is annualised (x52: weekly pay
 * is a salary quoted per week). A daily figure becomes hourly (/8: day rates are contractor
 * rates, so a rate stays a rate instead of pretending a full working year).
 */
export function toStoredPeriod(
  min: number | null,
  max: number | null,
  period: AnyPeriod,
): { min: number | null; max: number | null; period: StoredSalaryPeriod } {
  const scale = (n: number | null, by: number) =>
    n === null ? null : Math.round(n * by * 100) / 100;
  if (period === 'week') return { min: scale(min, 52), max: scale(max, 52), period: 'year' };
  if (period === 'day') return { min: scale(min, 1 / 8), max: scale(max, 1 / 8), period: 'hour' };
  return { min, max, period };
}

/** The nearest "annual" / "hourly" / "monthly" in the words leading up to a figure. */
function periodBefore(text: string): AnyPeriod | null {
  let best: { at: number; period: AnyPeriod } | null = null;
  for (const [pattern, period] of PERIOD_BEFORE) {
    for (const m of text.matchAll(new RegExp(pattern.source, 'gi'))) {
      if (!best || m.index > best.at) best = { at: m.index, period };
    }
  }
  return best?.period ?? null;
}

function isCurrencyToken(token: string): boolean {
  const letters = token.replace(/[^A-Za-z]/g, '');
  if (letters.length < 3) return true; // symbols, "Rs", "kr", "zł", "US$"
  return letters === letters.toUpperCase();
}

function plausible(value: number, currency: string, period: StoredSalaryPeriod): boolean {
  const usd = value / (UNITS_PER_USD[currency] ?? 1);
  const [low, high] = PLAUSIBLE_USD[period];
  return usd >= low && usd <= high;
}

export interface SalaryTextOptions {
  /** Free text (a description): demand salary wording around the figure. */
  strict: boolean;
  /** The job's countries, used to read a bare "$" or "kr". */
  countries?: string[];
  /** Internships pay a stipend, so "stipend" counts as salary wording. */
  intern?: boolean;
}

/** First salary found in the text, or null. */
export function parseSalaryText(text: string, options: SalaryTextOptions): SalaryResult | null {
  const countries = options.countries ?? [];
  for (const m of text.matchAll(AMOUNT)) {
    const start = m.index;
    // Groups: currency before, number, unit and currency after, for each end of a range.
    const [, cur1, num1, suf1, cur1After, cur2, num2, suf2, cur2After] = m;
    if (!num1) continue;

    let end = start + m[0].length;
    let m1 = multiplier(suf1);
    let m2 = multiplier(suf2);
    if (m1.times === 0 || m2.times === 0) continue;

    let a = parseNumber(num1);
    let b: number | null = num2 ? parseNumber(num2) : null;
    // "$120-150k", "12-18 LPA": the unit on one end of the range covers the other.
    if (b !== null && !suf1 && suf2 && a < 1000) m1 = m2;
    if (b !== null && suf1 && !suf2 && b < 1000) m2 = m1;
    a *= m1.times;
    if (b !== null) b *= m2.times;

    let stated = [cur2After, cur1After, cur1, cur2].filter((c): c is string => !!c);
    if (b !== null && (b < a || b > a * 10)) {
      // "$50,000 and 4 weeks": the second number is not the top of a range.
      if (cur2 || suf2 || cur2After) continue;
      b = null;
      stated = [cur1After, cur1].filter((c): c is string => !!c);
      end = m.indices?.[4]?.[1] ?? m.indices?.[3]?.[1] ?? m.indices?.[2]?.[1] ?? end;
    }

    // Currency codes are upper case ("USD"); "try 50,000 requests" is not Turkish lira.
    if (stated.some((c) => !isCurrencyToken(c))) continue;

    const after = text.slice(end, end + 48);
    const farBefore = text.slice(Math.max(0, start - PERIOD_LOOKBACK), start);
    const before = farBefore.slice(-160);
    // Words that disqualify a figure only count inside its own sentence.
    const lineBefore = (
      before
        .slice(before.lastIndexOf('\n') + 1)
        .split(/[.!?;]\s/)
        .pop() ?? ''
    ).slice(-60);
    const lineAfter = after.split('\n')[0] ?? '';

    // Currency: a code beats a bare symbol ("$100k CAD").
    const codeAfter = new RegExp(String.raw`^\s*\(?(${CODES})\)?(?![A-Za-z])`, 'i').exec(after);
    if (codeAfter?.[1]) stated.unshift(codeAfter[1]);
    const coded = stated.find((c) => /[A-Za-z]{3}/.test(c) && currencyFromToken(c, countries));
    let currency = coded
      ? currencyFromToken(coded, countries)
      : stated[0]
        ? currencyFromToken(stated[0], countries)
        : null;
    const inrUnits = m1.inr || m2.inr;
    if (!currency && inrUnits && stated.length === 0) currency = 'INR';
    if (!currency) continue;
    if (inrUnits && currency !== 'INR') continue;

    // Period: stated after the figure, else in the words before it, else from the size.
    const lpa = /lpa/i.test(`${suf1 ?? ''}${suf2 ?? ''}`) || /^\s*(?:lpa|ctc)\b/i.test(after);
    const afterPeriod = PERIOD_AFTER.exec(lineAfter);
    const periodWord = afterPeriod?.[1] ?? afterPeriod?.[2] ?? afterPeriod?.[3];
    let period: AnyPeriod | null = lpa
      ? 'year'
      : periodWord
        ? normalisePeriodWord(periodWord)
        : null;
    const explicitPeriod = period !== null;
    if (!period) period = periodBefore(farBefore);
    if (!period) {
      const top = (b ?? a) / (UNITS_PER_USD[currency] ?? 1);
      if (inrUnits || top >= YEARLY_WITHOUT_PERIOD_USD) period = 'year';
    }
    if (!period) continue;

    if (NEGATIVE_AFTER.test(lineAfter)) continue;
    if (options.strict) {
      // "Rs 6 lakh per annum" says salary by itself, as "6 LPA" does.
      const wording =
        lpa ||
        (inrUnits && explicitPeriod) ||
        POSITIVE.test(before) ||
        WORDING_AFTER.test(lineAfter) ||
        (!!options.intern && /stipend/i.test(before));
      // Without salary wording, only a range with a period ("$120k - $150k per year") or an
      // hourly rate stands on its own; "up to $10,000 per year" is usually a benefit.
      if (!wording && !(explicitPeriod && (b !== null || period === 'hour'))) continue;
      const negative = options.intern
        ? NEGATIVE_BEFORE.test(lineBefore)
        : NEGATIVE_BEFORE.test(lineBefore) || /stipend/i.test(lineBefore);
      if (negative) continue;
    }

    let min: number | null = a;
    let max: number | null = b ?? a;
    if (b === null) {
      const lead = before.slice(-24);
      if (/(?:up to|max(?:imum)?(?: of)?|bis zu)\s*$/i.test(lead)) min = null;
      else if (
        /(?:from|starting (?:at|from)|min(?:imum)?(?: of)?|at least|ab)\s*$/i.test(lead) ||
        /^\s?\+/.test(after)
      ) {
        max = null;
      }
    }

    const stored = toStoredPeriod(min, max, period);
    // "up to $2,000 annually" or "up to 10 EUR a day" in a description is a benefit cap,
    // not a salary: a small figure with only an upper bound is skipped.
    if (
      options.strict &&
      stored.min === null &&
      stored.max !== null &&
      stored.max / (UNITS_PER_USD[currency] ?? 1) < BENEFIT_CAP_USD[stored.period]
    ) {
      continue;
    }
    const check = stored.max ?? stored.min;
    if (check === null || !plausible(check, currency, stored.period)) continue;
    if (stored.min !== null && !plausible(stored.min, currency, stored.period)) continue;

    const shown = `${m[0]}${afterPeriod && !lpa ? afterPeriod[0] : ''}`.replace(/\s+/g, ' ').trim();
    return { ...stored, currency, text: shown };
  }
  return null;
}

function cleanAmount(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Salary for a job: the source's structured fields, else its salary text, else the description. */
export function resolveSalary(
  raw: Pick<RawJob, 'salaryMin' | 'salaryMax' | 'salaryCurrency' | 'salaryPeriod' | 'salaryText'>,
  descriptionText: string,
  countries: string[],
  intern = false,
): SalaryResult {
  const salaryText = raw.salaryText?.trim() || null;
  const fromText = salaryText ? parseSalaryText(salaryText, { strict: false, countries }) : null;

  let min = cleanAmount(raw.salaryMin);
  let max = cleanAmount(raw.salaryMax);
  if (min !== null || max !== null) {
    if (min !== null && max !== null && min > max) [min, max] = [max, min];
    const code = raw.salaryCurrency?.trim() ?? '';
    const currency =
      (code ? currencyFromToken(code, countries) : null) ??
      (/^[A-Za-z]{3}$/.test(code) ? code.toUpperCase() : null) ??
      fromText?.currency ??
      null;

    let period: AnyPeriod | null = raw.salaryPeriod ?? null;
    if (!period && salaryText) {
      const word = PERIOD_ANYWHERE.exec(salaryText);
      const found = word?.[1] ?? word?.[2] ?? word?.[3];
      if (found) period = normalisePeriodWord(found);
    }
    if (!period && currency) {
      const top = (max ?? min ?? 0) / (UNITS_PER_USD[currency] ?? 1);
      if (top >= YEARLY_WITHOUT_PERIOD_USD) period = 'year';
    }
    if (!period) return { min, max, currency, period: null, text: salaryText };
    return { ...toStoredPeriod(min, max, period), currency, text: salaryText };
  }

  if (fromText) return { ...fromText, text: salaryText };
  const found = parseSalaryText(descriptionText, { strict: true, countries, intern });
  return found ?? { ...NO_SALARY, text: salaryText };
}
