// The single `profile` row: the facts the agent may use, the target rules and the sample emails.
import { eq } from 'drizzle-orm';
import { profile, type Db } from '@branchroles/db';
import { profileDataSchema, type ProfileData } from './profile';

export interface StoredProfile {
  data: ProfileData;
  resumePath: string;
}

export async function loadProfile(db: Db): Promise<StoredProfile | null> {
  const [row] = await db.select().from(profile).where(eq(profile.id, 1));
  if (!row) return null;
  return { data: profileDataSchema.parse(row.data), resumePath: row.resumePath };
}

export async function saveProfile(db: Db, data: ProfileData, resumePath: string): Promise<void> {
  const parsed = profileDataSchema.parse(data);
  await db
    .insert(profile)
    .values({ id: 1, data: parsed, resumePath })
    .onConflictDoUpdate({
      target: profile.id,
      set: { data: parsed, resumePath, updatedAt: new Date() },
    });
}

/**
 * Saves an answer the owner gave to a question the profile could not answer, so the agent can
 * reuse it. An existing answer to the same question is replaced.
 */
export async function addExtraFact(db: Db, question: string, answer: string): Promise<void> {
  const stored = await loadProfile(db);
  if (!stored) throw new Error('No profile saved yet: fill in /profile before adding facts.');
  const q = question.trim();
  const a = answer.trim();
  if (!q || !a) throw new Error('A question and an answer are both required.');
  const same = (other: string) => other.trim().toLowerCase() === q.toLowerCase();
  const extraFacts = [
    ...stored.data.profile.extraFacts.filter((f) => !same(f.question)),
    { question: q, answer: a },
  ];
  await saveProfile(
    db,
    { ...stored.data, profile: { ...stored.data.profile, extraFacts } },
    stored.resumePath,
  );
}
