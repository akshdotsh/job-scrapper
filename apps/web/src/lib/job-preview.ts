// The job summary the graph explorer's side panel shows, as plain strings.
import {
  agoShort,
  placeLabel,
  remoteLabel,
  salaryAsWritten,
  salaryConverted,
  seniorityLabel,
  sourceLine,
} from './format';
import type { JobDetail } from './queries/job';
import { jobPath, outPath } from './urls';

export interface JobPreviewData {
  publicId: string;
  title: string;
  companyName: string;
  place: string;
  mode: string | null;
  salary: string;
  salaryInr: string | null;
  level: string | null;
  checked: string;
  source: string;
  applyHref: string;
  pageHref: string;
}

export function toJobPreview(job: JobDetail, now: Date = new Date()): JobPreviewData {
  return {
    publicId: job.publicId,
    title: job.title,
    companyName: job.companyName,
    place: placeLabel(job),
    mode: remoteLabel(job.remoteScope, job.countries),
    salary: salaryAsWritten(job),
    salaryInr: salaryConverted(job),
    level: seniorityLabel(job.seniority),
    checked: agoShort(job.lastSeenAt, now),
    source: sourceLine(job),
    applyHref: outPath(job.publicId),
    pageHref: jobPath(job),
  };
}
