// Phase 7 sources: the remaining first-wave ATS platforms, second-wave ATS platforms and job
// boards. Each lives in its own file and is registered here.
import { createArbeitnowAdapter } from './arbeitnow';
import { atsToSource } from './ats-source';
import { createBambooHrAdapter } from './bamboohr';
import { createBreezyAdapter } from './breezy';
import { createHackerNewsAdapter } from './hackernews';
import type { DetailOptions } from './details';
import type { HttpClient } from './http';
import { createJobicyAdapter, type BoardOptions } from './jobicy';
import { createPersonioAdapter } from './personio';
import { createPinpointAdapter } from './pinpoint';
import { createRecruiteeAdapter } from './recruitee';
import { createRemoteOkAdapter } from './remoteok';
import { createRipplingAdapter } from './rippling';
import { createSmartRecruitersAdapter } from './smartrecruiters';
import { createTeamtailorAdapter } from './teamtailor';
import type { SourceAdapter } from './types';
import { createWeWorkRemotelyAdapter } from './weworkremotely';
import { createWorkableAdapter } from './workable';
import { createWorkdayAdapter } from './workday';

export type SecondWaveOptions = DetailOptions & BoardOptions;

export function createSecondWaveAdapters(
  http: HttpClient,
  options: SecondWaveOptions = {},
): SourceAdapter[] {
  return [
    // First-wave ATS: slug in, jobs out.
    atsToSource(createWorkableAdapter(http)),
    atsToSource(createSmartRecruitersAdapter(http, options)),
    atsToSource(createPersonioAdapter(http)),
    atsToSource(createRecruiteeAdapter(http)),
    // Second-wave ATS.
    createWorkdayAdapter(http, options),
    createBambooHrAdapter(http, options),
    createTeamtailorAdapter(http),
    createBreezyAdapter(http, options),
    createRipplingAdapter(http, options),
    createPinpointAdapter(http),
    // Job boards: many employers each, no detect().
    createRemoteOkAdapter(http),
    createJobicyAdapter(http, options),
    createArbeitnowAdapter(http, options),
    createWeWorkRemotelyAdapter(http),
    createHackerNewsAdapter(http),
  ];
}
