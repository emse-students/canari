import { Log } from '$lib/utils/Log';
import { mailtoMessage } from './mailCompose';
import type { OutgoingMessage } from './mailTypes';

/** What the "Unsubscribe" affordance does for one mail. */
export type UnsubscribeTarget =
  | { kind: 'mailto'; message: OutgoingMessage }
  | { kind: 'link'; url: string };

/**
 * The unsubscribe action a `List-Unsubscribe` header (RFC 2369) offers, or `null` when it offers
 * none Canari will take. CLIENT-SIDE ONLY: nothing is sent to the school mailbox on the user's
 * behalf here; a `mailto:` opens Canari's own composer prefilled (the user presses Send), an
 * `https:` URL goes through the app's one link path (Safe Browsing gate). The header is written by
 * the sender, so any other scheme is dropped, and a `mailto:` goes through `mailtoMessage` (which
 * keeps only addresses, subject and body). A `mailto:` is preferred: it needs no page on the
 * sender's site. A mail without a subject gets "unsubscribe", the word list servers match.
 */
export function unsubscribeTarget(header: string | null | undefined): UnsubscribeTarget | null {
  const value = header?.trim();
  if (!value) return null;
  const entries = [...value.matchAll(/<([^<>]*)>/g)].map((match) => match[1].trim());
  for (const entry of entries) {
    const message = mailtoMessage(entry);
    if (message !== null && message.to.length > 0) {
      if (!message.subject) message.subject = 'unsubscribe';
      Log.d('MAIL-UI', 'unsubscribe offered through a mailto address');
      return { kind: 'mailto', message };
    }
  }
  for (const entry of entries) {
    if (/^https:\/\//i.test(entry)) {
      Log.d('MAIL-UI', 'unsubscribe offered through an https link');
      return { kind: 'link', url: entry };
    }
  }
  if (entries.length > 0) {
    Log.w('MAIL-UI', 'List-Unsubscribe carries no mailto or https entry - no unsubscribe offered');
  }
  return null;
}
