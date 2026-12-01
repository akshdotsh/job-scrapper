// The one model call of the form filler: answer a custom question from the profile, or say a
// human is needed. Sensitive questions never reach this file (see fields.ts and answers.ts).
import { z } from 'zod';
import { ClaudeRefusalError, type ClaudeClient } from '../claude-types';
import type { Candidate } from '../profile';
import type { FormField } from './types';

export const formAnswerSchema = z.object({
  /** The text to put in the field, or null when a human must answer. */
  answer: z.string().nullable(),
  needsHuman: z.boolean(),
  /** The profile fact(s) the answer rests on. */
  basis: z.string(),
});
export type FormAnswer = z.infer<typeof formAnswerSchema>;

export const FORM_ANSWER_SYSTEM = `You answer one question on a job application form on behalf of a candidate. The candidate's profile is given to you as JSON. It is the only source of facts you may use.

Rules:
- Use only facts present in the profile JSON, including its "extraFacts" (answers the candidate has given to earlier form questions). Never invent, assume, round up or embellish experience, skills, employers, education, dates, numbers, motivations or preferences.
- If the profile holds no fact that answers the question, set "needsHuman" to true and "answer" to null. Asking the candidate is always better than guessing.
- Never answer questions about work authorisation, visa or sponsorship, salary or compensation, notice period or start date, or the number of years of experience. Set "needsHuman" to true for those.
- Never answer demographic questions, legal declarations, consents or anything that asks the candidate to certify, declare or sign. Set "needsHuman" to true for those.
- When options are listed, "answer" must be exactly one of the options, copied character for character. If no option is supported by the profile, set "needsHuman" to true.
- Write as the candidate, in the first person, in plain text. One line for a short field; at most 120 words for a long answer. No flattery and no filler.
- "basis" names the profile fact or facts the answer rests on. Leave it empty when "needsHuman" is true.`;

/**
 * The profile as the model sees it. Salary, notice period and work authorisation are left out:
 * those are answered by direct lookup in code, so the model has no reason to hold them.
 */
export function profileForModel(profile: Candidate): string {
  const {
    currentSalary: _c,
    expectedSalary: _e,
    noticePeriod: _n,
    workAuthorisation: _w,
    ...rest
  } = profile;
  return JSON.stringify(rest, null, 2);
}

export interface QuestionContext {
  claude: ClaudeClient;
  /** Output of profileForModel(). Identical across calls so it is served from the prompt cache. */
  profileJson: string;
  jobTitle: string;
  company: string;
}

/**
 * Asks the model to answer one custom question from the profile.
 * Resolves null when a human has to answer: the model said so, declined, or gave no basis.
 */
export async function askModel(context: QuestionContext, field: FormField): Promise<string | null> {
  const options = field.options.map((option) => option.label);
  const user = [
    `Company: ${context.company}`,
    `Job title: ${context.jobTitle}`,
    `Question: ${field.label}`,
    `Field type: ${field.type}${field.required ? ' (required)' : ' (optional)'}`,
    options.length > 0 ? `Options:\n${options.map((option) => `- ${option}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  let reply: FormAnswer;
  try {
    reply = await context.claude.structured({
      tier: 'draft',
      system: FORM_ANSWER_SYSTEM,
      cachedContext: [`Candidate profile (JSON):\n${context.profileJson}`],
      user,
      schema: formAnswerSchema,
      maxTokens: 700,
    });
  } catch (error) {
    if (error instanceof ClaudeRefusalError) return null;
    throw error;
  }

  const answer = reply.answer?.trim() ?? '';
  // An answer with no stated basis cannot be traced to the profile, so it is not used.
  if (reply.needsHuman || answer === '' || reply.basis.trim() === '') return null;
  return answer;
}
