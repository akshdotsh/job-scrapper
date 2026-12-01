import type { RawJob } from '@branchroles/adapters';

/** A plain raw job; tests override the fields they are about. */
export function rawJob(overrides: Partial<RawJob> = {}): RawJob {
  return {
    sourceId: 'job-1',
    title: 'Backend Engineer',
    descriptionHtml: '<p>Build and run the services behind our product.</p>',
    locationText: 'Berlin, Germany',
    remoteHint: null,
    department: null,
    employmentType: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    applyUrl: 'https://jobs.example.com/job-1',
    postedAt: null,
    ...overrides,
  };
}
