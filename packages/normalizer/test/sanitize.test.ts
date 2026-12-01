import { describe, expect, it } from 'vitest';
import { normalizeJob, sanitizeDescription } from '../src/index';
import { rawJob } from './helpers';

describe('sanitising the description', () => {
  const dirty = [
    '<div class="intro" style="color:red" onclick="steal()">',
    '<h2 id="x">About <span style="font-size:20px">us</span></h2>',
    '<script>alert("x")</script><style>p{display:none}</style>',
    '<p onmouseover="track()">We build <strong>tools</strong> &amp; <em>services</em>.<br>Join us.</p>',
    '<img src="https://track.example.com/pixel.gif" width="1" height="1">',
    '<iframe src="https://evil.example.com"></iframe>',
    '<ul><li>Write code</li><li><p>Review code</p></li></ul>',
    '<p><a href="https://example.com/apply" target="_blank" onclick="x()">Apply</a></p>',
    '<p><a href="javascript:alert(1)">Bad link</a></p>',
    '<table><tr><td>Base</td><td>Bonus</td></tr></table>',
    '</div>',
  ].join('');
  const out = sanitizeDescription(dirty);

  it.each([
    'script',
    'alert',
    'style',
    'display:none',
    'onclick',
    'onmouseover',
    'iframe',
    '<img',
    'pixel.gif',
    'javascript:',
    'class=',
    'id=',
    '<span',
    '<div',
    '<table',
    'target=',
  ])('strips %s', (needle) => {
    expect(out.html).not.toContain(needle);
  });

  it('keeps headings, paragraphs, lists, bold, italic and line breaks', () => {
    expect(out.html).toContain('<h2>About us</h2>');
    expect(out.html).toContain('<strong>tools</strong>');
    expect(out.html).toContain('<em>services</em>');
    expect(out.html).toContain('<br>');
    expect(out.html).toContain('<ul><li>Write code</li>');
  });

  it('keeps http links with rel="nofollow noopener" and unwraps the rest', () => {
    expect(out.html).toContain(
      '<a href="https://example.com/apply" rel="nofollow noopener">Apply</a>',
    );
    expect(out.html).toContain('Bad link');
    expect(out.html).not.toContain('>Bad link</a>');
  });

  it('derives plain text with one block per line and "- " list items', () => {
    expect(out.text).toBe(
      [
        'About us',
        'We build tools & services.',
        'Join us.',
        '- Write code',
        '- Review code',
        'Apply',
        'Bad link',
        'Base',
        'Bonus',
      ].join('\n'),
    );
  });

  it('drops empty paragraphs and collapses whitespace', () => {
    const { html, text } = sanitizeDescription('<p>&nbsp;</p><p>  One   two  </p><p><br></p>');
    expect(text).toBe('One two');
    expect(html).toBe('<p>  One   two  </p>');
  });

  it('turns plain text with blank lines into paragraphs', () => {
    const { html, text } = sanitizeDescription('First line\nsecond line\n\nNext <para> & more');
    expect(html).toBe('<p>First line<br>second line</p><p>Next &lt;para&gt; &amp; more</p>');
    expect(text).toBe('First line\nsecond line\nNext <para> & more');
  });

  it('handles an empty description', () => {
    expect(sanitizeDescription('')).toEqual({ html: '', text: '', contactEmails: [] });
  });
});

describe('no personal data on pages', () => {
  it('removes emails and returns them lower-cased and de-duplicated', () => {
    const out = sanitizeDescription(
      '<p>Send your CV to Jobs@Acme.com or <a href="mailto:jobs@acme.com?subject=Hi">email us</a>.</p>' +
        '<p>Questions: <a href="mailto:priya.k@acme.co.in">priya.k@acme.co.in</a></p>',
    );
    expect(out.contactEmails).toEqual(['jobs@acme.com', 'priya.k@acme.co.in']);
    expect(out.html).not.toMatch(/acme\.co/i);
    expect(out.html).not.toContain('mailto:');
    expect(out.text).toBe('Send your CV to [removed] or email us.\nQuestions: [removed]');
  });

  it('removes no-reply addresses from the page without listing them as contacts', () => {
    const out = sanitizeDescription(
      '<p>Mail comes from noreply@acme.com, no-reply@acme.com and DoNotReply@acme.com.</p>',
    );
    expect(out.contactEmails).toEqual([]);
    expect(out.text).not.toContain('@');
  });

  it('reads an obfuscated address', () => {
    const out = sanitizeDescription('<p>Write to careers [at] acme [dot] io today.</p>');
    expect(out.contactEmails).toEqual(['careers@acme.io']);
    expect(out.text).toBe('Write to [removed] today.');
  });

  it.each([
    'Retina assets are named logo@2x.png in the repo.',
    'All mail comes from an @acme.com address.',
    'Mention us as name@ on the platform.',
    'Follow @acme on social media.',
  ])('does not mistake %s for an email', (text) => {
    const out = sanitizeDescription(`<p>${text}</p>`);
    expect(out.contactEmails).toEqual([]);
    expect(out.text).toBe(text);
  });

  it.each([
    'Call +1 (415) 555-0132 to apply.',
    'Call (415) 555-0132 to apply.',
    'Call 415-555-0132 to apply.',
    'Call +44 20 7946 0958 to apply.',
    'Call 020 7946 0958 to apply.',
    'Call +91 98765 43210 to apply.',
    'Call +91-9876543210 to apply.',
    'Call 98765-43210 to apply.',
    'Call 9876543210 to apply.',
    'Call +49 30 901820 to apply.',
  ])('removes the phone number in "%s"', (text) => {
    expect(sanitizeDescription(`<p>${text}</p>`).text).toBe('Call [removed] to apply.');
  });

  it.each([
    'The range is $120,000 - $150,000 per year.',
    'Salary: 60000-90000 per month.',
    'Salary 60.000 - 75.000 EUR.',
    'We pay 12,00,000 - 18,00,000 INR.',
    'Founded in 2015, we grew through 2019-2024.',
    'Our office is at 500 Howard St, San Francisco, CA 94105-3000.',
    'Bengaluru 560001 is our base.',
    'We serve 85,000+ companies and process $275B.',
    'Requisition 2024-00123 closes on 2026-01-15.',
    'You need 5+ years and a 401(k) is offered.',
    'Job ID 9876543210 for reference.',
    'Work 9-5, 5 days a week.',
  ])('leaves the numbers alone in "%s"', (text) => {
    expect(sanitizeDescription(`<p>${text}</p>`).text).toBe(text);
  });

  it('returns the contacts on the job and keeps them out of the page', () => {
    const job = normalizeJob(
      rawJob({
        descriptionHtml:
          '<p>Reach our recruiter at asha@startup.example or +91 98765 43210.</p><script>x</script>',
      }),
    );
    expect(job.contactEmails).toEqual(['asha@startup.example']);
    expect(job.descriptionText).toBe('Reach our recruiter at [removed] or [removed].');
    expect(job.descriptionHtml).toBe('<p>Reach our recruiter at [removed] or [removed].</p>');
  });

  it('removes a French-style phone number written in pairs', () => {
    expect(sanitizeDescription('<p>Call 06 12 34 56 78 to apply.</p>').text).toBe(
      'Call [removed] to apply.',
    );
  });

  it('stays fast on long runs of text that only look like the start of an address', () => {
    const blob = `${'a.b-c_d+'.repeat(20_000)} ${'12 34 '.repeat(20_000)} ${'$1,000 '.repeat(5_000)}`;
    const started = performance.now();
    const job = normalizeJob(rawJob({ descriptionHtml: `<p>${blob}</p>` }));
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(job.contactEmails).toEqual([]);
  });
});
