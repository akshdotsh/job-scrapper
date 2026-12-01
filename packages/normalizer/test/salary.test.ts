import { describe, expect, it } from 'vitest';
import { normalizeJob, parseSalaryText, resolveSalary, toStoredPeriod } from '../src/index';
import { rawJob } from './helpers';

type Expected = [min: number | null, max: number | null, currency: string, period: string];

/** Strings as a source's salary field holds them. */
const SALARY_FIELD: [string, Expected][] = [
  ['$120k-150k', [120000, 150000, 'USD', 'year']],
  ['$120,000 - $150,000', [120000, 150000, 'USD', 'year']],
  ['$120-150k', [120000, 150000, 'USD', 'year']],
  ['$211.4K - $290.6K', [211400, 290600, 'USD', 'year']],
  ['$240K – $320K • Offers Equity', [240000, 320000, 'USD', 'year']],
  ['$110,392-157,704 plus equity', [110392, 157704, 'USD', 'year']],
  ['$149,000—$350,000 USD', [149000, 350000, 'USD', 'year']],
  ['USD 90,000', [90000, 90000, 'USD', 'year']],
  ['90,000 USD per year', [90000, 90000, 'USD', 'year']],
  ['US$130,000 to US$160,000', [130000, 160000, 'USD', 'year']],
  ['$50/hr', [50, 50, 'USD', 'hour']],
  ['$25 - $35 per hour', [25, 35, 'USD', 'hour']],
  ['$46—$46 USD hourly', [46, 46, 'USD', 'hour']],
  ['$8,000/month', [8000, 8000, 'USD', 'month']],
  ['$1,500 per week', [78000, 78000, 'USD', 'year']],
  ['Up to $180k', [null, 180000, 'USD', 'year']],
  ['From $95,000 a year', [95000, null, 'USD', 'year']],
  ['$100k+', [100000, null, 'USD', 'year']],
  ['CAD 100k–130k', [100000, 130000, 'CAD', 'year']],
  ['$100,000 - $130,000 CAD', [100000, 130000, 'CAD', 'year']],
  ['A$140,000 - A$160,000', [140000, 160000, 'AUD', 'year']],
  ['€60.000', [60000, 60000, 'EUR', 'year']],
  ['€60.000 - €75.000', [60000, 75000, 'EUR', 'year']],
  ['60 000 € - 70 000 €', [60000, 70000, 'EUR', 'year']],
  ['EUR 65k-80k', [65000, 80000, 'EUR', 'year']],
  ['55.000 € brutto pro Jahr', [55000, 55000, 'EUR', 'year']],
  ['€4,500 per month', [4500, 4500, 'EUR', 'month']],
  ['£45k', [45000, 45000, 'GBP', 'year']],
  ['£45,000 - £55,000 per annum', [45000, 55000, 'GBP', 'year']],
  ['£70k p.a.', [70000, 70000, 'GBP', 'year']],
  ['£500 per day', [62.5, 62.5, 'GBP', 'hour']],
  ['CHF 120,000 - 140,000', [120000, 140000, 'CHF', 'year']],
  ['₹12-18 LPA', [1200000, 1800000, 'INR', 'year']],
  ['12-18 LPA', [1200000, 1800000, 'INR', 'year']],
  ['8 LPA', [800000, 800000, 'INR', 'year']],
  ['18 lakhs', [1800000, 1800000, 'INR', 'year']],
  ['1.2 Cr', [12000000, 12000000, 'INR', 'year']],
  ['INR 25L - 40L', [2500000, 4000000, 'INR', 'year']],
  ['₹15,00,000 - ₹20,00,000 per annum', [1500000, 2000000, 'INR', 'year']],
  ['Rs. 50,000 per month', [50000, 50000, 'INR', 'month']],
  ['₹80 lakh - 1.2 Cr', [8000000, 12000000, 'INR', 'year']],
  ['SGD 6,000 - 8,000 per month', [6000, 8000, 'SGD', 'month']],
  ['¥8,000,000 - ¥12,000,000', [8000000, 12000000, 'JPY', 'year']],
];

describe('salary: strings from a salary field', () => {
  it.each(SALARY_FIELD)('%s', (text, [min, max, currency, period]) => {
    const found = parseSalaryText(text, { strict: false });
    expect(found).toMatchObject({ min, max, currency, period });
  });
});

/** Sentences as they appear in descriptions, where salary wording is required. */
const IN_DESCRIPTION: [string, Expected][] = [
  [
    'The United States base range for this position is $110,392-157,704 plus equity.',
    [110392, 157704, 'USD', 'year'],
  ],
  ['Annual Base Salary Range (SF/NY Hub):\n$149,000—$350,000 USD', [149000, 350000, 'USD', 'year']],
  ['Compensation: $140,000 - $180,000 + equity + benefits', [140000, 180000, 'USD', 'year']],
  ['We pay $50/hr for this contract.', [50, 50, 'USD', 'hour']],
  ['Salary: £60,000 - £75,000 depending on experience', [60000, 75000, 'GBP', 'year']],
  ['Gehalt: 65.000 € - 80.000 € brutto/Jahr', [65000, 80000, 'EUR', 'year']],
  ['CTC: 10-15 LPA', [1000000, 1500000, 'INR', 'year']],
  ['The salary for this role is 18 lakhs fixed.', [1800000, 1800000, 'INR', 'year']],
  ['Target OTE of $200k for top performers', [200000, 200000, 'USD', 'year']],
  [
    'This role has the hourly base pay rate stated below.\nInternship\n$46—$46 USD',
    [46, 46, 'USD', 'hour'],
  ],
  ['You will earn $8,000/month during the fellowship.', [8000, 8000, 'USD', 'month']],
  ['The pay range is $130,000 to $165,000 per year.', [130000, 165000, 'USD', 'year']],
  ['£65,000-£80,000 + bonus + benefits', [65000, 80000, 'GBP', 'year']],
  ['Rs 6 lakh per annum', [600000, 600000, 'INR', 'year']],
  ['$120k – $160k DOE', [120000, 160000, 'USD', 'year']],
  ['This role pays 300-400 USD per day.', [37.5, 50, 'USD', 'hour']],
];

describe('salary: sentences in a description', () => {
  it.each(IN_DESCRIPTION)('%s', (text, [min, max, currency, period]) => {
    const found = parseSalaryText(text, { strict: true });
    expect(found).toMatchObject({ min, max, currency, period });
  });
});

/** Money and numbers that are not the salary. All must yield null. */
const NOT_A_SALARY: string[] = [
  'We raised $50M in Series B funding last year.',
  'Backed by $120,000,000 from top investors.',
  'We recently raised $500,000 to grow the team.',
  'Our platform processes $2 billion in payments each year.',
  'Revenue grew to $40,000,000 in 2024.',
  'Trusted by 10,000+ customers and 2,000,000 users.',
  'Benefits include a 401k match and 24/7 support.',
  'Founded in 2019, we now serve 85,000 companies.',
  'You get a $1,000 annual learning stipend.',
  'A $10,000 signing bonus is paid in the first month.',
  'We offer $2,000 for your home office budget.',
  'You will own a quota of $1,200,000 per year.',
  'Fertility HRA (up to $10,000 per year)',
  'Competitive salary and equity.',
  'Salary: competitive, depending on experience',
  'You will manage a budget of $250,000.',
  'We work 40 hours per week, 5 days in the office.',
  'try 50,000 requests per month on the free plan',
  'Earn $100,000 in equity over four years.',
  'More than 18 lakh students learn on our platform.',
  'Compensation includes $50 per month for your phone bill reimbursement.',
  'Salary range: 3 - 5 years of experience required',
  'The role pays well: think 2024 and beyond.',
];

describe('salary: figures that are not the salary', () => {
  it.each(NOT_A_SALARY)('%s', (text) => {
    expect(parseSalaryText(text, { strict: true })).toBeNull();
  });

  it('leaves every salary field null on the job', () => {
    const job = normalizeJob(
      rawJob({ descriptionHtml: '<p>We raised $50M and offer a competitive salary.</p>' }),
    );
    expect(job).toMatchObject({
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      salaryText: null,
    });
  });
});

describe('salary: currency symbols that depend on the country', () => {
  it.each<[string, string[], string | null]>([
    ['$100,000 - $120,000', ['US'], 'USD'],
    ['$100,000 - $120,000', ['CA'], 'CAD'],
    ['$100,000 - $120,000', ['AU'], 'AUD'],
    ['$100,000 - $120,000', ['US', 'CA'], 'USD'],
    ['$100,000 - $120,000 USD', ['CA'], 'USD'],
    ['$400,000 - $600,000', ['MX'], null],
    ['45 000 - 55 000 kr per month', ['SE'], 'SEK'],
    ['45 000 - 55 000 kr per month', [], null],
  ])('%s in %j -> %s', (text, countries, currency) => {
    const found = parseSalaryText(text, { strict: false, countries });
    expect(found?.currency ?? null).toBe(currency);
  });
});

describe('salary: structured fields from the source', () => {
  const none = { salaryMin: null, salaryMax: null, salaryCurrency: null, salaryText: null };

  it('uses them as given', () => {
    const s = resolveSalary(
      { ...none, salaryMin: 75645, salaryMax: 94556, salaryCurrency: 'USD', salaryPeriod: 'year' },
      'The base range is $1 - $2.',
      ['US'],
    );
    expect(s).toMatchObject({ min: 75645, max: 94556, currency: 'USD', period: 'year' });
  });

  it('keeps the source text for display', () => {
    const s = resolveSalary(
      {
        salaryMin: 211400,
        salaryMax: 290600,
        salaryCurrency: 'USD',
        salaryPeriod: 'year',
        salaryText: '$211.4K - $290.6K',
      },
      '',
      [],
    );
    expect(s.text).toBe('$211.4K - $290.6K');
  });

  it.each<[string, number, number, number, number, string]>([
    ['week', 1000, 1500, 52000, 78000, 'year'],
    ['day', 400, 600, 50, 75, 'hour'],
    ['month', 5000, 7000, 5000, 7000, 'month'],
    ['hour', 30, 45, 30, 45, 'hour'],
  ])('maps a %s period onto a stored one', (period, min, max, outMin, outMax, outPeriod) => {
    const s = resolveSalary(
      {
        ...none,
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: 'GBP',
        salaryPeriod: period as 'week',
      },
      '',
      [],
    );
    expect(s).toMatchObject({ min: outMin, max: outMax, currency: 'GBP', period: outPeriod });
  });

  it('reads a large figure with no period as yearly and leaves a small one open', () => {
    const big = resolveSalary(
      { ...none, salaryMin: 90000, salaryMax: 110000, salaryCurrency: 'EUR' },
      '',
      [],
    );
    expect(big.period).toBe('year');
    const small = resolveSalary(
      { ...none, salaryMin: 30, salaryMax: 40, salaryCurrency: 'EUR' },
      '',
      [],
    );
    expect(small).toMatchObject({ min: 30, max: 40, currency: 'EUR', period: null });
  });

  it('falls back to the salary text, then to the description', () => {
    const fromText = resolveSalary({ ...none, salaryText: '$240K - $320K' }, '', []);
    expect(fromText).toMatchObject({ min: 240000, max: 320000, currency: 'USD', period: 'year' });
    const fromBody = resolveSalary(none, 'Salary: ₹12-18 LPA', ['IN']);
    expect(fromBody).toMatchObject({ min: 1200000, max: 1800000, currency: 'INR', period: 'year' });
  });

  it('documents the week and day conversions', () => {
    expect(toStoredPeriod(1000, null, 'week')).toEqual({ min: 52000, max: null, period: 'year' });
    expect(toStoredPeriod(null, 800, 'day')).toEqual({ min: null, max: 100, period: 'hour' });
  });
});

describe('benefit figures are not salaries', () => {
  const benefits =
    'A 401(k) retirement plan with an employer match of up to 1% of your eligible pay each pay ' +
    'period up to $2,000 annually\n- Flexible time off, paid holidays, and more';

  it('skips a retirement match and finds the real range elsewhere in the text', () => {
    const text = `Salary range: $167,000 - $251,000 total target cash.\n\nBenefits:\n${benefits}`;
    expect(parseSalaryText(text, { strict: true })).toMatchObject({
      min: 167000,
      max: 251000,
      currency: 'USD',
      period: 'year',
    });
    const reversed = `Benefits:\n${benefits}\n\nSalary range: $167,000 - $251,000 total target cash.`;
    expect(parseSalaryText(reversed, { strict: true })).toMatchObject({ min: 167000, max: 251000 });
  });

  it('finds no salary when the only figure is a benefit cap', () => {
    expect(parseSalaryText(benefits, { strict: true })).toBeNull();
    expect(
      parseSalaryText('We pay for courses, up to $1,500 per year.', { strict: true }),
    ).toBeNull();
    expect(parseSalaryText('Lunch is paid for, up to 10 EUR a day.', { strict: true })).toBeNull();
  });

  it('still reads a real "up to" salary', () => {
    expect(parseSalaryText('Salary: up to $180,000 per year', { strict: true })).toMatchObject({
      min: null,
      max: 180000,
    });
  });
});
