// Reading fields out of the four (hand-written, approximate) platform fixtures.
import { describe, expect, it } from 'vitest';
import { extractFields, findSubmitSelector } from '../../src/apply/index';
import { classifyField } from '../../src/apply/fields';
import type { FormField, Platform } from '../../src/apply/types';
import { fixture } from './helpers';

function byName(fields: FormField[]): Record<string, FormField> {
  return Object.fromEntries(fields.map((field) => [field.name, field]));
}

function classes(platform: Platform, fields: FormField[]): Record<string, string> {
  return Object.fromEntries(
    fields.map((field) => {
      const c = classifyField(platform, field);
      const detail =
        c.kind === 'standard' ? c.standard : c.kind === 'truthful' ? c.truthful : c.kind;
      return [field.name, detail];
    }),
  );
}

describe('greenhouse fixture', () => {
  const fields = extractFields(fixture('greenhouse.html'));
  const named = byName(fields);

  it('reads labels, types and required flags', () => {
    expect(named.first_name).toMatchObject({ label: 'First Name', type: 'text', required: true });
    expect(named.preferred_name).toMatchObject({ label: 'Preferred First Name', required: false });
    expect(named.phone).toMatchObject({ label: 'Phone', type: 'tel', required: true });
    expect(named.resume).toMatchObject({ label: 'Resume/CV', type: 'file', required: true });
    expect(named.cover_letter).toMatchObject({
      label: 'Cover Letter',
      type: 'file',
      required: false,
    });
    expect(named['candidate-location']).toMatchObject({
      label: 'Location (City)',
      type: 'combobox',
    });
    expect(named.question_30006).toMatchObject({
      label: 'Which programming languages have you used in production?',
      type: 'textarea',
      required: true,
    });
  });

  it('reads select options without the placeholder', () => {
    expect(named.question_30003?.options.map((o) => o.label)).toEqual(['Yes', 'No']);
    expect(named.gender?.options.map((o) => o.label)).toEqual([
      'Male',
      'Female',
      'Decline To Self Identify',
    ]);
  });

  it('maps every field to what it asks for', () => {
    expect(classes('greenhouse', fields)).toEqual({
      first_name: 'firstName',
      last_name: 'lastName',
      preferred_name: 'optionalExtra',
      email: 'email',
      phone: 'phone',
      'candidate-location': 'location',
      resume: 'resume',
      cover_letter: 'optionalExtra',
      question_30001: 'linkedin',
      question_30002: 'github',
      question_30003: 'workAuthorisation',
      question_30004: 'expectedSalary',
      question_30005: 'totalExperience',
      question_30006: 'custom',
      question_30007: 'custom',
      gender: 'eeo',
      veteran_status: 'eeo',
      disability_status: 'eeo',
    });
  });

  it('gives every field a selector that matches exactly it', () => {
    expect(new Set(fields.map((f) => f.selector)).size).toBe(fields.length);
  });
});

describe('lever fixture', () => {
  const fields = extractFields(fixture('lever.html'));
  const named = byName(fields);
  const card = (n: number) => `cards[aaaa1111-bbbb-2222-cccc-333333333333][field${n}]`;

  it('reads labels wrapped around the input and the required marker', () => {
    expect(named.name).toMatchObject({ label: 'Full name', type: 'text', required: true });
    expect(named.resume).toMatchObject({ label: 'Resume/CV', type: 'file', required: true });
    expect(named.org).toMatchObject({ label: 'Current company', required: false });
    expect(named['urls[LinkedIn]']).toMatchObject({ label: 'LinkedIn URL', required: false });
  });

  it('groups radios into one question with its options', () => {
    expect(named[card(0)]).toMatchObject({
      label: 'Will you now or in the future require visa sponsorship to work in India?',
      type: 'radio',
      required: true,
    });
    expect(named[card(0)]?.options.map((o) => o.label)).toEqual(['Yes', 'No']);
    expect(named[card(1)]).toMatchObject({ label: 'What is your notice period?', required: true });
    expect(named[card(3)]).toMatchObject({
      label: 'What is your current salary?',
      required: false,
    });
  });

  it('skips hidden inputs', () => {
    expect(fields.map((f) => f.name)).not.toContain('selectedLocation');
    expect(fields.some((f) => f.name.endsWith('[baseTemplate]'))).toBe(false);
  });

  it('maps every field to what it asks for', () => {
    expect(classes('lever', fields)).toEqual({
      resume: 'resume',
      name: 'fullName',
      email: 'email',
      phone: 'phone',
      location: 'location',
      org: 'currentCompany',
      'urls[LinkedIn]': 'linkedin',
      'urls[GitHub]': 'github',
      'urls[Portfolio]': 'portfolio',
      [card(0)]: 'workAuthorisation',
      [card(1)]: 'noticePeriod',
      [card(2)]: 'custom',
      [card(3)]: 'currentSalary',
      comments: 'optionalExtra',
      'eeo[gender]': 'eeo',
      'eeo[race]': 'eeo',
      'consent[marketing]': 'custom',
    });
  });
});

describe('ashby fixture', () => {
  const fields = extractFields(fixture('ashby.html'));
  const named = byName(fields);
  const id = (n: number) => `0b1e6c2a-1111-4a4a-9c9c-00000000000${n}`;

  it('reads a form that has no <form> element', () => {
    expect(named._systemfield_name).toMatchObject({ label: 'Name', required: true });
    expect(named._systemfield_email).toMatchObject({
      label: 'Email',
      type: 'email',
      required: true,
    });
    expect(named._systemfield_resume).toMatchObject({
      label: 'Resume',
      type: 'file',
      required: true,
    });
    expect(named[id(1)]).toMatchObject({ label: 'Phone', type: 'tel', required: false });
  });

  it('reads a fieldset question and a lone checkbox', () => {
    expect(named[id(6)]).toMatchObject({
      label: 'Are you open to working from our Bengaluru office three days a week?',
      type: 'radio',
      required: true,
    });
    expect(named[id(6)]?.options.map((o) => o.label)).toEqual(['Yes', 'No']);
    expect(named[id(8)]).toMatchObject({
      label: 'I have read and acknowledge the Acme Payments Candidate Privacy Policy.',
      type: 'checkbox',
      required: true,
    });
  });

  it('maps every field to what it asks for', () => {
    expect(classes('ashby', fields)).toEqual({
      _systemfield_name: 'fullName',
      _systemfield_email: 'email',
      _systemfield_resume: 'resume',
      [id(1)]: 'phone',
      [id(2)]: 'linkedin',
      [id(3)]: 'portfolio',
      [id(4)]: 'currentCompany',
      [id(5)]: 'noticePeriod',
      [id(6)]: 'custom',
      [id(7)]: 'custom',
      [id(8)]: 'privacy',
    });
  });
});

describe('workable fixture', () => {
  const fields = extractFields(fixture('workable.html'));
  const named = byName(fields);

  it('reads only the application form, not the search box in the header', () => {
    expect(fields.map((f) => f.name)).not.toContain('query');
    expect(named.firstname).toMatchObject({ label: 'First name', required: true });
    expect(named.resume).toMatchObject({ label: 'Resume', type: 'file', required: true });
    expect(named.QA_6004?.options.map((o) => o.label)).toEqual([
      '0-2 years',
      '3-5 years',
      '6-9 years',
      '10+ years',
    ]);
  });

  it('maps every field to what it asks for', () => {
    expect(classes('workable', fields)).toEqual({
      firstname: 'firstName',
      lastname: 'lastName',
      email: 'email',
      headline: 'optionalExtra',
      phone: 'phone',
      address: 'location',
      resume: 'resume',
      summary: 'optionalExtra',
      cover_letter: 'optionalExtra',
      QA_6001: 'noticePeriod',
      QA_6002: 'currentSalary',
      QA_6003: 'custom',
      QA_6004: 'totalExperience',
      QA_6005: 'linkedin',
    });
  });
});

describe('findSubmitSelector', () => {
  it.each([
    ['greenhouse.html', /button|nth-child/],
    ['lever.html', /btn-submit/],
    ['ashby.html', /./],
    ['workable.html', /./],
  ])('finds the submit button of %s', (name, pattern) => {
    expect(findSubmitSelector(fixture(name))).toMatch(pattern);
  });

  it('does not take a header search button for the submit button', () => {
    const html =
      '<body><form role="search"><input type="search" name="q"><button type="submit">Search</button></form><p>Position closed.</p></body>';
    expect(findSubmitSelector(html)).toBeNull();
  });
});

describe('classifyField: sensitive questions never fall through to the model', () => {
  const field = (label: string): FormField => ({
    selector: '#q',
    name: 'q',
    label,
    type: 'text',
    required: true,
    options: [],
  });

  it.each([
    ['Are you authorized to work in the United States?', 'workAuthorisation'],
    ['Do you have the right to work in the UK?', 'workAuthorisation'],
    ['Will you require visa sponsorship now or in the future?', 'workAuthorisation'],
    ['Do you need a work permit?', 'workAuthorisation'],
    ['What are your salary expectations?', 'expectedSalary'],
    ['Expected CTC', 'expectedSalary'],
    ['Desired compensation', 'expectedSalary'],
    ['Current CTC (in LPA)', 'currentSalary'],
    ['What is your current salary?', 'currentSalary'],
    ['Notice period', 'noticePeriod'],
    ['How soon can you join?', 'noticePeriod'],
    ['When can you start?', 'noticePeriod'],
    ['Years of experience', 'totalExperience'],
    ['How many years of work experience do you have?', 'totalExperience'],
    ['Total years of professional experience', 'totalExperience'],
    ['How many years of experience do you have with Kubernetes?', 'specificExperience'],
    ['How many years have you worked with Go?', 'specificExperience'],
  ])('%s -> %s', (label, expected) => {
    expect(classifyField('greenhouse', field(label))).toEqual({
      kind: 'truthful',
      truthful: expected,
    });
  });

  it.each([
    'What is the name of the last book you read?',
    'Tell us about a time you emailed a customer.',
    'Which company values resonate with you?',
    'Why do you want to work here?',
  ])('"%s" is a custom question, not a standard field', (label) => {
    expect(classifyField('greenhouse', field(label))).toEqual({ kind: 'custom' });
  });
});
