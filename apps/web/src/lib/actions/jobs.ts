'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { filtersToParams, getCity, getDb, parseJobFilters } from '@branchroles/db';
import { requireSession } from '../auth';
import { searchName } from '../filters';
import { toggleSavedJob } from '../queries/job';
import {
  createSavedSearch,
  deleteSavedSearch,
  setSavedSearchChannel,
} from '../queries/site';

const publicIdSchema = z.string().regex(/^[A-Za-z0-9_]{4,40}$/);
const idSchema = z.coerce.number().int().positive();

/** Save / unsave a job. The page that posted the form re-renders with the new state. */
export async function toggleSaveJob(formData: FormData): Promise<void> {
  await requireSession();
  const publicId = publicIdSchema.safeParse(formData.get('publicId'));
  if (!publicId.success) return;
  await toggleSavedJob(getDb(), publicId.data);
  revalidatePath('/jobs');
  revalidatePath('/job/[company]/[slug]', 'page');
}

/** "Save this search as an alert": stores the current filters, exactly as the URL has them. */
export async function saveSearch(formData: FormData): Promise<void> {
  await requireSession();
  const raw: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === 'string' && !key.startsWith('$')) raw[key] = value;
  }
  // Round-trip through the parser so only real, well-formed filters are stored.
  const filters = parseJobFilters(raw);
  delete filters.page;
  const query = filtersToParams(filters);
  const db = getDb();
  const city = filters.city ? await getCity(db, filters.city) : null;
  const name = z
    .string()
    .trim()
    .min(1)
    .max(120)
    .catch(searchName(filters, city?.name ?? null))
    .parse(formData.get('name'));
  await createSavedSearch(db, name, query, 'email');
  revalidatePath('/alerts');
  redirect('/alerts?saved=1');
}

export async function deleteSearch(formData: FormData): Promise<void> {
  await requireSession();
  const id = idSchema.safeParse(formData.get('id'));
  if (!id.success) return;
  await deleteSavedSearch(getDb(), id.data);
  revalidatePath('/alerts');
}

export async function setSearchChannel(formData: FormData): Promise<void> {
  await requireSession();
  const parsed = z
    .object({ id: idSchema, channel: z.enum(['email', 'none']) })
    .safeParse({ id: formData.get('id'), channel: formData.get('channel') });
  if (!parsed.success) return;
  await setSavedSearchChannel(getDb(), parsed.data.id, parsed.data.channel);
  revalidatePath('/alerts');
}
