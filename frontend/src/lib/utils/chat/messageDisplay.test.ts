import {
  extractFirstUrl,
  extractPreviewUrls,
  gifPreviewUrl,
  gifSizeFromUrl,
  isAngleBracketAutolink,
  isGifUrl,
  splitTextWithLinks,
  splitWithHighlight,
  withGifSize,
} from './messageDisplay';

describe('gifPreviewUrl - what a reply preview draws for a GIF', () => {
  const KLIPY = 'https://static.klipy.com/ii/abc/def.gif#cn-size=498x280';

  it('returns the whole address, size fragment included, for a message that is one GIF link', () => {
    expect(gifPreviewUrl(KLIPY)).toBe(KLIPY);
    expect(gifPreviewUrl(`  ${KLIPY}\n`)).toBe(KLIPY);
  });

  it('turns a Giphy page into the direct picture, as the bubble does', () => {
    expect(gifPreviewUrl('https://giphy.com/gifs/funny-abc123')).toBe(
      'https://media.giphy.com/media/abc123/giphy.gif'
    );
  });

  it('is null for text around the link, a plain link, plain text and nothing', () => {
    expect(gifPreviewUrl(`regarde ${KLIPY}`)).toBeNull();
    expect(gifPreviewUrl('https://example.com/page')).toBeNull();
    expect(gifPreviewUrl('bonjour')).toBeNull();
    expect(gifPreviewUrl('')).toBeNull();
  });
});

describe('a GIF size in the URL fragment', () => {
  const GIF = 'https://static.klipy.com/ii/abc/def.gif';

  it('round-trips through the fragment', () => {
    const sized = withGifSize(GIF, 498, 280);
    expect(sized).toBe(`${GIF}#cn-size=498x280`);
    expect(gifSizeFromUrl(sized)).toEqual({ width: 498, height: 280 });
  });

  it('leaves the URL an OLD client reads exactly as before', () => {
    // The old reader asks `isGifUrl` of the path, extracts the link from the text, and hands the
    // whole URL to an <img>, which never sends a fragment to the host.
    const sized = withGifSize(GIF, 498, 280);
    expect(isGifUrl(sized)).toBe(true);
    expect(extractFirstUrl(`look ${sized}`)).toBe(sized);
  });

  it('answers nothing for an old link, a foreign fragment or a nonsense size', () => {
    expect(gifSizeFromUrl(GIF)).toBeNull();
    expect(gifSizeFromUrl(`${GIF}#t=3`)).toBeNull();
    expect(gifSizeFromUrl(`${GIF}#cn-size=0x280`)).toBeNull();
    expect(withGifSize(GIF, 0, 280)).toBe(GIF);
    expect(withGifSize(GIF, Number.NaN, 280)).toBe(GIF);
  });
});

describe('isAngleBracketAutolink', () => {
  it('detects <url> wrapper', () => {
    const text = 'voir <https://example.com> ici';
    const start = text.indexOf('https');
    const end = start + 'https://example.com'.length;
    expect(isAngleBracketAutolink(text, start, end)).toBe(true);
  });
});

describe('extractFirstUrl', () => {
  it('returns bare URLs', () => {
    expect(extractFirstUrl('https://example.com/path')).toBe('https://example.com/path');
  });

  it('skips angle-bracket autolinks', () => {
    expect(extractFirstUrl('lien <https://example.com> fin')).toBe(null);
  });

  it('returns first bare URL when autolink precedes it', () => {
    expect(extractFirstUrl('<https://a.com> puis https://b.com')).toBe('https://b.com');
  });

  it('keeps a closing parenthesis that belongs to the URL', () => {
    // The case that broke in production: the preview endpoint answered 400 and the rendered
    // href pointed at a page that does not exist.
    expect(extractFirstUrl('https://fr.wikipedia.org/wiki/Signal_(application)')).toBe(
      'https://fr.wikipedia.org/wiki/Signal_(application)'
    );
  });

  it('drops a closing parenthesis that wraps the URL', () => {
    expect(extractFirstUrl('voir (https://example.com) fin')).toBe('https://example.com');
  });

  it('drops trailing sentence punctuation after a balanced URL', () => {
    expect(extractFirstUrl('https://en.wikipedia.org/wiki/Cat_(x)!')).toBe(
      'https://en.wikipedia.org/wiki/Cat_(x)'
    );
  });
});

describe('splitTextWithLinks', () => {
  it('marks autolink URLs with noEmbed', () => {
    const segments = splitTextWithLinks('x <https://example.com> y');
    const link = segments.find((s) => s.type === 'link');
    expect(link).toMatchObject({ value: 'https://example.com', noEmbed: true });
  });

  it('keeps normal links embeddable', () => {
    const segments = splitTextWithLinks('https://example.com');
    expect(segments).toContainEqual({ type: 'link', value: 'https://example.com' });
  });

  it('does not swallow the punctuation it trims off a URL', () => {
    // Resuming after the raw match instead of after the link deleted the character from the
    // rendered message entirely - the reader lost the full stop, not just the link.
    const segments = splitTextWithLinks('voir https://example.com. fin');
    expect(segments).toContainEqual({ type: 'link', value: 'https://example.com' });
    expect(segments.map((s) => (s.type === 'text' ? s.value : '')).join('')).toContain('. fin');
  });

  it('links a URL with balanced parentheses and keeps the sentence intact', () => {
    const segments = splitTextWithLinks('voir (https://x.com/a_(b)) fin');
    expect(segments).toContainEqual({ type: 'link', value: 'https://x.com/a_(b)' });
    expect(segments.map((s) => (s.type === 'text' ? s.value : '')).join('')).toContain(') fin');
  });

  it('linkifies the whitelisted canari-emse.fr with no scheme', () => {
    const segments = splitTextWithLinks('voir canari-emse.fr stp');
    expect(segments).toContainEqual({ type: 'link', value: 'https://canari-emse.fr' });
  });

  it('linkifies the whitelisted gallery.mitv.fr with no scheme', () => {
    const segments = splitTextWithLinks('photos sur gallery.mitv.fr merci');
    expect(segments).toContainEqual({ type: 'link', value: 'https://gallery.mitv.fr' });
  });

  it('linkifies any subdomain of emse.fr, and the bare apex itself', () => {
    for (const domain of ['emse.fr', 'portail.emse.fr', 'chat.portail.emse.fr']) {
      const segments = splitTextWithLinks(`voir ${domain} stp`);
      expect(segments).toContainEqual({ type: 'link', value: `https://${domain}` });
    }
  });

  it('does not linkify a bare domain outside the whitelist, even with a common TLD', () => {
    for (const text of ['example.fr', 'canari-emse.com', 'notemse.fr']) {
      const segments = splitTextWithLinks(text);
      expect(segments.some((s) => s.type === 'link')).toBe(false);
    }
  });

  it('does not linkify French inclusive writing that looks like a bare domain', () => {
    for (const text of ['auteur.rice', 'cher.e.s', 'Bonjour.Comment']) {
      const segments = splitTextWithLinks(text);
      expect(segments.some((s) => s.type === 'link')).toBe(false);
    }
  });

  it('does not re-linkify the host of an already-schemed URL', () => {
    const segments = splitTextWithLinks('https://canari-emse.fr/chat');
    const links = segments.filter((s) => s.type === 'link');
    expect(links).toEqual([{ type: 'link', value: 'https://canari-emse.fr/chat' }]);
  });
});

describe('splitWithHighlight', () => {
  /** Rebuilds the original from the parts: a highlighter that loses a character is a corrupted view. */
  const rejoin = (parts: Array<{ text: string; hit: boolean }>) =>
    parts.map((p) => p.text).join('');

  it('highlights an accented word found by its unaccented spelling', () => {
    const text = 'La réunion générale';
    const parts = splitWithHighlight(text, 'reunion');
    expect(parts).toEqual([
      { text: 'La ', hit: false },
      { text: 'réunion', hit: true },
      { text: ' générale', hit: false },
    ]);
    expect(rejoin(parts)).toBe(text);
  });

  /**
   * THE DRIFT THIS EXISTS TO PREVENT. Every accent BEFORE the match shortens the folded text by one,
   * so a folded offset used against the original starts the highlight that many characters early -
   * silently, and only on the corpus this app actually carries.
   */
  it('lands on the match however many accents precede it', () => {
    const text = 'ééé canari';
    const parts = splitWithHighlight(text, 'canari');
    expect(parts).toEqual([
      { text: 'ééé ', hit: false },
      { text: 'canari', hit: true },
    ]);
  });

  /** A decomposed original is SHORTER folded than it is long, which no length assumption survives. */
  it('slices correctly when the original is decomposed', () => {
    const text = 'Réunion'.normalize('NFD');
    const parts = splitWithHighlight(text, 'reunion');
    expect(parts).toEqual([{ text, hit: true }]);
  });

  it('highlights every occurrence, not just the first', () => {
    const parts = splitWithHighlight('ab AB ab', 'ab');
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['ab', 'AB', 'ab']);
    expect(rejoin(parts)).toBe('ab AB ab');
  });

  it('returns the text untouched when there is nothing to look for', () => {
    expect(splitWithHighlight('canari', '')).toEqual([{ text: 'canari', hit: false }]);
    expect(splitWithHighlight('canari', 'perroquet')).toEqual([{ text: 'canari', hit: false }]);
  });
});

describe('extractPreviewUrls', () => {
  it('returns every distinct link, in the order of the text', () => {
    const text =
      'Polo: [site](https://a.example/polo). Goodies: https://canari.emse.fr/forms/1, again https://a.example/polo';
    expect(extractPreviewUrls(text)).toEqual([
      'https://a.example/polo',
      'https://canari.emse.fr/forms/1',
    ]);
  });

  it('skips <url> autolinks and returns nothing for a text without a link', () => {
    expect(extractPreviewUrls('see <https://x.example> here')).toEqual([]);
    expect(extractPreviewUrls('no link')).toEqual([]);
  });

  it('skips a URL written as code: a span, a backtick or tilde fence, an indented block', () => {
    expect(extractPreviewUrls('run `curl https://api.example/v1` now')).toEqual([]);
    expect(extractPreviewUrls('```\nhttps://a.example\n```')).toEqual([]);
    expect(extractPreviewUrls('~~~\r\nhttps://a.example\r\n~~~')).toEqual([]);
    expect(extractPreviewUrls('Code:\n\n    https://a.example\n\nhttps://b.example')).toEqual([
      'https://b.example',
    ]);
    // A single backtick with no closer is not a span: the URL after it is a link.
    expect(extractPreviewUrls('a ` b https://c.example')).toEqual(['https://c.example']);
  });

  it('draws a link once with or without its trailing slash, keeping the first spelling', () => {
    expect(extractPreviewUrls('https://x.example and https://x.example/')).toEqual([
      'https://x.example',
    ]);
    expect(extractPreviewUrls('https://x.example/a/ then https://x.example/a')).toEqual([
      'https://x.example/a/',
    ]);
  });
});

describe('extractPreviewUrls - markdown links and prose punctuation (2026-12-06 post)', () => {
  const KEYED = 'https://adventofcode.com/2026/leaderboard/private/view/4561917?view_key=4126f580';

  it('reads the target of [text](url), not the text and not the glued pair', () => {
    expect(
      extractPreviewUrls('Site : [https://adventofcode.com](https://adventofcode.com)')
    ).toEqual(['https://adventofcode.com']);
    expect(extractPreviewUrls('see [the board](https://b.example/x) now')).toEqual([
      'https://b.example/x',
    ]);
  });

  it('previews only the target when the text is another URL', () => {
    expect(extractPreviewUrls('[https://a.example](https://b.example)')).toEqual([
      'https://b.example',
    ]);
  });

  it('keeps the query string of the target, once, for the exact string of the report', () => {
    expect(extractPreviewUrls(`Le classement : [${KEYED}](${KEYED})`)).toEqual([KEYED]);
  });

  it('cuts a bare URL at "](" when the markdown target does not match', () => {
    expect(extractPreviewUrls('x https://a.example](oops')).toEqual(['https://a.example']);
  });

  it('keeps a balanced parenthesis inside a markdown target', () => {
    expect(
      extractPreviewUrls('[Signal](https://en.wikipedia.org/wiki/Signal_(application))')
    ).toEqual(['https://en.wikipedia.org/wiki/Signal_(application)']);
  });

  it('stops a bare URL at trailing punctuation and an unbalanced bracket', () => {
    expect(extractPreviewUrls('(https://a.example/p), puis https://b.example/q.')).toEqual([
      'https://a.example/p',
      'https://b.example/q',
    ]);
    expect(extractPreviewUrls('[voir https://a.example/p]')).toEqual(['https://a.example/p']);
  });

  it('deduplicates a link written as markdown and bare', () => {
    expect(extractPreviewUrls(`[${KEYED}](${KEYED}) et ${KEYED} et ${KEYED}.`)).toEqual([KEYED]);
  });
});
