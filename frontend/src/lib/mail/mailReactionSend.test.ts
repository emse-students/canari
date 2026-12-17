// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { noteHeaders, resetHeaderProof } from './mailHeaderProof.svelte';
import { QUICK_REACTION_EMOJIS } from '$lib/utils/chat/messageActions';
import { foldReactions } from './mailReaction';
import {
  buildReactionMime,
  encodeHeaderValue,
  MAIL_REACTION_EMOJIS,
  reactionMessage,
  reactionSuid,
  reactionTarget,
  referenceChain,
} from './mailReactionSend';
import { takenBackSlot } from './mailLocalDraft';
import type { MailAddress, MailMessage } from './mailTypes';

const ADA: MailAddress = { address: 'ada@example.org', name: 'Ada Example' };
const ME = {
  address: 'me@etu.emse.fr',
  aliases: ['me.alias@etu.emse.fr'],
  displayName: 'Moi Meme',
};
const FLAGS = {
  unread: false,
  flagged: false,
  attachment: false,
  replied: false,
  forwarded: false,
  draft: false,
};

function target(extra: Partial<MailMessage> = {}): MailMessage {
  return {
    id: '12',
    conversationId: 'c',
    folderId: '2',
    subject: 'Reunion jeudi',
    fragment: '',
    date: 1,
    from: ADA,
    to: [{ address: ME.address, name: null }],
    cc: [{ address: 'cc@example.org', name: null }],
    replyTo: [],
    flags: { ...FLAGS },
    messageIdHeader: '<abc123@example.org>',
    html: null,
    text: 'hello',
    attachments: [],
    ...extra,
  };
}

const context = {
  self: ME,
  fallback: (name: string, emoji: string) => `${name} a r\u00e9agi avec ${emoji}`,
  now: Date.UTC(2026, 11, 16, 10, 0, 0),
  uid: 'uid-1',
};

/** Decodes the base64 body of the part whose headers contain `marker`. */
function partBody(mime: string, marker: string): string {
  const block = mime.split('--=_reaction_uid-1').find((b) => b.includes(marker)) ?? '';
  const b64 = block.split('\r\n\r\n')[1]?.replace(/\s+/g, '') ?? '';
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}

// The mailbox has shown it returns the requested headers, except where a test says otherwise.
beforeEach(() => noteHeaders(true));
afterEach(() => resetHeaderProof());

describe('the reactions offered', () => {
  it('are the chat quick six', () => {
    expect(MAIL_REACTION_EMOJIS).toEqual([...QUICK_REACTION_EMOJIS]);
  });
});

describe('reactionTarget: when a reaction may be sent, and to whom', () => {
  it('goes to the sender only, never Cc or the other recipients', () => {
    const verdict = reactionTarget(target(), [ME.address]);
    expect(verdict).toEqual({
      ok: true,
      to: ADA,
      messageId: '<abc123@example.org>',
      references: ['<abc123@example.org>'],
    });
  });

  it('is absent on x-ms-reactions: disallow (any case) and on list mail', () => {
    expect(reactionTarget(target({ reactionsPolicy: ' Disallow ' }), [ME.address])).toEqual({
      ok: false,
      why: 'disallowed',
    });
    expect(reactionTarget(target({ listId: '<list.example.org>' }), [ME.address])).toEqual({
      ok: false,
      why: 'list-mail',
    });
  });

  it('is absent on a message that is itself a reaction', () => {
    expect(
      reactionTarget(target({ reactionPart: { emojis: ['\u{1F44D}'], placed: true } }), [
        ME.address,
      ])
    ).toEqual({ ok: false, why: 'is-reaction' });
  });

  it('is absent when the sender may not be one person (no reaction when in doubt)', () => {
    const why = (extra: Partial<MailMessage>) => reactionTarget(target(extra), [ME.address]);
    for (const precedence of ['bulk', ' List ', 'JUNK']) {
      expect(why({ precedence })).toEqual({ ok: false, why: 'bulk-precedence' });
    }
    expect(why({ precedence: 'first-class' })).toMatchObject({ ok: true });
    expect(why({ listUnsubscribe: '<mailto:u@example.org>' })).toEqual({
      ok: false,
      why: 'list-unsubscribe',
    });
    expect(why({ listPost: '<mailto:l@example.org>' })).toEqual({ ok: false, why: 'list-post' });
    expect(why({ autoSubmitted: 'auto-replied' })).toEqual({ ok: false, why: 'auto-submitted' });
    expect(why({ autoSubmitted: ' No ' })).toMatchObject({ ok: true });
    expect(why({ replyTo: [{ address: 'reply@example.org', name: null }] })).toEqual({
      ok: false,
      why: 'reply-to-differs',
    });
    expect(why({ replyTo: [{ address: ADA.address.toUpperCase(), name: null }] })).toMatchObject({
      ok: true,
    });
  });

  it("is absent without a Message-ID to answer, with one that could break a header, and on the account's own mail", () => {
    expect(reactionTarget(target({ messageIdHeader: null }), [ME.address])).toMatchObject({
      why: 'no-message-id',
    });
    expect(
      reactionTarget(target({ messageIdHeader: '<a@b>\r\nBcc: x@y.z' }), [ME.address])
    ).toMatchObject({ why: 'unsafe-message-id' });
    expect(
      reactionTarget(target({ from: { address: 'ME.alias@etu.emse.fr', name: null } }), [
        ME.address,
        ...ME.aliases,
      ])
    ).toMatchObject({ why: 'own-message' });
  });
});

describe('reactionTarget fails CLOSED while the headers are unproven', () => {
  it('refuses every message, even a plain one, until a read returned a requested header', () => {
    resetHeaderProof();
    expect(reactionTarget(target(), [ME.address])).toEqual({ ok: false, why: 'headers-unproven' });
    expect(reactionMessage(target(), '\u{1F44D}', context)).toBeNull();
    noteHeaders(true);
    expect(reactionTarget(target(), [ME.address]).ok).toBe(true);
  });
});

describe('the References chain, the suid and long subjects', () => {
  it('carries the target chain then its own id, dropping malformed ids and keeping the last 20', () => {
    expect(referenceChain('<a@x> <b@x>', '<c@x>')).toEqual(['<a@x>', '<b@x>', '<c@x>']);
    expect(referenceChain('<a@x> bad\r\nBcc: x <c@x>', '<c@x>')).toEqual(['<a@x>', '<c@x>']);
    expect(referenceChain(null, '<c@x>')).toEqual(['<c@x>']);
    const many = Array.from({ length: 30 }, (_, i) => `<m${i}@x>`).join(' ');
    const chain = referenceChain(many, '<t@x>');
    expect(chain).toHaveLength(20);
    expect(chain[0]).toBe('<m11@x>');
    expect(chain.at(-1)).toBe('<t@x>');
    const out = reactionMessage(target({ references: '<a@x> <b@x>' }), '\u{1F44D}', context)!;
    expect(out.reaction!.mime).toContain('References: <a@x> <b@x> <abc123@example.org>\r\n');
  });

  it('gives the same suid to the same (target, emoji) and another to anything else', () => {
    const one = reactionSuid('<a@x>', '\u{1F44D}');
    expect(reactionSuid('<a@x>', '\u{1F44D}')).toBe(one);
    expect(reactionSuid('<b@x>', '\u{1F44D}')).not.toBe(one);
    expect(reactionSuid('<a@x>', '\u2764\ufe0f')).not.toBe(one);
    expect(one).toMatch(/^reaction-[0-9a-f]{16}$/);
  });

  it('folds a long ASCII subject so no header line passes 998 characters (76 in practice)', () => {
    const out = reactionMessage(
      target({ subject: `${'word '.repeat(400)}${'x'.repeat(3000)}` }),
      '\u{1F44D}',
      context
    )!;
    const head = out.reaction!.mime.split('\r\n\r\n')[0];
    for (const line of head.split('\r\n')) expect(line.length).toBeLessThanOrEqual(78);
    const subject = head.split('\r\n').reduce<string[]>((acc, line) => {
      if (line.startsWith('Subject:')) acc.push(line);
      else if (acc.length && line.startsWith(' ')) acc.push(line);
      return acc;
    }, []);
    expect(subject.length).toBeGreaterThan(40);
    expect(
      subject
        .join('')
        .replace(/^Subject: Re: /, '')
        .replace(/ /g, '')
    ).toBe(('word'.repeat(400) + 'x'.repeat(3000)).replace(/ /g, ''));
  });
});

describe('reactionMessage: the RFC 9078 message', () => {
  it('has the reaction part FIRST, then the plain and HTML fallbacks, threaded on the target', () => {
    const out = reactionMessage(target(), '\u{1F44D}', context)!;
    const mime = out.reaction!.mime;
    expect(mime).toContain('To: ada@example.org\r\n');
    expect(mime).not.toContain('reply@example.org');
    expect(mime).not.toContain('cc@example.org');
    expect(mime).toContain('Subject: Re: Reunion jeudi\r\n');
    expect(mime).toContain('In-Reply-To: <abc123@example.org>\r\n');
    expect(mime).toContain('References: <abc123@example.org>\r\n');
    expect(mime).toContain('Date: Wed, 16 Dec 2026 10:00:00 +0000\r\n');
    expect(mime).toContain('Content-Type: multipart/alternative; boundary="=_reaction_uid-1"');
    const bodies = mime.split('--=_reaction_uid-1').slice(1, -1);
    expect(bodies).toHaveLength(3);
    // RFC 9078: the reaction part is the FIRST body part of the outermost multipart.
    expect(bodies[0]).toContain(
      'Content-Type: text/plain; charset=utf-8\r\nContent-Disposition: reaction'
    );
    expect(partBody(mime, 'Content-Disposition: reaction')).toBe('\u{1F44D}\r\n');
    expect(bodies[1]).not.toContain('Content-Disposition');
    expect(partBody(mime, 'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer')).toBe(
      'Moi Meme a r\u00e9agi avec \u{1F44D}\r\n'
    );
    expect(partBody(mime, 'text/html')).toBe('<p>Moi Meme a r\u00e9agi avec \u{1F44D}</p>\r\n');
    expect(mime.endsWith('--=_reaction_uid-1--\r\n')).toBe(true);
    // Every line of the message is ASCII and short.
    for (const line of mime.split('\r\n')) {
      expect(line).toMatch(/^[\x20-\x7e]*$/);
      expect(line.length).toBeLessThanOrEqual(78);
    }
  });

  it('is the outbox message of ONE send: to the sender, answering the target, with its own suid', () => {
    const out = reactionMessage(target(), '❤️', context)!;
    expect(out.to).toEqual([ADA]);
    expect(out.cc).toEqual([]);
    expect(out.suid).toBe(reactionSuid('<abc123@example.org>', '❤️'));
    expect(out.origin).toEqual({
      kind: 'reply',
      messageId: '12',
      messageIdHeader: '<abc123@example.org>',
    });
    expect(out.reaction?.emoji).toBe('❤️');
    expect(out.text).toBe('Moi Meme a r\u00e9agi avec ❤️');
    expect(takenBackSlot(out)).toBe('reply:12');
  });

  it('refuses an emoji outside the six, and a message it may not react to', () => {
    expect(reactionMessage(target(), '\u{1F4A9}', context)).toBeNull();
    expect(reactionMessage(target({ listId: '<l>' }), '\u{1F44D}', context)).toBeNull();
    expect(
      reactionMessage(target({ reactionsPolicy: 'disallow' }), '\u{1F44D}', context)
    ).toBeNull();
  });

  it('keeps an already-answered subject, and encodes a non-ASCII one (RFC 2047)', () => {
    const out = reactionMessage(target({ subject: 'Re: Réunion été' }), '\u{1F44D}', context)!;
    expect(out.subject).toBe('Re: Réunion été');
    const subjectLine = out.reaction!.mime.split('\r\n\r\n')[0].replace(/\r\n /g, ' ');
    expect(subjectLine).toMatch(/Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=/);
    expect(subjectLine).not.toMatch(/[^\x20-\x7e\r\n]/);
  });

  it('is read back by the receiving side as a reaction (the shape both sides agree on)', () => {
    // What Zimbra hands back for this message: the part tree with the disposition.
    const out = reactionMessage(target(), '\u{1F44D}', context)!;
    expect(out.reaction!.mime).toContain('Content-Disposition: reaction');
    const answered: MailMessage = {
      ...target({
        id: '99',
        messageIdHeader: '<r99@etu.emse.fr>',
        from: { address: ME.address, name: 'Moi' },
      }),
      inReplyTo: '<abc123@example.org>',
      reactionPart: { emojis: ['\u{1F44D}'], placed: true },
      text: out.text,
    };
    const folded = foldReactions([target(), answered]);
    expect(folded.chips.get('12')?.map((c) => c.emoji)).toEqual(['\u{1F44D}']);
  });
});

describe('header encoding', () => {
  it('leaves ASCII alone, strips line breaks, and splits long non-ASCII text in words of <= 45 bytes', () => {
    expect(encodeHeaderValue('plain')).toBe('plain');
    expect(encodeHeaderValue('a\r\nBcc: x')).toBe('a Bcc: x');
    const long = encodeHeaderValue('é'.repeat(60));
    for (const word of long.split('\r\n ')) {
      expect(word.length).toBeLessThanOrEqual(75);
      expect(word).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    }
  });

  it('builds the same bytes for the same input', () => {
    const input = {
      from: 'a@b.c',
      to: 'd@e.f',
      subject: 's',
      emoji: 'x',
      inReplyTo: '<i@j>',
      references: ['<i@j>'],
      messageId: '<m@n>',
      date: 'D',
      fallback: 'f',
      boundary: 'B',
    };
    expect(buildReactionMime(input)).toBe(buildReactionMime(input));
  });
});
