// Database access for the form filler: the applications row, its job, and the profile row.
import { and, asc, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  applications,
  companies,
  jobs,
  profile,
  type Application,
  type ApplicationStatus,
  type Db,
} from '@branchroles/db';
import { profileDataSchema, type ProfileData } from '../profile';
import { normaliseQuestion } from './fields';
import { ApplicationNotFoundError, ProfileMissingError } from './types';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Queryable = Db | Tx;

/** Statuses from which an approved form may still be submitted. needs_input is deliberately absent. */
export const SUBMITTABLE: ApplicationStatus[] = ['queued', 'approved', 'emailed'];
export const PREPARABLE: ApplicationStatus[] = ['queued', 'approved'];

export interface LoadedApplication {
  application: Application;
  job: { title: string; applyUrl: string; closedAt: Date | null };
  company: string;
}

export async function loadApplication(db: Queryable, id: number): Promise<LoadedApplication> {
  const [row] = await db
    .select({
      application: applications,
      job: { title: jobs.title, applyUrl: jobs.applyUrl, closedAt: jobs.closedAt },
      company: companies.name,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(companies, eq(companies.id, jobs.companyId))
    .where(eq(applications.id, id));
  if (!row) throw new ApplicationNotFoundError(id);
  return row;
}

export async function updateApplication(
  db: Queryable,
  id: number,
  values: Partial<typeof applications.$inferInsert>,
): Promise<void> {
  await db
    .update(applications)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(applications.id, id));
}

const answersSchema = z.record(z.string(), z.string());

/** applications.form_answers as question -> answer; empty when nothing usable is stored. */
export function readFormAnswers(value: unknown): Record<string, string> {
  const parsed = answersSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

export interface LoadedProfile {
  data: ProfileData;
  resumePath: string;
}

export async function loadProfile(db: Queryable): Promise<LoadedProfile> {
  const [row] = await db.select().from(profile).where(eq(profile.id, 1));
  if (!row) throw new ProfileMissingError();
  return { data: profileDataSchema.parse(row.data), resumePath: row.resumePath };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Appends an answer the owner gave to profile.data.profile.extraFacts, replacing an earlier
 * answer to the same question. The rest of the stored JSON is written back untouched.
 */
export async function appendExtraFact(
  db: Queryable,
  question: string,
  answer: string,
): Promise<void> {
  const [row] = await db.select().from(profile).where(eq(profile.id, 1));
  if (!row) throw new ProfileMissingError();
  const parsed = profileDataSchema.parse(row.data);
  const wanted = normaliseQuestion(question);
  const extraFacts = [
    ...parsed.profile.extraFacts.filter((fact) => normaliseQuestion(fact.question) !== wanted),
    { question, answer },
  ];
  const raw = isRecord(row.data) ? row.data : {};
  const rawCandidate = isRecord(raw.profile) ? raw.profile : {};
  await db
    .update(profile)
    .set({ data: { ...raw, profile: { ...rawCandidate, extraFacts } }, updatedAt: new Date() })
    .where(eq(profile.id, 1));
}

/** Approved, reviewed forms waiting to be submitted, best score first. */
export async function listSubmitCandidates(db: Queryable): Promise<number[]> {
  const rows = await db
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.formApproved, true),
        isNotNull(applications.formScreenshotPath),
        inArray(applications.status, SUBMITTABLE),
      ),
    )
    .orderBy(desc(applications.score), asc(applications.id));
  return rows.map((row) => row.id);
}

/** Applications with no filled form yet whose job is still open, best score first. */
export async function listPrepareCandidates(
  db: Queryable,
): Promise<Array<{ id: number; applyUrl: string }>> {
  return db
    .select({ id: applications.id, applyUrl: jobs.applyUrl })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        inArray(applications.status, PREPARABLE),
        isNull(applications.formScreenshotPath),
        isNull(jobs.closedAt),
      ),
    )
    .orderBy(desc(applications.score), asc(applications.id));
}
