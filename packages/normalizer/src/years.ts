// Years of experience ("3+ years", "2 to 5 years") from the description.

export interface YearsResult {
  minYears: number | null;
  maxYears: number | null;
  /** The text talks about years of experience in words the rules cannot turn into numbers. */
  unresolved: boolean;
}

const WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
};
const N = String.raw`(\d{1,2}|${Object.keys(WORDS).join('|')})`;
const YEARS = new RegExp(
  String.raw`(?:\b(at least|a minimum of|minimum of|minimum|min\.?|over|more than|upwards of|up to|less than|under|maximum of|no more than)\s+)?(?<![\w.,$€£₹-])${N}(?:\s*(?:-|–|—|to)\s*${N})?\s*(\+|or more)?\s*(?:years?|yrs?)(?![A-Za-z])['’]?(\s*\+|\s+or more|\s+minimum|\s+(?:and|or) above)?`,
  'gi',
);
const UPPER_BOUND = /^(?:up to|less than|under|maximum of|no more than)$/i;

const EXPERIENCE =
  /experience|\bexp\b|expertise|background|track record|\bwork(?:ed|ing)\b|career|hands-on|practice|in (?:a|an|the) (?:similar|comparable|related|relevant)/i;
// Company age, vesting, parental leave and the like are not a requirement on the candidate.
const NOT_A_REQUIREMENT =
  /\b(?:founded|ago|vest(?:s|ing|ed)?|anniversary|warranty|years? old|year-old|of age|or older|of service|in business|history|leave|sabbatical|tenure|cliff|contract|fixed[- ]term|(?:last|past|next|coming|recent|previous|first)\s+(?:\d+|few|several|two|three|four|five|ten))\b|over the (?:last|past|next|course)/i;
const COMPANY_SUBJECT =
  /\b(?:we|our|company|firm|agency|founded|established|organi[sz]ation|business)\b/i;
const CANDIDATE_SUBJECT =
  /\b(?:looking for|seeking|seek|need|require[sd]?|expect|want|you|your|candidates?|applicants?|ideal(?:ly)?|must|should|hiring|bring|minimum|at least)\b/i;
const OVERALL =
  /overall|total|professional|relevant|industry|work(?:ing)? experience|related experience|post-?(?:qualification|graduat)/i;
const VAGUE =
  /\b(?:several|many|multiple|some|a few|extensive|significant|a number of|a couple of)\s+years\b[^.\n]{0,40}\b(?:experience|background)\b/i;

function toNumber(raw: string): number {
  return WORDS[raw.toLowerCase()] ?? Number(raw);
}

interface Candidate {
  min: number | null;
  max: number | null;
  overall: boolean;
}

export function parseYears(text: string): YearsResult {
  const candidates: Candidate[] = [];

  for (const line of text.split('\n')) {
    for (const m of line.matchAll(YEARS)) {
      const [whole, lead, first, second] = m;
      if (!first) continue;
      const start = m.index;
      const end = start + whole.length;
      const around = line.slice(Math.max(0, start - 60), Math.min(line.length, end + 110));
      if (!EXPERIENCE.test(around)) continue;
      if (NOT_A_REQUIREMENT.test(line.slice(Math.max(0, start - 40), end + 30))) continue;

      // Who the sentence is about: only the words of this sentence before the figure count.
      const before =
        line
          .slice(0, start)
          .split(/[.!?;]\s+/)
          .pop() ?? '';
      const aboutCandidate =
        CANDIDATE_SUBJECT.test(before) || !!lead || /\+|or more|minimum|above/i.test(whole);
      if (COMPANY_SUBJECT.test(before) && !CANDIDATE_SUBJECT.test(before)) continue;

      const a = toNumber(first);
      const b = second ? toNumber(second) : null;
      if (b !== null && b < a) continue;
      // "20 years of experience" is far more often a company's boast than a requirement.
      if (Math.max(a, b ?? 0) > 15 && !aboutCandidate) continue;
      if (Math.max(a, b ?? 0) > 40) continue;

      const overall = OVERALL.test(around);
      if (b !== null) candidates.push({ min: a, max: b, overall });
      else if (lead && UPPER_BOUND.test(lead)) candidates.push({ min: null, max: a, overall });
      else candidates.push({ min: a, max: null, overall });
    }
  }

  // The requirement about overall experience wins; failing that, the first one stated.
  const chosen = candidates.find((c) => c.overall) ?? candidates[0];
  if (chosen) return { minYears: chosen.min, maxYears: chosen.max, unresolved: false };
  return { minYears: null, maxYears: null, unresolved: VAGUE.test(text) };
}
