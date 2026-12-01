'use server';

import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getDb } from '@branchroles/db';
import { requireSession } from '../auth';
import { dataDir, resumePath } from '../paths';
import {
  checkResume,
  readProfileForm,
  validateProfileForm,
  type FieldErrors,
  type ProfileFormValues,
} from '../profile-form';
import { getProfile, removeExtraFact, saveProfile } from '../queries/profile';

export interface ProfileActionState {
  status: 'idle' | 'saved' | 'error';
  message: string | null;
  errors: FieldErrors;
  /** What was submitted, so a failed save does not lose the typing. */
  values: ProfileFormValues | null;
}

export async function saveProfileAction(
  _previous: ProfileActionState,
  formData: FormData,
): Promise<ProfileActionState> {
  await requireSession();
  const values = readProfileForm(formData);
  const db = getDb();
  const stored = await getProfile(db);
  const result = validateProfileForm(values, stored?.data?.profile.extraFacts ?? []);

  const errors: FieldErrors = result.ok ? {} : { ...result.errors };

  // The resume is optional on every save; when one is attached it must be a real PDF.
  const upload = formData.get('resume');
  let resumeBytes: Buffer | null = null;
  if (upload instanceof File && upload.size > 0) {
    const bytes = Buffer.from(await upload.arrayBuffer());
    const problem = checkResume({ type: upload.type, size: upload.size }, bytes.subarray(0, 5));
    if (problem) errors.resume = problem;
    else resumeBytes = bytes;
  }

  if (!result.ok || Object.keys(errors).length > 0) {
    return {
      status: 'error',
      message: 'Nothing was saved. Fix the marked fields and save again.',
      errors,
      values,
    };
  }

  let savedPath: string | undefined;
  if (resumeBytes) {
    const target = resumePath();
    try {
      await mkdir(dataDir(), { recursive: true });
      // Write beside the target, then swap, so a failed upload never leaves half a file.
      const temp = path.join(dataDir(), `resume.${process.pid}.${Date.now()}.tmp`);
      await writeFile(temp, resumeBytes, { mode: 0o600 });
      await rename(temp, target);
    } catch (err) {
      // Serverless hosts have a read-only disk: say so instead of crashing the page.
      const code = err instanceof Error && 'code' in err ? String(err.code) : 'unknown error';
      return {
        status: 'error',
        message: 'Nothing was saved. The resume could not be stored on this server.',
        errors: {
          resume: `The data directory (DATA_DIR) is not writable here (${code}). Run the site on a machine with a writable disk to upload a resume, or save the profile without attaching one.`,
        },
        values,
      };
    }
    savedPath = target;
  }

  await saveProfile(db, result.data, savedPath);
  revalidatePath('/profile');
  return {
    status: 'saved',
    message: resumeBytes ? 'Profile and resume saved.' : 'Profile saved.',
    errors: {},
    values,
  };
}

const removeSchema = z.object({
  index: z.coerce.number().int().min(0),
  question: z.string(),
});

export async function removeExtraFactAction(formData: FormData): Promise<void> {
  await requireSession();
  const parsed = removeSchema.safeParse({
    index: formData.get('index'),
    question: formData.get('question'),
  });
  if (!parsed.success) return;
  await removeExtraFact(getDb(), parsed.data.index, parsed.data.question);
  revalidatePath('/profile');
}
