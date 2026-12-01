// What each form field is asking for. Standard fields are mapped once per platform by field
// name; a label matcher catches the rest. Everything decided here is decided in code: the
// model only ever sees fields classified as 'custom'.
import type { FormField, Platform } from './types';

export type StandardKind =
  | 'fullName'
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'phone'
  | 'resume'
  | 'linkedin'
  | 'github'
  | 'portfolio'
  | 'currentCompany'
  | 'location'
  /** Optional free-text extras (cover letter, "anything else"): left blank unless required. */
  | 'optionalExtra';

/** Questions that must be answered from the matching profile field, never by the model. */
export type TruthfulKind =
  | 'workAuthorisation'
  | 'expectedSalary'
  | 'currentSalary'
  | 'noticePeriod'
  | 'totalExperience'
  /** Years with one named skill or tool: the profile has no field for it, so a human answers. */
  | 'specificExperience';

export type FieldClass =
  | { kind: 'standard'; standard: StandardKind }
  | { kind: 'truthful'; truthful: TruthfulKind }
  | { kind: 'eeo' }
  | { kind: 'privacy' }
  | { kind: 'custom' };

type NameMap = Array<[RegExp, StandardKind]>;

// Field names (or ids) of the standard fields on each platform's hosted application form.
// Written from knowledge of these forms; not verified against live pages.
const PLATFORM_FIELDS: Record<Platform, NameMap> = {
  greenhouse: [
    [/^(job_application\[)?first_name\]?$/, 'firstName'],
    [/^(job_application\[)?last_name\]?$/, 'lastName'],
    [/^(job_application\[)?email\]?$/, 'email'],
    [/^(job_application\[)?phone\]?$/, 'phone'],
    [/^(job_application\[)?resume\]?$/, 'resume'],
    [/^(job_application\[)?(location|candidate-location)\]?$/, 'location'],
    [
      /^(job_application\[)?(cover_letter|cover_letter_text|resume_text|preferred_name)\]?$/,
      'optionalExtra',
    ],
  ],
  lever: [
    [/^name$/, 'fullName'],
    [/^email$/, 'email'],
    [/^phone$/, 'phone'],
    [/^org$/, 'currentCompany'],
    [/^location$/, 'location'],
    [/^resume$/, 'resume'],
    [/^urls\[linkedin\]$/i, 'linkedin'],
    [/^urls\[github\]$/i, 'github'],
    [/^urls\[(portfolio|website|other)\]$/i, 'portfolio'],
    [/^comments$/, 'optionalExtra'],
  ],
  ashby: [
    [/^_systemfield_name$/, 'fullName'],
    [/^_systemfield_email$/, 'email'],
    [/^_systemfield_phone$/, 'phone'],
    [/^_systemfield_resume$/, 'resume'],
    [/^_systemfield_location$/, 'location'],
  ],
  workable: [
    [/^firstname$/, 'firstName'],
    [/^lastname$/, 'lastName'],
    [/^email$/, 'email'],
    [/^phone$/, 'phone'],
    [/^resume$/, 'resume'],
    [/^address$/, 'location'],
    [/^(headline|summary|cover_letter)$/, 'optionalExtra'],
  ],
};

// Fallback for fields the platform map misses. Anchored and short on purpose: a long custom
// question that merely mentions "name" or "email" must not be taken for the standard field.
const LABEL_FIELDS: NameMap = [
  [/^(full|legal|your|your full|full legal) name$|^name$/, 'fullName'],
  [/^(first|given) name$/, 'firstName'],
  [/^(last|family) name$|^surname$/, 'lastName'],
  [/^(e-?mail|email address|e-mail address|your email)$/, 'email'],
  [/^(phone|mobile|telephone|contact|cell)( phone)?( number| no\.?)?$/, 'phone'],
  [/^(resume|cv|resume\/cv|cv\/resume|resume or cv|curriculum vitae)( upload)?$/, 'resume'],
  [/^linkedin( profile)?( url| link)?$/, 'linkedin'],
  [/^github( profile)?( url| link)?$/, 'github'],
  [
    /^(portfolio|website|personal website|personal site)( url| link)?$|^portfolio\/website$/,
    'portfolio',
  ],
  [
    /^current (company|employer|organi[sz]ation)( name)?$|^(company|employer)( name)?$/,
    'currentCompany',
  ],
  [
    /^(current )?(location|city)( \(city\))?$|^where are you (currently )?(located|based)$/,
    'location',
  ],
  [/^cover letter$|^additional information$/, 'optionalExtra'],
];

const EEO =
  /\b(gender|sex|race|racial|ethnic|ethnicity|hispanic|latino|veteran|disabilit(y|ies)|sexual orientation|transgender|pronouns?|lgbtq?\+?|demographic|self[- ]identif\w*)\b/i;
const EEO_NAME = /^eeo\[|(^|[[_-])(gender|race|ethnicity|veteran_status|disability_status)\]?$/i;

const WORK_AUTH =
  /authori[sz](ed|ation) to work|work authori[sz]ation|(legally|lawfully) (authori[sz]ed|entitled|eligible|permitted|able)|right to work|eligib(le|ility) to work|work (permit|visa|status)|\bvisa\b|sponsor|immigration|citizenship status/i;
const SALARY =
  /salary|compensation|\bctc\b|remuneration|\bpay (expectation|range|requirement)|expected pay|desired pay|\bwage/i;
const NOTICE =
  /notice period|notice do you|how (soon|quickly) (can|could) you (start|join)|when (can|could) you (start|join)|earliest (possible )?(start|joining)|available to start|availability to (start|join)|start date|joining date/i;
const YEARS = /\byears?\b|\byrs?\b/i;
const EXPERIENCE = /experience|worked|working|professional/i;
// "years of experience with Kubernetes" is not the total the profile holds.
const TOTAL_EXPERIENCE =
  /^(how many |number of |total )?(years?|yrs?) of (total |overall |professional |relevant |work |working |industry |full[- ]time )*(work )?experience( do you have| have you( got)?)?( in total| overall)?$|^total (work |professional )?experience( \((in )?years\))?$|^(years?|yrs?) of experience$/i;

const PRIVACY =
  /privacy (policy|notice|statement)|data protection|\bgdpr\b|processing of (my|your) (personal )?(data|information)|process my (personal )?(data|information)/i;

/** Lower-cased, single-spaced, without required markers or closing punctuation. */
export function normaliseQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[*✱]/g, '')
    .trim()
    .replace(/[\s?:.!]+$/, '');
}

function truthfulKind(label: string): TruthfulKind | null {
  if (WORK_AUTH.test(label)) return 'workAuthorisation';
  if (SALARY.test(label))
    return /\b(current|present|last|previous)\b/i.test(label) ? 'currentSalary' : 'expectedSalary';
  if (NOTICE.test(label)) return 'noticePeriod';
  if (YEARS.test(label) && EXPERIENCE.test(label)) {
    return TOTAL_EXPERIENCE.test(normaliseQuestion(label))
      ? 'totalExperience'
      : 'specificExperience';
  }
  return null;
}

export function isPrivacyAcknowledgement(label: string): boolean {
  return PRIVACY.test(label);
}

/** What a field is asking for. The order matters: sensitive categories win over convenience. */
export function classifyField(platform: Platform, field: FormField): FieldClass {
  const name = field.name.trim();
  const label = normaliseQuestion(field.label);

  for (const [pattern, standard] of PLATFORM_FIELDS[platform]) {
    if (pattern.test(name)) return { kind: 'standard', standard };
  }
  if (EEO_NAME.test(name) || EEO.test(field.label)) return { kind: 'eeo' };
  const truthful = truthfulKind(field.label);
  if (truthful) return { kind: 'truthful', truthful };
  for (const [pattern, standard] of LABEL_FIELDS) {
    if (pattern.test(label)) return { kind: 'standard', standard };
  }
  if (field.type === 'file' && /resume|\bcv\b|curriculum vitae/i.test(field.label)) {
    return { kind: 'standard', standard: 'resume' };
  }
  if (field.type === 'checkbox' && isPrivacyAcknowledgement(field.label))
    return { kind: 'privacy' };
  return { kind: 'custom' };
}

const DECLINE =
  /declin|prefer not|rather not|do(n't| not) wish|choose not|not to (say|answer|disclose|specify|self[- ]identify)|no answer/i;

/** The "decline to self-identify" style option of a demographic question, if it has one. */
export function declineOption(field: FormField): string | null {
  return field.options.find((option) => DECLINE.test(option.label))?.label ?? null;
}
