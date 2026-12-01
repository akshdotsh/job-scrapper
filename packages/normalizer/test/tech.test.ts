import { describe, expect, it } from 'vitest';
import { extractTechTags, normalizeJob } from '../src/index';
import { rawJob } from './helpers';

const tags = (text: string, title = '') => extractTechTags(title, text);

describe('tech tags', () => {
  it.each<[string, string[]]>([
    ['We use Python, Django and PostgreSQL on AWS.', ['Python', 'Django', 'PostgreSQL', 'AWS']],
    ['React, TypeScript, Node.js, GraphQL', ['React', 'TypeScript', 'Node.js', 'GraphQL']],
    [
      'Experience with Kubernetes (k8s), Docker and Terraform',
      ['Kubernetes', 'Docker', 'Terraform'],
    ],
    ['Postgres or MySQL; Redis for caching', ['PostgreSQL', 'MySQL', 'Redis']],
    ['React Native and React-Native are the same skill', ['React Native']],
    ['Strong JavaScript skills', ['JavaScript']],
    ['Java, JavaScript', ['Java', 'JavaScript']],
    ['Google Cloud Platform and Azure', ['GCP', 'Azure']],
    ['ReactJS, NodeJS, NextJS', ['React', 'Node.js', 'Next.js']],
    ['Power BI or Tableau dashboards', ['Power BI', 'Tableau']],
    ['Spring Boot microservices', ['Spring', 'Microservices']],
    ['CI/CD with GitHub Actions', ['CI/CD', 'GitHub Actions']],
  ])('%s', (text, expected) => {
    expect(tags(text)).toEqual(expected);
  });

  describe('C++, C#, .NET and C', () => {
    it.each<[string, string[]]>([
      ['Modern C++ (17/20).', ['C++']],
      ['C# and .NET Core services', ['C#', '.NET']],
      ['C/C++ for embedded targets', ['C', 'C++']],
      ['ASP.NET MVC', ['ASP.NET']],
      ['Experience with .NET, C#, and SQL Server.', ['.NET', 'C#', 'SQL Server']],
      ['Objective-C or Swift', ['Objective-C', 'Swift']],
      ['Our Series C funding closed in March.', []],
      ['You will work with C-level executives.', []],
      ['Visit example.net for details.', []],
    ])('%s', (text, expected) => {
      expect(tags(text)).toEqual(expected);
    });
  });

  describe('Go only as a language', () => {
    it.each<[string, string[]]>([
      ['Our backend is written in Go.', ['Go']],
      ['Python, Go, Rust', ['Python', 'Go', 'Rust']],
      ['Experience with Golang', ['Go']],
      ['Go or Java experience', ['Go', 'Java']],
      ['Go microservices at scale', ['Go', 'Microservices']],
      ['Go above and beyond for customers.', []],
      ['Own our Go-to-market strategy.', []],
      ['You go to great lengths to help.', []],
      ['Go live with new customers every week.', []],
      ['Ready, Set, Go!', []],
    ])('%s', (text, expected) => {
      expect(tags(text)).toEqual(expected);
    });

    it('reads a title such as "Senior Go Engineer"', () => {
      expect(tags('', 'Senior Go Engineer')).toEqual(['Go']);
      expect(tags('', 'Backend Engineer (Go)')).toEqual(['Go']);
      expect(tags('', 'Go-to-Market Lead')).toEqual([]);
    });
  });

  describe('R only as a language', () => {
    it.each<[string, string[]]>([
      ['Python, R, SQL', ['Python', 'R', 'SQL']],
      ['Statistical modelling in R', ['R']],
      ['R or Python for analysis', ['R', 'Python']],
      ['SAS/R programming', ['SAS', 'R']],
      ['Lead our R&D team.', []],
      ['Work with R & D on new products.', []],
      ['Section R of the agreement applies.', []],
    ])('%s', (text, expected) => {
      expect(tags(text)).toEqual(expected);
    });
  });

  describe('words that are also ordinary English', () => {
    it.each<[string, string[]]>([
      ['You excel at communication.', []],
      ['Advanced Excel skills', ['Excel']],
      ['Excel, SQL', ['Excel', 'SQL']],
      ['You react quickly to incidents.', []],
      ['Rust never sleeps, but rust on a car is bad.', ['Rust']],
      ['Swift and Kotlin', ['Swift', 'Kotlin']],
      ['a swift response', []],
      ['Start in Spring 2026.', []],
      ['Java Spring developers', ['Java', 'Spring']],
      ['Experience with Chef, Puppet or Ansible', ['Chef', 'Puppet', 'Ansible']],
      ['We are hiring a Sous Chef.', []],
      ['Express yourself clearly.', []],
      ['Express.js APIs', ['Express.js']],
    ])('%s', (text, expected) => {
      expect(tags(text)).toEqual(expected);
    });
  });

  it('orders by mentions, de-duplicates and caps at 15', () => {
    const text =
      'Python Python Python. SQL SQL. Docker. ' +
      'Kafka, Redis, MySQL, Linux, Git, Jira, Figma, Azure, Kotlin, Django, Flask, Terraform, Ansible, Jenkins, Grafana';
    const found = tags(text);
    expect(found.slice(0, 3)).toEqual(['Python', 'SQL', 'Docker']);
    expect(found).toHaveLength(15);
    expect(new Set(found).size).toBe(15);
  });

  it('puts a skill named in the title first', () => {
    expect(tags('We use Python and Python tooling; some Rust.', 'Rust Engineer')[0]).toBe('Rust');
  });

  it('counts tags supplied by the source', () => {
    const job = normalizeJob(rawJob({ tags: ['golang', 'react', 'not-a-skill'] }));
    expect(job.techTags).toEqual(['Go', 'React']);
  });
});
