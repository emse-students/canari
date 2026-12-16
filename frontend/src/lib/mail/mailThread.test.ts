import { describe, expect, it } from 'vitest';
import type { MailMessage } from './mailTypes';
import {
  answersThread,
  initiallyExpanded,
  scrollTargetId,
  threadLayout,
  threadMessages,
} from './mailThread';

const FLAGS = {
  unread: false,
  flagged: false,
  attachment: false,
  replied: false,
  forwarded: false,
  draft: false,
};

function msg(id: string, date: number, extra: Partial<MailMessage> = {}): MailMessage {
  return {
    id,
    conversationId: 'c',
    folderId: '2',
    subject: 's',
    fragment: '',
    date,
    from: null,
    to: [],
    cc: [],
    replyTo: [],
    flags: { ...FLAGS },
    messageIdHeader: `<${id}@x>`,
    html: null,
    text: null,
    attachments: [],
    ...extra,
  };
}

const ids = (items: ReturnType<typeof threadLayout>) =>
  items.map((i) => (i.kind === 'gap' ? `gap${i.count}` : `${i.message.id}${i.open ? '+' : '-'}`));

describe('threadMessages: Sent in, Trash and Junk out, oldest first', () => {
  it('merges the account own answer from Sent in date order, whatever the input order', () => {
    const received = msg('r1', 100);
    const sent = msg('s1', 200, { folderId: '5' });
    const reply = msg('r2', 300);
    expect(threadMessages([reply, sent, received]).map((x) => x.id)).toEqual(['r1', 's1', 'r2']);
    expect(threadMessages([received, sent, reply]).map((x) => x.id)).toEqual(['r1', 's1', 'r2']);
  });

  it('leaves Trash and Junk out', () => {
    const list = [msg('a', 1), msg('t', 2, { folderId: '3' }), msg('j', 3, { folderId: '4' })];
    expect(threadMessages(list).map((x) => x.id)).toEqual(['a']);
  });

  it('leaves a draft out: it is not part of the conversation until it is sent', () => {
    const list = [msg('a', 1), msg('d', 2, { folderId: '6' })];
    expect(threadMessages(list).map((x) => x.id)).toEqual(['a']);
  });

  it('keeps ONE copy of a mail in Sent and in the Inbox (cc-self), the received one', () => {
    const sent = msg('s', 100, { folderId: '5', messageIdHeader: '<same@x>' });
    const copy = msg('i', 100, { folderId: '2', messageIdHeader: '<same@x>' });
    expect(threadMessages([sent, copy]).map((x) => x.id)).toEqual(['i']);
    expect(threadMessages([copy, sent]).map((x) => x.id)).toEqual(['i']);
  });

  it('keeps two messages without a Message-ID header apart', () => {
    const a = msg('a', 1, { messageIdHeader: null });
    const b = msg('b', 2, { messageIdHeader: null });
    expect(threadMessages([b, a]).map((x) => x.id)).toEqual(['a', 'b']);
  });
});

describe('threadLayout: first folded, middle block, last open', () => {
  const thread = (n: number) => Array.from({ length: n }, (_, i) => msg(`m${i + 1}`, i + 1));

  it('a lone message is open', () => {
    const t = thread(1);
    expect(ids(threadLayout(t, initiallyExpanded(t), false))).toEqual(['m1+']);
  });

  it('two messages: the first folded, the last open', () => {
    const t = thread(2);
    expect(ids(threadLayout(t, initiallyExpanded(t), false))).toEqual(['m1-', 'm2+']);
  });

  it('ONE hidden middle message is a folded line, no block', () => {
    const t = thread(3);
    expect(ids(threadLayout(t, initiallyExpanded(t), false))).toEqual(['m1-', 'm2-', 'm3+']);
  });

  it('two or more read middle messages are one "N messages" block', () => {
    const t = thread(5);
    expect(ids(threadLayout(t, initiallyExpanded(t), false))).toEqual(['m1-', 'gap3', 'm5+']);
  });

  it('opening the block shows the middle ones as folded lines', () => {
    const t = thread(4);
    expect(ids(threadLayout(t, initiallyExpanded(t), true))).toEqual(['m1-', 'm2-', 'm3-', 'm4+']);
  });

  it('an unread middle message is open and splits the run', () => {
    const t = thread(6);
    t[2].flags.unread = true;
    expect(ids(threadLayout(t, initiallyExpanded(t), false))).toEqual([
      'm1-',
      'm2-',
      'm3+',
      'gap2',
      'm6+',
    ]);
  });

  it('an unread first message is open', () => {
    const t = thread(3);
    t[0].flags.unread = true;
    expect(ids(threadLayout(t, initiallyExpanded(t), false))).toEqual(['m1+', 'm2-', 'm3+']);
  });
});

describe('scrollTargetId', () => {
  it('is the last message', () => {
    expect(scrollTargetId([msg('a', 1), msg('b', 2)])).toBe('b');
    expect(scrollTargetId([])).toBeNull();
  });
});

describe('answersThread', () => {
  it('is true only for a send answering a message of the thread', () => {
    const messages = [msg('1', 1), msg('2', 2)];
    expect(answersThread(messages, '2')).toBe(true);
    expect(answersThread(messages, '9')).toBe(false);
    expect(answersThread(messages, null)).toBe(false);
  });
});
