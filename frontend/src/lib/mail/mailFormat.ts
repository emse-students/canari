import { m } from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime';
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

/**
 * A row's senders, newest first as Zimbra lists them: "BDE, Camille, moi" - the account itself is
 * "moi", each person once, at most three names.
 */
export function sendersLine(senders: readonly MailAddress[], self: readonly string[]): string {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const sender of senders) {
    const key = sender.address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(isSelf(sender, self) ? m.mail_sender_me() : displayNameOf(sender));
    if (names.length === 3) break;
  }
  return names.length ? names.join(', ') : m.mail_sender_unknown();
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

/**
 * Which messages of an opened conversation start OPEN (Gmail's rule): a lone message is open, and
 * in a thread the newest (the list is newest first) and every unread one are, while earlier read
 * ones fold to one line, clickable. Pure: the thread draws what this returns.
 */
export function initiallyExpanded(
  messages: readonly { id: string; flags: { unread: boolean } }[]
): Set<string> {
  const open = new Set<string>();
  messages.forEach((msg, i) => {
    if (i === 0 || msg.flags.unread) open.add(msg.id);
  });
  return open;
}
