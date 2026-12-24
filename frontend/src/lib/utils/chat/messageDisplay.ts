import { codeRanges, insideCode } from '$lib/utils/markdownCode';
import { formatMentionsForPreview } from '$lib/utils/mentions.parse';
import { formatInlineSegments, hasFormatMarker } from '$lib/utils/chat/inlineFormat';
import { foldForSearch, foldWithIndex } from '$lib/utils/textFold';

/** Pure display utilities for rendering message text, URLs, GIFs, and bubble shapes. */

/** Longest raw reply preview a sender stores, before the ellipsis mark. */
export const REPLY_PREVIEW_STORED_MAX = 100;

/**
 * Cuts the preview a reply STORES, and MARKS the cut with an ellipsis.
 *
 * It used to be a bare `slice(0, 100)` of the raw text, where an `@[uuid]` mention token weighs ~40
 * characters but is drawn as a short name: the quote of a message with a mention was cut at 100 raw
 * characters, rendered under the 84 that `shortenReplyPreview` allows, and so ended mid-word with
 * NO ellipsis (user, 2026-10-05). A cut that lands inside a token is pulled back before it, or the
 * token stops parsing and the quote shows the raw `@[3f9a` instead of a name.
 */
export function cutReplyPreview(text: string): string {
  if (text.length <= REPLY_PREVIEW_STORED_MAX) return text;
  let cut = text.slice(0, REPLY_PREVIEW_STORED_MAX);
  const open = cut.lastIndexOf('@[');
  if (open > cut.lastIndexOf(']')) cut = cut.slice(0, open);
  return `${cut.trimEnd()}…`;
}

/**
 * The text of a message WITHOUT its formatting markers (`*bold*` -> `bold`), for every surface that
 * shows a message as one plain line: the conversation list, a notification, a reply or forward quote.
 * The same parser as the bubble (`formatInlineSegments`), so a line never strips what the bubble
 * would not have drawn: `2 * 3`, `snake_case` and a URL with `_` come back untouched, and a bare
 * domain keeps the characters it was typed with.
 */
export function stripInlineFormat(text: string): string {
  if (!text || !hasFormatMarker(text)) return text;
  const runs = formatInlineSegments(splitTextWithLinksRaw(text));
  return runs.map((r) => (r.type === 'link' ? r.raw : r.value)).join('');
}

/** Shortens a reply preview to at most 84 characters. */
export function shortenReplyPreview(text: string): string {
  if (!text) return '';
  const normalized = formatMentionsForPreview(stripInlineFormat(text)).replace(/\s+/g, ' ').trim();
  if (normalized.length <= 84) return normalized;
  return `${normalized.slice(0, 81)}…`;
}

/**
 * A URL runs to the next whitespace or angle bracket - closing brackets are NOT a boundary.
 *
 * Excluding `)`, `]` and `}` from the match is the obvious way to stop "see (https://x.com)" from
 * swallowing the closing paren, and it silently truncates every URL that legitimately contains one.
 * Wikipedia's disambiguation paths are the canonical case: `.../wiki/Signal_(application)` was cut
 * to `.../wiki/Signal_(application`, so the rendered `<a href>` pointed at a page that does not
 * exist and the preview endpoint answered 400. Balance decides instead - see below.
 */
const HTTP_URL_RE = /https?:\/\/[^\s<>"']+/gi;

/**
 * One pass over a text for preview links: a markdown link `[text](https://target)` (group 1 is the
 * target, one level of balanced parentheses allowed) or else a bare URL. The markdown alternative
 * starts at `[`, so it always wins over the bare URL it contains.
 */
const PREVIEW_LINK_RE = new RegExp(
  String.raw`\[[^\]\n]*\]\((https?:\/\/(?:[^\s()<>]|\([^\s()]*\))+)\)|` + HTTP_URL_RE.source,
  'gi'
);

/** Escapes regex metacharacters so a literal string can be spliced into a larger pattern. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Exact hosts that may be linked WITHOUT a `https://` scheme. Deliberately a whitelist rather
 * than a TLD heuristic - there is no way to tell "canari-emse.fr" from "cher.e.s" or "auteur.rice"
 * by shape alone, and a broad "known extension" list (`.fr`, `.io`, ...) would linkify both.
 */
// Both of Canari's public names: a message typed before the rename still says the old one, and
// a message typed after says the new one. Additive, and neither is going away soon.
const BARE_DOMAIN_WHITELIST = ['canari.emse.fr', 'canari-emse.fr', 'gallery.mitv.fr'];

/**
 * Matches one of `BARE_DOMAIN_WHITELIST`, or any subdomain of `emse.fr` (including the bare
 * apex), typed with no scheme. A non-word character (or start/end of string) on both sides keeps
 * it from matching inside a longer host or word - "notgallery.mitv.fr" and
 * "canari-emse.fr.evil.example" never turn the wrong text into a link.
 */
export const BARE_DOMAIN_RE = new RegExp(
  `(?<![\\w./@-])(?:${BARE_DOMAIN_WHITELIST.map(escapeRegExp).join('|')}|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)*emse\\.fr)(?![a-zA-Z0-9])`,
  'gi'
);

/** Closing bracket to its opening counterpart, for the balance test in the trimmer. */
const BRACKET_PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/**
 * Trims trailing punctuation often pasted after a URL, KEEPING brackets that belong to it.
 *
 * Sentence punctuation always goes. A closing bracket only goes when it is unbalanced - i.e. the
 * URL contains more of it than of its opening counterpart - which is exactly the "(https://x.com)"
 * case, while `Signal_(application)` keeps its own. Loops because the two kinds interleave:
 * `(https://x.com/a_(b)).` has to shed `.`, then `)`, then stop.
 */
export function trimUrlTrailingPunctuation(url: string): string {
  let out = url;
  for (;;) {
    const stripped = out.replace(/[,.!?;:>]+$/, '');
    if (stripped !== out) {
      out = stripped;
      continue;
    }
    const open = BRACKET_PAIRS[out.at(-1) ?? ''];
    if (!open) break;
    const close = out.at(-1) as string;
    const closes = out.split(close).length - 1;
    const opens = out.split(open).length - 1;
    if (closes <= opens) break;
    out = out.slice(0, -1);
  }
  return out;
}

/** True when the URL is a Markdown autolink (`<https://…>`), which must not trigger embeds. */
export function isAngleBracketAutolink(text: string, urlStart: number, urlEnd: number): boolean {
  return urlStart > 0 && text[urlStart - 1] === '<' && urlEnd < text.length && text[urlEnd] === '>';
}

/**
 * The identity of a link for "is it the same link": a trailing slash on the path is not a second
 * page (`https://x` and `https://x/` are one card). The first spelling met is the one kept.
 */
export function linkIdentity(url: string): string {
  return url.replace(/\/+(?=$|[?#])/, '');
}

/**
 * Every distinct HTTP/HTTPS URL eligible for a link preview, in the order of the text. Skipped:
 * `<url>` autolinks, and every URL written as CODE - an inline code span or a fenced or indented
 * block (`codeRanges`): the reader typed it to be read, not followed, and a span's closing backtick
 * used to end up inside the URL. A post names each of its links once, so a repeated link - with or
 * without a trailing slash - is previewed once.
 */
export function extractPreviewUrls(text: string): string[] {
  const re = new RegExp(PREVIEW_LINK_RE.source, PREVIEW_LINK_RE.flags);
  const code = codeRanges(text);
  const urls: string[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    // A markdown link `[text](url)` previews its TARGET, and the whole span is consumed so the
    // visible text (often the URL itself) is never read a second time as a bare URL.
    const target = match[1];
    if (target === undefined && isAngleBracketAutolink(text, start, start + raw.length)) continue;
    if (insideCode(code, start)) continue;
    // A bare URL ends at `](`: it is the middle of a markdown link that the pass above did not
    // match (an unbalanced target), and its tail is not part of the address.
    const url = trimUrlTrailingPunctuation(target ?? raw.split('](')[0]);
    const identity = linkIdentity(url);
    if (seen.has(identity)) continue;
    seen.add(identity);
    urls.push(url);
  }

  return urls;
}

/** Extracts the first HTTP/HTTPS URL eligible for a link preview (skips `<url>` autolinks). */
export function extractFirstUrl(text: string): string | null {
  return extractPreviewUrls(text)[0] ?? null;
}

/** Returns true if the URL points to an animated GIF (tenor, giphy, or .gif extension). */
export function isGifUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host.includes('tenor.com') || host.includes('giphy.com')) return true;
    if (/\.gif(\?.*)?$/i.test(u.pathname)) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * The fragment parameter a GIF's size rides in: `https://.../x.gif#cn-size=498x280`.
 *
 * A GIF sent from the picker is a bare URL in a TEXT message, so there is no `MediaMsg` to carry its
 * `width` / `height` - and with no size the receiver drew a 0 px `<img>` that grew to 256 px when the
 * GIF arrived (user, 2026-10-02). THE FRAGMENT, BECAUSE NOTHING ELSE SEES IT: a browser never sends
 * it to the GIF's host, every older client ignores it (`isGifUrl` reads the path), and it travels
 * inside the end-to-end message like the rest of the text.
 */
const GIF_SIZE_PARAM = 'cn-size';

/**
 * Writes a GIF's size into its URL's fragment, for a picker to call before it sends. Anything but a
 * positive integer size returns the URL untouched - a wrong size is worse than none.
 */
export function withGifSize(url: string, width: number, height: number): string {
  const w = Math.round(width);
  const h = Math.round(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return url;
  try {
    const u = new URL(url);
    u.hash = `${GIF_SIZE_PARAM}=${w}x${h}`;
    return u.toString();
  } catch {
    // Not a URL at all: a picker bug, and the GIF would not render either way.
    return url;
  }
}

/** The size a sender wrote into a GIF URL's fragment, or `null` for every older or foreign URL. */
export function gifSizeFromUrl(url: string): { width: number; height: number } | null {
  const hashAt = url.indexOf('#');
  if (hashAt < 0) return null;
  const match = new RegExp(`(?:^|&)${GIF_SIZE_PARAM}=(\\d{1,5})x(\\d{1,5})(?:&|$)`).exec(
    url.slice(hashAt + 1)
  );
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Converts a Tenor or Giphy page URL to a direct .gif embed URL when possible. */
export function getGifEmbedUrl(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    // Tenor /view/… pages → media.tenor.com embed
    if (host.includes('tenor.com') && u.pathname.includes('/view/')) {
      return `https://media.tenor.com/${u.pathname.split('-').pop()}/tenor.gif`;
    }
    // Giphy /gifs/ or /media/ pages → direct giphy media URL
    if (host.includes('giphy.com')) {
      const match = u.pathname.match(/(?:gifs|media)\/(?:.*-)?([a-zA-Z0-9]+)$/);
      if (match) return `https://media.giphy.com/media/${match[1]}/giphy.gif`;
    }
  } catch {
    /* fallback */
  }
  return url;
}

/**
 * The GIF a message IS, when its whole body is one GIF link: the URL a reply preview draws, else
 * `null`. The same test the list preview (`[GIF]`) and the bubble (`GifEmbed`) already make - a body
 * that is exactly one URL and `isGifUrl` says so - so a quote, the composer's reply strip and the
 * renderer cannot disagree about what counts as a GIF. The fragment (`#cn-size`) is kept: it is the
 * size a reader's frame reserves.
 */
export function gifPreviewUrl(text: string): string | null {
  const trimmed = text.trim();
  const url = extractFirstUrl(trimmed);
  if (!url || trimmed !== url || !isGifUrl(url)) return null;
  return getGifEmbedUrl(url);
}

export type TextLinkSegment =
  | { type: 'text'; value: string }
  /** Clickable URL; may show inline GIF when not `noEmbed`. */
  | { type: 'link'; value: string; noEmbed?: boolean };

/** A segment that also remembers the characters the sender typed for a link. */
export type RawTextLinkSegment =
  | { type: 'text'; value: string }
  /** `raw` is the typed text: `canari-emse.fr` for a bare domain whose `value` is `https://...`. */
  | { type: 'link'; value: string; noEmbed?: boolean; raw: string };

/**
 * Splits plain text (already known to hold no `https://` URL) into text/link segments using
 * BARE_DOMAIN_RE. A match becomes a link to `https://<domain>` so it navigates like any other
 * link, even though the domain itself never had a scheme typed in front of it.
 */
function splitBareDomains(text: string): RawTextLinkSegment[] {
  const regex = new RegExp(BARE_DOMAIN_RE.source, BARE_DOMAIN_RE.flags);
  const segments: RawTextLinkSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const domain = trimUrlTrailingPunctuation(match[0]);
    const start = match.index;

    if (start > lastIndex) {
      segments.push({ type: 'text', value: text.slice(lastIndex, start) });
    }
    segments.push({ type: 'link', value: `https://${domain}`, raw: domain });
    lastIndex = start + domain.length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIndex) });
  }

  return segments;
}

/** Pushes plain text onto `segments`, further split into any bare-domain links it contains. */
function pushPlainText(segments: RawTextLinkSegment[], value: string): void {
  if (!value) return;
  segments.push(...splitBareDomains(value));
}

/** Splits a text string into alternating text and link segments for inline rendering. */
export function splitTextWithLinks(text: string): TextLinkSegment[] {
  return splitTextWithLinksRaw(text).map((s) => {
    if (s.type === 'text') return s;
    return s.noEmbed
      ? { type: 'link', value: s.value, noEmbed: true }
      : { type: 'link', value: s.value };
  });
}

/**
 * `splitTextWithLinks` with the typed text of each link kept, for a caller that must give back the
 * message as written (the marker-stripped preview: a bare `canari-emse.fr` stays that, it does not
 * become `https://canari-emse.fr`).
 */
export function splitTextWithLinksRaw(text: string): RawTextLinkSegment[] {
  const regex = new RegExp(HTTP_URL_RE.source, HTTP_URL_RE.flags);
  const segments: RawTextLinkSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    const url = trimUrlTrailingPunctuation(raw);
    const start = match.index;
    const end = start + raw.length;
    const autolink = isAngleBracketAutolink(text, start, end);

    if (start > lastIndex) {
      pushPlainText(segments, text.slice(lastIndex, start - (autolink ? 1 : 0)));
    }

    if (autolink) {
      segments.push({ type: 'text', value: '<' });
      segments.push({ type: 'link', value: url, noEmbed: true, raw: url });
      segments.push({ type: 'text', value: '>' });
      lastIndex = end + 1;
      continue;
    }

    segments.push({ type: 'link', value: url, raw: url });
    // Resume after the LINK, not after the raw match: whatever the trimmer shed is sentence
    // punctuation that belongs to the message, and skipping it deletes it from what the reader
    // sees. "voir https://x.com." rendered without its full stop; now the regex also captures
    // closing brackets, so "(https://x.com)" would have lost its ")" the same way.
    lastIndex = start + url.length;
  }

  if (lastIndex < text.length) {
    pushPlainText(segments, text.slice(lastIndex));
  }

  if (segments.length === 0) {
    segments.push({ type: 'text', value: text });
  }

  return segments;
}

/**
 * Splits a text string into highlighted and non-highlighted parts for search result display.
 *
 * Matches in FOLDED space and slices in ORIGINAL space, which is the whole reason
 * {@link foldWithIndex} carries a map back. Folding is not length-preserving - an accent is dropped
 * - so an offset found in the folded text is wrong in the original by the number of accents before
 * it, and the highlight would drift a character to the left for every one. Matching in original
 * space instead is the other wrong answer: it is what made a search for "reunion" highlight nothing
 * in a message that says the word with its accent, while the message was listed as a hit.
 */
export function splitWithHighlight(
  text: string,
  needle: string
): Array<{ text: string; hit: boolean }> {
  const foldedNeedle = foldForSearch(needle);
  if (!foldedNeedle) return [{ text, hit: false }];
  const { folded, sourceIndex } = foldWithIndex(text);
  const parts: Array<{ text: string; hit: boolean }> = [];
  // Two cursors, deliberately: one walks the folded text to find the next hit, the other walks the
  // original to emit the characters between hits. Keeping one and deriving the other is exactly the
  // conflation this function exists to avoid.
  let foldedCursor = 0;
  let plainCursor = 0;

  for (;;) {
    const idx = folded.indexOf(foldedNeedle, foldedCursor);
    if (idx === -1) break;
    const start = sourceIndex[idx];
    const end = sourceIndex[idx + foldedNeedle.length];
    if (start > plainCursor) {
      parts.push({ text: text.slice(plainCursor, start), hit: false });
    }
    parts.push({ text: text.slice(start, end), hit: true });
    plainCursor = end;
    foldedCursor = idx + foldedNeedle.length;
  }
  if (plainCursor < text.length) {
    parts.push({ text: text.slice(plainCursor), hit: false });
  }

  return parts.length > 0 ? parts : [{ text, hit: false }];
}

/**
 * Returns Tailwind border-radius classes for a bubble based on its position in a message group.
 *
 * THE CORNER IS THE GROUPING, AND IT IS THE WHOLE OF IT. The measured reference says "same speaker,
 * still talking" by tightening the one corner that faces the neighbouring bubble to 4px and leaving
 * the other three at 18px - no separator, no repeated avatar, no repeated name. That is why the
 * tail is a named token rather than a number: `rounded-bubble` and `rounded-bubble-tail` say what
 * they mean, and the two cannot drift apart.
 *
 * The tightened corner is always on the side the bubbles are stacked against - the right for one's
 * own messages, the left for everyone else's - so a column of bubbles reads as one utterance.
 */
/** Where a bubble sits in a run of messages from the same speaker. */
export type BubbleGroupPosition = 'single' | 'start' | 'middle' | 'end';

/**
 * The position a bubble takes once a quoted message is stacked flush above it.
 *
 * THE QUOTE IS A BUBBLE FROM THE SAME SPEAKER, so the bubble under it is never the START of
 * anything - something of that speaker's is already drawn above it, touching it. Measured on
 * Messenger 579.0.0.61.91 (Mi 9T, 1080px, x2.75): the quote's bottom edge and the reply's top edge
 * share a pixel row, and the corner where they meet is square on both sides while the three free
 * corners stay at the full radius. That is exactly what this repository already spells as a
 * "tail" - `--radius-bubble-tail`, 4px, the corner that says "same speaker, still talking".
 *
 * So no new vocabulary is needed: the quote takes `getBubbleShapeClass('start', isOwn)` (tail on
 * the BOTTOM, facing the reply) and the reply takes this function's answer, which demotes a lone
 * bubble to an `end` and a group's first bubble to a `middle` - in both cases putting the tail on
 * the TOP corner facing the quote, and leaving whatever the message group already asked for at the
 * bottom untouched.
 */
export function stackedQuotePosition(position: BubbleGroupPosition): BubbleGroupPosition {
  if (position === 'single') return 'end';
  if (position === 'start') return 'middle';
  return position;
}

export function getBubbleShapeClass(
  position: 'single' | 'start' | 'middle' | 'end',
  isOwn: boolean
): string {
  if (position === 'single') return 'rounded-bubble';

  if (isOwn) {
    if (position === 'start') return 'rounded-bubble rounded-br-bubble-tail';
    if (position === 'middle') {
      return 'rounded-bubble rounded-tr-bubble-tail rounded-br-bubble-tail';
    }
    return 'rounded-bubble rounded-tr-bubble-tail';
  }

  if (position === 'start') return 'rounded-bubble rounded-bl-bubble-tail';
  if (position === 'middle') {
    return 'rounded-bubble rounded-tl-bubble-tail rounded-bl-bubble-tail';
  }
  return 'rounded-bubble rounded-tl-bubble-tail';
}

/**
 * The corner of ORIGINAL media in a bubble row and of a quoted thumbnail: one class, so the quote
 * cannot drift from the picture it quotes (owner, 2026-12-22).
 */
export const MEDIA_CORNER_CLASS = 'rounded-3xl';

/**
 * True when a quote is drawn as a bare picture (GIF, photo or video) rather than a text bubble.
 * Shared by the quote and by the reply bubble, which flattens its top corner only against a bubble.
 */
export function isPictureQuote(content: string, hasQuotedMedia: boolean): boolean {
  return hasQuotedMedia || gifPreviewUrl(content) !== null;
}
