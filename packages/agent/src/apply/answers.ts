// Decides what goes into each field. Standard fields, the truthful categories, demographic
// questions and consents are settled here in code; only what is left goes to the model.
import type { Candidate } from '../profile';
import {
  classifyField,
  declineOption,
  normaliseQuestion,
  type StandardKind,
  type TruthfulKind,
} from './fields';
import { askModel, type QuestionContext } from './questions';
import type { FormField, FormPage, Platform } from './types';

/** The saved answer of a ticked checkbox. */
export const CHECKED = 'Checked';

export interface PendingQuestion {
  question: string;
  options: string[];
}

export type Decision =
  | { action: 'set'; value: string }
  /** Left empty on purpose: optional and nothing truthful to put there. */
  | { action: 'blank' }
  | { action: 'ask'; pending: PendingQuestion };

export interface AnswerContext extends QuestionContext {
  platform: Platform;
  profile: Candidate;
  resumePath: string;
}

const CURRENT_COMPANY =
  /^current (company|employer|organi[sz]ation)( name)?$|^(company|employer)( name)?$/;
const NOT_A_PLACE = /^(remote|anywhere|hybrid|worldwide|global)\b/i;

const norm = (text: string): string =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]+$/, '');

/** An answer the owner gave earlier to this exact question (profile.extraFacts). */
export function savedAnswer(profile: Candidate, question: string): string {
  const wanted = normaliseQuestion(question);
  if (!wanted) return '';
  const match = profile.extraFacts.findLast((fact) => normaliseQuestion(fact.question) === wanted);
  return match?.answer.trim() ?? '';
}

function matchOption(field: FormField, value: string): string | null {
  const wanted = norm(value);
  return field.options.find((option) => norm(option.label) === wanted)?.label ?? null;
}

/** The value in the form this field accepts, or null when it does not fit. */
export function fitToField(field: FormField, value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  switch (field.type) {
    case 'select':
    case 'radio':
    case 'checkbox-group':
      return matchOption(field, trimmed);
    case 'number':
      return /^\d+(\.\d+)?$/.test(trimmed) ? trimmed : null;
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
    case 'checkbox':
      return /^(checked|yes|true)$/i.test(trimmed) ? CHECKED : null;
    case 'file':
    case 'password':
      return null;
    default:
      return trimmed;
  }
}

/** The option of a years-of-experience choice that contains `years`; null when none or several do. */
export function experienceOption(field: FormField, years: number): string | null {
  const matches = field.options.filter((option) => {
    const label = option.label.toLowerCase();
    const range = /(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)/.exec(label);
    if (range) return years >= Number(range[1]) && years <= Number(range[2]);
    const atLeast = /(\d+(?:\.\d+)?)\s*(?:\+|or more|and above|and over)/.exec(label);
    if (atLeast) return years >= Number(atLeast[1]);
    const moreThan = /(?:more than|over|above)\s*(\d+(?:\.\d+)?)/.exec(label);
    if (moreThan) return years > Number(moreThan[1]);
    const lessThan = /(?:less than|under|below|fewer than)\s*(\d+(?:\.\d+)?)/.exec(label);
    if (lessThan) return years < Number(lessThan[1]);
    const exact = /^(\d+(?:\.\d+)?)(?:\s*(?:years?|yrs?))?$/.exec(label.trim());
    return exact ? Number(exact[1]) === years : false;
  });
  return matches.length === 1 ? (matches[0]?.label ?? null) : null;
}

function standardValue(kind: StandardKind, context: AnswerContext): string {
  const { profile } = context;
  const [first = '', ...rest] = profile.fullName.trim().split(/\s+/);
  switch (kind) {
    case 'fullName':
      return profile.fullName.trim();
    case 'firstName':
      return first;
    case 'lastName':
      return rest.join(' ');
    case 'email':
      return profile.email;
    case 'phone':
      return profile.phone;
    case 'resume':
      return context.resumePath;
    case 'linkedin':
      return profile.links.linkedin;
    case 'github':
      return profile.links.github;
    case 'portfolio':
      return profile.links.portfolio;
    case 'currentCompany':
      // The profile has no employer field: reuse what the owner answered before.
      return (
        profile.extraFacts.findLast((fact) =>
          CURRENT_COMPANY.test(normaliseQuestion(fact.question)),
        )?.answer ?? ''
      );
    case 'location':
      return profile.locations.find((place) => !NOT_A_PLACE.test(place.trim())) ?? '';
    case 'optionalExtra':
      return '';
  }
}

function truthfulValue(kind: TruthfulKind, profile: Candidate): string {
  switch (kind) {
    case 'workAuthorisation':
      return profile.workAuthorisation;
    case 'expectedSalary':
      return profile.expectedSalary;
    case 'currentSalary':
      return profile.currentSalary;
    case 'noticePeriod':
      return profile.noticePeriod;
    case 'totalExperience':
      return String(profile.yearsOfExperience);
    case 'specificExperience':
      return '';
  }
}

function questionOf(field: FormField): string {
  return field.label || `Unlabelled field (${field.name || field.selector})`;
}

function askOrBlank(field: FormField): Decision {
  if (!field.required) return { action: 'blank' };
  return {
    action: 'ask',
    pending: { question: questionOf(field), options: field.options.map((option) => option.label) },
  };
}

/** First of the candidate values that fits the field. */
function firstFit(field: FormField, values: string[]): Decision | null {
  for (const value of values) {
    const fitted = fitToField(field, value);
    if (fitted !== null) return { action: 'set', value: fitted };
  }
  return null;
}

async function decideCustom(context: AnswerContext, field: FormField): Promise<Decision> {
  const saved = firstFit(field, [savedAnswer(context.profile, field.label)]);
  if (saved) return saved;
  // Uploads other than the resume, and boxes whose meaning is unknown, are never the agent's call.
  if (field.type === 'file' || field.type === 'password' || field.type === 'checkbox') {
    return askOrBlank(field);
  }
  // A scripted dropdown's choices are not in the page, so the model cannot pick one.
  if (!field.label || field.type === 'combobox') return askOrBlank(field);

  const answer = await askModel(context, field);
  return (answer === null ? null : firstFit(field, [answer])) ?? askOrBlank(field);
}

/** What to do with one field of the form. */
export async function decideField(context: AnswerContext, field: FormField): Promise<Decision> {
  const fieldClass = classifyField(context.platform, field);
  const saved = savedAnswer(context.profile, field.label);

  switch (fieldClass.kind) {
    case 'standard': {
      if (fieldClass.standard === 'resume') {
        if (field.type !== 'file') return askOrBlank(field);
        return context.resumePath
          ? { action: 'set', value: context.resumePath }
          : askOrBlank(field);
      }
      if (fieldClass.standard === 'optionalExtra') {
        return field.required ? decideCustom(context, field) : { action: 'blank' };
      }
      return (
        firstFit(field, [standardValue(fieldClass.standard, context), saved]) ?? askOrBlank(field)
      );
    }
    case 'truthful': {
      // Code only: the owner's earlier answer to this exact question, else the profile field.
      const { profile } = context;
      if (fieldClass.truthful === 'totalExperience' && field.options.length > 0) {
        const option = experienceOption(field, profile.yearsOfExperience);
        if (option) return { action: 'set', value: option };
      }
      return (
        firstFit(field, [saved, truthfulValue(fieldClass.truthful, profile)]) ?? askOrBlank(field)
      );
    }
    case 'eeo': {
      const decline = declineOption(field);
      if (decline) return { action: 'set', value: decline };
      // Never chosen by the agent: only the owner's own earlier answer to this exact question.
      return firstFit(field, [saved]) ?? askOrBlank(field);
    }
    case 'privacy':
      return field.required ? { action: 'set', value: CHECKED } : { action: 'blank' };
    case 'custom':
      return decideCustom(context, field);
  }
}

/** Puts a decided value into the page, by field type. */
export async function setField(page: FormPage, field: FormField, value: string): Promise<void> {
  switch (field.type) {
    case 'select':
    case 'radio':
    case 'checkbox-group':
      return page.select(field, value);
    case 'checkbox':
      return page.check(field);
    case 'file':
      return page.upload(field, value);
    default:
      return page.fill(field, value);
  }
}

const OPTIONS_NOTE = /\s*\[options: [^\]]*\]/;
const WAITING_NOTE = /\s*\(\+\d+ more questions? waiting\)\s*$/;

/** The text of applications.needs_input_question for unanswered questions. */
export function formatPendingQuestions(pending: PendingQuestion[]): string {
  const [first, ...rest] = pending;
  if (!first) return '';
  const options = first.options.length > 0 ? ` [options: ${first.options.join(' | ')}]` : '';
  const waiting =
    rest.length > 0
      ? ` (+${rest.length} more question${rest.length === 1 ? '' : 's'} waiting)`
      : '';
  return `${first.question}${options}${waiting}`;
}

/** The bare question out of a needs_input_question written by formatPendingQuestions(). */
export function bareQuestion(text: string): string {
  return text.replace(WAITING_NOTE, '').replace(OPTIONS_NOTE, '').trim();
}
