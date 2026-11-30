// Turns the /profile form into ProfileData and validates it with the agent's own schema.
import { profileDataSchema, type ProfileData } from '@branchroles/agent/profile';

export const RESUME_MAX_BYTES = 5 * 1024 * 1024;

/** What the form shows: every field as the text the user typed. */
export interface ProfileFormValues {
  fullName: string;
  email: string;
  phone: string;
  headline: string;
  yearsOfExperience: string;
  skills: string;
  projects: { name: string; summary: string; url: string }[];
  linkedin: string;
  github: string;
  portfolio: string;
  otherLinks: string;
  noticePeriod: string;
  currentSalary: string;
  expectedSalary: string;
  workAuthorisation: string;
  locations: string;
  country: string;
  roles: string;
  minSalary: string;
  salaryCurrency: string;
  cityIds: number[];
  distanceKm: string;
  remote: string;
  avoidCompanies: string;
  sampleEmails: string[];
}

export type FieldErrors = Record<string, string>;

function text(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === 'string' ? value.trim() : '';
}

function all(form: FormData, key: string): string[] {
  return form.getAll(key).map((v) => (typeof v === 'string' ? v : ''));
}

function lines(value: string, alsoCommas = false): string[] {
  const parts = value.split(alsoCommas ? /[\n,]/ : /\n/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const item = part.trim();
    if (!item || seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    out.push(item);
  }
  return out;
}

export function readProfileForm(form: FormData): ProfileFormValues {
  const names = all(form, 'project_name');
  const summaries = all(form, 'project_summary');
  const urls = all(form, 'project_url');
  const projects = names
    .map((name, i) => ({
      name: name.trim(),
      summary: (summaries[i] ?? '').trim(),
      url: (urls[i] ?? '').trim(),
    }))
    .filter((p) => p.name || p.summary || p.url);
  return {
    fullName: text(form, 'fullName'),
    email: text(form, 'email'),
    phone: text(form, 'phone'),
    headline: text(form, 'headline'),
    yearsOfExperience: text(form, 'yearsOfExperience'),
    skills: text(form, 'skills'),
    projects,
    linkedin: text(form, 'linkedin'),
    github: text(form, 'github'),
    portfolio: text(form, 'portfolio'),
    otherLinks: text(form, 'otherLinks'),
    noticePeriod: text(form, 'noticePeriod'),
    currentSalary: text(form, 'currentSalary'),
    expectedSalary: text(form, 'expectedSalary'),
    workAuthorisation: text(form, 'workAuthorisation'),
    locations: text(form, 'locations'),
    country: text(form, 'country').toUpperCase(),
    roles: text(form, 'roles'),
    minSalary: text(form, 'minSalary'),
    salaryCurrency: text(form, 'salaryCurrency').toUpperCase() || 'INR',
    cityIds: all(form, 'cityId')
      .map((v) => Number(v))
      .filter((n) => Number.isSafeInteger(n) && n > 0),
    distanceKm: text(form, 'distanceKm'),
    remote: text(form, 'remote') || 'any',
    avoidCompanies: text(form, 'avoidCompanies'),
    sampleEmails: all(form, 'sampleEmail')
      .map((v) => v.trim())
      .slice(0, 3),
  };
}

function numberOrUndefined(value: string): number | undefined {
  if (value === '') return undefined;
  const n = Number(value.replace(/,/g, ''));
  return Number.isFinite(n) ? n : Number.NaN;
}

const FRIENDLY: Record<string, string> = {
  'profile.fullName': 'Enter your full name.',
  'profile.email': 'Enter a valid email address.',
  'profile.yearsOfExperience': 'Enter your years of experience, between 0 and 60.',
  'profile.country': 'Use the two-letter country code, for example IN.',
  'targets.minSalary': 'Enter a number, or leave it empty.',
  'targets.salaryCurrency': 'Choose a currency.',
  'targets.distanceKm': 'Enter a distance between 1 and 500 km.',
  'targets.remote': 'Choose remote, on-site or any.',
};

export type ProfileFormResult =
  | { ok: true; data: ProfileData }
  | { ok: false; errors: FieldErrors };

/**
 * Validates the form with profileDataSchema. Answers saved from the queue (extraFacts) are not
 * edited on the form, so the stored ones are carried over.
 */
export function validateProfileForm(
  values: ProfileFormValues,
  extraFacts: { question: string; answer: string }[] = [],
): ProfileFormResult {
  const raw = {
    profile: {
      fullName: values.fullName,
      email: values.email,
      phone: values.phone,
      headline: values.headline,
      yearsOfExperience: numberOrUndefined(values.yearsOfExperience),
      skills: lines(values.skills, true),
      projects: values.projects,
      links: {
        linkedin: values.linkedin,
        github: values.github,
        portfolio: values.portfolio,
        other: lines(values.otherLinks),
      },
      noticePeriod: values.noticePeriod,
      currentSalary: values.currentSalary,
      expectedSalary: values.expectedSalary,
      workAuthorisation: values.workAuthorisation,
      locations: lines(values.locations),
      country: values.country || undefined,
      extraFacts,
    },
    targets: {
      roles: lines(values.roles, true),
      minSalary: numberOrUndefined(values.minSalary),
      salaryCurrency: values.salaryCurrency,
      cityIds: [...new Set(values.cityIds)],
      distanceKm: numberOrUndefined(values.distanceKm),
      remote: values.remote,
      avoidCompanies: lines(values.avoidCompanies),
    },
    sampleEmails: values.sampleEmails.filter((email) => email !== ''),
  };
  const parsed = profileDataSchema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: FieldErrors = {};
  for (const issue of parsed.error.issues) {
    const path = issue.path.map(String).join('.');
    if (errors[path]) continue;
    errors[path] = FRIENDLY[path] ?? issue.message;
  }
  return { ok: false, errors };
}

/** The stored profile as form text, or an empty form. */
export function profileToFormValues(data: ProfileData | null): ProfileFormValues {
  const p = data?.profile;
  const t = data?.targets;
  return {
    fullName: p?.fullName ?? '',
    email: p?.email ?? '',
    phone: p?.phone ?? '',
    headline: p?.headline ?? '',
    yearsOfExperience: p ? String(p.yearsOfExperience) : '',
    skills: (p?.skills ?? []).join(', '),
    projects: (p?.projects ?? []).map((x) => ({ name: x.name, summary: x.summary, url: x.url })),
    linkedin: p?.links.linkedin ?? '',
    github: p?.links.github ?? '',
    portfolio: p?.links.portfolio ?? '',
    otherLinks: (p?.links.other ?? []).join('\n'),
    noticePeriod: p?.noticePeriod ?? '',
    currentSalary: p?.currentSalary ?? '',
    expectedSalary: p?.expectedSalary ?? '',
    workAuthorisation: p?.workAuthorisation ?? '',
    locations: (p?.locations ?? []).join('\n'),
    country: p?.country ?? '',
    roles: (t?.roles ?? []).join(', '),
    minSalary: t?.minSalary !== undefined ? String(t.minSalary) : '',
    salaryCurrency: t?.salaryCurrency ?? 'INR',
    cityIds: t?.cityIds ?? [],
    distanceKm: String(t?.distanceKm ?? 25),
    remote: t?.remote ?? 'any',
    avoidCompanies: (t?.avoidCompanies ?? []).join('\n'),
    sampleEmails: [0, 1, 2].map((i) => data?.sampleEmails[i] ?? ''),
  };
}

/** Checks an uploaded resume: a real PDF, 5 MB at most. Returns an error message or null. */
export function checkResume(file: { type: string; size: number }, head: Uint8Array): string | null {
  if (file.type !== 'application/pdf') return 'The resume must be a PDF file.';
  if (file.size > RESUME_MAX_BYTES) return 'The resume must be 5 MB or smaller.';
  const magic = String.fromCharCode(...head.slice(0, 5));
  if (magic !== '%PDF-') return 'That file does not look like a PDF.';
  return null;
}
