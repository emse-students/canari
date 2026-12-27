import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatInlineSegments, hasFormatMarker, PLAIN_STYLE } from './inlineFormat';
import { splitTextWithLinks, stripInlineFormat, shortenReplyPreview } from './messageDisplay';

/** Compact view of a message's runs: `[text, 'bold italic']`, a link as `<url>`. */
function view(text: string): Array<[string, string]> {
  return formatInlineSegments(splitTextWithLinks(text)).map((r) => {
    const names = (['bold', 'italic', 'strike', 'code'] as const).filter((k) => r.style[k]);
    return [r.type === 'link' ? `<${r.value}>` : r.value, names.join(' ')];
  });
}

describe('markers that format', () => {
  it('reads *bold* and **bold**', () => {
    expect(view('un *gras* ici')).toEqual([
      ['un ', ''],
      ['gras', 'bold'],
      [' ici', ''],
    ]);
    expect(view('un **gras** ici')).toEqual([
      ['un ', ''],
      ['gras', 'bold'],
      [' ici', ''],
    ]);
  });

  it('reads _italic_, ~strike~ and `code`', () => {
    expect(view('_a_')).toEqual([['a', 'italic']]);
    expect(view('~a b~')).toEqual([['a b', 'strike']]);
    expect(view('`a b`')).toEqual([['a b', 'code']]);
  });

  it('closes before punctuation and after an opening bracket', () => {
    expect(view('(*oui*), _non_.')).toEqual([
      ['(', ''],
      ['oui', 'bold'],
      ['), ', ''],
      ['non', 'italic'],
      ['.', ''],
    ]);
  });

  it('nests spans', () => {
    expect(view('*gras _et italique_ fin*')).toEqual([
      ['gras ', 'bold'],
      ['et italique', 'bold italic'],
      [' fin', 'bold'],
    ]);
    expect(view('**a *b* c**')).toEqual([
      ['a ', 'bold'],
      ['b', 'bold'],
      [' c', 'bold'],
    ]);
  });

  it('handles accents and emoji around a span', () => {
    expect(view('*é*')).toEqual([['é', 'bold']]);
    expect(view('😀*oui*😀')).toEqual([
      ['😀', ''],
      ['oui', 'bold'],
      ['😀', ''],
    ]);
  });
});

describe('markers that stay literal', () => {
  it.each([
    '2 * 3 * 4',
    'snake_case_name',
    'a*b*c',
    '* liste',
    '*seul',
    'fini*',
    '** **',
    '____',
    '**x*',
    '__init__',
    '~ ~',
    '``',
    '* a*',
    '*a *',
    'foo*bar* baz',
    'x_y_ z',
    'abc~d~',
  ])('%s', (text) => {
    expect(view(text)).toEqual([[text, '']]);
  });

  it('does not cross a newline', () => {
    expect(view('*a\nb*')).toEqual([['*a\nb*', '']]);
  });

  it('keeps an unmatched marker beside a matched one', () => {
    expect(view('*a* et *b')).toEqual([
      ['a', 'bold'],
      [' et *b', ''],
    ]);
  });

  it('a text without a marker is returned as one plain run', () => {
    expect(hasFormatMarker('bonjour')).toBe(false);
    expect(view('bonjour')).toEqual([['bonjour', '']]);
    expect(formatInlineSegments([])).toEqual([]);
  });
});

describe('code spans are literal inside', () => {
  it('shows markers typed inside code', () => {
    expect(view('`*pas gras*`')).toEqual([['*pas gras*', 'code']]);
    expect(view('`a_b_c` et `_x_`')).toEqual([
      ['a_b_c', 'code'],
      [' et ', ''],
      ['_x_', 'code'],
    ]);
  });

  it('a code span can sit inside bold', () => {
    expect(view('*voir `x` ici*')).toEqual([
      ['voir ', 'bold'],
      ['x', 'bold code'],
      [' ici', 'bold'],
    ]);
  });
});

describe('links stay whole', () => {
  it('never reads a marker inside a URL', () => {
    const url = 'https://example.com/a_b_c/*d*/~e~';
    expect(view(`voir ${url}`)).toEqual([
      ['voir ', ''],
      [`<${url}>`, ''],
    ]);
  });

  it('a link inside bold is still a link, and carries the style', () => {
    const runs = formatInlineSegments(splitTextWithLinks('*voir https://example.com/x_y_z ok*'));
    expect(runs.map((r) => r.type)).toEqual(['text', 'link', 'text']);
    const link = runs[1];
    expect(link.type === 'link' && link.value).toBe('https://example.com/x_y_z');
    expect(link.style.bold).toBe(true);
  });

  it('a marker stuck to a URL belongs to the URL, as it always did', () => {
    expect(view('_https://example.com_')).toEqual([
      ['_', ''],
      ['<https://example.com_>', ''],
    ]);
  });

  it('a typed U+FFFC is text, never a link', () => {
    expect(view('a\uFFFC*b*')).toEqual([
      ['a\uFFFC', ''],
      ['b', 'bold'],
    ]);
  });
});

describe('mentions pass through the text run', () => {
  it('keeps the @[id] token whole inside a span', () => {
    const id = 'ab'.repeat(32);
    expect(view(`*salut @[${id}] !*`)).toEqual([[`salut @[${id}] !`, 'bold']]);
  });
});

describe('safety: HTML is only ever text', () => {
  it('leaves tags as text in the runs', () => {
    const runs = formatInlineSegments(
      splitTextWithLinks('*<script>alert(1)</script>* <img src=x onerror=alert(1)>')
    );
    expect(runs.map((r) => r.value).join('')).toBe(
      '<script>alert(1)</script> <img src=x onerror=alert(1)>'
    );
    expect(runs[0].style.bold).toBe(true);
  });
});

describe('stripInlineFormat', () => {
  it('removes the markers the bubble would have drawn', () => {
    expect(stripInlineFormat('*a* _b_ ~c~ `d` **e**')).toBe('a b c d e');
    expect(stripInlineFormat('*gras _et_ fin*')).toBe('gras et fin');
  });

  it('keeps what the bubble keeps literal', () => {
    for (const t of ['2 * 3 * 4', 'snake_case_name', 'rien', '']) {
      expect(stripInlineFormat(t)).toBe(t);
    }
    expect(stripInlineFormat('`*x*`')).toBe('*x*');
  });

  it('gives a URL and a bare domain back as typed', () => {
    expect(stripInlineFormat('*voir* https://a.example/x_y_z et canari-emse.fr/*')).toBe(
      'voir https://a.example/x_y_z et canari-emse.fr/*'
    );
    expect(stripInlineFormat('_canari-emse.fr_ ok')).toBe('canari-emse.fr ok');
  });

  it('feeds the reply quote and the preview lines', () => {
    expect(shortenReplyPreview('*Important*: rdv _demain_')).toBe('Important: rdv demain');
  });

  it('PLAIN_STYLE is shared and frozen', () => {
    expect(Object.isFrozen(PLAIN_STYLE)).toBe(true);
  });
});

/**
 * The client's half of `libs/contracts/inline-format-strip.cases.json`, whose other half is Rust's
 * `strip_inline_format` (the native notification banners). Both assert every case.
 */
describe('the strip contract shared with the native banners', () => {
  const ROOT = join(__dirname, '..', '..', '..', '..', '..');
  const { cases } = JSON.parse(
    readFileSync(join(ROOT, 'libs', 'contracts', 'inline-format-strip.cases.json'), 'utf8')
  ) as { cases: Array<{ input: string; output: string }> };

  it('holds enough cases to mean something', () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
  });

  it.each(cases.map((c) => [c.input, c.output]))('%j -> %j', (input, output) => {
    expect(stripInlineFormat(input)).toBe(output);
  });
});
