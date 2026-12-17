/**
 * EMAIL REACTIONS (decided 2026-12-14, owner asked; docs/wiki/mail-reactions.md).
 *
 * A reaction is a message whose only content is "X reacted with E": drawn as a full message in the
 * thread it is noise, so the thread folds it into a small chip under the message it targets
 * (principle 3, "your attention is not for sale": a reaction is a nod, not a thing to read). Two
 * shapes are recognised:
 *
 * - RFC 9078: a part with `Content-Disposition: reaction` whose content is one line of emoji, placed
 *   where the RFC puts it (the whole body, or the first part of the outermost multipart), and
 *   `In-Reply-To` naming the target (Gmail sends it).
 * - Outlook's fallback mail (sent when the recipient is not on Exchange Online): a reply whose WHOLE
 *   visible body is "<emoji> <name> reacted to your message:". Microsoft documents no machine-readable
 *   marker for it (only the `x-ms-reactions: disallow` header), so it is detected by that line, in the
 *   languages of {@link OUTLOOK_PHRASE}.
 *
 * **A message is folded only when nothing else would be lost** (principle 2, the essential is never
 * lost): no real text beyond the fallback sentence and a quote, no attachment, no substantial HTML. A
 * reaction with no target in the thread, or no `In-Reply-To`, stays a message. Everything here is pure
 * and runs in a `$derived`: the reasons it did not fold are RETURNED ({@link FoldReport}) and logged
 * once per conversation load by the caller, never per derive.
 */
import { Log } from '$lib/utils/Log';
import { splitQuotedHtml, splitQuotedText } from './mailQuote';
import type { MailAddress, MailMessage } from './mailTypes';

/** One emoji sequence of RFC 9078 (Unicode TR51): a pictograph with its joiners, modifiers and variation selector, or a flag. */
const EMOJI = String.raw`(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier}|‍\p{Extended_Pictographic})*)`;
const EMOJI_ONLY = new RegExp(`^${EMOJI}$`, 'u');
const EMOJI_GLOBAL = new RegExp(EMOJI, 'gu');
/** The localised sentence of Outlook's fallback mail, after the reactor's name. */
const OUTLOOK_PHRASE = String.raw`(?:reacted to your message|a réagi à votre message|a réagi à ton message)`;
/**
 * The WHOLE visible body of an Outlook fallback: emoji, a name-shaped run (letters, spaces, hyphens,
 * apostrophes, dots - no `,` `;` `:` `!` `?` or digit), the sentence, a colon, and nothing after it.
 */
const OUTLOOK_BODY = new RegExp(
  `^\\s*((?:${EMOJI}\\s*)*)([\\p{L}][\\p{L}\\p{M}.'\\u2019 -]{0,80}?)\\s+${OUTLOOK_PHRASE}\\s*:\\s*$`,
  'u'
);
const MAX_NAME_WORDS = 6;
/** The shape of a fallback sentence beside an RFC 9078 part: "<name> reacted ..." / "<name> a réagi ...", name-shaped. */
const FALLBACK_LINE =
  /^([\p{L}][\p{L}\p{M}.'\u2019 -]{0,80}?)\s+(?:reacted|a réagi)\b[^\n]{0,100}$/u;
/** More visible text than this is a message, whatever it says. */
const MAX_FALLBACK_CHARS = 200;

/** The reaction a message carries, before it is matched to a target. */
export interface MailReaction {
  emojis: string[];
  source: 'rfc9078' | 'outlook';
}

/** One chip under a message: an emoji (or none, when the line carried no emoji) and who sent it. */
export interface ReactionChip {
  emoji: string | null;
  from: MailAddress[];
}

/** The emoji of an RFC 9078 part: its first line, split on whitespace, the invalid candidates dropped. */
export function parseReactionLine(content: string): string[] {
  const line = content.split(/\r?\n/, 1)[0] ?? '';
  const emojis: string[] = [];
  for (const candidate of line.split(/\s+/)) {
    if (!candidate) continue;
    if (EMOJI_ONLY.test(candidate)) emojis.push(candidate);
    else Log.d('MAIL', 'reaction: a candidate that is not one emoji sequence dropped');
  }
  return emojis;
}

/** Tags, entities and runs of spaces flattened, bounded: a reaction is short, a long body never is one. */
function flatten(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** The visible texts of a message (what its author wrote, quotes removed): the plain body and the HTML, flattened. */
interface Visible {
  /** `null`: too large to be a reaction. */
  texts: string[] | null;
  /** An `<img>` in the visible HTML (outside the quote): flattening drops it, so it must block a fold. */
  image: boolean;
}
const visibleCache = new WeakMap<MailMessage, Visible>();
function visibleOf(message: MailMessage): Visible {
  const cached = visibleCache.get(message);
  if (cached) return cached;
  let result: string[] | null = [];
  let image = false;
  if (message.text !== null && message.text !== undefined) {
    result.push(splitQuotedText(message.text).visible.trim());
  }
  if (message.html) {
    // A reaction's HTML is tiny; a big one is a message and is not even parsed.
    if (message.html.length > 20000) result = null;
    else {
      // Outlook's collapsed-quote pill ("...") is the quote's own marker, not text.
      const visibleHtml = splitQuotedHtml(message.html).visible;
      image = /<img\b/i.test(visibleHtml);
      const lines = flatten(visibleHtml)
        .split('\n')
        .filter((line) => !/^[.\u2026\s]+$/.test(line));
      result?.push(lines.join('\n').trim());
    }
  }
  const visible = { texts: result, image };
  visibleCache.set(message, visible);
  return visible;
}

/** Whether `text` is nothing but emoji and, at most, the fallback sentence of a reaction mail. */
function fallbackOnly(text: string): boolean {
  const lines = text
    .replace(EMOJI_GLOBAL, '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  // Every remaining line must itself be the fallback sentence: a footer or a signature is content.
  return (
    lines.length <= 2 &&
    lines.every((line) => {
      const match = FALLBACK_LINE.exec(line);
      return (
        line.length <= MAX_FALLBACK_CHARS &&
        match !== null &&
        (match[1] ?? '').trim().split(/\s+/).length <= MAX_NAME_WORDS
      );
    })
  );
}

/** What looking at a message found: the reaction, or why a message that looked like one stays a message. */
export interface ReactionVerdict {
  reaction: MailReaction | null;
  /** Set when the message carried a reaction signal but is not folded (never when it is plainly not a reaction). */
  why: string | null;
}

/** Whether a message is a reaction that loses nothing when folded. Pure: the caller logs the verdict once. */
export function reactionVerdict(message: MailMessage): ReactionVerdict {
  const { texts, image } = visibleOf(message);
  // Any attachment, inline ones included, and any image in the visible HTML, is content a fold would
  // hide (a pasted screenshot): no public source says Outlook's fallback embeds its emoji as an image.
  const hasAttachment = message.attachments.length > 0;
  if (message.reactionPart) {
    const { emojis, placed } = message.reactionPart;
    if (emojis.length === 0) return { reaction: null, why: 'rfc9078 part without its content' };
    if (placed === false)
      return { reaction: null, why: 'rfc9078 part not where the RFC places it' };
    if (hasAttachment || image) {
      return { reaction: null, why: 'rfc9078 part beside an attachment or an image' };
    }
    if (texts === null) return { reaction: null, why: 'rfc9078 part beside a large html body' };
    if (!texts.every(fallbackOnly)) {
      return { reaction: null, why: 'rfc9078 part beside real text' };
    }
    return { reaction: { emojis, source: 'rfc9078' }, why: null };
  }
  if (texts === null || texts.length === 0) return { reaction: null, why: null };
  const matches = texts.map((t) => OUTLOOK_BODY.exec(t.replace(/\s+/g, ' ')));
  if (matches.every((m) => m === null)) return { reaction: null, why: null };
  const first = matches.find((m) => m !== null);
  // One body reads as an Outlook reaction and another does not, or the "name" is a sentence: a message.
  if (matches.some((m) => m === null) || !first) {
    return { reaction: null, why: 'outlook-like line with other content in the mail' };
  }
  if ((first[2] ?? '').trim().split(/\s+/).length > MAX_NAME_WORDS) {
    return { reaction: null, why: 'outlook-like line whose name is a sentence' };
  }
  if (hasAttachment || image) {
    return { reaction: null, why: 'outlook-like line beside an attachment or an image' };
  }
  return {
    reaction: { emojis: (first[1] ?? '').match(EMOJI_GLOBAL) ?? [], source: 'outlook' },
    why: null,
  };
}

/** The reaction a message carries (`null`: it is not one, or folding it would lose content). */
export function reactionOf(message: MailMessage): MailReaction | null {
  return reactionVerdict(message).reaction;
}

/** The ids an `In-Reply-To` value names (`<a@x> <b@x>` or a bare id), without their angle brackets. */
export function referencedIds(header: string | null | undefined): string[] {
  if (!header) return [];
  const bracketed = [...header.matchAll(/<([^<>\s]+)>/g)].map((m) => m[1] ?? '');
  const ids = bracketed.length ? bracketed : header.trim().split(/\s+/);
  return ids.filter(Boolean);
}

function bareId(header: string | null): string | null {
  return referencedIds(header)[0] ?? null;
}

/** What folding did, for the caller to log ONCE per conversation load. */
export interface FoldReport {
  folded: number;
  /** One line per message that looked like a reaction and stayed a message, with why. */
  kept: string[];
}

/** The thread with its reactions folded away, and the chips each remaining message carries. */
export interface FoldedThread {
  messages: MailMessage[];
  chips: Map<string, ReactionChip[]>;
  report: FoldReport;
}

/** Logs a {@link FoldReport}: once per conversation load, from where the conversation is shown. */
export function logFoldReport(report: FoldReport): void {
  if (report.folded > 0) Log.d('MAIL-UI', `thread: ${report.folded} reaction(s) folded into chips`);
  for (const line of report.kept)
    Log.w('MAIL-UI', `thread: a reaction-like message is shown - ${line}`);
}

/**
 * Removes every reaction whose target is in `messages` (matched by `In-Reply-To` against the
 * `Message-ID` headers) and groups them into chips by message id: one chip per emoji, listing who sent
 * it. A reaction with no target in the thread, or no `In-Reply-To`, is kept in place. Pure.
 */
export function foldReactions(messages: readonly MailMessage[]): FoldedThread {
  const idToMessage = new Map<string, MailMessage>();
  for (const msg of messages) {
    const id = bareId(msg.messageIdHeader);
    if (id) idToMessage.set(id, msg);
  }
  const chips = new Map<string, ReactionChip[]>();
  const kept: MailMessage[] = [];
  const report: FoldReport = { folded: 0, kept: [] };
  for (const msg of messages) {
    const { reaction, why } = reactionVerdict(msg);
    if (!reaction) {
      if (why) report.kept.push(why);
      kept.push(msg);
      continue;
    }
    const target = referencedIds(msg.inReplyTo)
      .map((id) => idToMessage.get(id))
      .find((candidate) => candidate && candidate !== msg);
    if (!target) {
      report.kept.push(`${reaction.source} reaction with no target in the thread`);
      kept.push(msg);
      continue;
    }
    report.folded += 1;
    const list = chips.get(target.id) ?? [];
    for (const emoji of reaction.emojis.length ? reaction.emojis : [null]) {
      let chip = list.find((c) => c.emoji === emoji);
      if (!chip) {
        chip = { emoji, from: [] };
        list.push(chip);
      }
      if (msg.from) chip.from.push(msg.from);
    }
    chips.set(target.id, list);
  }
  return { messages: kept, chips, report };
}

/**
 * ONE explicit class of blank characters for the notice rule: JS's `\s` takes in NBSP and Java's is ASCII
 * only, so the page and the Android watcher (`nativeIsReactionFragment`) both spell the class out.
 */
const BLANK = '[ \\t\\r\\n\\u00a0\\u2007\\u202f]';

/**
 * The start of a reaction mail's body, as a LIST READ carries it (the message's `fragment`): ONLY
 * optional emoji and blanks, then a name-shaped run, then Outlook's fallback sentence ("<name> reacted to
 * your message:"), or Gmail's and Canari's own ("<name> reacted via Gmail", "<name> a reagi avec
 * <emoji>"). Nothing else may lead: a `>` or a digit means a quoted or forwarded text. After the sentence,
 * at most one final punctuation mark, then THE END or the marker that starts the quoted message (`>`, "..." or
 * the ellipsis): prose after it is a mail, and a fragment the server cut is a doubtful case, which notifies.
 */
const REACTION_FRAGMENT = new RegExp(
  `^[\\p{So}\\p{Sk}\\p{Mn}\\u200d\\ufe0f\\u00a0\\u2007\\u202f \\t\\r\\n]*([\\p{L}][\\p{L}\\p{M}.'\\u2019 -]{0,80}?)${BLANK}+(?:${OUTLOOK_PHRASE}${BLANK}*:|(?:reacted|a réagi)${BLANK}+(?:via${BLANK}+\\p{L}+|(?:avec|with)${BLANK}+[\\p{So}\\p{Sk}\\p{Mn}\\u200d\\ufe0f]+))${BLANK}*[.!]?${BLANK}*(?:$|>|\\.{3}|\\u2026)`,
  'u'
);

/**
 * Whether the preview of a NEW mail is a reaction's fallback sentence - the new-mail notice of such a
 * mail is not posted (charter principle 3, your attention is not for sale: a reaction is a nod, not a
 * mail to open). The decision rests on the fragment only, since the notice is made from a list read
 * with no body: it holds only when the whole fragment is the sentence, optionally followed by a final
 * punctuation mark and then the end or a quote marker (">", "..."), with a name-shaped name of at most six words ("FYI, Ana reacted ..." and
 * "Ana reacted to your message: she liked the plan" stay mails). A false negative notifies as today;
 * a false positive costs one banner for a mail that is still in the list, unread. Pure.
 */
export function isReactionNotice(fragment: string): boolean {
  const match = REACTION_FRAGMENT.exec(fragment);
  if (match === null) return false;
  return (match[1] ?? '').split(new RegExp(`${BLANK}+`)).filter(Boolean).length <= MAX_NAME_WORDS;
}
