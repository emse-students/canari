// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Log } from '$lib/utils/Log';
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

/** What the sent html may contain, whatever is typed: a parsed tree is checked, not a regex on text. */
function parsed(source: string): Document {
  return new DOMParser().parseFromString(renderMailMarkdown(source), 'text/html');
}
const BANNED = 'script,style,iframe,object,embed,svg,math,form,noscript,img,input,link,meta,base';

/** No element outside the allowlist, no attribute but style and a safe href, no handler. */
function expectInert(source: string): Document {
  const doc = parsed(source);
  expect(doc.body.querySelectorAll(BANNED).length).toBe(0);
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      expect(['style', 'href']).toContain(attr.name);
      if (attr.name === 'href') expect(attr.value).toMatch(/^(https?:|mailto:|tel:)/i);
      if (attr.name === 'style') expect(attr.value).not.toMatch(/url\(|expression\(|@import/i);
    }
  }
  return doc;
}

describe('renderMailMarkdown: hostile markdown links', () => {
  it.each([
    ['a data: link', '[x](data:text/html,<script>alert(1)</script>)'],
    ['a vbscript: link', '[x](vbscript:msgbox(1))'],
    ['an attribute break-out', '[x](" onmouseover="a)'],
    ['a leading-space javascript link', '[x](<  javascript:alert(1)>)'],
    ['a tab-split scheme', '[x](<java\tscript:alert(1)>)'],
    ['a newline-split scheme', '[x](<java\nscript:alert(1)>)'],
    ['a tag break-out', '[x](https://a.b/"><script>alert(1)</script>)'],
  ])('%s leaves no live attribute or script', (_name, source) => {
    const doc = expectInert(source);
    expect(renderMailMarkdown(source)).not.toMatch(/<script/i);
    expect(doc.body.textContent).toContain('x');
  });

  it('a break-out inside an https address stays inside the escaped href', () => {
    const html = renderMailMarkdown('[x](https://a.b/"><script>alert(1)</script>)');
    expect(html).not.toContain('<script');
    for (const a of Array.from(parsed('[x](https://a.b/"><script>)').body.querySelectorAll('a')))
      expect(a.getAttributeNames()).toEqual(['href']);
  });
});

describe('renderMailMarkdown: hostile raw html', () => {
  it.each([
    ['a javascript: anchor', '<a href="javascript:alert(1)">go</a>'],
    ['an anchor with a handler', '<a href="https://ok.example" onclick="x()">go</a>'],
    ['an iframe', '<iframe srcdoc="<p>x</p>"></iframe>go'],
    ['an svg onload', '<svg onload="x()"><circle/></svg>go'],
    ['a style block', '<style>body{background:url(//e.example)}</style>go'],
    ['a form', '<form action="https://e.example"><input name="p"><button>go</button></form>'],
    ['a math element', '<math><mi xlink:href="javascript:x()">go</mi></math>'],
    ['a noscript', '<noscript><p title="</noscript><img src=x onerror=x()>">go</p></noscript>'],
    ['an image in a link', '[![pic](https://e.example/p.png)](https://ok.example)'],
    ['a styled block', '<div style="background:url(https://e.example/x)">go</div>'],
    ['a javascript autolink', '<javascript:alert(1)>go'],
    ['a mixed-case script', '<ScRiPt>alert(1)</sCrIpT>go'],
    ['a mixed-case handler', '<A HREF="JaVaScRiPt:alert(1)" OnClick="x()">go</A>'],
  ])('%s is inert', (_name, source) => {
    expectInert(source);
    expect(renderMailMarkdown(source)).not.toMatch(/alert\(1\)<|<script|onerror|onload|onclick/i);
  });

  it('an anchor keeps its own safe href and nothing else', () => {
    const doc = expectInert('<a href="https://ok.example" onclick="x()" target="_blank">go</a>');
    const a = doc.body.querySelector('a');
    expect(a?.getAttribute('href')).toBe('https://ok.example');
    expect(a?.getAttributeNames()).toEqual(['href']);
  });

  it('css syntax typed as text is escaped text, never a style attribute', () => {
    const html = renderMailMarkdown('expression(alert(1)) and url(https://e.example/x) and a "q"');
    const doc = expectInert('expression(alert(1)) and url(https://e.example/x)');
    expect(doc.body.textContent).toContain('expression(alert(1))');
    expect(doc.body.textContent).toContain('url(https://e.example/x)');
    for (const el of Array.from(parsed('expression(1) url(x)').body.querySelectorAll('[style]')))
      expect(el.getAttribute('style')).not.toMatch(/expression|url\(/);
    expect(html).toContain('&quot;q&quot;');
  });
});

describe('renderMailMarkdown: what is content stays content', () => {
  it('keeps the newline between two inline elements of a raw block (a space, not nothing)', () => {
    const doc = parsed('<div>\n<em>a</em>\n<em>b</em>\n</div>');
    expect(doc.body.textContent?.trim()).toBe('a\nb');
  });

  it('still drops the layout newlines between blocks', () => {
    const html = renderMailMarkdown('- one\n- two\n\n> q');
    expect(html).not.toContain('\n');
  });

  it('an image keeps its alt text as plain text and sends no image', () => {
    const html = renderMailMarkdown('see ![the <b>logo</b>](https://e.example/p.png) here');
    expect(html).not.toMatch(/<img|e\.example/);
    expect(html).toContain('the &lt;b&gt;logo&lt;/b&gt;');
    expect(html).toContain('see ');
  });
});

describe('renderMailMarkdown: what the log says', () => {
  it('a rejected link logs its scheme and never its address', () => {
    const spy = vi.spyOn(Log, 'd').mockImplementation(() => {});
    renderMailMarkdown('[x](javascript:alert(secret))');
    renderMailMarkdown('[y](<data:text/html,top>)');
    const lines = spy.mock.calls.map((c) => String(c[1]));
    spy.mockRestore();
    expect(lines.some((l) => l.includes('scheme javascript'))).toBe(true);
    expect(lines.some((l) => l.includes('scheme data'))).toBe(true);
    expect(lines.join('\n')).not.toMatch(/secret|top/);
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
