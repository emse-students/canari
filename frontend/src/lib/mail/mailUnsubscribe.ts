import { mailtoMessage } from './mailCompose';
import type { MailMessage, OutgoingMessage } from './mailTypes';

/** What the "Unsubscribe" affordance does for one mail. */
export type UnsubscribeTarget =
  | { kind: 'mailto'; message: OutgoingMessage }
  | { kind: 'link'; url: string };

/** Zimbra's fixed id of the Junk folder (the same constant `mailThread.ts` excludes). */
const JUNK_FOLDER = '4';

/** A header longer than this is not a real `List-Unsubscribe` (RFC 2369 entries are short). */
const HEADER_MAX = 2000;

/** Whether `text` holds a space or a control character (a URL written by a stranger never may). */
function hasBlankOrControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** The `https:` URL of one entry, normalised, or `null` when it is not a plain https URL. */
function httpsUrl(entry: string): string | null {
  if (!/^https:\/\//i.test(entry) || hasBlankOrControl(entry)) return null;
  try {
    const url = new URL(entry);
    return url.protocol === 'https:' && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The unsubscribe action a `List-Unsubscribe` header (RFC 2369) offers, or `null` when it offers
 * none Canari will take. PURE AND SILENT: it runs in the template, so it never logs (the caller logs
 * on the click). CLIENT-SIDE ONLY: nothing is sent on the user's behalf; a `mailto:` opens Canari's
 * own composer prefilled (the user presses Send), an `https:` URL goes through the app's one link
 * path (Safe Browsing gate). The header is written by the sender, so it is read strictly:
 * - a header over {@link HEADER_MAX} characters, or an entry that is not exactly `<...>` (a folded
 *   line is unfolded first), is dropped;
 * - a `mailto:` is taken only with ONE plain `to` address and NEVER with cc or bcc (a click must not
 *   mail many people); its subject defaults to "unsubscribe", the word list servers match;
 * - an `https:` URL must parse with a real host and hold no space or control character. `http:`
 *   and every other scheme are dropped. A `mailto:` is preferred: it needs no page of the sender's.
 */
export function unsubscribeTarget(header: string | null | undefined): UnsubscribeTarget | null {
  if (!header || header.length > HEADER_MAX) return null;
  const unfolded = header.replace(/\r?\n[ \t]+/g, ' ').trim();
  const entries = unfolded
    .split(',')
    .map((part) => /^<([^<>]+)>$/.exec(part.trim())?.[1].trim())
    .filter((entry): entry is string => !!entry);
  for (const entry of entries) {
    const message = mailtoMessage(entry);
    if (message !== null && message.to.length === 1) {
      message.cc = [];
      message.bcc = [];
      if (!message.subject) message.subject = 'unsubscribe';
      return { kind: 'mailto', message };
    }
  }
  for (const entry of entries) {
    const url = httpsUrl(entry);
    if (url !== null) return { kind: 'link', url };
  }
  return null;
}

/**
 * The target the reader offers for `message`: none in the Junk folder (unsubscribing from spam only
 * tells the spammer the address is live), otherwise {@link unsubscribeTarget}.
 */
export function unsubscribeOffer(
  message: Pick<MailMessage, 'folderId' | 'listUnsubscribe'>
): UnsubscribeTarget | null {
  if (message.folderId === JUNK_FOLDER) return null;
  return unsubscribeTarget(message.listUnsubscribe);
}
