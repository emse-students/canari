import { describe, expect, it } from 'vitest';
import type { MailAddress, MailMessage } from './mailTypes';
import { foldReactions, parseReactionLine, reactionOf, referencedIds } from './mailReaction';

const FLAGS = {
  unread: false,
  flagged: false,
  attachment: false,
  replied: false,
  forwarded: false,
  draft: false,
};

const ADA: MailAddress = { address: 'ada@example.org', name: 'Ada Example' };
const BOB: MailAddress = { address: 'bob@example.com', name: 'Bob Sample' };

function msg(id: string, extra: Partial<MailMessage> = {}): MailMessage {
  return {
    id,
    conversationId: 'c',
    folderId: '2',
    subject: 'Meeting',
    fragment: '',
    date: Number(id.replace(/\D/g, '')),
    from: ADA,
    to: [],
    cc: [],
    replyTo: [],
    flags: { ...FLAGS },
    messageIdHeader: `<${id}@example.com>`,
    html: null,
    text: 'hello',
    attachments: [],
    ...extra,
  };
}

const thumbs = '\u{1F44D}';
const rfcReaction = (id: string, target: string, from = BOB, emojis = [thumbs]) =>
  msg(id, {
    from,
    inReplyTo: `<${target}@example.com>`,
    reactionPart: { emojis },
    text: 'Bob reacted',
  });
const outlookReaction = (id: string, target: string, from = BOB) =>
  msg(id, {
    from,
    inReplyTo: `<${target}@example.com>`,
    text: null,
    html: `<div style="background:#dbeafe"><p>${thumbs} Bob Sample reacted to your message:</p></div><div>...</div><blockquote>the original</blockquote>`,
  });

describe('parseReactionLine (RFC 9078 grammar)', () => {
  it('reads one line of emoji sequences, drops what is not one', () => {
    expect(parseReactionLine(`${thumbs}\r\n`)).toEqual([thumbs]);
    expect(
      parseReactionLine(`${thumbs} \u{2764}️ \u{1F44D}\u{1F3FD} \u{1F1EB}\u{1F1F7} nope`)
    ).toEqual([thumbs, '\u{2764}️', '\u{1F44D}\u{1F3FD}', '\u{1F1EB}\u{1F1F7}']);
    expect(parseReactionLine('hello')).toEqual([]);
    expect(parseReactionLine('')).toEqual([]);
  });
});

describe('reactionOf', () => {
  it('recognises an RFC 9078 part', () => {
    expect(reactionOf(rfcReaction('m2', 'm1'))).toEqual({ emojis: [thumbs], source: 'rfc9078' });
  });
  it('shows a part sent without its content as a message (no emoji to draw)', () => {
    expect(reactionOf(msg('m2', { reactionPart: { emojis: [] } }))).toBeNull();
  });
  it('recognises the Outlook fallback in English and French, with or without a text body', () => {
    expect(reactionOf(outlookReaction('m2', 'm1'))).toEqual({
      emojis: [thumbs],
      source: 'outlook',
    });
    expect(
      reactionOf(msg('m2', { text: `${thumbs} Bob Sample a réagi à votre message :\n> quoted` }))
    ).toEqual({ emojis: [thumbs], source: 'outlook' });
  });
  it('keeps an Outlook reaction whose emoji is an image (no emoji in the text)', () => {
    const image = msg('m2', {
      text: null,
      html: '<p><img src="cid:x"> Bob Sample reacted to your message:</p>',
    });
    expect(reactionOf(image)).toEqual({ emojis: [], source: 'outlook' });
  });
  it('leaves an ordinary message alone, even one that mentions reactions later on', () => {
    expect(
      reactionOf(msg('m2', { text: 'Thanks! Bob reacted to your message earlier?' }))
    ).toBeNull();
    expect(reactionOf(msg('m2', { text: 'Sounds good to me.' }))).toBeNull();
  });
});

describe('referencedIds', () => {
  it('reads bracketed and bare ids', () => {
    expect(referencedIds('<a@x> <b@x>')).toEqual(['a@x', 'b@x']);
    expect(referencedIds(' a@x ')).toEqual(['a@x']);
    expect(referencedIds(null)).toEqual([]);
  });
});

describe('foldReactions', () => {
  it('folds both shapes into chips under their target and removes them from the thread', () => {
    const target = msg('m1', { from: ADA });
    const folded = foldReactions([
      target,
      rfcReaction('m2', 'm1'),
      outlookReaction('m3', 'm1', { address: 'cy@example.net', name: 'Cy Fixture' }),
      msg('m4'),
    ]);
    expect(folded.messages.map((m) => m.id)).toEqual(['m1', 'm4']);
    expect(folded.chips.get('m1')).toEqual([
      { emoji: thumbs, from: [BOB, { address: 'cy@example.net', name: 'Cy Fixture' }] },
    ]);
  });
  it('makes one chip per emoji', () => {
    const folded = foldReactions([msg('m1'), rfcReaction('m2', 'm1', BOB, [thumbs, '\u{1F602}'])]);
    expect(folded.chips.get('m1')?.map((c) => c.emoji)).toEqual([thumbs, '\u{1F602}']);
  });
  it('keeps a reaction in place when its target is not in the thread or In-Reply-To is absent', () => {
    const orphan = rfcReaction('m2', 'gone');
    const headless = msg('m3', { reactionPart: { emojis: [thumbs] } });
    const folded = foldReactions([msg('m1'), orphan, headless]);
    expect(folded.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(folded.chips.size).toBe(0);
  });
  it('never folds a message under itself', () => {
    const self = msg('m1', { inReplyTo: '<m1@example.com>', reactionPart: { emojis: [thumbs] } });
    expect(foldReactions([self]).messages).toHaveLength(1);
  });
});
