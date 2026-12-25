/**
 * LIGHT INLINE FORMATTING OF A MESSAGE, READ FROM MARKERS TYPED BY HAND (owner request, 2026-12).
 *
 * `*bold*` or `**bold**`, `_italic_`, `~strike~` and `` `code` `` - and nothing else: no heading, list,
 * link syntax, image or quote. It is a READING of the text, never a change to it: the plaintext in
 * the encrypted payload keeps its markers, so an older client simply shows them.
 *
 * THE WORD-HUGGING RULE (WhatsApp's): an opening marker is preceded by the start of the text or a
 * non-word character and followed by a non-space; a closing marker is preceded by a non-space and
 * followed by the end or a non-word character. So `2 * 3 * 4` and `snake_case_name` stay literal.
 * A span never crosses a newline, is never empty, and the text of a code span is literal inside.
 * Spans nest (`*bold _both_*`), which falls out of the recursion.
 *
 * LINKS ARE OPAQUE. The caller hands over text and link segments (`splitTextWithLinks`); a link is
 * one placeholder character that no marker can match, so a URL holding `_` or `*` is never broken,
 * and a link inside a span is still a link (its style rides on the segment). Mentions need nothing:
 * the `@[id]` token holds no marker character, and a mention inside a span stays in its text run,
 * which the component hands to `MessageInlineText`.
 *
 * Pure and allocation-light: it runs on every render of a bubble, so it does not log.
 */

/** The four styles a span can carry; nested spans carry several. */
export interface InlineStyle {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
}

/** No formatting at all. Shared and frozen: compare with {@link isPlainStyle}, never mutate. */
export const PLAIN_STYLE: Readonly<InlineStyle> = Object.freeze({
  bold: false,
  italic: false,
  strike: false,
  code: false,
});

/** True when a run carries no style (the component then renders it without a wrapper). */
export function isPlainStyle(style: InlineStyle): boolean {
  return !style.bold && !style.italic && !style.strike && !style.code;
}

/** Whatever the caller splits a message into: runs of text and opaque links. */
interface SegmentLike {
  type: 'text' | 'link';
  value: string;
}

/** A run of the result: the input segment's own fields, plus the style that applies to it. */
export type StyledSegment<S extends SegmentLike> =
  | ({ type: 'text'; value: string } & { style: InlineStyle })
  | (Extract<S, { type: 'link' }> & { style: InlineStyle });

/** Stands for one link in the scanned string. Position, not value, identifies a real link. */
const LINK_PLACEHOLDER = '\uFFFC';

const MARKERS = '*_~`';

/** The cheap pre-test: a text with none of these characters has nothing to format. */
export function hasFormatMarker(text: string): boolean {
  for (const c of MARKERS) if (text.includes(c)) return true;
  return false;
}

const WORD_RE = /[\p{L}\p{N}_]/u;

function isWord(c: string | undefined): boolean {
  return c !== undefined && WORD_RE.test(c);
}

function isSpace(c: string | undefined): boolean {
  return c === undefined || /\s/.test(c);
}

/**
 * Where the span opened by the marker at `i` closes, or `-1` when it does not open one.
 * `len` is the marker's width (2 for `**`). `end` bounds the search (a parent span's closer).
 */
function findCloser(flat: string, i: number, len: number, end: number): number {
  const c = flat[i];
  // Opening: after a non-word, before a non-space that is not the marker itself (`__x__`, `**x*`).
  if (isWord(flat[i - 1]) || flat[i - 1] === c) return -1;
  const after = flat[i + len];
  if (i + len >= end || isSpace(after) || after === c) return -1;

  for (let j = i + len + 1; j + len <= end; j++) {
    const here = flat[j];
    if (here === '\n') return -1;
    if (here !== c) continue;
    if (len === 2 && flat[j + 1] !== c) continue;
    // Closing: after a non-space, before the end or a non-word; never inside a longer run.
    if (isSpace(flat[j - 1]) || flat[j - 1] === c) continue;
    const next = flat[j + len];
    if (next === c || isWord(next)) continue;
    return j;
  }
  return -1;
}

/**
 * Reads the markers of a message and returns its runs, each with the style that applies. Adjacent
 * runs with one style are merged; a link always stands alone. Text with no marker comes back as it
 * went in, so the unformatted message costs one scan.
 */
export function formatInlineSegments<S extends SegmentLike>(segments: S[]): StyledSegment<S>[] {
  let flat = '';
  const linkAt = new Map<number, Extract<S, { type: 'link' }>>();
  for (const seg of segments) {
    if (seg.type === 'link') {
      linkAt.set(flat.length, seg as Extract<S, { type: 'link' }>);
      flat += LINK_PLACEHOLDER;
    } else {
      flat += seg.value;
    }
  }

  const out: StyledSegment<S>[] = [];
  if (!hasFormatMarker(flat)) {
    for (const seg of segments) {
      out.push(
        seg.type === 'link'
          ? ({ ...seg, style: PLAIN_STYLE } as StyledSegment<S>)
          : { type: 'text', value: seg.value, style: PLAIN_STYLE }
      );
    }
    return out;
  }

  const pushChar = (index: number, style: InlineStyle) => {
    const link = linkAt.get(index);
    if (link) {
      out.push({ ...link, style } as StyledSegment<S>);
      return;
    }
    const last = out.at(-1);
    if (last && last.type === 'text' && last.style === style) {
      last.value += flat[index];
    } else {
      out.push({ type: 'text', value: flat[index], style });
    }
  };

  const scan = (start: number, end: number, style: InlineStyle) => {
    let i = start;
    while (i < end) {
      const c = flat[i];
      if (!style.code && MARKERS.includes(c)) {
        const len = c === '*' && flat[i + 1] === '*' ? 2 : 1;
        const close = findCloser(flat, i, len, end);
        if (close !== -1) {
          const inner: InlineStyle =
            c === '`'
              ? { ...style, code: true }
              : c === '~'
                ? { ...style, strike: true }
                : c === '_'
                  ? { ...style, italic: true }
                  : { ...style, bold: true };
          scan(i + len, close, inner);
          i = close + len;
          continue;
        }
      }
      pushChar(i, style);
      i++;
    }
  };
  scan(0, flat.length, PLAIN_STYLE);
  return out;
}
