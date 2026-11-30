// The one-time inputs the apply agent works from (docs/GUIDE.md "What it needs from you, once").
// Stored as the `data` jsonb of the single `profile` row. The agent may state only facts that
// are present here: it never invents experience.
import { z } from 'zod';

export const projectSchema = z.object({
  name: z.string().min(1),
  /** What you did and the result, with numbers. */
  summary: z.string().min(1),
  url: z.string().optional().default(''),
});

export const candidateSchema = z.object({
  fullName: z.string().min(1),
  email: z.email(),
  phone: z.string().optional().default(''),
  headline: z.string().optional().default(''),
  yearsOfExperience: z.number().min(0).max(60),
  skills: z.array(z.string()).default([]),
  projects: z.array(projectSchema).default([]),
  links: z
    .object({
      linkedin: z.string().optional().default(''),
      github: z.string().optional().default(''),
      portfolio: z.string().optional().default(''),
      other: z.array(z.string()).optional().default([]),
    })
    .default({ linkedin: '', github: '', portfolio: '', other: [] }),
  noticePeriod: z.string().optional().default(''),
  currentSalary: z.string().optional().default(''),
  expectedSalary: z.string().optional().default(''),
  workAuthorisation: z.string().optional().default(''),
  /** Where you are and where you would work, e.g. ['Bengaluru', 'Remote']. */
  locations: z.array(z.string()).default([]),
  /** Country you live in, ISO 3166-1 alpha-2. */
  country: z.string().length(2).optional(),
  /** Answers you gave to form questions the profile could not answer. Reused next time. */
  extraFacts: z.array(z.object({ question: z.string(), answer: z.string() })).default([]),
});

export const targetRulesSchema = z.object({
  /** Role keywords a job title must match at least one of. Empty = any role. */
  roles: z.array(z.string()).default([]),
  /** Minimum annual salary, in `salaryCurrency`. Jobs that state no salary still pass. */
  minSalary: z.number().min(0).optional(),
  salaryCurrency: z.string().length(3).default('INR'),
  /** GeoNames ids of acceptable cities. */
  cityIds: z.array(z.number()).default([]),
  distanceKm: z.number().min(1).max(500).default(25),
  /** 'remote' = remote only, 'onsite' = office or hybrid near the cities, 'any' = both. */
  remote: z.enum(['remote', 'onsite', 'any']).default('any'),
  /** Company names or slugs never to contact. */
  avoidCompanies: z.array(z.string()).default([]),
});

export const profileDataSchema = z.object({
  profile: candidateSchema,
  targets: targetRulesSchema,
  /** Three emails you have written and liked. They set the voice of the drafts. */
  sampleEmails: z.array(z.string()).max(5).default([]),
});

export type Project = z.infer<typeof projectSchema>;
export type Candidate = z.infer<typeof candidateSchema>;
export type TargetRules = z.infer<typeof targetRulesSchema>;
export type ProfileData = z.infer<typeof profileDataSchema>;

/** The experience filter: your years must fall inside the job's range, with one year of stretch upward. */
export function experienceFits(
  years: number,
  minYears: number | null,
  maxYears: number | null,
): boolean {
  if (minYears !== null && years + 1 < minYears) return false;
  if (maxYears !== null && years > maxYears) return false;
  return true;
}
