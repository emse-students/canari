/**
 * THE UPLOAD TICKET: the credential a phone sends its parts with once the app is left (owner,
 * 2027-01-01, docs/wiki/services/media-streaming-upload.md). The access token lives in memory only
 * and expires within minutes, so the native uploader cannot present it; a ticket is a random secret
 * minted with ONE session, and it opens exactly two doors on that session: add a part, read which
 * parts are held. `complete`, `DELETE` and everything else still need the account's token.
 *
 * Only the SHA-256 of the secret is stored, on the session's own row, so it dies with the session
 * (completion memo aside) and no key or new secret is involved.
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/** The header the ticket travels in. Never in the URL, which an access log records. */
export const UPLOAD_TICKET_HEADER = 'x-upload-ticket';

/** The longest a ticket is honoured, whatever the session window is configured to. */
export const UPLOAD_TICKET_MAX_MS = 24 * 60 * 60 * 1000;

/** 32 random bytes, base64url: 43 characters. */
export function mintUploadTicket(): { ticket: string; ticketHash: string } {
  const ticket = randomBytes(32).toString('base64url');
  return { ticket, ticketHash: hashUploadTicket(ticket) };
}

/** What the session row holds for `ticket`. */
export function hashUploadTicket(ticket: string): string {
  return createHash('sha256').update(ticket).digest('hex');
}

/** Whether `presented` is the ticket `ticketHash` was taken of, compared in constant time. */
export function uploadTicketMatches(presented: string, ticketHash: string): boolean {
  const a = Buffer.from(hashUploadTicket(presented), 'hex');
  const b = Buffer.from(ticketHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
