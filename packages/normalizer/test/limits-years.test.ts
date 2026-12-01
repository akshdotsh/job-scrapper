import { describe, expect, it } from 'vitest';
import { detectLimits, normalizeJob, parseYears } from '../src/index';
import { rawJob } from './helpers';

describe('visa sponsorship', () => {
  it.each<[string, boolean | null]>([
    ['Visa sponsorship is available for this role.', true],
    ['We offer visa sponsorship and relocation support.', true],
    ['We can sponsor visas for exceptional candidates.', true],
    ['We are happy to sponsor work visas.', true],
    ['H-1B sponsorship is available.', true],
    ['We do not sponsor visas.', false],
    ['We are unable to sponsor visas at this time.', false],
    ['Unfortunately we cannot provide visa sponsorship for this position.', false],
    ['Visa sponsorship is not available.', false],
    ['No visa sponsorship.', false],
    ['This role is not eligible for visa sponsorship.', false],
    ['We will not be sponsoring work visas for this role.', false],
    ['Great benefits and a friendly team.', null],
    ['We do not sponsor events or conferences.', null],
    ['Our executive sponsor will support your work.', null],
  ])('%s -> %s', (text, expected) => {
    const found = detectLimits([text], []);
    expect(found.visaSponsorship).toBe(expected);
    if (expected !== null) expect(found.limitEvidence).toBe(text);
  });

  it('leaves a region limit open even when sponsorship is settled', () => {
    const found = detectLimits(
      ['You must be based in Europe. We are unable to sponsor visas.'],
      [],
    );
    expect(found).toMatchObject({ visaSponsorship: false, countryLimit: [], unresolved: true });
    expect(found.limitEvidence).toBe('We are unable to sponsor visas.');
  });

  it('cannot decide when a posting says both', () => {
    const found = detectLimits(
      ['We offer visa sponsorship for engineers. We do not sponsor visas for contractors.'],
      [],
    );
    expect(found.visaSponsorship).toBeNull();
    expect(found.unresolved).toBe(true);
  });
});

describe('country limits', () => {
  it.each<[string, string[]]>([
    ['You must be authorized to work in the United States.', ['US']],
    ['Candidates must be authorised to work in the UK.', ['GB']],
    ['Applicants need the right to work in Germany.', ['DE']],
    ['You must be legally authorized to work in the U.S. without sponsorship.', ['US']],
    ['Must be eligible to work in India.', ['IN']],
    ['This position is US only.', ['US']],
    ['Remote (US-only)', ['US']],
    ['UK only: we cannot hire elsewhere.', ['GB']],
    ['You must be based in Canada.', ['CA']],
    ['Candidates must be located in the US or Canada.', ['US', 'CA']],
    ['You must reside in Ireland.', ['IE']],
    ['We are only hiring in the United States at this time.', ['US']],
    ['This role is open to candidates based in the US, Canada and the UK.', ['US', 'CA', 'GB']],
    ['Applicants must be US citizens.', ['US']],
    ['The role can be done remotely in the United States.', ['US']],
    ['You can work from anywhere in India.', ['IN']],
    ['You must be based in London.', ['GB']],
  ])('%s -> %j', (text, expected) => {
    const found = detectLimits([text], []);
    expect(found.countryLimit).toEqual(expected);
    expect(found.unresolved).toBe(false);
    expect(found.limitEvidence).not.toBeNull();
  });

  it('reads sponsorship and the country from one sentence', () => {
    const text = 'You must be authorized to work in the United States without visa sponsorship.';
    expect(detectLimits([text], [])).toEqual({
      visaSponsorship: false,
      countryLimit: ['US'],
      limitEvidence: text,
      unresolved: false,
    });
  });

  it('uses the job countries for "the country where the role is based"', () => {
    const text = 'You must be authorized to work in the country where the role is based.';
    expect(detectLimits([text], ['DE']).countryLimit).toEqual(['DE']);
    const noCountry = detectLimits([text], []);
    expect(noCountry.countryLimit).toEqual([]);
    expect(noCountry.unresolved).toBe(true);
  });

  it.each<[string]>([
    ['This role is open to candidates based in the US and Europe.'],
    ['You must be based in EMEA.'],
    ['Will you now or in the future require visa sponsorship to work here?'],
    ['Proof of work authorization is needed before your start date.'],
    ['An active security clearance is a plus.'],
  ])('unresolved when the wording is there but its meaning is not: %s', (text) => {
    const found = detectLimits([text], []);
    expect(found.unresolved).toBe(true);
    expect(found.countryLimit).toEqual([]);
    expect(found.visaSponsorship).toBeNull();
  });

  it.each<[string]>([
    ['We will verify identity and work authorization through E-Verify.'],
    ['We hire without regard to race, religion, citizenship or disability.'],
    ['You will be based in our lovely office and work in a team of five.'],
    ['Join us and help customers go further.'],
  ])('ignores boilerplate: %s', (text) => {
    expect(detectLimits([text], [])).toEqual({
      visaSponsorship: null,
      countryLimit: [],
      limitEvidence: null,
      unresolved: false,
    });
  });

  it('keeps the evidence to about 200 characters', () => {
    const long = `We do not sponsor visas ${'for any of the many roles we have open '.repeat(8)}today.`;
    const evidence = detectLimits([long], []).limitEvidence ?? '';
    expect(evidence.length).toBeLessThanOrEqual(200);
    expect(evidence.startsWith('We do not sponsor visas')).toBe(true);
  });

  it('fills the job fields and flags unresolved limits', () => {
    const decided = normalizeJob(
      rawJob({ descriptionHtml: '<p>Great team.</p><p>We do not sponsor visas. US only.</p>' }),
    );
    expect(decided).toMatchObject({ visaSponsorship: false, countryLimit: ['US'] });
    expect(decided.limitEvidence).toBe('We do not sponsor visas.');
    expect(decided.unresolved).not.toContain('limits');

    const open = normalizeJob(rawJob({ descriptionHtml: '<p>You must be based in EMEA.</p>' }));
    expect(open.unresolved).toContain('limits');
  });
});

describe('years of experience', () => {
  it.each<[string, number | null, number | null]>([
    ['3+ years of experience in backend development', 3, null],
    ['5+ years of software engineering experience', 5, null],
    ['2 to 5 years of experience', 2, 5],
    ['2-5 yrs experience', 2, 5],
    ['3–5 years’ experience in a similar role', 3, 5],
    ['At least 4 years of professional experience', 4, null],
    ['Minimum of 3 years of experience building software', 3, null],
    ['Minimum 1 year of experience in mobile development', 1, null],
    ['7 or more years of experience', 7, null],
    ['You have 10+ years of relevant experience in the music industry.', 10, null],
    ['Five years of experience managing teams', 5, null],
    ['three to five years of work experience', 3, 5],
    ['0-2 years of experience; fresh graduates welcome', 0, 2],
    ['Up to 2 years of experience', null, 2],
    ['Experience: 4 - 6 years', 4, 6],
    ['More than 8 years of hands-on experience', 8, null],
    ['We are looking for someone with 6 years of experience.', 6, null],
  ])('%s -> %s..%s', (text, min, max) => {
    expect(parseYears(text)).toEqual({ minYears: min, maxYears: max, unresolved: false });
  });

  it.each<[string]>([
    ['Founded 10 years ago, we now serve 2,000 customers.'],
    ['We have over 20 years of experience building rockets.'],
    ['Our company has 15 years of experience in logistics.'],
    ['Equity vests over 4 years with a one year cliff.'],
    ['Paid month off after 4 years & every 2 years thereafter'],
    ['You must be 18 years of age or older to work here.'],
    ['Over the last 5 years our experience has shaped the product.'],
    ['A 2 year fixed-term contract with broad experience on offer.'],
    ['Great benefits and a friendly team.'],
  ])('ignores %s', (text) => {
    expect(parseYears(text)).toEqual({ minYears: null, maxYears: null, unresolved: false });
  });

  it('prefers the overall requirement over a skill-specific one', () => {
    const text = [
      '- 2+ years of experience with Kubernetes',
      '- 6+ years of professional experience as a software engineer',
    ].join('\n');
    expect(parseYears(text)).toMatchObject({ minYears: 6, maxYears: null });
  });

  it('takes the first requirement when none is marked as overall', () => {
    const text =
      '- 4+ years of experience in sales\n- 2+ years in a revenue-closing role with experience';
    expect(parseYears(text)).toMatchObject({ minYears: 4 });
  });

  it.each<[string]>([
    ['Several years of experience in a similar role.'],
    ['Many years of hands-on experience with distributed systems'],
    ['You bring extensive years of leadership experience.'],
  ])('unresolved when years are asked for without a number: %s', (text) => {
    expect(parseYears(text)).toEqual({ minYears: null, maxYears: null, unresolved: true });
  });

  it('fills the job fields', () => {
    const job = normalizeJob(
      rawJob({ descriptionHtml: '<ul><li>3-5 years of experience with Python</li></ul>' }),
    );
    expect(job).toMatchObject({ minYears: 3, maxYears: 5 });
    const vague = normalizeJob(
      rawJob({ descriptionHtml: '<p>Several years of experience required.</p>' }),
    );
    expect(vague.unresolved).toContain('years');
  });
});
