/**
 * EMAIL REACTIONS (decided 2026-12-14, owner asked; docs/wiki/mail-reactions.md).
 *
 * A reaction is a message whose only content is "X reacted with E": drawn as a full message in the
 * thread it is noise, so the thread folds it into a small chip under the message it targets
 * (principle 3, "your attention is not for sale": a reaction is a nod, not a thing to read). Two
 * shapes are recognised:
 *
 * - RFC 9078: a part with `Content-Disposition: reaction` whose content is one line of emoji, and
 *   `In-Reply-To` naming the target (Gmail sends it).
 * - Outlook's fallback mail (sent when the recipient is not on Exchange Online): a reply whose body
 *   starts "<name> reacted to your message:". Microsoft documents no machine-readable marker for it
 *   (only the `x-ms-reactions: disallow` header), so it is detected by that first line, in the
 *   languages listed in {@link OUTLOOK_PHRASE}, and only when it is a reply to a message of the thread.
 *
 * Anything else, and any reaction whose target is not in the thread, stays a message: today's
 * rendering is the fallback, and it is logged (a fallback is a signal, never a path).
 */
import { Log } from '$lib/utils/Log';
import type { MailAddress, MailMessage } from './mailTypes';

/** One emoji sequence of RFC 9078 (Unicode TR51): a pictograph with its joiners, modifiers and variation selector, or a flag. */
const EMOJI = String.raw`(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier}|‍\p{Extended_Pictographic})*)`;
const EMOJI_ONLY = new RegExp(`^${EMOJI}$`, 'u');
/** The localised sentence of Outlook's fallback mail, after the reactor's name. */
const OUTLOOK_PHRASE = String.raw`(?:reacted to your message|a réagi à votre message|a réagi à ton message)`;
const OUTLOOK_LINE = new RegExp(
  `^\\s*((?:${EMOJI}\\s*)*)\\S[^\\n]{0,120}?\\s${OUTLOOK_PHRASE}\\s*:`,
  'u'
);

/** The reaction a message carries, before it is matched to a target. */
export interface MailReaction {
  emojis: string[];
  source: 'rfc9078' | 'outlook';
}

/** One chip under a message: an emoji (or none, for an Outlook reaction whose emoji is an image) and who sent it. */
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
    else Log.d('MAIL-UI', 'reaction: a candidate that is not one emoji sequence dropped');
  }
  return emojis;
}

/** The text of a message for detection: its plain body, else its HTML with tags and entities flattened. */
function bodyText(message: MailMessage): string {
  if (message.text !== null && message.text !== undefined) return message.text;
  const html = message.html ?? '';
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/[ \t ]+/g, ' ')
    .trim();
}

/** What a message says about being a reaction (`null`: it is not one). Pure, does not look for the target. */
export function reactionOf(message: MailMessage): MailReaction | null {
  if (message.reactionPart) {
    if (message.reactionPart.emojis.length > 0) {
      Log.d('MAIL-UI', 'reaction: RFC 9078 part found');
      return { emojis: message.reactionPart.emojis, source: 'rfc9078' };
    }
    Log.w('MAIL-UI', 'reaction: an RFC 9078 part came without its content - shown as a message');
    return null;
  }
  const match = OUTLOOK_LINE.exec(bodyText(message));
  if (!match) return null;
  const emojis = (match[1] ?? '').match(new RegExp(EMOJI, 'gu')) ?? [];
  Log.d('MAIL-UI', `reaction: Outlook fallback line found (${emojis.length} emoji)`);
  return { emojis, source: 'outlook' };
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

/** The thread with its reactions folded away, and the chips each remaining message carries. */
export interface FoldedThread {
  messages: MailMessage[];
  chips: Map<string, ReactionChip[]>;
}

/**
 * Removes every reaction whose target is in `messages` (matched by `In-Reply-To` against the
 * `Message-ID` headers) and groups them into chips by message id: one chip per emoji, listing who sent
 * it. A reaction with no target in the thread, or no `In-Reply-To`, is kept in place.
 */
export function foldReactions(messages: readonly MailMessage[]): FoldedThread {
  const idToMessage = new Map<string, MailMessage>();
  for (const msg of messages) {
    const id = bareId(msg.messageIdHeader);
    if (id) idToMessage.set(id, msg);
  }
  const chips = new Map<string, ReactionChip[]>();
  const kept: MailMessage[] = [];
  for (const msg of messages) {
    const reaction = reactionOf(msg);
    if (!reaction) {
      kept.push(msg);
      continue;
    }
    const target = referencedIds(msg.inReplyTo)
      .map((id) => idToMessage.get(id))
      .find((candidate) => candidate && candidate !== msg);
    if (!target) {
      Log.w(
        'MAIL-UI',
        `reaction (${reaction.source}) has no target in the thread - shown as a message`
      );
      kept.push(msg);
      continue;
    }
    Log.d('MAIL-UI', `reaction (${reaction.source}) folded under its target`);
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
  return { messages: kept, chips };
}
