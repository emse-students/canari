import { Log } from '$lib/utils/Log';
import { QUICK_REACTION_EMOJIS } from '$lib/utils/chat/messageActions';
import { replySubject } from './mailCompose';
import { headersProven } from './mailHeaderProof.svelte';
import type { MailAddress, MailMessage, OutgoingMessage } from './mailTypes';

/**
 * SENDING AN EMOJI REACTION TO A MAIL (docs/wiki/mail-reactions.md, "the design, sending side").
 *
 * A reaction is a small reply in RFC 9078's shape: `multipart/alternative` whose FIRST part is
 * `text/plain; charset=utf-8` with `Content-Disposition: reaction` and one line of emoji, then a
 * `text/plain` and a `text/html` fallback for the clients that do not read it. Zimbra's SOAP `mp`
 * cannot carry that disposition, so the message is built here as RFC 822 text and sent whole
 * (`MailApi.send` uploads it, `sendRawMsgRequest`). Pure: nothing here reads a clock or a random.
 */

/** The emoji a reaction may carry: the chat's quick six, never a free picker (first version). */
export const MAIL_REACTION_EMOJIS: readonly string[] = QUICK_REACTION_EMOJIS;

/** Why a reaction is not offered on a message (null: it is offered). */
export type ReactionRefusal =
  | 'no-message-id'
  | 'unsafe-message-id'
  | 'own-message'
  | 'no-sender'
  | 'disallowed'
  | 'list-mail'
  | 'bulk-precedence'
  | 'list-unsubscribe'
  | 'list-post'
  | 'auto-submitted'
  | 'reply-to-differs'
  | 'is-reaction'
  /** No read of this document has yet shown the mailbox returning a requested header: the list refusals cannot be trusted. */
  | 'headers-unproven';

/** A Message-ID in its angle brackets, one token: what may safely go into a header. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
const MESSAGE_ID = /^<[^<>\s\u0000-\u001f\u007f]{1,200}>$/;
const ADDRESS = /^[^\s<>"(),;:\\[\]@]+@[^\s<>"(),;:\\[\]@]+$/;

/** How many earlier ids a reaction's `References` keeps (RFC 5322 advises trimming a long chain). */
const MAX_REFERENCES = 20;

/**
 * The `References` of a reaction: the target's own chain (only well-formed ids, so nothing injected
 * rides along) then the target's `Message-ID`, the oldest dropped past {@link MAX_REFERENCES}.
 */
export function referenceChain(references: string | null | undefined, messageId: string): string[] {
  const chain = (references ?? '')
    .split(/\s+/)
    .filter((id) => MESSAGE_ID.test(id) && id !== messageId);
  return [...chain.slice(-(MAX_REFERENCES - 1)), messageId];
}

/**
 * The `suid` of a reaction: the same for the same (target, emoji), so the outbox sees a double tap
 * as one send (it is also the id Zimbra de-duplicates on). FNV-1a, two seeds: a name, not a secret.
 */
export function reactionSuid(messageId: string, emoji: string): string {
  const text = `${messageId}|${emoji}`;
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return `reaction-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

/**
 * Whether a reaction may be sent to `message`, and to whom: its SENDER only (never `Reply-To`, never
 * reply-all, never a list). Not offered on a message that names no `Message-ID` to answer, one the
 * account wrote itself, one carrying `X-MS-Reactions: disallow` (the sender asked), or list mail.
 * NO REACTION WHEN IN DOUBT (owner, 2026-12-16): also refused when the sender may not be one person
 * - `Precedence: bulk|list|junk`, `List-Unsubscribe`, `List-Post`, `Auto-Submitted` other than `no`, a
 * `Reply-To` that names someone other than the sender. (A From that the school directory knows as a
 * list or alias is NOT checked: the autocomplete answer carries no such flag.)
 */
export function reactionTarget(
  message: MailMessage,
  self: readonly string[]
):
  | { ok: true; to: MailAddress; messageId: string; references: string[] }
  | { ok: false; why: ReactionRefusal } {
  const refuse = (why: ReactionRefusal) => ({ ok: false as const, why });
  // FAIL CLOSED: an absent List-Id and a List-Id the server did not return read the same.
  if (!headersProven()) return refuse('headers-unproven');
  const messageId = message.messageIdHeader?.trim() ?? '';
  if (!messageId) return refuse('no-message-id');
  if (!MESSAGE_ID.test(messageId)) return refuse('unsafe-message-id');
  // A reaction to a reaction is noise: the folded chip is not a message anyone wrote to answer.
  if (message.reactionPart) return refuse('is-reaction');
  if (message.reactionsPolicy?.trim().toLowerCase() === 'disallow') return refuse('disallowed');
  if (message.listId?.trim()) return refuse('list-mail');
  const precedence = message.precedence?.trim().toLowerCase();
  if (precedence === 'bulk' || precedence === 'list' || precedence === 'junk') {
    return refuse('bulk-precedence');
  }
  if (message.listUnsubscribe?.trim()) return refuse('list-unsubscribe');
  if (message.listPost?.trim()) return refuse('list-post');
  const auto = message.autoSubmitted?.trim().toLowerCase();
  if (auto && auto !== 'no') return refuse('auto-submitted');
  const from = message.from;
  if (!from || !ADDRESS.test(from.address)) return refuse('no-sender');
  const sender = from.address.toLowerCase();
  if (message.replyTo.some((a) => a.address.trim().toLowerCase() !== sender)) {
    return refuse('reply-to-differs');
  }
  const mine = self.map((a) => a.toLowerCase());
  if (mine.includes(from.address.toLowerCase())) return refuse('own-message');
  return {
    ok: true,
    to: from,
    messageId,
    references: referenceChain(message.references, messageId),
  };
}

/** Folds base64 to 76-column lines (RFC 2045). */
function base64Lines(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return (btoa(binary).match(/.{1,76}/g) ?? []).join('\r\n');
}

/** The longest a header LINE may be (RFC 5322 section 2.1.1); folded well under it. */
const FOLD_AT = 66;

/**
 * Folds an ASCII header value at spaces so no physical line passes {@link FOLD_AT}; a longer word is
 * cut, unless `cut` is false (an id must stay whole: such a line is at most one id long).
 */
function foldAscii(value: string, cut = true): string {
  const lines: string[] = [];
  let line = '';
  for (const word of value.split(' ')) {
    let rest = word;
    while (cut && rest.length > FOLD_AT - 1) {
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(rest.slice(0, FOLD_AT - 1));
      rest = rest.slice(FOLD_AT - 1);
    }
    if (line && line.length + 1 + rest.length > FOLD_AT) {
      lines.push(line);
      line = rest;
    } else line = line ? `${line} ${rest}` : rest;
  }
  lines.push(line);
  return lines.join('\r\n ');
}

/** An RFC 2047 header value: ASCII stays (folded), anything else becomes `=?UTF-8?B?...?=` words of <= 45 bytes. */
export function encodeHeaderValue(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ');
  // eslint-disable-next-line no-control-regex -- ASCII test of a header value
  if (/^[ -~]*$/.test(clean)) return foldAscii(clean);
  const encoder = new TextEncoder();
  const words: string[] = [];
  let chunk = '';
  const flush = () => {
    if (!chunk) return;
    const bytes = encoder.encode(chunk);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    words.push(`=?UTF-8?B?${btoa(binary)}?=`);
    chunk = '';
  };
  for (const char of clean) {
    if (encoder.encode(chunk + char).length > 45) flush();
    chunk += char;
  }
  flush();
  return words.join('\r\n ');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The inputs of {@link buildReactionMime}. */
export interface ReactionMimeInput {
  from: string;
  to: string;
  subject: string;
  emoji: string;
  /** The `Message-ID` header of the mail reacted to (with its brackets). */
  inReplyTo: string;
  /** The `References` chain: the target's own, then the target's `Message-ID`. */
  references: string[];
  /** This reaction's own `Message-ID`. */
  messageId: string;
  /** The `Date` header, already formatted. */
  date: string;
  /** The sentence the clients that do not read the reaction show ("<me> reacted with <emoji>"). */
  fallback: string;
  /** The MIME boundary; unique per message. */
  boundary: string;
}

/** The RFC 822 text of a reaction (CRLF line ends). */
export function buildReactionMime(input: ReactionMimeInput): string {
  const part = (headers: string[], body: string) =>
    `--${input.boundary}\r\n${headers.join('\r\n')}\r\n\r\n${base64Lines(body)}\r\n`;
  return (
    [
      `From: ${input.from}`,
      `To: ${input.to}`,
      `Subject: ${encodeHeaderValue(input.subject)}`,
      `In-Reply-To: ${input.inReplyTo}`,
      `References: ${foldAscii(input.references.join(' '), false)}`,
      `Message-ID: ${input.messageId}`,
      `Date: ${input.date}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${input.boundary}"`,
    ].join('\r\n') +
    '\r\n\r\n' +
    part(
      [
        'Content-Type: text/plain; charset=utf-8',
        'Content-Disposition: reaction',
        'Content-Transfer-Encoding: base64',
      ],
      `${input.emoji}\r\n`
    ) +
    part(
      ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64'],
      `${input.fallback}\r\n`
    ) +
    part(
      ['Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64'],
      `<p>${escapeHtml(input.fallback)}</p>\r\n`
    ) +
    `--${input.boundary}--\r\n`
  );
}

/** What the screen supplies: the account, the words and the identifiers (kept out of the pure part). */
export interface ReactionContext {
  self: { address: string; aliases: string[]; displayName: string | null };
  /** The fallback sentence for `name` and `emoji`, in the sender's language (Paraglide). */
  fallback: (name: string, emoji: string) => string;
  /** The current time, ms. */
  now: number;
  /** A unique id: the seed of the Message-ID and the boundary (the `suid` is derived from target and emoji). */
  uid: string;
}

/**
 * The outbox message for a reaction `emoji` to `target`, or null when it is not offered (a decision:
 * logged). The `OutgoingMessage` fields describe the mail (recipient, subject, fallback text) and
 * `reaction.mime` is what goes out.
 */
export function reactionMessage(
  target: MailMessage,
  emoji: string,
  context: ReactionContext
): OutgoingMessage | null {
  Log.d('MAIL-REACTION', 'building a reaction');
  if (!MAIL_REACTION_EMOJIS.includes(emoji)) {
    Log.w('MAIL-REACTION', 'ERROR: refused an emoji outside the quick six');
    return null;
  }
  const verdict = reactionTarget(target, [context.self.address, ...context.self.aliases]);
  if (!verdict.ok) {
    Log.i('MAIL-REACTION', `not sent: ${verdict.why}`);
    return null;
  }
  const name = context.self.displayName?.trim() || context.self.address.split('@')[0] || '';
  const fallback = context.fallback(name, emoji);
  const domain = context.self.address.split('@')[1] ?? 'localhost';
  const subject = replySubject(target.subject);
  const mime = buildReactionMime({
    from: context.self.address,
    to: verdict.to.address,
    subject,
    emoji,
    inReplyTo: verdict.messageId,
    references: verdict.references,
    messageId: `<reaction-${context.uid}@${domain}>`,
    date: new Date(context.now).toUTCString().replace('GMT', '+0000'),
    fallback,
    boundary: `=_reaction_${context.uid}`,
  });
  return {
    to: [verdict.to],
    cc: [],
    bcc: [],
    subject,
    text: fallback,
    html: null,
    attachments: [],
    forwardedParts: [],
    origin: { kind: 'reply', messageId: target.id, messageIdHeader: verdict.messageId },
    draftId: null,
    suid: reactionSuid(verdict.messageId, emoji),
    reaction: { emoji, mime },
  };
}
