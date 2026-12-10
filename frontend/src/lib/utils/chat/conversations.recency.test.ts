/**
 * The sidebar ordering key: the newest message's SENT time, derived from the message list, never a
 * stored seed that some writer forgot to advance and never the local clock.
 */
import { describe, it, expect } from 'vitest';
import {
  compareConversationRecency,
  conversationRecency,
  restoredConversationRow,
  toConversationMeta,
} from './conversations';
import { advanceLastMessageAt } from './messageOrder';
import { deviceAddedLineId } from './listPreview';
import { mkCallStartedEnvelope, serializeEnvelope } from '$lib/envelope';
import type { ChatMessage, Conversation } from '$lib/types';

function msg(id: string, at: number): ChatMessage {
  return { id, senderId: 'a', content: '', timestamp: new Date(at), isOwn: false };
}

function convo(id: string, messages: ChatMessage[], lastMessageAt?: number): Conversation {
  return {
    id,
    contactName: id,
    name: id,
    messages,
    lifecycle: 'active',
    mlsStateHex: null,
    unreadCount: 0,
    ...(lastMessageAt !== undefined ? { lastMessageAt } : {}),
  } as Conversation;
}

describe('conversationRecency', () => {
  it('reads the newest message, ignoring a stale or polluted seed', () => {
    // seed = a local arrival clock far in the future: it must not win over the sent time.
    expect(conversationRecency(convo('c', [msg('1', 100), msg('2', 200)], 9_000_000))).toBe(200);
  });

  it('follows a message drained from the pending queue that no writer advanced the seed for', () => {
    const before = convo('c', [msg('1', 100)], 100);
    const drained = { ...before, messages: [...before.messages, msg('2', 500)] };
    expect(conversationRecency(drained)).toBe(500);
  });

  it('falls back to the seed only while no message is loaded, and to 0 with neither', () => {
    expect(conversationRecency(convo('c', [], 42))).toBe(42);
    expect(conversationRecency(convo('c', []))).toBe(0);
  });

  it('persists the same key, never the local clock', () => {
    expect(toConversationMeta('c', convo('c', []), 'me').updatedAt).toBe(0);
    expect(toConversationMeta('c', convo('c', [msg('1', 7)], 3), 'me').updatedAt).toBe(7);
  });
});

function notice(id: string, at: number, flagOnly = false): ChatMessage {
  return flagOnly ? { ...msg(id, at), isSystem: true } : { ...msg(id, at), senderId: 'system' };
}

describe('a system notice is not activity', () => {
  it('skips a newer notice (flagged or by sender) and reads the newest real message', () => {
    const c = convo('c', [msg('1', 100), notice('2', 900), notice('3', 950, true)]);
    expect(conversationRecency(c)).toBe(100);
  });

  it('keeps an only-notices conversation at its seed, then its creation, never the notice time', () => {
    expect(conversationRecency(convo('c', [notice('1', 900)], 40))).toBe(40);
    expect(conversationRecency({ ...convo('c', [notice('1', 900)]), startedAt: 10 })).toBe(10);
    expect(conversationRecency(convo('c', [notice('1', 900)]))).toBe(0);
  });

  it('does not let a notice move a conversation above a quieter one', () => {
    const a = convo('a', [msg('1', 100), notice('2', 900)]);
    const b = convo('b', [msg('1', 500)]);
    expect([a, b].sort(compareConversationRecency).map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('advanceLastMessageAt moves the seed on real messages only', () => {
    expect(advanceLastMessageAt(50, [notice('1', 900)])).toBe(50);
    expect(advanceLastMessageAt(undefined, [notice('1', 900)])).toBeUndefined();
    expect(advanceLastMessageAt(50, [notice('1', 900), msg('2', 70)])).toBe(70);
  });
});

describe('a call record is activity, a notice is not', () => {
  const call = (id: string, at: number): ChatMessage => ({
    ...msg(id, at),
    senderId: 'system',
    isSystem: true,
    content: serializeEnvelope(mkCallStartedEnvelope('Camille', 'c1', 'camille', at)),
  });

  it('ranks by the call record even when a notice is newer', () => {
    expect(conversationRecency(convo('c', [msg('1', 100), call('2', 400), notice('3', 900)]))).toBe(
      400
    );
  });

  it('advanceLastMessageAt moves on a call record', () => {
    expect(advanceLastMessageAt(50, [call('1', 600)])).toBe(600);
  });
});

describe('a conversation with no activity sorts after every one that has some (owner, 2026-12-01)', () => {
  const ids = (list: Conversation[]) => [...list].sort(compareConversationRecency).map((x) => x.id);

  it('puts a fresh group holding only its creation notice AT THE TOP (owner, 2026-12-10)', () => {
    const fresh = convo('fresh', [notice('1', 5000)], 4000);
    const old = convo('old', [msg('1', 1000)]);
    expect(ids([old, fresh])).toEqual(['fresh', 'old']);
  });

  it('lets a later message order the group normally', () => {
    const talked = convo('talked', [notice('1', 5000), msg('2', 500)], 4000);
    const newer = convo('newer', [msg('1', 1000)]);
    expect(ids([talked, newer])).toEqual(['newer', 'talked']);
  });

  it('a plain notice never lifts a group: a quiet old one stays at its creation', () => {
    const quiet = {
      ...convo('quiet', [notice('1', 9999)]),
      startedAt: 100,
      serverLastMessageAt: 9999,
    };
    const old = convo('old', [msg('1', 1000)]);
    expect(conversationRecency(quiet)).toBe(100);
    expect(ids([quiet, old])).toEqual(['old', 'quiet']);
  });

  it('keeps a group with no creation instant at all below every row with activity', () => {
    const invite: ChatMessage = { ...msg('inv', 9500), senderId: 'system', isSystem: true };
    const inviteOnly = { ...convo('invite', [invite]), serverLastMessageAt: 9500 };
    const bare = convo('bare', []);
    const real = convo('real', [msg('1', 10)]);
    expect(ids([bare, inviteOnly, real])).toEqual(['real', 'invite', 'bare']);
  });

  it('a group just ADMITTED by a Welcome (seed only, then a reload keeping it) stays on top', () => {
    const admitted = convo('admitted', [], 7000);
    const reloaded = restoredConversationRow(
      toConversationMeta('admitted', admitted, 'me') as never,
      'me'
    ) as unknown as Conversation;
    const old = convo('old', [msg('1', 1000)]);
    expect(ids([old, admitted])).toEqual(['admitted', 'old']);
    expect(ids([old, { ...reloaded, hasRealMessage: false }])).toEqual(['admitted', 'old']);
  });

  it('a group admitted today to an OLD empty group stays on top after the sweep writes startedAt', () => {
    // The Welcome seeds lastMessageAt and admittedAt; the next connection's sweep then writes the
    // server's creation time (3 weeks ago) AND a server floor in one write. The key must not sink.
    const admitted = { ...convo('admitted', [], 7000), admittedAt: 7000 };
    const swept = { ...admitted, startedAt: 100, serverLastMessageAt: 7000 };
    const old = convo('old', [msg('1', 1000)]);
    expect(conversationRecency(swept)).toBe(7000);
    expect(ids([old, swept])).toEqual(['admitted', 'old']);
    const reloaded = restoredConversationRow(
      toConversationMeta('admitted', swept, 'me') as never,
      'me'
    ) as unknown as Conversation;
    expect(reloaded.admittedAt).toBe(7000);
    expect(ids([old, { ...reloaded, hasRealMessage: false }])).toEqual(['admitted', 'old']);
  });

  it('a row the server spoke of with no startedAt yet falls back to its seed, not a tier lower', () => {
    const seeded = { ...convo('seeded', [], 7000), serverLastMessageAt: 7000 };
    const old = convo('old', [msg('1', 1000)]);
    expect(ids([old, { ...seeded, hasRealMessage: false }])).toEqual(['seeded', 'old']);
  });

  it('a legacy stub with no server floor keeps its rank (restored as having history)', () => {
    const meta = { id: 'old', name: 'old', lifecycle: 'active', updatedAt: 500 } as never;
    const stub = restoredConversationRow(meta, 'me');
    expect(stub.hasRealMessage).toBe(true);
    expect(ids([convo('empty', []), stub])).toEqual(['old', 'empty']);
  });

  it('a stub whose persisted fact is false sinks, one whose fact is true stays', () => {
    const no = { ...convo('no', [], 0), hasRealMessage: false };
    const yes = { ...convo('yes', [], 10), hasRealMessage: true };
    expect(ids([no, yes])).toEqual(['yes', 'no']);
  });

  it('persists the fact: real message true, notices alone false, an unsettled stub keeps its own', () => {
    expect(toConversationMeta('c', convo('c', [msg('1', 7)]), 'me').hasRealMessage).toBe(true);
    expect(toConversationMeta('c', convo('c', [notice('1', 7)]), 'me').hasRealMessage).toBe(false);
    expect(toConversationMeta('c', convo('c', []), 'me').hasRealMessage).toBeUndefined();
    expect(
      toConversationMeta('c', { ...convo('c', []), hasRealMessage: true }, 'me').hasRealMessage
    ).toBe(true);
  });

  it('orders the rows without activity by their seed, newest first', () => {
    expect(ids([convo('a', [], 10), convo('b', [], 20)])).toEqual(['b', 'a']);
  });

  it('keeps a conversation whose history is not restored yet above the empty ones, by the server fact', () => {
    const unrestored = { ...convo('unrestored', []), serverLastMessageAt: 50 };
    expect(ids([convo('empty', []), unrestored])).toEqual(['unrestored', 'empty']);
  });
});

describe('the "X added a device" line (owner, 2026-10-31: never moves its conversation)', () => {
  /** The line as `deviceNotices.svelte.ts` writes it: sent by `system`, flagged, its own id. */
  const deviceLine = (at: number): ChatMessage => ({
    ...msg(deviceAddedLineId('a', 'bob:phone-2|00ff'), at),
    senderId: 'system',
    isSystem: true,
    content: 'Bob added a device',
  });

  it('leaves the conversation where its last real message put it', () => {
    const a = convo('a', [msg('1', 100), deviceLine(900)], 100);
    const b = convo('b', [msg('1', 500)]);
    expect(conversationRecency(a)).toBe(100);
    expect([a, b].sort(compareConversationRecency).map((x) => x.id)).toEqual(['b', 'a']);
    expect(advanceLastMessageAt(100, [deviceLine(900)])).toBe(100);
  });
});

describe('compareConversationRecency', () => {
  it('orders newest first and breaks ties by id on every device', () => {
    const a = convo('a', [msg('1', 100)]);
    const b = convo('b', [msg('1', 100)]);
    const c = convo('c', [msg('1', 300)]);
    const order = (list: Conversation[]) =>
      [...list].sort(compareConversationRecency).map((x) => x.id);
    expect(order([a, b, c])).toEqual(['c', 'a', 'b']);
    expect(order([b, c, a])).toEqual(['c', 'a', 'b']);
  });
});

describe("the server's newest visible frame (2026-11-24)", () => {
  // A new device restoring its history: the server already knows when each conversation last spoke,
  // and that fact must order the list until the restored history reaches it.
  const withServer = (c: Conversation, serverLastMessageAt: number): Conversation => ({
    ...c,
    serverLastMessageAt,
  });

  it('is a floor while the loaded history is behind it - the oldest page of a restore', () => {
    expect(conversationRecency(withServer(convo('c', [msg('1', 100)]), 900))).toBe(900);
  });

  it('gives way once the local history overtakes it', () => {
    expect(conversationRecency(withServer(convo('c', [msg('1', 1_000)]), 900))).toBe(1_000);
  });

  it('orders a conversation whose history never came, rather than its creation', () => {
    const neverRestored = withServer({ ...convo('quiet', []), startedAt: 10 }, 800);
    const created = { ...convo('new', []), startedAt: 500 };
    expect(conversationRecency(neverRestored)).toBe(800);
    const order = [created, neverRestored].sort(compareConversationRecency).map((x) => x.id);
    expect(order).toEqual(['quiet', 'new']);
  });

  it('carries into the persisted key, so a reload keeps the order before the next sweep', () => {
    const meta = toConversationMeta('c', withServer(convo('c', [msg('1', 100)]), 900), 'u1');
    expect(meta.updatedAt).toBe(900);
    expect(meta.serverLastMessageAt).toBe(900);
  });

  it('stays the floor of the RELOADED row once a page older than it is loaded', () => {
    // `updatedAt` is read back only while no message is: the first page loaded after a reload
    // used to replace the key with its own newest message, below what the server had said.
    const meta = toConversationMeta('c', withServer(convo('c', [msg('1', 100)]), 900), 'u1');
    const reloaded = restoredConversationRow(meta, 'u1', undefined);
    expect(reloaded.serverLastMessageAt).toBe(900);
    const withPage = { ...reloaded, messages: [msg('1', 100)] };
    expect(conversationRecency(withPage)).toBe(900);
  });
});
