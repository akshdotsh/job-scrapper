// Test helpers: a FormPage built from static HTML with cheerio, so the filler is tested without
// a browser. It reads fields through the same dom.ts code the Playwright page uses.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { load } from 'cheerio';
import { extractFields, findSubmitSelector, visibleTextOf } from './dom';
import type { FormField, FormPage, FormSession } from './types';

export type FakeCall =
  | { op: 'fill'; field: string; label: string; value: string }
  | { op: 'select'; field: string; label: string; value: string }
  | { op: 'check'; field: string; label: string }
  | { op: 'upload'; field: string; label: string; path: string }
  | { op: 'submit' }
  | { op: 'screenshot'; path: string };

export interface FakePageOptions {
  url: string;
  html: string;
  /** What the page turns into when submit is clicked. Omit it and nothing changes. */
  afterSubmit?: { url?: string; html?: string };
  /** Called after every action, e.g. to make a CAPTCHA appear once the form is filled. */
  onCall?: (call: FakeCall, page: FakeFormPage) => void;
}

export class FakeFormPage implements FormPage {
  /** Everything the filler did to the page, in order. */
  readonly calls: FakeCall[] = [];
  /** Current value per field name (uploads hold the file path, ticked boxes 'on'). */
  readonly values = new Map<string, string>();
  currentUrl: string;
  html: string;
  private readonly options: FakePageOptions;

  constructor(options: FakePageOptions) {
    this.options = options;
    this.currentUrl = options.url;
    this.html = options.html;
  }

  get submitted(): boolean {
    return this.calls.some((call) => call.op === 'submit');
  }

  /** Field name -> value for one kind of call, for compact assertions. */
  valuesOf(op: 'fill' | 'select' | 'upload'): Record<string, string> {
    const out: Record<string, string> = {};
    for (const call of this.calls) {
      if (call.op === 'fill' || call.op === 'select') {
        if (call.op === op) out[call.field] = call.value;
      } else if (call.op === 'upload' && op === 'upload') {
        out[call.field] = call.path;
      }
    }
    return out;
  }

  /** Replace the page, as a navigation or a script would. */
  load(html: string, url: string = this.currentUrl): void {
    this.html = html;
    this.currentUrl = url;
  }

  private record(call: FakeCall): void {
    this.calls.push(call);
    this.options.onCall?.(call, this);
  }

  private requireField(field: FormField): void {
    if (load(this.html)(field.selector).length === 0) {
      throw new Error(`No element matches ${field.selector} ("${field.label}")`);
    }
  }

  async url(): Promise<string> {
    return this.currentUrl;
  }

  async listFields(): Promise<FormField[]> {
    return extractFields(this.html);
  }

  async fill(field: FormField, value: string): Promise<void> {
    this.requireField(field);
    if (['select', 'radio', 'checkbox', 'checkbox-group', 'file'].includes(field.type)) {
      throw new Error(`Cannot type into a ${field.type} field ("${field.label}")`);
    }
    this.values.set(field.name, value);
    this.record({ op: 'fill', field: field.name, label: field.label, value });
  }

  async select(field: FormField, optionLabel: string): Promise<void> {
    this.requireField(field);
    if (!field.options.some((option) => option.label === optionLabel)) {
      throw new Error(`"${field.label}" has no option "${optionLabel}"`);
    }
    this.values.set(field.name, optionLabel);
    this.record({ op: 'select', field: field.name, label: field.label, value: optionLabel });
  }

  async check(field: FormField): Promise<void> {
    this.requireField(field);
    if (field.type !== 'checkbox') throw new Error(`"${field.label}" is not a checkbox`);
    this.values.set(field.name, 'on');
    this.record({ op: 'check', field: field.name, label: field.label });
  }

  async upload(field: FormField, filePath: string): Promise<void> {
    this.requireField(field);
    if (field.type !== 'file') throw new Error(`"${field.label}" is not a file input`);
    this.values.set(field.name, filePath);
    this.record({ op: 'upload', field: field.name, label: field.label, path: filePath });
  }

  async visibleText(): Promise<string> {
    return visibleTextOf(this.html);
  }

  async count(selector: string): Promise<number> {
    return load(this.html)(selector).length;
  }

  async clickSubmit(): Promise<boolean> {
    if (!findSubmitSelector(this.html)) return false;
    const next = this.options.afterSubmit;
    if (next) this.load(next.html ?? this.html, next.url ?? this.currentUrl);
    this.record({ op: 'submit' });
    return true;
  }

  async wait(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5)));
  }

  async screenshot(path: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'fake screenshot');
    this.record({ op: 'screenshot', path });
  }
}

export function createFakeFormPage(options: FakePageOptions): FakeFormPage {
  return new FakeFormPage(options);
}

export interface FakeSession extends FormSession {
  page: FakeFormPage;
  closed: boolean;
}

export function createFakeSession(
  page: FakeFormPage,
  options: { headful?: boolean } = {},
): FakeSession {
  const session: FakeSession = {
    page,
    headful: options.headful ?? false,
    closed: false,
    async close() {
      session.closed = true;
    },
    async waitUntilClosed() {
      session.closed = true;
    },
  };
  return session;
}

/**
 * An `open` function for ApplyDeps that serves fake pages. `pageFor` is called for every open;
 * the sessions it produced are kept in `sessions`, the URLs in `opened`.
 */
export function createFakeOpener(
  pageFor: (url: string) => FakeFormPage,
  options: { headful?: boolean } = {},
): { open: (url: string) => Promise<FakeSession>; sessions: FakeSession[]; opened: string[] } {
  const sessions: FakeSession[] = [];
  const opened: string[] = [];
  return {
    sessions,
    opened,
    async open(url) {
      opened.push(url);
      const session = createFakeSession(pageFor(url), options);
      sessions.push(session);
      return session;
    },
  };
}
