// `pnpm worker score`: the target rules decide which open jobs are worth a model call, the
// scoring prompt rates those, and scores of 70 or more become queued applications.
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  annualUsd,
  applications,
  companies,
  jobs,
  llmCache,
  llmCacheSet,
  type Company,
  type Db,
  type Job,
} from '@branchroles/db';
import type { ClaudeClient } from './claude-types';
import {
  defaultLog,
  excerpt,
  profileBlock,
  scoringProfileHash,
  stableStringify,
  type Log,
} from './context';
import { experienceFits, type Candidate, type TargetRules } from './profile';
import { loadProfile } from './profile-store';

export const DEFAULT_MIN_SCORE = 70;
const REMOTE_SCOPES_REMOTE = ['worldwide', 'region', 'country'];

export type RuleJob = Pick<
  Job,
  | 'title'
  | 'salaryMin'
  | 'salaryMax'
  | 'salaryCurrency'
  | 'salaryPeriod'
  | 'remoteScope'
  | 'minYears'
  | 'maxYears'
>;
export type RuleCompany = Pick<Company, 'name' | 'slug'>;
export type FailedRule = 'role' | 'avoid_company' | 'salary' | 'remote' | 'experience';

export function isRemoteJob(job: Pick<Job, 'remoteScope'>): boolean {
  return REMOTE_SCOPES_REMOTE.includes(job.remoteScope);
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter((w) => w !== '');
}

/** A role keyword matches when every one of its words appears in the title, in any order. */
function titleMatchesRole(title: string, role: string): boolean {
  const titleWords = new Set(words(title));
  const roleWords = words(role);
  return roleWords.length > 0 && roleWords.every((w) => titleWords.has(w));
}

const plainName = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** The first target rule the job fails, or null when it passes all of them. Pure. */
export function failedTargetRule(
  job: RuleJob,
  company: RuleCompany,
  targets: TargetRules,
  candidate: Pick<Candidate, 'yearsOfExperience'>,
): FailedRule | null {
  if (
    targets.roles.length > 0 &&
    !targets.roles.some((role) => titleMatchesRole(job.title, role))
  ) {
    return 'role';
  }

  const names = [plainName(company.name), plainName(company.slug)];
  if (
    targets.avoidCompanies.some(
      (avoid) => plainName(avoid) !== '' && names.includes(plainName(avoid)),
    )
  ) {
    return 'avoid_company';
  }

  // Compare the top of the stated range with the minimum. No stated salary, or a currency
  // that cannot be converted, passes: most postings state none.
  const stated = job.salaryMax ?? job.salaryMin;
  if (targets.minSalary !== undefined && stated !== null && job.salaryCurrency) {
    const offered = annualUsd(stated, job.salaryCurrency, job.salaryPeriod);
    const wanted = annualUsd(targets.minSalary, targets.salaryCurrency, 'year');
    if (offered !== null && wanted !== null && offered < wanted) return 'salary';
  }

  // 'remote' needs a job known to be remote; 'onsite' excludes only jobs known to be remote.
  if (targets.remote === 'remote' && !isRemoteJob(job)) return 'remote';
  if (targets.remote === 'onsite' && isRemoteJob(job)) return 'remote';

  if (!experienceFits(candidate.yearsOfExperience, job.minYears, job.maxYears)) return 'experience';
  return null;
}

/** The pure pre-filter. The city/distance rule needs the database: see jobsNearCities(). */
export function passesTargetRules(
  job: RuleJob,
  company: RuleCompany,
  targets: TargetRules,
  candidate: Pick<Candidate, 'yearsOfExperience'>,
): boolean {
  return failedTargetRule(job, company, targets, candidate) === null;
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const idList = (ids: number[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

/** Of the given jobs, those with a geocoded location within `distanceKm` of one of the cities. */
export async function jobsNearCities(
  db: Db,
  jobIds: number[],
  cityIds: number[],
  distanceKm: number,
): Promise<Set<number>> {
  const near = new Set<number>();
  if (cityIds.length === 0) return near;
  for (const batch of chunks(jobIds, 1000)) {
    const rows = await db.execute<{ job_id: string | number }>(sql`
      select distinct l.job_id
      from job_locations l
      join cities c on c.id in (${idList(cityIds)})
      where l.job_id in (${idList(batch)})
        and l.point is not null
        and ST_DWithin(l.point, c.point, ${distanceKm * 1000})`);
    for (const row of rows) near.add(Number(row.job_id));
  }
  return near;
}

export const scoreSchema = z.object({
  score: z.number().int().min(0).max(100),
  reasons: z.array(z.string()),
  missing: z.array(z.string()),
});
export type ScoreResult = z.infer<typeof scoreSchema>;

const SCORING_SYSTEM = `You rate how well one job posting fits one candidate, for the candidate's own private job search.

Return:
- score: an integer from 0 to 100.
  85 to 100: the profile shows nearly every stated requirement and the role matches the target rules.
  70 to 84: a good fit worth applying to, with small gaps.
  40 to 69: partial fit, important requirements are not shown in the profile.
  0 to 39: poor fit, or the posting conflicts with the target rules.
- reasons: up to four short reasons for the score, each naming a concrete requirement and the profile fact that meets it.
- missing: requirements the posting states that the profile does not show. Empty when there are none.

Use only what is written in the candidate profile. Do not assume a skill, a tool or experience that is not written there. Do not reward or punish anything unrelated to the work.`;

type ScoringJob = Pick<
  Job,
  | 'id'
  | 'title'
  | 'descriptionText'
  | 'locationText'
  | 'countries'
  | 'remoteScope'
  | 'seniority'
  | 'salaryMin'
  | 'salaryMax'
  | 'salaryCurrency'
  | 'salaryPeriod'
  | 'salaryText'
  | 'minYears'
  | 'maxYears'
  | 'techTags'
>;

function salaryLine(job: ScoringJob): string {
  if (job.salaryText) return job.salaryText;
  if (job.salaryMin === null && job.salaryMax === null) return 'not stated';
  const range = [job.salaryMin, job.salaryMax].filter((n) => n !== null).join(' to ');
  return `${range} ${job.salaryCurrency ?? ''} per ${job.salaryPeriod ?? 'year'}`.trim();
}

export function scoringUserText(job: ScoringJob, companyName: string): string {
  const experience =
    job.minYears === null && job.maxYears === null
      ? 'not stated'
      : `${job.minYears ?? 0} to ${job.maxYears ?? 'any'} years`;
  return [
    'JOB POSTING',
    `Title: ${job.title}`,
    `Company: ${companyName}`,
    `Location: ${job.locationText ?? 'not stated'} (remote scope: ${job.remoteScope}; countries: ${job.countries.join(', ') || 'not stated'})`,
    `Seniority: ${job.seniority ?? 'not stated'}`,
    `Experience asked: ${experience}`,
    `Salary: ${salaryLine(job)}`,
    `Skills tagged: ${job.techTags.join(', ') || 'none'}`,
    `Description: ${excerpt(job.descriptionText, 6000)}`,
  ].join('\n');
}

export interface ScoringOptions {
  /** Most model calls to make in this run. No limit when omitted. */
  limit?: number;
  /** Scores at or above this become queued applications. Default 70. */
  minScore?: number;
  log?: Log;
}

export interface ScoringSummary {
  /** Open, canonical jobs of non-opted-out companies that have no application yet. */
  considered: number;
  /** Of those, the ones that pass the target rules, the experience range and the distance rule. */
  passedRules: number;
  /** Model calls made in this run (cached results are not counted). */
  scored: number;
  queued: number;
}

export async function runScoring(
  db: Db,
  claude: ClaudeClient,
  options: ScoringOptions = {},
): Promise<ScoringSummary> {
  const minScore = options.minScore ?? DEFAULT_MIN_SCORE;
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  const log = options.log ?? defaultLog;

  const stored = await loadProfile(db);
  if (!stored) throw new Error('No profile saved yet: fill in /profile before scoring jobs.');
  const { profile: candidate, targets } = stored.data;

  const candidates = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      salaryMin: jobs.salaryMin,
      salaryMax: jobs.salaryMax,
      salaryCurrency: jobs.salaryCurrency,
      salaryPeriod: jobs.salaryPeriod,
      remoteScope: jobs.remoteScope,
      minYears: jobs.minYears,
      maxYears: jobs.maxYears,
      contentHash: jobs.contentHash,
      companyName: companies.name,
      companySlug: companies.slug,
    })
    .from(jobs)
    .innerJoin(companies, eq(companies.id, jobs.companyId))
    .leftJoin(applications, eq(applications.jobId, jobs.id))
    .where(
      and(
        isNull(jobs.closedAt),
        isNull(jobs.canonicalJobId),
        eq(companies.optOut, false),
        isNull(applications.id),
      ),
    )
    .orderBy(sql`${jobs.postedAt} desc nulls last`, desc(jobs.id));

  let passing = candidates.filter((job) =>
    passesTargetRules(job, { name: job.companyName, slug: job.companySlug }, targets, candidate),
  );

  // Distance applies to office and hybrid jobs only; remote jobs skip it.
  if (targets.cityIds.length > 0) {
    const local = passing.filter((job) => !isRemoteJob(job)).map((job) => job.id);
    const near = await jobsNearCities(db, local, targets.cityIds, targets.distanceKm);
    passing = passing.filter((job) => isRemoteJob(job) || near.has(job.id));
  }

  // Results below the threshold are remembered per (job content, profile), so an unchanged job
  // is not sent to the model again on every run.
  const profileHash = scoringProfileHash(stored.data);
  const cacheKey = (contentHash: string) => `${contentHash}:${profileHash}`;
  const remembered = new Map<string, ScoreResult>();
  for (const batch of chunks(passing, 1000)) {
    const rows = await db
      .select({ key: llmCache.key, value: llmCache.value })
      .from(llmCache)
      .where(
        and(
          eq(llmCache.kind, 'score'),
          inArray(
            llmCache.key,
            batch.map((job) => cacheKey(job.contentHash)),
          ),
        ),
      );
    for (const row of rows) {
      const parsed = scoreSchema.safeParse(row.value);
      if (parsed.success) remembered.set(row.key, parsed.data);
    }
  }

  const context = [
    `${profileBlock(candidate)}\n\nTARGET RULES (what the candidate is looking for)\n${stableStringify(targets, 2)}`,
  ];
  const summary: ScoringSummary = {
    considered: candidates.length,
    passedRules: passing.length,
    scored: 0,
    queued: 0,
  };

  for (const candidateJob of passing) {
    const key = cacheKey(candidateJob.contentHash);
    let result = remembered.get(key);
    if (!result) {
      if (summary.scored >= limit) break;
      try {
        const [job] = await db
          .select({
            id: jobs.id,
            title: jobs.title,
            descriptionText: jobs.descriptionText,
            locationText: jobs.locationText,
            countries: jobs.countries,
            remoteScope: jobs.remoteScope,
            seniority: jobs.seniority,
            salaryMin: jobs.salaryMin,
            salaryMax: jobs.salaryMax,
            salaryCurrency: jobs.salaryCurrency,
            salaryPeriod: jobs.salaryPeriod,
            salaryText: jobs.salaryText,
            minYears: jobs.minYears,
            maxYears: jobs.maxYears,
            techTags: jobs.techTags,
          })
          .from(jobs)
          .where(eq(jobs.id, candidateJob.id));
        if (!job) continue;
        summary.scored += 1;
        result = await claude.structured({
          tier: 'fast',
          system: SCORING_SYSTEM,
          cachedContext: context,
          user: scoringUserText(job, candidateJob.companyName),
          schema: scoreSchema,
        });
        if (result.score < minScore) await llmCacheSet(db, 'score', key, result);
      } catch (error) {
        // One bad job (a refusal, an API error) must not stop the run.
        log(
          `score: job ${candidateJob.id} skipped: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
    }
    if (result.score >= minScore) {
      const inserted = await db
        .insert(applications)
        .values({
          jobId: candidateJob.id,
          score: result.score,
          status: 'queued',
          scoreReasons: { reasons: result.reasons, missing: result.missing },
        })
        .onConflictDoNothing({ target: applications.jobId })
        .returning({ id: applications.id });
      if (inserted.length > 0) summary.queued += 1;
    }
  }
  return summary;
}
