// Reads an application form out of HTML. Both the Playwright page (through page.content()) and
// the test fake use this, so the field-reading logic is exercised without a browser.
import { load, type CheerioAPI } from 'cheerio';
import type { FieldOption, FieldType, FormField } from './types';

function wrap($: CheerioAPI, selector: string) {
  return $(selector)
    .toArray()
    .map((node) => $(node));
}
type El = ReturnType<typeof wrap>[number];

const CONTROLS = 'input, select, textarea';
const HIDDEN =
  '[hidden], [aria-hidden="true"], [style*="display:none"], [style*="display: none"], ' +
  '[style*="visibility:hidden"], [style*="visibility: hidden"]';
const REQUIRED_MARK = /\s*(\*|✱|\(required\))\s*$/i;
const REQUIRED_CLASS = '[class*="required" i], [class*="asterisk" i]';

const clean = (text: string): string => text.replace(/\s+/g, ' ').trim();
const attr = (name: string, value: string): string =>
  `[${name}="${value.replace(/["\\]/g, '\\$&')}"]`;

function tagOf(el: El): string {
  return String(el.prop('tagName') ?? '').toLowerCase();
}

/** Text of an element without the text of controls inside it (select options, buttons). */
function textOf(el: El): string {
  const copy = el.clone();
  copy.find(`${CONTROLS}, button, script, style`).remove();
  return clean(copy.text());
}

/** Text nodes joined with spaces, so words in neighbouring blocks do not run together. */
function spacedText($: CheerioAPI, root: El): string {
  const parts: string[] = [];
  root
    .find('*')
    .addBack()
    .contents()
    .each((_, node) => {
      if (node.nodeType === 3) parts.push($(node).text());
    });
  return clean(parts.join(' '));
}

/** The visible text of a page: no scripts, styles or elements hidden by attribute. */
export function visibleTextOf(html: string): string {
  const $ = load(html);
  $(`script, style, noscript, template, ${HIDDEN}`).remove();
  return spacedText($, $('body'));
}

function inputType(el: El): FieldType | null {
  const tag = tagOf(el);
  if (tag === 'select') return 'select';
  if (tag === 'textarea') return 'textarea';
  const type = (el.attr('type') ?? 'text').toLowerCase();
  switch (type) {
    case 'hidden':
    case 'submit':
    case 'button':
    case 'image':
    case 'reset':
      return null;
    case 'email':
    case 'tel':
    case 'url':
    case 'number':
    case 'date':
    case 'file':
    case 'password':
    case 'radio':
    case 'checkbox':
      return type;
    default: {
      const scripted =
        el.attr('role') === 'combobox' ||
        ['list', 'both'].includes(el.attr('aria-autocomplete') ?? '') ||
        el.attr('aria-haspopup') === 'listbox';
      return scripted ? 'combobox' : 'text';
    }
  }
}

function cssPath($: CheerioAPI, el: El): string {
  const parts: string[] = [];
  let current = el;
  while (current.length > 0) {
    const tag = tagOf(current);
    if (!tag || tag === 'html') break;
    const id = current.attr('id');
    if (id && $(attr('id', id)).length === 1) {
      parts.unshift(attr('id', id));
      return parts.join(' > ');
    }
    parts.unshift(`${tag}:nth-child(${current.index() + 1})`);
    current = current.parent();
  }
  return ['html', ...parts].join(' > ');
}

function selectorFor($: CheerioAPI, el: El): string {
  const id = el.attr('id');
  if (id && $(attr('id', id)).length === 1) return attr('id', id);
  const name = el.attr('name');
  if (name) {
    const byName = `${tagOf(el)}${attr('name', name)}`;
    if ($(byName).length === 1) return byName;
  }
  return cssPath($, el);
}

interface Label {
  text: string;
  /** Whether the label itself carries a required marker. */
  required: boolean;
}

function labelFrom(el: El): Label {
  const raw = textOf(el);
  return {
    text: clean(raw.replace(REQUIRED_MARK, '')),
    required:
      REQUIRED_MARK.test(raw) || el.is(REQUIRED_CLASS) || el.find(REQUIRED_CLASS).length > 0,
  };
}

/** A label that names this one control: aria-labelledby, label[for], a wrapping label, aria-label. */
function ownLabel($: CheerioAPI, el: El): Label | null {
  const labelledBy = el.attr('aria-labelledby');
  if (labelledBy) {
    const labels = labelledBy
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => labelFrom($(attr('id', id)).first()));
    const text = clean(labels.map((l) => l.text).join(' '));
    if (text) return { text, required: labels.some((l) => l.required) };
  }
  const id = el.attr('id');
  if (id) {
    const label = labelFrom($(`label${attr('for', id)}`).first());
    if (label.text) return label;
  }
  const wrapping = el.closest('label');
  if (wrapping.length > 0) {
    // A wrapping label may also hold helper text ("Attach file"): prefer its own label element.
    const inner = wrapping.find('[class*="label" i]').first();
    const label = labelFrom(inner.length > 0 ? inner : wrapping);
    if (label.text) return label;
  }
  const aria = el.attr('aria-label');
  if (aria && clean(aria)) return { text: clean(aria.replace(REQUIRED_MARK, '')), required: false };
  return null;
}

/**
 * The question a group of controls answers: the legend or label-like element of the nearest
 * ancestor that holds this group and no other field.
 */
function containerLabel($: CheerioAPI, members: El[]): Label | null {
  const first = members[0];
  if (!first) return null;
  const memberNodes = new Set(members.map((m) => m.get(0)));
  const memberIds = new Set(members.map((m) => m.attr('id')).filter(Boolean));
  let ancestor = first.parent();
  for (let depth = 0; depth < 8 && ancestor.length > 0; depth += 1) {
    if (tagOf(ancestor) === 'body' || tagOf(ancestor) === 'form') break;
    const foreign = ancestor
      .find(CONTROLS)
      .toArray()
      .some((node) => !memberNodes.has(node) && inputType($(node)) !== null);
    if (foreign) break;
    const labelledBy = ancestor.attr('aria-labelledby');
    if (labelledBy) {
      const label = labelFrom($(attr('id', labelledBy.split(/\s+/)[0] ?? '')).first());
      if (label.text) return label;
    }
    const candidates = ancestor
      .find('legend, label, [class*="label" i], [class*="question-title" i]')
      .toArray()
      .map((node) => $(node));
    for (const candidate of candidates) {
      if (candidate.find(CONTROLS).length > 0) continue;
      if (memberIds.has(candidate.attr('for'))) continue;
      const label = labelFrom(candidate);
      if (label.text) return label;
    }
    ancestor = ancestor.parent();
  }
  return null;
}

function isRequired(el: El): boolean {
  if (el.attr('required') !== undefined || el.attr('aria-required') === 'true') return true;
  const parent = el.parent();
  return parent.is(REQUIRED_CLASS) || parent.parent().is(REQUIRED_CLASS);
}

/** The form that holds the application: the one with a resume or email field and most controls. */
function applicationScope($: CheerioAPI): El {
  const forms = wrap($, 'form').filter(
    (form) => form.find('input[type="file"], input[type="email"]').length > 0,
  );
  let best: El | null = null;
  for (const form of forms) {
    if (!best || form.find(CONTROLS).length > best.find(CONTROLS).length) best = form;
  }
  return best ?? $('body');
}

function optionLabel($: CheerioAPI, el: El): string {
  return ownLabel($, el)?.text || clean(el.attr('value') ?? '');
}

/** Every fillable field of the application form in an HTML document, in page order. */
export function extractFields(html: string): FormField[] {
  const $ = load(html);
  const controls = applicationScope($)
    .find(CONTROLS)
    .toArray()
    .map((node) => $(node))
    .filter((el) => {
      const type = inputType(el);
      if (type === null || el.attr('disabled') !== undefined) return false;
      // Upload inputs are routinely hidden behind a styled button.
      return type === 'file' || el.closest(HIDDEN).length === 0;
    });

  const groups = new Map<string, El[]>();
  for (const el of controls) {
    const type = inputType(el);
    const name = el.attr('name');
    if ((type === 'radio' || type === 'checkbox') && name) {
      const key = `${type}:${name}`;
      groups.set(key, [...(groups.get(key) ?? []), el]);
    }
  }

  const fields: FormField[] = [];
  const emitted = new Set<string>();
  for (const el of controls) {
    const type = inputType(el);
    if (type === null) continue;
    const name = el.attr('name') ?? el.attr('id') ?? '';
    const members = groups.get(`${type}:${el.attr('name') ?? ''}`) ?? [el];
    const grouped = type === 'radio' || (type === 'checkbox' && members.length > 1);

    if (grouped) {
      const key = `${type}:${el.attr('name') ?? cssPath($, el)}`;
      if (emitted.has(key)) continue;
      emitted.add(key);
      const label = containerLabel($, members);
      const options: FieldOption[] = members.map((member) => ({
        label: optionLabel($, member),
        value: member.attr('value') ?? '',
        selector: selectorFor($, member),
      }));
      const groupName = el.attr('name');
      fields.push({
        selector: groupName
          ? `input${attr('type', type)}${attr('name', groupName)}`
          : cssPath($, el),
        name,
        label: label?.text ?? '',
        type: type === 'radio' ? 'radio' : 'checkbox-group',
        required: members.some(isRequired) || (label?.required ?? false),
        options,
      });
      continue;
    }

    const label = ownLabel($, el) ?? containerLabel($, [el]);
    const selector = selectorFor($, el);
    const options: FieldOption[] =
      type === 'select'
        ? el
            .find('option')
            .toArray()
            .map((node) => $(node))
            .filter((option) => option.attr('disabled') === undefined)
            .map((option) => ({
              label: clean(option.text()),
              value: option.attr('value') ?? clean(option.text()),
              selector,
            }))
            .filter((option) => option.label !== '' && option.value !== '')
        : [];
    fields.push({
      selector,
      name,
      label: label?.text || clean(el.attr('placeholder') ?? ''),
      type,
      required: isRequired(el) || (label?.required ?? false),
      options,
    });
  }
  return fields;
}

const KNOWN_SUBMIT = [
  '#submit_app',
  '#btn-submit',
  '.ashby-application-form-submit-button',
  '[data-ui="apply-button"]',
  '[data-qa="btn-submit"]',
];
const SUBMIT_TEXT = /^(submit( your| my)?( application)?|send( my)? application|apply( now)?)$/i;

/** CSS selector of the application's submit button, or null when none can be told apart. */
export function findSubmitSelector(html: string): string | null {
  const $ = load(html);
  const scope = applicationScope($);
  // Without a recognisable application form, a bare submit button proves nothing (search boxes).
  const hasForm = scope.find('input[type="file"], input[type="email"]').length > 0;
  const inScope = new Set<unknown>(hasForm ? scope.find('*').toArray() : []);
  let best: { el: El; score: number } | null = null;
  for (const el of wrap($, 'button, input[type="submit"], input[type="button"], [role="button"]')) {
    if (el.attr('disabled') !== undefined || el.closest(HIDDEN).length > 0) continue;
    const text = clean(el.text() || (el.attr('value') ?? ''));
    const submitType =
      el.attr('type') === 'submit' || (tagOf(el) === 'button' && el.attr('type') === undefined);
    const node = el.get(0);
    let score = 0;
    if (KNOWN_SUBMIT.some((selector) => el.is(selector))) score = 4;
    else if (SUBMIT_TEXT.test(text) && submitType) score = 3;
    else if (SUBMIT_TEXT.test(text)) score = 2;
    else if (el.attr('type') === 'submit' && node !== undefined && inScope.has(node)) score = 1;
    if (score > (best?.score ?? 0)) best = { el, score };
  }
  return best ? selectorFor($, best.el) : null;
}
