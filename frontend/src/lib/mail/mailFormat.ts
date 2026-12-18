import { m } from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime';
import { trimLabelName } from '$lib/utils/chat/unnamedGroupLabel';
import { MailError } from './mailErrors';
import type { MailAddress } from './mailTypes';
import { parenthesesBalanced } from './zimbraRequests';

/**
 * HOW THE MAIL SCREENS WRITE A DATE, A SENDER AND A LIST'S SEARCH
 * (docs/wiki/mail-client-transport.md#as-built---lot-3). Pure: the clock is a parameter, the words
 * are Paraglide's, the locale the app's.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Midnight of `ms`'s day, local time. */
function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * A list row's date, as the mockups draw it: the time today, "Hier", the weekday within the week,
 * the day and month within the year, the full date before.
 */
export function mailListDate(ms: number, now: number): string {
  const locale = getLocale();
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY_MS);
  if (days <= 0) {
    return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(ms);
  }
  if (days === 1) return m.mail_date_yesterday();
  if (days < 7) return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(ms);
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(
    locale,
    sameYear ? { day: 'numeric', month: 'short' } : { dateStyle: 'short' }
  ).format(ms);
}

/** The day groups a list is sectioned into, newest first. */
export type MailDayGroup = 'today' | 'yesterday' | 'week' | 'month' | 'earlier';

/**
 * The group a conversation dated `ms` falls in, `now` being the list's reference instant: today,
 * yesterday, the last days of the week (the same span {@link mailListDate} writes as a weekday), the
 * rest of the month, then everything older. A date in the future (a clock that is ahead) is today:
 * a mail is never filed under a heading the reader cannot place.
 */
export function mailDayGroup(ms: number, now: number): MailDayGroup {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY_MS);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return 'week';
  const [a, b] = [new Date(ms), new Date(now)];
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() ? 'month' : 'earlier';
}

/** The words of a group heading. */
export function mailDayGroupLabel(group: MailDayGroup): string {
  switch (group) {
    case 'today':
      return m.mail_group_today();
    case 'yesterday':
      return m.mail_date_yesterday();
    case 'week':
      return m.mail_group_week();
    case 'month':
      return m.mail_group_month();
    default:
      return m.mail_group_earlier();
  }
}

/** A message's full date and time, for the reader. */
export function mailFullDate(ms: number): string {
  return new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(
    ms
  );
}

/** The name a person is shown by: the display name, else the address's local part. */
export function displayNameOf(address: MailAddress): string {
  if (address.name?.trim()) return address.name.trim();
  const at = address.address.lastIndexOf('@');
  return at > 0 ? address.address.slice(0, at) : address.address;
}

/** Whether `address` is the account itself (its address or one of its aliases). */
export function isSelf(address: MailAddress, self: readonly string[]): boolean {
  const key = address.address.toLowerCase();
  return self.some((s) => s.toLowerCase() === key);
}

/** The most names a row spells; the rest of the participants are counted ("+2"). */
const MAX_ROW_NAMES = 3;

/** The most faces a row draws: the two most recent of the others (a stack holds two). */
const MAX_ROW_FACES = 2;

/**
 * Every participant of a row, in the order its names AND its faces follow: most recent first, the
 * account itself ("moi") always last, each person once.
 *
 * ZIMBRA LISTS A CONVERSATION'S PARTICIPANTS OLDEST FIRST (`SearchResponse` `c.e`, type `f`: the
 * order the senders first wrote, so the thread "Arnauld, then Jacques, then Anne" arrives as
 * [Arnauld, Jacques, Anne]; the owner's report of 2026-12-09, and zm-mailbox's `SenderList`, which
 * appends as messages arrive). The conversation summary carries no date per participant (only the
 * conversation's own `d`), so the explicit rule is: reverse the server's list. A person who wrote
 * both first and last still stands where they FIRST wrote, the one thing the summary cannot tell.
 */
function rowParticipants(senders: readonly MailAddress[], self: readonly string[]): MailAddress[] {
  const others: MailAddress[] = [];
  let me: MailAddress | null = null;
  const seen = new Set<string>();
  for (const sender of [...senders].reverse()) {
    const key = sender.address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isSelf(sender, self)) me = sender;
    else others.push(sender);
  }
  return me ? [...others, me] : others;
}

/**
 * The name a person is shown by next to others: the FIRST name, as an unnamed group of the chat
 * spells its members (same trim, `trimLabelName`): the display name's first word, else the
 * address's local part. A mail display name has no separate first-name column, so the first word
 * is the rule, with one exception: "LAST, First" (a comma) gives the first word AFTER the comma.
 * Trailing punctuation is stripped ("Anne-Marie Dupont" keeps its hyphen).
 */
export function mailFirstName(address: MailAddress): string {
  const full = trimLabelName(displayNameOf(address));
  const comma = full.indexOf(',');
  const afterComma = comma >= 0 ? full.slice(comma + 1).trim() : '';
  const word = (afterComma || full).split(/\s+/)[0].replace(/[,;.:]+$/u, '');
  return word || full;
}

/**
 * A row's names: the participants of {@link rowParticipants}, three at most and "+N" for the rest
 * ("moi" counted when it is cut off). ONE other person is named in full ("Laurent PERIER-CAMBY",
 * "Sandrine BONNY, moi"); two or more others by first name ("Anne, Jacques, Arnauld"), like an
 * unnamed group.
 */
export function sendersLine(senders: readonly MailAddress[], self: readonly string[]): string {
  const people = rowParticipants(senders, self);
  if (!people.length) return m.mail_sender_unknown();
  const alone = people.filter((p) => !isSelf(p, self)).length <= 1;
  const names = people
    .slice(0, MAX_ROW_NAMES)
    .map((p) =>
      isSelf(p, self) ? m.mail_sender_me() : alone ? displayNameOf(p) : mailFirstName(p)
    )
    .join(', ');
  const rest = people.length - MAX_ROW_NAMES;
  return rest > 0 ? `${names} ${m.mail_senders_more({ count: rest })}` : names;
}

/**
 * The faces a row draws, in name order: the OTHER participants, at most {@link MAX_ROW_FACES}; the
 * account's own face only when it is the only participant (a mail to oneself).
 */
export function rowFaces(senders: readonly MailAddress[], self: readonly string[]): MailAddress[] {
  const people = rowParticipants(senders, self);
  const others = people.filter((p) => !isSelf(p, self));
  return (others.length ? others : people).slice(0, MAX_ROW_FACES);
}

/**
 * A DRAFT ROW'S NAMES (the Drafts folder): who the draft is addressed to, never a sender - the account
 * is the author of every draft, so "Expéditeur inconnu" said nothing. "À : <names>" with the rules of
 * {@link sendersLine} (one person in full, several by first name, three at most and "+N"); "Sans
 * destinataire" while nobody is addressed yet.
 */
export function recipientsLine(recipients: readonly MailAddress[]): string {
  if (!recipients.length) return m.mail_draft_no_recipient();
  const alone = recipients.length === 1;
  const names = recipients
    .slice(0, MAX_ROW_NAMES)
    .map((p) => (alone ? displayNameOf(p) : mailFirstName(p)))
    .join(', ');
  const rest = recipients.length - MAX_ROW_NAMES;
  return m.mail_draft_to({
    names: rest > 0 ? `${names} ${m.mail_senders_more({ count: rest })}` : names,
  });
}

/** The faces of a draft row: the first recipients, at most {@link MAX_ROW_FACES}. */
export function recipientFaces(recipients: readonly MailAddress[]): MailAddress[] {
  return recipients.slice(0, MAX_ROW_FACES);
}

/** The quick filters of a list (the pills above it): each one a Zimbra search term. */
export type MailListFilter = 'all' | 'unread' | 'flagged' | 'attachment';

/** Every filter, in the order the pills draw them. */
export const MAIL_LIST_FILTERS: readonly MailListFilter[] = [
  'all',
  'unread',
  'flagged',
  'attachment',
];

const FILTER_TERMS: Readonly<Record<MailListFilter, string>> = {
  all: '',
  unread: 'is:unread',
  flagged: 'is:flagged',
  attachment: 'has:attachment',
};

/**
 * `words` ANDed with `term`: the words in THEIR OWN parentheses, so an `or` among them binds inside
 * them and cannot reach past the term - `a or b is:flagged` is `a or (b and is:flagged)` to Zimbra,
 * which lists every `a` whether flagged or not. Words whose parentheses do not balance throw a
 * typed `invalid_query`.
 */
export function andSearchTerm(words: string, term: string): string {
  const own = words.trim();
  if (!own) return term;
  // An unbalanced `)` would close the parentheses put around the words and let the rest escape the
  // term (`a ) or ( b`): refused, typed, as the request builder refuses it (`parenthesesBalanced`).
  if (!parenthesesBalanced(own)) throw new MailError('invalid_query', 'unbalanced-parentheses');
  if (!term) return own;
  return `(${own}) ${term}`;
}

/**
 * The query a list is searched with: the reader's words, ANDed with the filter's term
 * ({@link andSearchTerm}). The words are Zimbra's own syntax (plain words, or `from:`, `subject:` as
 * typed); the store's request builder keeps them inside the folder's scope.
 */
export function mailListQuery(search: string, filter: MailListFilter): string {
  return andSearchTerm(search, FILTER_TERMS[filter]);
}

/**
 * The characters a saved name never keeps: control characters, the drive/stream separator, the
 * characters Windows reserves (`<>"|?*`), and the bidirectional controls that make `exe.pdf` read
 * as `fdp.exe` (U+202A-202E, U+2066-2069, U+200E/U+200F).
 */
const UNSAFE_NAME_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
  /[\u0000-\u001f\u007f:<>"|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * The name an attachment is SAVED under: the sender's filename reduced to a bare basename. The name
 * is written by a stranger, and a save dialog or a download takes it as a path hint - so every
 * directory part (`/`, `\`), drive or stream separator (`:`), character Windows reserves, control or
 * bidirectional character, leading dot (a hidden or `..` name) and trailing dot or space (which
 * Windows drops, changing the type) is removed. Nothing left gives the generic "attachment" name.
 */
export function attachmentFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  const cleaned = base
    .replace(UNSAFE_NAME_CHARACTERS, '')
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '');
  return cleaned || m.mail_attachment_unnamed();
}

/**
 * The recipients line of an opened message, folded: the first `shown` names and how many are left,
 * so "to me, A and 12 others" never runs off the end of a one-line cut (Gmail's collapsed line).
 * A single name beyond `shown` is not worth a fold: it is named, so `others` is 0 or at least 2.
 */
export function foldRecipients(
  names: readonly string[],
  shown = 2
): { shown: string[]; others: number } {
  if (names.length <= shown + 1) return { shown: [...names], others: 0 };
  return { shown: names.slice(0, shown), others: names.length - shown };
}

/** What the in-app viewers can show of an attachment without saving it. */
export type AttachmentViewKind = 'pdf' | 'image' | 'video' | 'audio';

const VIEW_EXTENSIONS: Record<string, AttachmentViewKind> = {
  pdf: 'pdf',
  jpg: 'image',
  jpeg: 'image',
  png: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  bmp: 'image',
  mp4: 'video',
  m4v: 'video',
  webm: 'video',
  mov: 'video',
  mp3: 'audio',
  m4a: 'audio',
  aac: 'audio',
  ogg: 'audio',
  oga: 'audio',
  opus: 'audio',
  wav: 'audio',
  flac: 'audio',
};

/**
 * Which in-app viewer opens an attachment, or `null` when it can only be saved. The declared type
 * wins; a missing or generic one (`application/octet-stream`, what many mailers write) falls back to
 * the name's extension. SVG is never opened: it is a document that can carry script, and the one
 * safe place for it is the member's own viewer after saving.
 */
export function attachmentViewKind(
  contentType: string,
  filename: string
): AttachmentViewKind | null {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (type === 'application/pdf') return 'pdf';
  if (type.startsWith('image/')) return type === 'image/svg+xml' ? null : 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type && type !== 'application/octet-stream') return null;
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return null;
  return VIEW_EXTENSIONS[filename.slice(dot + 1).toLowerCase()] ?? null;
}

/** The largest picture a composer chip decodes for its thumbnail: a bigger one keeps its icon-less chip. */
export const CHIP_THUMB_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Whether an attachment of `contentType` and `size` bytes gets a thumbnail on its chip in the composer:
 * a raster picture the webview draws on its own (never an SVG, which is a document), not too big to
 * decode for a 40 px square.
 */
export function chipThumbEligible(contentType: string, size: number): boolean {
  const type = contentType.split(';')[0].trim().toLowerCase();
  return (
    ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type) &&
    size > 0 &&
    size <= CHIP_THUMB_MAX_BYTES
  );
}

/**
 * Whether `dates` run newest first (never increasing): the one order the day headings are true in. Every
 * conversation list is asked `dateDesc`, but a row moved locally or a source that is not date-sorted would
 * make a heading repeat or lie, so a list that is not newest first simply has no headings.
 */
export function newestFirst(dates: readonly number[]): boolean {
  return dates.every((date, i) => i === 0 || date <= dates[i - 1]);
}
