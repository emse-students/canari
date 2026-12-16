import { m } from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime';
import { Log } from '$lib/utils/Log';
import type { MailAccount, MailAddress, MailMessage, OutgoingMessage } from './mailTypes';
import { fontOfHtml, mailFontStack } from './mailFont';
import { hasMailFormatting, renderMailMarkdown } from './mailMarkdown';
import { BAR_STYLE, escapeHtml } from './mailSentHtml';

export { escapeHtml };

/**
 * REPLY, REPLY-ALL AND FORWARD, PREFILLED (docs/wiki/mail-client-transport.md#as-built---lot-2).
 *
 * Pure: each builds the {@link OutgoingMessage} the composer opens with - recipients, subject,
 * the quoted original in text and HTML, and what the message answers (so Zimbra threads it and
 * flags the original). The words a reader sees in the quote (the attribution line, the forwarded
 * header) are Paraglide strings in the app's locale; `Re:` and `Fwd:` are not translated, as in
 * every mail client, because other clients recognise them to thread.
 */

const REPLY_PREFIX = 'Re: ';
const FORWARD_PREFIX = 'Fwd: ';
/** A subject already marked as a reply (in the forms French and English clients write). */
const REPLIED = /^\s*(re|ré|aw|sv)\s*:/i;
/** A subject already marked as a forward. */
const FORWARDED = /^\s*(fwd?|tr|wg)\s*:/i;

/** A message with nothing in it: what "new message" opens. */
export function emptyMessage(): OutgoingMessage {
  return {
    to: [],
    cc: [],
    bcc: [],
    subject: '',
    text: '',
    html: null,
    attachments: [],
    forwardedParts: [],
    origin: null,
    draftId: null,
    suid: crypto.randomUUID(),
  };
}

/** The addresses of a recipient field, in order, compared case-insensitively. */
function addressesOf(recipients: readonly MailAddress[]): string {
  return recipients.map((r) => r.address.trim().toLowerCase()).join(',');
}

/**
 * Whether the composer holds something the reader wrote, against what it OPENED with: recipients,
 * subject, body or a file the reader changed. A reply's or a `mailto:`'s prefilled recipients are
 * not the reader's writing, so closing one untouched saves no draft.
 */
export function composeDirty(draft: OutgoingMessage, initial: OutgoingMessage): boolean {
  return (
    (['to', 'cc', 'bcc'] as const).some(
      (field) => addressesOf(draft[field]) !== addressesOf(initial[field])
    ) ||
    draft.subject.trim() !== initial.subject.trim() ||
    draft.text.trim() !== initial.text.trim() ||
    draft.attachments.length > 0
  );
}

/** `Name <address>`, or the address alone. */
export function formatAddress(address: MailAddress): string {
  return address.name ? `${address.name} <${address.address}>` : address.address;
}

/** Plain text as HTML: escaped, line breaks kept. */
function textToHtml(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br>');
}

/** The elements whose content is never text a reader sees. */
const NOT_TEXT = 'script, style, template, noscript, head';
/** The elements that end a line in a mail client's text rendering. */
const LINE_ENDS = 'p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote';

/**
 * A readable text of an HTML body, for the plain-text half of a reply to a mail that only had HTML:
 * scripts and styles dropped, block ends as line breaks, every entity decoded. Read from an INERT
 * document (`DOMParser`: nothing in it runs or loads) by its `textContent`, never by stripping tags
 * with patterns - a pattern leaves a nested `<scr<script>ipt>` behind, a parser does not. The result
 * is text, never rendered as HTML.
 */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const el of doc.querySelectorAll(NOT_TEXT)) el.remove();
  for (const br of doc.querySelectorAll('br')) br.replaceWith('\n');
  for (const el of doc.querySelectorAll(LINE_ENDS)) el.append('\n');
  // A non-breaking space is a plain one in a text mail.
  return (doc.body?.textContent ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Every line of `text` prefixed with `> `, the plain-text quote. */
export function quoteLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`))
    .join('\n');
}

/** The original's body as text. */
function bodyText(original: MailMessage): string {
  if (original.text !== null) return original.text;
  if (original.html !== null) return htmlToText(original.html);
  return original.fragment;
}

/**
 * The original's body as HTML for a quote: ALWAYS rebuilt from its text, escaped - never the
 * server's HTML. Zimbra's defanged HTML still carries `dfsrc` remote images and `cid:` references,
 * and quoting it would send the original's trackers and markup on, under the account's name.
 */
function bodyHtml(original: MailMessage): string {
  return textToHtml(bodyText(original));
}

function formatDate(ms: number): string {
  return new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long', timeStyle: 'short' }).format(
    new Date(ms)
  );
}

/** `subject` with `prefix`, unless it already carries one of `marked`. */
function prefixed(subject: string, prefix: string, marked: RegExp): string {
  return marked.test(subject) ? subject : `${prefix}${subject}`;
}

/** `addresses` without `exclude` (case-insensitive) and without duplicates. */
function distinct(addresses: MailAddress[], exclude: Set<string>): MailAddress[] {
  const out: MailAddress[] = [];
  for (const address of addresses) {
    const key = address.address.toLowerCase();
    if (exclude.has(key)) continue;
    exclude.add(key);
    out.push(address);
  }
  return out;
}

/**
 * A reply to `original` (`reply_all` also answers its other recipients), written by `self` (the
 * signed-in account: its address and its aliases, never among the recipients). The reply goes to the
 * original's `Reply-To` when it named one, otherwise its sender - and to its recipients when the
 * account sent it (a reply from Sent).
 */
export function replyMessage(
  original: MailMessage,
  mode: 'reply' | 'reply_all',
  self: Pick<MailAccount, 'address' | 'aliases'>
): OutgoingMessage {
  const mine = [self.address, ...self.aliases].map((a) => a.toLowerCase());
  const fromSelf = !!original.from && mine.includes(original.from.address.toLowerCase());
  const primary = fromSelf
    ? original.to
    : original.replyTo.length
      ? original.replyTo
      : original.from
        ? [original.from]
        : [];
  const seen = new Set<string>(mine);
  const to = distinct(primary, seen);
  const cc = mode === 'reply_all' ? distinct([...original.to, ...original.cc], seen) : [];
  const attribution = m.mail_quote_attribution({
    date: formatDate(original.date),
    sender: original.from ? formatAddress(original.from) : '',
  });
  return {
    ...emptyMessage(),
    to,
    cc,
    subject: prefixed(original.subject, REPLY_PREFIX, REPLIED),
    text: `\n\n${attribution}\n${quoteLines(bodyText(original))}`,
    html:
      `<br><br><div>${escapeHtml(attribution)}</div>` +
      `<blockquote type="cite">${bodyHtml(original)}</blockquote>`,
    origin: { kind: 'reply', messageId: original.id, messageIdHeader: original.messageIdHeader },
  };
}

/**
 * A forward of `original`: no recipient yet, its header block and body below the reader's text, and
 * its attachments carried by reference (`forwardedParts` - never downloaded and uploaded again).
 */
export function forwardMessage(original: MailMessage): OutgoingMessage {
  const header: string[] = [
    m.mail_forward_header(),
    original.from ? m.mail_forward_from({ value: formatAddress(original.from) }) : null,
    m.mail_forward_date({ value: formatDate(original.date) }),
    m.mail_forward_subject({ value: original.subject }),
    original.to.length
      ? m.mail_forward_to({ value: original.to.map(formatAddress).join(', ') })
      : null,
  ].filter((line): line is NonNullable<typeof line> => line !== null);
  return {
    ...emptyMessage(),
    subject: prefixed(original.subject, FORWARD_PREFIX, FORWARDED),
    text: `\n\n${header.join('\n')}\n\n${bodyText(original)}`,
    html:
      `<br><br><div>${header.map(escapeHtml).join('<br>')}</div><br>` +
      `<div>${bodyHtml(original)}</div>`,
    // Inline images too: the quote is rebuilt from text, so an image the original showed inline
    // travels as an attachment rather than being lost.
    forwardedParts: original.attachments.map((a) => ({ messageId: a.messageId, part: a.part })),
    origin: { kind: 'forward', messageId: original.id, messageIdHeader: original.messageIdHeader },
  };
}

/** A plain mail address: one `@`, nothing that separates, quotes or groups addresses. */
const PLAIN_ADDRESS = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+$/;
/** The longest subject and body a `mailto:` may prefill (a link is not a way to paste a book). */
const MAILTO_SUBJECT_MAX = 998;
const MAILTO_BODY_MAX = 20000;

/** `value` percent-decoded, or `null` when it is not valid percent-encoding (RFC 6068: `+` stays). */
function decodeMailtoPart(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** The plain addresses of a comma-separated, percent-encoded `mailto:` list; the rest dropped. */
function mailtoAddresses(list: string): MailAddress[] {
  const decoded = decodeMailtoPart(list);
  if (decoded === null) return [];
  return decoded
    .split(',')
    .map((part) => part.trim())
    .filter((address) => PLAIN_ADDRESS.test(address))
    .map((address) => ({ address, name: null }));
}

/** `text` without control characters other than a line break or a tab, line breaks as `\n`. */
function plainText(text: string, max: number): string {
  return (
    text
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
      .slice(0, max)
  );
}

/**
 * The message a `mailto:` link of a mail opens Canari's own composer with (review M-6, decided by
 * the lead 2026-11-27) - never the browser, never the Safe Browsing lookup. Parsed by RFC 6068 by
 * hand (`URLSearchParams` would read `+` as a space): the addresses before `?`, then `to`, `cc`,
 * `bcc`, `subject` and `body`, header names in any case. EVERY OTHER HEADER IS IGNORED - a link
 * written by a stranger chooses no sender, no reply-to and no attachment. Only plain addresses are
 * kept, the subject loses its line breaks, the body is plain text (never HTML). `null` when `href`
 * is not a `mailto:` link.
 */
export function mailtoMessage(href: string): OutgoingMessage | null {
  const trimmed = href.trim();
  if (!/^mailto:/i.test(trimmed)) return null;
  const rest = trimmed.slice('mailto:'.length);
  const query = rest.indexOf('?');
  const path = query === -1 ? rest : rest.slice(0, query);
  const message = { ...emptyMessage(), to: mailtoAddresses(path) };
  if (query === -1) return message;
  for (const pair of rest.slice(query + 1).split('&')) {
    const equals = pair.indexOf('=');
    if (equals === -1) continue;
    const name = pair.slice(0, equals).toLowerCase();
    const value = pair.slice(equals + 1);
    if (name === 'to' || name === 'cc' || name === 'bcc') {
      message[name] = [...message[name], ...mailtoAddresses(value)];
    } else if (name === 'subject') {
      const subject = decodeMailtoPart(value);
      if (subject !== null)
        message.subject = plainText(subject, MAILTO_SUBJECT_MAX).replace(/\n/g, ' ');
    } else if (name === 'body') {
      const body = decodeMailtoPart(value);
      if (body !== null) message.text = plainText(body, MAILTO_BODY_MAX);
    }
  }
  return message;
}

/**
 * A prefilled message split into what the reader types and the quoted original the composer shows
 * apart (collapsed, below the field). A reply or a forward opens with `\n\n` and then the quote; the
 * `\n\n` is the join, not part of the quote.
 */
export function splitQuote(message: Pick<OutgoingMessage, 'text' | 'origin'>): {
  body: string;
  quote: string;
} {
  if (message.origin === null || !message.text.startsWith('\n\n')) {
    return { body: message.text, quote: '' };
  }
  return { body: '', quote: message.text.slice(2) };
}

/** What is sent: the reader's text, then the quote, exactly as `replyMessage` and `forwardMessage` build it. */
export function joinQuote(body: string, quote: string): string {
  return quote ? `${body}\n\n${quote}` : body;
}

/**
 * The reader's part of `text` (a kept copy or a draft) when it ends with `quote`; the whole text and
 * NO quote when it does not (an old copy whose quote was edited: nothing is shown twice).
 */
export function bodyWithoutQuote(text: string, quote: string): { body: string; quote: string } {
  if (quote && text.endsWith(`\n\n${quote}`)) {
    return { body: text.slice(0, text.length - quote.length - 2), quote };
  }
  return { body: text, quote: '' };
}

/**
 * The quote as the composer draws it: the first block (attribution or forward header) apart from the
 * original, whose `> ` chevrons of a reply are removed (the left rule says it) - display only.
 */
export function quoteForDisplay(
  quote: string,
  kind: 'reply' | 'forward' | undefined
): { head: string; body: string } {
  const lines = quote.split('\n');
  if (kind === 'forward') {
    const cut = lines.findIndex((l) => l === '');
    return cut === -1
      ? { head: quote, body: '' }
      : { head: lines.slice(0, cut).join('\n'), body: lines.slice(cut + 1).join('\n') };
  }
  return {
    head: lines[0] ?? '',
    body: lines
      .slice(1)
      .map((l) => l.replace(/^> ?/, ''))
      .join('\n'),
  };
}

/**
 * The text and HTML halves of what the composer sends: the reader's `body`, then the quoted
 * original (`quote`, as `replyMessage` and `forwardMessage` built it) when there is one.
 *
 * The body is MARKDOWN (the app's dialect, `mailMarkdown.ts`). The text half is the source exactly as
 * typed, as Gmail's plain alternative is; the HTML half is its rendering, with the quote below it:
 * a reply's in Gmail's block (`div.gmail_quote`, a `blockquote.gmail_quote` with the left bar, so
 * Gmail, Apple Mail and Outlook all draw the bar), a forward's under its header with no bar. The quote is rebuilt
 * from its own text, escaped, never parsed as markdown. The chosen typeface (`font`) is one
 * `font-family` on the OUTER wrapper only, so the quote and every element inherit it.
 *
 * A mail with no formatting and no typeface is plain text, `html: null`, exactly as before: the
 * HTML half exists only when the reader asked for something it can say. Pure.
 */
export function composeSent(
  body: string,
  quote: string,
  kind: 'reply' | 'forward' | undefined,
  font: OutgoingMessage['font']
): Pick<OutgoingMessage, 'text' | 'html'> {
  const text = joinQuote(body, quote);
  const typed = body.replace(/\s+$/, '');
  const stack = mailFontStack(font);
  const formatted = hasMailFormatting(typed);
  if (!formatted && !stack) return { text, html: null };
  Log.d(
    'MAIL-COMPOSE',
    `building the html half (quote ${quote ? (kind ?? 'reply') : 'none'}, markdown ${formatted}, font ${font ?? 'default'})`
  );
  const typedHtml = !typed
    ? '<div><br></div>'
    : `<div dir="auto">${formatted ? renderMailMarkdown(typed) : textToHtml(typed)}</div>`;
  let quoteHtml = '';
  if (quote) {
    const view = quoteForDisplay(quote, kind);
    const head = `<div dir="auto" class="gmail_attr">${view.head.split('\n').map(escapeHtml).join('<br>')}<br></div>`;
    quoteHtml =
      kind === 'forward'
        ? `<div class="gmail_quote">${head}<br><div>${textToHtml(view.body)}</div></div>`
        : `<div class="gmail_quote">${head}<blockquote class="gmail_quote" style="${BAR_STYLE}">${textToHtml(view.body)}</blockquote></div>`;
  }
  const inner = `${typedHtml}${quoteHtml}`;
  return { text, html: stack ? `<div style="font-family:${stack}">${inner}</div>` : inner };
}

/**
 * A SERVER DRAFT, REOPENED IN THE COMPOSER (owner screenshot, 2026-12-16: the Drafts folder had no way
 * back into a draft). Recipients (Bcc included, a draft is the sender's own copy), subject and body
 * come back as typed; the text half is the markdown source `composeSent` kept, so a formatted draft
 * edits as it was written (an HTML-only draft reads through {@link htmlToText}). Its files are the
 * parts the server already holds, carried by reference like a forward's (`forwardedParts`, never
 * downloaded again), and `draftId` is the draft itself, so every save replaces it and the send removes it.
 * What it answers (`origid`, `rt`, `In-Reply-To`) is kept so Zimbra still threads it; the typeface is
 * read back from the HTML half.
 */
export function draftMessage(draft: MailMessage): OutgoingMessage {
  Log.d('MAIL-COMPOSE', `resuming a draft (${draft.attachments.length} part(s))`);
  const origin = draft.draftOrigin
    ? { ...draft.draftOrigin, messageIdHeader: draft.inReplyTo ?? null }
    : null;
  return {
    ...emptyMessage(),
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc ?? [],
    subject: draft.subject,
    text: draft.text ?? (draft.html !== null ? htmlToText(draft.html) : ''),
    font: fontOfHtml(draft.html),
    forwardedParts: draft.attachments.map((a) => ({ messageId: a.messageId, part: a.part })),
    origin,
    draftId: draft.id,
  };
}

/**
 * `parts` with those that belong to the draft `from` moved to the draft `to`: a save REPLACES a draft
 * under a new id, so the parts it carried by reference must name the new one on the next save.
 */
export function rebasedParts(
  parts: OutgoingMessage['forwardedParts'],
  from: string | null,
  to: string
): OutgoingMessage['forwardedParts'] {
  if (!from || from === to) return parts;
  return parts.map((p) => (p.messageId === from ? { ...p, messageId: to } : p));
}
