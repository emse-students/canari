// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { MailAddress, MailMessage } from './mailTypes';
import {
  foldReactions,
  isReactionNotice,
  parseReactionLine,
  reactionOf,
  reactionVerdict,
  referencedIds,
} from './mailReaction';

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
    reactionPart: { emojis, placed: true },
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
    expect(reactionOf(msg('m2', { reactionPart: { emojis: [], placed: true } }))).toBeNull();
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
  it('shows an Outlook-like line whose emoji is an image: no public source says the fallback embeds one', () => {
    const image = msg('m2', {
      text: null,
      html: '<p><img src="cid:x"> Bob Sample reacted to your message:</p>',
    });
    expect(reactionOf(image)).toBeNull();
  });
  it('leaves an ordinary message alone, even one that mentions reactions later on', () => {
    expect(
      reactionOf(msg('m2', { text: 'Thanks! Bob reacted to your message earlier?' }))
    ).toBeNull();
    expect(reactionOf(msg('m2', { text: 'Sounds good to me.' }))).toBeNull();
  });
});

describe('reactionOf never hides a real message (principle 2)', () => {
  const reason = (m: MailMessage) => reactionVerdict(m).why;
  it('shows an RFC 9078 part sitting beside real text', () => {
    const m = rfcReaction('m2', 'm1');
    m.text = 'Here is the signed contract, please check page 3.';
    expect(reactionOf(m)).toBeNull();
    expect(reason(m)).toContain('real text');
  });
  it('shows an RFC 9078 part beside a real attachment or an inline image', () => {
    const attachment = {
      messageId: 'm2',
      part: '2',
      filename: 'contract.pdf',
      contentType: 'application/pdf',
      size: 10,
      contentId: null,
      inline: false,
    };
    const m = rfcReaction('m2', 'm1');
    m.attachments = [attachment];
    expect(reactionOf(m)).toBeNull();
    expect(reason(m)).toContain('attachment');
    m.attachments = [{ ...attachment, contentId: 'x', inline: true }];
    expect(reactionOf(m)).toBeNull();
    expect(reason(m)).toContain('image');
  });
  it('shows a reaction line beside an inline screenshot, as attachment or as <img> in the HTML', () => {
    const outlook = outlookReaction('m2', 'm1');
    outlook.attachments = [
      {
        messageId: 'm2',
        part: '3',
        filename: 'shot.png',
        contentType: 'image/png',
        size: 5,
        contentId: 'shot',
        inline: true,
      },
    ];
    expect(reactionOf(outlook)).toBeNull();
    const html = rfcReaction('m3', 'm1');
    html.text = null;
    html.html = '<p>Bob reacted</p><img src="cid:shot">';
    expect(reactionOf(html)).toBeNull();
    expect(reason(html)).toContain('image');
    const plain = rfcReaction('m4', 'm1');
    plain.text = null;
    plain.html = '<p>Bob reacted</p>';
    expect(reactionOf(plain)).not.toBeNull();
  });
  it('requires the fallback sentence shape beside an RFC 9078 part', () => {
    const m = rfcReaction('m2', 'm1');
    m.text = 'Please remember: the room reacted badly to the draft';
    expect(reactionOf(m)).toBeNull();
    const sentence = rfcReaction('m3', 'm1');
    sentence.text = 'Bob Sample a réagi avec un pouce';
    expect(reactionOf(sentence)).not.toBeNull();
  });
  it('shows an RFC 9078 part that is not where the RFC places it', () => {
    const m = rfcReaction('m2', 'm1');
    m.reactionPart = { emojis: [thumbs], placed: false };
    expect(reactionOf(m)).toBeNull();
    expect(reason(m)).toContain('not where the RFC');
  });
  it('shows an RFC 9078 reaction carrying a mailing-list footer or large html', () => {
    const footer = rfcReaction('m2', 'm1');
    footer.text = 'Bob reacted\n-- \nYou receive this because you subscribed to the list';
    expect(reactionOf(footer)).toBeNull();
    const big = rfcReaction('m3', 'm1');
    big.html = `<p>${'long newsletter text '.repeat(1500)}</p>`;
    expect(reactionOf(big)).toBeNull();
  });
  it('folds an RFC 9078 reaction that quotes its target', () => {
    const m = rfcReaction('m2', 'm1');
    m.text = 'Bob reacted\n\nOn Mon, Ada Example wrote:\n> the original';
    expect(reactionOf(m)).not.toBeNull();
  });
  it('shows an Outlook-like line with a sentence prefix or prose after the colon', () => {
    const prefix = msg('m2', {
      text: `${thumbs} FYI, Ana reacted to your message: she liked the plan`,
    });
    expect(reactionOf(prefix)).toBeNull();
    const prose = msg('m3', {
      text: `${thumbs} Bob Sample reacted to your message: and also, please call me back.`,
    });
    expect(reactionOf(prose)).toBeNull();
    const sentence = msg('m4', {
      text: `Yes, I will send the file tomorrow, then Bob Sample reacted to your message:`,
    });
    expect(reactionOf(sentence)).toBeNull();
    const french = msg('m5', {
      text: `${thumbs} Bob Sample a réagi à votre message : merci de rappeler`,
    });
    expect(reactionOf(french)).toBeNull();
  });
  it('shows an Outlook-like reaction beside an attachment or extra body text', () => {
    const extra = outlookReaction('m2', 'm1');
    extra.text = 'Please also see the budget I wrote below.';
    expect(reactionOf(extra)).toBeNull();
    const withFile = outlookReaction('m3', 'm1');
    withFile.attachments = [
      {
        messageId: 'm3',
        part: '2',
        filename: 'a.pdf',
        contentType: 'application/pdf',
        size: 1,
        contentId: null,
        inline: false,
      },
    ];
    expect(reactionOf(withFile)).toBeNull();
  });
});

describe('referencedIds', () => {
  it('reads bracketed and bare ids', () => {
    expect(referencedIds('<a@x> <b@x>')).toEqual(['a@x', 'b@x']);
    expect(referencedIds(' a@x ')).toEqual(['a@x']);
    expect(referencedIds(null)).toEqual([]);
  });
});

describe('foldReactions keeps what is not a reaction of this thread', () => {
  it('keeps a forwarded reaction (Fwd:, no matching In-Reply-To) and says why once', () => {
    const forwarded = rfcReaction('m2', 'elsewhere');
    forwarded.subject = 'Fwd: Meeting';
    const folded = foldReactions([msg('m1'), forwarded]);
    expect(folded.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(folded.report.kept).toEqual(['rfc9078 reaction with no target in the thread']);
  });
  it('keeps a mailing-list reaction that carries the list footer', () => {
    const list = rfcReaction('m2', 'm1');
    list.text = 'Bob reacted\n[list] To unsubscribe, write to list-request@example.org';
    const folded = foldReactions([msg('m1'), list]);
    expect(folded.messages).toHaveLength(2);
    expect(folded.report.kept[0]).toContain('real text');
  });
  it('matches the target among several ids of In-Reply-To', () => {
    const several = rfcReaction('m2', 'm1');
    several.inReplyTo = '<other@example.net> <m1@example.com>';
    const folded = foldReactions([msg('m1'), several]);
    expect(folded.messages.map((m) => m.id)).toEqual(['m1']);
    expect(folded.report.folded).toBe(1);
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
    const headless = msg('m3', { reactionPart: { emojis: [thumbs], placed: true } });
    const folded = foldReactions([msg('m1'), orphan, headless]);
    expect(folded.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(folded.chips.size).toBe(0);
  });
  it('never folds a message under itself', () => {
    const self = msg('m1', {
      inReplyTo: '<m1@example.com>',
      reactionPart: { emojis: [thumbs], placed: true },
    });
    expect(foldReactions([self]).messages).toHaveLength(1);
  });
});

describe('isReactionNotice', () => {
  it.each([
    '\u{1F44D} Ana Martin reacted to your message:',
    'Ana Martin reacted to your message: ...',
    'Ana a réagi à votre message :',
    'Ana a réagi à ton message : > Salut',
    'Ana reacted via Gmail',
    'Ana a réagi avec \u{1F44D}',
    'Ana reacted with \u{1F44D}\u{1F44D}',
    'Ana reacted via Gmail.',
    'Ana\u00a0reacted via Gmail\u00a0',
    '\u{1F44D}\u{1F3FD} Ana reacted via Gmail... Re: sujet',
  ])('is a reaction: %s', (fragment) => {
    expect(isReactionNotice(fragment)).toBe(true);
  });

  it.each([
    'Ana reacted to your message: she liked the plan',
    'Ana reacted via Gmail. Aussi, la réunion est annulée',
    '> Ana reacted via Gmail',
    '3 Ana reacted via Gmail',
    'Ana reacted via Gmail, la réunion est annulée',
    'FYI, Ana reacted to your message:',
    'Ana a réagi avec enthousiasme à ton projet',
    'Ana reacted via Gmail and wrote a long answer',
    'Un a deux trois quatre cinq six sept reacted to your message:',
    'Salut, ça va ?',
    '',
  ])('is a mail: %s', (fragment) => {
    expect(isReactionNotice(fragment)).toBe(false);
  });
});
