import type { RawJob } from '@branchroles/adapters';
import { describe, expect, it } from 'vitest';
import { categoryFromTitle, normalizeJob, seniorityFromTitle } from '../src/index';
import { rawJob } from './helpers';

describe('remote scope', () => {
  it.each<[string, Partial<RawJob>, string]>([
    // The source flag decides when it is there.
    ['flag hybrid', { workplaceType: 'hybrid', locationText: 'New York, NY' }, 'hybrid'],
    ['flag onsite', { workplaceType: 'onsite', locationText: 'Berlin' }, 'onsite'],
    [
      'flag remote, one country',
      { workplaceType: 'remote', locationText: 'New York, NY' },
      'country',
    ],
    ['flag remote, region', { workplaceType: 'remote', locationText: 'Europe' }, 'region'],
    ['flag remote, no place', { workplaceType: 'remote', locationText: '' }, 'worldwide'],
    ['hint remote, no place', { remoteHint: true, locationText: 'Remote' }, 'worldwide'],
    [
      'flag hybrid beats remote wording',
      { workplaceType: 'hybrid', remoteHint: true, locationText: 'New York, NY (HQ); Remote (US)' },
      'hybrid',
    ],
    ['hint says not remote', { remoteHint: false, locationText: 'Pune, India' }, 'onsite'],
    // Otherwise keywords in the location.
    ['Remote', { locationText: 'Remote' }, 'worldwide'],
    ['Anywhere', { locationText: 'Anywhere' }, 'worldwide'],
    ['Worldwide', { locationText: 'Worldwide' }, 'worldwide'],
    ['Remote (Global)', { locationText: 'Remote (Global)' }, 'worldwide'],
    ['Work from home', { locationText: 'Work from home' }, 'worldwide'],
    ['Remote - EMEA', { locationText: 'Remote - EMEA' }, 'region'],
    ['Remote, Europe', { locationText: 'Remote, Europe' }, 'region'],
    ['Remote (LATAM)', { locationText: 'Remote (LATAM)' }, 'region'],
    ['Remote - US', { locationText: 'Remote - US' }, 'country'],
    ['Remote (India)', { locationText: 'Remote (India)' }, 'country'],
    ['Remote (US & Canada)', { locationText: 'Remote (US & Canada)' }, 'country'],
    ['Anywhere in the US', { locationText: 'Anywhere in the US' }, 'country'],
    ['office or remote in the country', { locationText: 'London; Remote (UK)' }, 'country'],
    ['office or remote in a region', { locationText: 'London; Remote (EMEA)' }, 'region'],
    ['Austin, TX or Remote', { locationText: 'Austin, TX or Remote' }, 'country'],
    ['Hybrid - London', { locationText: 'Hybrid - London' }, 'hybrid'],
    ['Mumbai (Hybrid)', { locationText: 'Mumbai (Hybrid)' }, 'hybrid'],
    ['On-site: Berlin', { locationText: 'On-site: Berlin' }, 'onsite'],
    ['Bengaluru (In-office)', { locationText: 'Bengaluru (In-office)' }, 'onsite'],
    // Then the title.
    ['title (Remote)', { title: 'Senior Engineer (Remote)', locationText: '' }, 'worldwide'],
    ['title - Remote', { title: 'Data Analyst - Remote', locationText: 'India' }, 'country'],
    ['title (Remote, US)', { title: 'Engineer (Remote, US)', locationText: '' }, 'country'],
    ['title (Hybrid)', { title: 'Product Designer (Hybrid)', locationText: 'Paris' }, 'hybrid'],
    // Then wording in the description.
    [
      'description: fully remote',
      { locationText: 'United States', descriptionHtml: '<p>This is a fully remote position.</p>' },
      'country',
    ],
    [
      'description: remotely in the United States',
      {
        locationText: 'San Francisco, CA • New York, NY',
        descriptionHtml: '<p>The role can be held from a hub or remotely in the United States.</p>',
      },
      'country',
    ],
    [
      'description: hybrid schedule',
      { locationText: 'Chicago, IL', descriptionHtml: '<p>We follow a hybrid work model.</p>' },
      'hybrid',
    ],
    [
      'description: three days in the office',
      { locationText: 'London', descriptionHtml: '<p>We are 3 days a week in the office.</p>' },
      'hybrid',
    ],
    [
      'description: on-site role',
      { locationText: 'Austin, TX', descriptionHtml: '<p>This is an on-site role.</p>' },
      'onsite',
    ],
  ])('%s -> %s', (_name, overrides, scope) => {
    const job = normalizeJob(rawJob(overrides));
    expect(job.remoteScope).toBe(scope);
    expect(job.unresolved).not.toContain('remoteScope');
  });

  it.each<[string, Partial<RawJob>]>([
    ['nothing said', { locationText: 'Berlin, Germany' }],
    ['a remote-sensing title is not a remote job', { title: 'Remote Sensing Scientist' }],
    [
      'a benefit that mentions remote',
      { descriptionHtml: '<p>We offer a remote work stipend and an on-site gym.</p>' },
    ],
    [
      'mixed signals',
      { descriptionHtml: '<p>This is a fully remote position. We have a hybrid work model.</p>' },
    ],
    [
      'explicitly not remote, but not said what instead',
      { descriptionHtml: '<p>Please note that this is not a remote role.</p>' },
    ],
    ['remote, but the place cannot be read', { locationText: 'Remote (EST hours)' }],
  ])('unknown and unresolved: %s', (_name, overrides) => {
    const job = normalizeJob(rawJob(overrides));
    expect(job.remoteScope).toBe('unknown');
    expect(job.unresolved).toContain('remoteScope');
  });

  it('narrows a bare "Remote" to country when the text limits hiring to one', () => {
    const job = normalizeJob(
      rawJob({
        locationText: 'Remote',
        descriptionHtml: '<p>You must be authorized to work in the United States.</p>',
      }),
    );
    expect(job.remoteScope).toBe('country');
    expect(job.countryLimit).toEqual(['US']);
  });
});

describe('category', () => {
  it.each<[string, string | null]>([
    ['Software Engineer', 'engineering'],
    ['Senior Backend Developer', 'engineering'],
    ['Site Reliability Engineer', 'engineering'],
    ['SRE', 'engineering'],
    ['DevOps Engineer', 'engineering'],
    ['Senior / Staff Fullstack Engineer', 'engineering'],
    ['Engineering Manager, Payments', 'engineering'],
    ['Director, Engineering', 'engineering'],
    ['QA Engineer', 'engineering'],
    ['Compliance Engineer', 'engineering'],
    ['Software Engineer, Finance Systems', 'engineering'],
    ['Senior / Staff Product Engineer', 'engineering'],
    ['Security Analyst', 'engineering'],
    ['SDE II', 'engineering'],
    ['Member of Technical Staff', 'engineering'],
    ['Solutions Architect', 'engineering'],
    ['Data Scientist', 'data'],
    ['Data Analyst', 'data'],
    ['Data Engineer Intern (2027)', 'data'],
    ['Machine Learning Engineer', 'data'],
    ['ML Engineer', 'data'],
    ['AI Engineer, Internal Tools', 'data'],
    ['Business Analyst', 'data'],
    ['Head of Data', 'data'],
    ['BI Developer', 'data'],
    ['Analytics Engineer', 'data'],
    ['Product Designer', 'design'],
    ['Senior UX Researcher', 'design'],
    ['Graphic Designer', 'design'],
    ['Brand Designer', 'design'],
    ['Product Manager', 'product'],
    ['Senior Product Manager, Growth', 'product'],
    ['VP of Product', 'product'],
    ['Product Marketing Manager', 'marketing'],
    ['Senior Manager, Product Marketing', 'marketing'],
    ['Content Strategist', 'marketing'],
    ['SEO Specialist', 'marketing'],
    ['Growth Marketing Lead', 'marketing'],
    ['Account Executive, Enterprise', 'sales'],
    ['Account Executive - Commercial, Spotify Technology', 'sales'],
    ['Sales Engineer', 'sales'],
    ['Business Development Representative', 'sales'],
    ['Artist & Label Partnerships Manager - GSA (15-month fixed-term)', 'sales'],
    ['Customer Success Manager', 'support'],
    ['Customer Support Specialist', 'support'],
    ['Technical Support Engineer', 'support'],
    ['Operations Manager', 'operations'],
    ['Chief of Staff', 'operations'],
    ['Executive Assistant', 'operations'],
    ['Project Manager', 'operations'],
    ['Accounting Analyst, Content Accounting', 'finance'],
    ['Financial Analyst', 'finance'],
    ['Senior Accountant', 'finance'],
    ['Technical Recruiter', 'people'],
    ['HR Business Partner', 'people'],
    ['Head of People', 'people'],
    ['Legal Counsel', 'legal'],
    ['Compliance Analyst', 'legal'],
    ['Paralegal', 'legal'],
    ['Registered Nurse', 'other'],
    ['Delivery Driver', 'other'],
    ['Associate Director, Music Policy, Spotify for Artists', null],
    ['General Application', null],
    ['Founder in Residence', null],
    ['Technical Writer', null],
    ['Consultant', null],
  ])('%s -> %s', (title, category) => {
    expect(categoryFromTitle(title)).toBe(category);
  });

  it('adds "category" to unresolved when no keyword matches', () => {
    const job = normalizeJob(rawJob({ title: 'General Application' }));
    expect(job.category).toBeNull();
    expect(job.unresolved).toContain('category');
    expect(normalizeJob(rawJob()).unresolved).not.toContain('category');
  });
});

describe('seniority', () => {
  it.each<[string, string]>([
    ['Data Engineer Intern (2027)', 'intern'],
    ['Software Engineering Internship', 'intern'],
    ['Graduate Trainee', 'intern'],
    ['Werkstudent Marketing (m/w/d)', 'intern'],
    ['AI Engineer, Internal Tools', 'mid'],
    ['International Sales Manager', 'mid'],
    ['Junior Developer', 'junior'],
    ['Jr. Data Analyst', 'junior'],
    ['Entry-Level Accountant', 'junior'],
    ['Graduate Software Engineer', 'junior'],
    ['Associate Product Manager', 'junior'],
    ['Associate Artist Label Partnerships Manager, South Korea', 'junior'],
    ['Analyst I', 'junior'],
    ['Software Engineer', 'mid'],
    ['Software Engineer II', 'mid'],
    ['Product Manager', 'mid'],
    ['Staff Accountant', 'mid'],
    ['Member of Technical Staff', 'mid'],
    ['Lead Generation Specialist', 'mid'],
    ['Senior Software Engineer', 'senior'],
    ['Sr. Product Designer', 'senior'],
    ['Staff Engineer', 'senior'],
    ['Senior / Staff Fullstack Engineer', 'senior'],
    ['Principal Data Scientist', 'senior'],
    ['Software Engineer III', 'senior'],
    ['Senior Associate, Strategy', 'senior'],
    ['Tech Lead', 'lead'],
    ['Lead Product Designer', 'lead'],
    ['Head of Marketing', 'lead'],
    ['Director of Engineering', 'lead'],
    ['Associate Director, Music Policy, Spotify for Artists', 'lead'],
    ['VP, Sales', 'lead'],
    ['Chief Technology Officer', 'lead'],
    ['Engineering Manager', 'lead'],
    ['Senior Manager, Product Marketing', 'lead'],
    ['Chief of Staff', 'lead'],
  ])('%s -> %s', (title, seniority) => {
    expect(seniorityFromTitle(title)).toBe(seniority);
  });
});

describe('cases found by auditing real synced jobs', () => {
  it.each([
    ['RVP, Enterprise Sales Leader', 'lead'],
    ['Executive Assistant to CEO (2026)', 'mid'],
    ['Executive Assistant to the Chief Revenue Officer', 'mid'],
    ['Chief of Staff', 'lead'],
    ['Senior Executive Assistant to the CEO', 'senior'],
  ] as const)('seniority of %s is %s', (title, expected) => {
    expect(seniorityFromTitle(title)).toBe(expected);
  });

  it.each([
    ['Software Intern, Autonomous Lab', 'engineering'],
    ['Principal Compensation Partner', 'people'],
    ['Software Sales Executive', 'sales'],
  ] as const)('category of %s is %s', (title, expected) => {
    expect(categoryFromTitle(title)).toBe(expected);
  });
});
