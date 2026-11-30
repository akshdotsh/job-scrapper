'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getDb } from '@branchroles/db';
import { requireSession } from '../auth';
import { detectAts, isKnownAtsProvider } from '../detect';
import { providerLabel } from '../format';
import { acceptSubmission, addCompanyWithSource, recordSubmission } from '../queries/site';
import { domainOf, parseWebsite } from '../urls';

export type AddCompanyState =
  | { step: 'form'; error: string | null; name: string; website: string }
  | {
      step: 'found';
      name: string;
      website: string;
      provider: string;
      providerName: string;
      slug: string | null;
      url: string | null;
      jobCount: number;
      via: 'page' | 'probe';
      pagesChecked: string[];
      error: string | null;
    }
  | {
      step: 'not_found';
      name: string;
      website: string;
      note: string;
      pagesChecked: string[];
      submissionId: number;
      error: string | null;
    }
  | {
      step: 'added';
      companyName: string;
      companySlug: string;
      sourceLabel: string;
      alreadyThere: boolean;
    };

const nameSchema = z.string().trim().min(1, 'Enter the company name.').max(200);

function formState(name: string, website: string, error: string | null): AddCompanyState {
  return { step: 'form', error, name, website };
}

async function detect(formData: FormData): Promise<AddCompanyState> {
  const rawName = String(formData.get('name') ?? '');
  const rawWebsite = String(formData.get('website') ?? '');
  const name = nameSchema.safeParse(rawName);
  if (!name.success) return formState(rawName, rawWebsite, 'Enter the company name.');
  const site = parseWebsite(rawWebsite);
  if (!site) {
    return formState(rawName, rawWebsite, 'Enter the website as an http or https address.');
  }
  const website = site.toString();

  let result;
  try {
    result = await detectAts(name.data, website);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unknown error';
    return formState(name.data, website, `Detection could not finish: ${reason}`);
  }

  if (result.found) {
    return {
      step: 'found',
      name: name.data,
      website,
      provider: result.found.provider,
      providerName: providerLabel(result.found.provider),
      slug: result.found.slug,
      url: result.found.url,
      jobCount: result.found.jobCount,
      via: result.found.via,
      pagesChecked: result.pagesChecked,
      error: null,
    };
  }

  const note = result.note ?? 'No supported ATS found.';
  const submissionId = await recordSubmission(getDb(), {
    name: name.data,
    website,
    status: 'pending',
    note,
  });
  return {
    step: 'not_found',
    name: name.data,
    website,
    note,
    pagesChecked: result.pagesChecked,
    submissionId,
    error: null,
  };
}

const confirmSchema = z.object({
  name: nameSchema,
  website: z.string().max(2000),
  provider: z.string().regex(/^[a-z0-9_-]{2,40}$/),
  slug: z.string().max(300),
  url: z.string().max(2000),
});

async function confirm(previous: AddCompanyState, formData: FormData): Promise<AddCompanyState> {
  const parsed = confirmSchema.safeParse({
    name: formData.get('name'),
    website: formData.get('website'),
    provider: formData.get('provider'),
    slug: formData.get('slug') ?? '',
    url: formData.get('url') ?? '',
  });
  const site = parsed.success ? parseWebsite(parsed.data.website) : null;
  const sourceUrl = parsed.success && parsed.data.url ? parseWebsite(parsed.data.url) : null;
  if (
    !parsed.success ||
    !site ||
    !isKnownAtsProvider(parsed.data.provider) ||
    (parsed.data.url !== '' && !sourceUrl) ||
    (parsed.data.slug === '' && !sourceUrl)
  ) {
    return previous.step === 'found'
      ? { ...previous, error: 'That source could not be added. Run the detection again.' }
      : formState('', '', 'That source could not be added. Run the detection again.');
  }
  const db = getDb();
  const added = await addCompanyWithSource(db, {
    companyName: parsed.data.name,
    website: site.toString(),
    domain: domainOf(site),
    kind: 'ats',
    provider: parsed.data.provider,
    slug: parsed.data.slug || null,
    url: sourceUrl ? parsed.data.url : null,
  });
  await recordSubmission(db, {
    name: parsed.data.name,
    website: site.toString(),
    status: 'accepted',
    provider: parsed.data.provider,
    slug: parsed.data.slug || null,
    note: added.sourceCreated ? null : 'source already existed',
  });
  revalidatePath('/companies');
  return {
    step: 'added',
    companyName: parsed.data.name,
    companySlug: added.companySlug,
    sourceLabel: `${providerLabel(parsed.data.provider)}${parsed.data.slug ? ` (${parsed.data.slug})` : ''}`,
    alreadyThere: !added.sourceCreated,
  };
}

const customSchema = z.object({
  name: nameSchema,
  website: z.string().max(2000),
  careersUrl: z.string().trim().max(2000),
  submissionId: z.coerce.number().int().positive(),
});

async function addCustom(previous: AddCompanyState, formData: FormData): Promise<AddCompanyState> {
  const parsed = customSchema.safeParse({
    name: formData.get('name'),
    website: formData.get('website'),
    careersUrl: formData.get('careersUrl'),
    submissionId: formData.get('submissionId'),
  });
  const site = parsed.success ? parseWebsite(parsed.data.website) : null;
  // The careers page must be given in full: no guessing a scheme for a URL we will crawl.
  const careers =
    parsed.success && /^https?:\/\//i.test(parsed.data.careersUrl)
      ? parseWebsite(parsed.data.careersUrl)
      : null;
  if (!parsed.success || !site || !careers) {
    const error = 'Enter the careers page as a full http or https address.';
    return previous.step === 'not_found' ? { ...previous, error } : formState('', '', error);
  }
  const db = getDb();
  const added = await addCompanyWithSource(db, {
    companyName: parsed.data.name,
    website: site.toString(),
    domain: domainOf(site),
    kind: 'custom',
    provider: 'custom',
    slug: null,
    url: careers.toString(),
  });
  await acceptSubmission(db, parsed.data.submissionId, 'custom', 'added as a custom careers page');
  revalidatePath('/companies');
  return {
    step: 'added',
    companyName: parsed.data.name,
    companySlug: added.companySlug,
    sourceLabel: 'Custom careers page',
    alreadyThere: !added.sourceCreated,
  };
}

/** One action for the three steps of /add-company; the form's `intent` field picks the step. */
export async function addCompanyAction(
  previous: AddCompanyState,
  formData: FormData,
): Promise<AddCompanyState> {
  await requireSession();
  const intent = formData.get('intent');
  if (intent === 'confirm') return confirm(previous, formData);
  if (intent === 'custom') return addCustom(previous, formData);
  if (intent === 'reset') return formState('', '', null);
  return detect(formData);
}
