// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { hasMailFormatting, renderMailMarkdown } from './mailMarkdown';

/** The markdown body of a mail: the app's dialect, rebuilt from an allowlist with inline styles. */

describe('renderMailMarkdown', () => {
  it('renders the inline marks as bare elements', () => {
    expect(renderMailMarkdown('a **bold** and *it* and ~~gone~~')).toBe(
      '<p style="margin:0 0 .8em">a <strong>bold</strong> and <em>it</em> and <del>gone</del></p>'
    );
  });

  it('renders a list, a quote and code with their inline styles and no class', () => {
    const html = renderMailMarkdown('- one\n- two\n\n> said\n\n`x`');
    expect(html).toBe(
      '<ul style="margin:0 0 .8em;padding-left:1.6em"><li style="margin:0 0 .2em">one</li>' +
        '<li style="margin:0 0 .2em">two</li></ul>' +
        '<blockquote style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex">' +
        '<p style="margin:0 0 .8em">said</p></blockquote>' +
        '<p style="margin:0 0 .8em"><code style="font-family:monospace;background:#f5f5f5;padding:0 .25em;border-radius:3px">x</code></p>'
    );
    expect(html).not.toMatch(/class=/);
  });

  it('keeps a single line break as a <br> (the dialect of the composer)', () => {
    expect(renderMailMarkdown('a\nb')).toBe('<p style="margin:0 0 .8em">a<br>b</p>');
  });

  it('keeps only a safe link address, and nothing else on the anchor', () => {
    expect(renderMailMarkdown('[x](https://example.org/a?b=1&c=2)')).toBe(
      '<p style="margin:0 0 .8em"><a href="https://example.org/a?b=1&amp;c=2">x</a></p>'
    );
    expect(renderMailMarkdown('[x](javascript:alert(1))')).not.toMatch(/href|javascript/);
    expect(renderMailMarkdown('[x](javascript:alert(1))')).toContain('x');
  });

  it('never lets typed raw HTML through: scripts and images vanish, other tags are unwrapped', () => {
    const html = renderMailMarkdown(
      'hi <script>alert(1)</script><img src="https://t.example/p.png" onerror="x()"> <b onclick="y()">b</b>'
    );
    expect(html).not.toMatch(/script|alert|<img|onerror|onclick|<b/);
    expect(html).toContain('hi');
    expect(html).toContain('b');
  });

  it('escapes what is text', () => {
    expect(renderMailMarkdown('1 < 2 & "q"')).toBe(
      '<p style="margin:0 0 .8em">1 &lt; 2 &amp; &quot;q&quot;</p>'
    );
  });

  it('applies the emphasis tolerance of chat and posts', () => {
    expect(renderMailMarkdown('**TOP 5 **')).toContain('<strong>TOP 5</strong>');
  });
});

describe('hasMailFormatting', () => {
  it.each([
    ['plain text', false],
    ['two\nlines', false],
    ['two\n\nparagraphs', false],
    ['', false],
    ['1 < 2', false],
    ['<b>raw</b> html is not formatting', false],
    ['**bold**', true],
    ['- item', true],
    ['> quote', true],
    ['[a](https://example.org)', true],
  ])('%j -> %s', (source, expected) => {
    expect(hasMailFormatting(source)).toBe(expected);
  });
});
