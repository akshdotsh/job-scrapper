// Contracts for the form filler. The filling logic only ever talks to a FormPage, so it runs
// against static HTML in tests and against Playwright in production.
import type { ClaudeClient } from '../claude-types';

export const PLATFORMS = ['greenhouse', 'lever', 'ashby', 'workable'] as const;
export type Platform = (typeof PLATFORMS)[number];

export type FieldType =
  | 'text'
  | 'email'
  | 'tel'
  | 'url'
  | 'number'
  | 'date'
  | 'textarea'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'checkbox-group'
  | 'file'
  | 'password'
  /** A text input driving a scripted dropdown (role=combobox). Its options are not in the HTML. */
  | 'combobox';

export interface FieldOption {
  /** The text the applicant sees. */
  label: string;
  value: string;
  /** CSS selector of this option's own control (radio, checkbox), or of the select. */
  selector: string;
}

export interface FormField {
  /** CSS selector of the control, or of the whole group for radios and checkbox groups. */
  selector: string;
  /** The name attribute, falling back to the id. */
  name: string;
  /** The question as the applicant reads it, without the required marker. */
  label: string;
  type: FieldType;
  required: boolean;
  /** Choices for select, radio and checkbox-group fields; empty otherwise. */
  options: FieldOption[];
}

/** The operations the filler needs from an application page. */
export interface FormPage {
  url(): Promise<string>;
  listFields(): Promise<FormField[]>;
  fill(field: FormField, value: string): Promise<void>;
  /** Choose the option whose label is `optionLabel` in a select, radio group or checkbox group. */
  select(field: FormField, optionLabel: string): Promise<void>;
  /** Tick a single checkbox. */
  check(field: FormField): Promise<void>;
  upload(field: FormField, filePath: string): Promise<void>;
  visibleText(): Promise<string>;
  /** How many elements match a CSS selector (used to spot CAPTCHA widgets and password fields). */
  count(selector: string): Promise<number>;
  /** Click the form's submit button. Resolves false when no submit button was found. */
  clickSubmit(): Promise<boolean>;
  /** Let navigation and scripts settle for up to `ms` before the page is read again. */
  wait(ms: number): Promise<void>;
  /** Full-page screenshot written to `path`. */
  screenshot(path: string): Promise<void>;
}

/** One opened application page and the browser behind it. */
export interface FormSession {
  page: FormPage;
  /** True when the owner can see the window and take over at a hard stop. */
  headful: boolean;
  close(): Promise<void>;
  /** Resolves when the owner has closed the window. Only meaningful when headful. */
  waitUntilClosed?(): Promise<void>;
}

export interface ApplyDeps {
  claude: ClaudeClient;
  open: (url: string) => Promise<FormSession>;
  /** Where screenshots go. Default: the DATA_DIR env var, else ./data. */
  dataDir?: string;
  /** How long to wait for a confirmation after clicking submit. Default 30 s. */
  confirmationTimeoutMs?: number;
  /** How often the page is re-read while waiting for the confirmation. Default 1 s. */
  confirmationPollMs?: number;
  /** Pause between two applications in runApply. Default 4 s. */
  pauseMs?: number;
}

export type NeedsInputReason =
  | 'unsupported'
  | 'no_form'
  | 'missing_resume'
  | 'captcha'
  | 'login_wall'
  | 'legal_declaration'
  | 'question'
  | 'form_changed'
  | 'no_submit_button'
  | 'no_confirmation';

export type ApplyOutcome =
  | {
      applicationId: number;
      result: 'prepared';
      screenshotPath: string;
      answers: Record<string, string>;
    }
  | { applicationId: number; result: 'submitted' }
  | {
      applicationId: number;
      result: 'needs_input';
      reason: NeedsInputReason;
      /** What was written to applications.needs_input_question. */
      question: string;
      /** True when the browser window was left open for the owner (headful hard stop). */
      pageLeftOpen: boolean;
    }
  | { applicationId: number; result: 'skipped'; reason: string };

export class ApplicationNotFoundError extends Error {
  constructor(readonly applicationId: number) {
    super(`Application ${applicationId} does not exist`);
    this.name = 'ApplicationNotFoundError';
  }
}

export class ProfileMissingError extends Error {
  constructor() {
    super('No profile saved yet: fill in /profile before applying.');
    this.name = 'ProfileMissingError';
  }
}

/** submitApplication refuses to run until the owner has approved the filled form. */
export class NotApprovedError extends Error {
  constructor(readonly applicationId: number) {
    super(`Application ${applicationId} is not approved for submission`);
    this.name = 'NotApprovedError';
  }
}

/** There is no reviewed form (screenshot plus saved answers) to submit. */
export class NotPreparedError extends Error {
  constructor(readonly applicationId: number) {
    super(`Application ${applicationId} has no reviewed form to submit`);
    this.name = 'NotPreparedError';
  }
}

/** The application is in a state that must never be submitted (again). */
export class NotSubmittableError extends Error {
  constructor(
    readonly applicationId: number,
    readonly status: string,
  ) {
    super(`Application ${applicationId} has status '${status}' and will not be submitted`);
    this.name = 'NotSubmittableError';
  }
}
