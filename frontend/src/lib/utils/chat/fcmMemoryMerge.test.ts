/**
 * A FIRST MESSAGE FROM SOMEONE YOU HAVE NO CONVERSATION WITH MUST BECOME A CONVERSATION.
 *
 * Reported from production by the user on 2026-09-08: someone messages you for the first time, the
 * notification arrives with the text decrypted, and then tapping it lands nowhere and the
 * conversation is simply absent - until the app is restarted, after which both are there.
 *
 * The cause was one line. `consumeFcmCache` writes BOTH halves to storage - the message and a
 * placeholder conversation row for the group that was joined in the background - and says so:
 * `[FCM_CACHE] Injection done: 1/1 message(s) injected`. `mergeFcmMessagesIntoConversations` then
 * did `conversations.get(id)` and `continue`, so the in-memory list, which is what the UI renders
 * and what a deep link resolves against, never learned about either. A restart read the placeholder
 * back from the database, which is why the workaround looked like a refresh problem.
 *
 * **NEITHER FILE HAD A TEST**, which is the other half of why it survived: the only assertion
 * anywhere near this path was a log line saying the injection had succeeded, and it had - into the
 * store nobody was looking at.
 *
 * The cases below are the three states a message can arrive in, and the middle one is the defect.
 */
import { describe, it, expect, vi } from 'vitest';
import { appendLog } from '$lib/utils/sessionLog';
import type { StoredMessage } from '$lib/db/types';
import type { Conversation } from '$lib/types';
vi.mock('$lib/utils/sessionLog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/sessionLog')>()),
  appendLog: vi.fn(),
}));

import {
  holdsOrUnknown,
  mergeFcmMessagesAndAnnounce,
  mergeFcmMessagesIntoConversations,
} from './fcmMemoryMerge';

/** A cached message as `consumeFcmCache` hands it over, with a real serialized envelope. */
const message = (over: Partial<StoredMessage> = {}): StoredMessage => ({
  id: 'msg-0000-1111',
  conversationId: 'grp-aaaa-bbbb',
  senderId: 'sender-1',
  content: JSON.stringify({ type: 'text', content: 'bonjour' }),
  timestamp: 1_700_000_000_000,
  isFcmPreview: true,
  ...over,
});

/** An ordinary conversation already on screen. */
const existing = (over: Partial<Conversation> = {}): Conversation => ({
  id: 'grp-aaaa-bbbb',
  name: 'Someone',
  contactName: 'Someone',
  messages: [],
  lifecycle: 'active',
  mlsStateHex: null,
  ...over,
});

/** What `consumeFcmCache` returns beside the messages - the label it actually wrote to the DB. */
const placeholders = (name = 'Alice') =>
  new Map([['grp-aaaa-bbbb', { name, contactName: name, updatedAt: 1_700_000_000_000 }]]);

/** What the same call returns for a DM: the whole identity, not just a label. */
const directPlaceholder = () =>
  new Map([
    [
      'grp-aaaa-bbbb',
      {
        conversationType: 'direct' as const,
        name: 'me::peer-1',
        contactName: 'peer-1',
        directPeerId: 'peer-1',
        updatedAt: 1_700_000_000_000,
      },
    ],
  ]);

describe('mergeFcmMessagesIntoConversations', () => {
  /**
   * The first message from someone this device has never spoken to. Until 2026-09-18 the row built
   * here was typed `group` - not because anything said so, but because the placeholder carried no
   * type and the builder defaults. The user saw it as a square avatar with no photo, repaired only
   * by a restart.
   */
  it('a DM placeholder builds a DIRECT row, with its peer', () => {
    const convs = new Map<string, ReturnType<typeof existing>>();

    expect(
      mergeFcmMessagesIntoConversations([message()], convs, 'me', directPlaceholder(), () => false)
    ).toBe(1);

    const row = convs.get('grp-aaaa-bbbb');
    expect(row?.conversationType).toBe('direct');
    expect(row?.directPeerId).toBe('peer-1');
  });

  it('adds the message to a conversation that is already in memory', () => {
    const convs = new Map([['grp-aaaa-bbbb', existing()]]);

    expect(
      mergeFcmMessagesIntoConversations([message()], convs, 'me', undefined, () => false)
    ).toBe(1);
    expect(convs.get('grp-aaaa-bbbb')?.messages).toHaveLength(1);
    // Untouched: this conversation has a real name and a real lifecycle, and a cached preview is
    // not evidence about either.
    expect(convs.get('grp-aaaa-bbbb')?.lifecycle).toBe('active');
    expect(convs.get('grp-aaaa-bbbb')?.name).toBe('Someone');
  });

  /**
   * THE DEFECT, AS THE USER MET IT. No conversation in memory, a placeholder in hand.
   *
   * The assertion is that the conversation EXISTS afterwards, because that is what the report is
   * about - not that a counter went up. Its label has to be the one already committed to storage,
   * or the row a restart shows and the row shown now would disagree.
   */
  it('creates the conversation for a first message, with the label the writer committed', () => {
    const convs = new Map<string, Conversation>();

    expect(
      mergeFcmMessagesIntoConversations([message()], convs, 'me', placeholders(), () => false)
    ).toBe(1);

    const made = convs.get('grp-aaaa-bbbb');
    expect(made).toBeDefined();
    expect(made?.name).toBe('Alice');
    expect(made?.contactName).toBe('Alice');
    // `pending` and not `active`: no Welcome has been applied in this process, and claiming
    // otherwise would offer a sendable conversation on a group whose state is not loaded.
    expect(made?.lifecycle).toBe('pending');
    expect(made?.messages).toHaveLength(1);
    // The sidebar sorts on this, so a conversation created with no timestamp sinks to the bottom -
    // which for the newest message in the app is the wrong end.
    expect(made?.lastMessageAt).toBe(1_700_000_000_000);
    // It is somebody else's message, so it is unread. This is the count the shade already showed.
    expect(made?.unreadCount).toBe(1);
  });

  /**
   * AND WHEN IT CANNOT BE CREATED, IT SAYS SO.
   *
   * A caller with no cache behind it passes no placeholders, and then a message with nowhere to go
   * is still dropped - but the drop is the thing that hid this bug, so it is no longer silent. The
   * caller's own line says the message was injected; only this one can say it went nowhere.
   */
  it('warns rather than silently dropping a message it has no conversation for', () => {
    const convs = new Map<string, Conversation>();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(
      mergeFcmMessagesIntoConversations([message()], convs, 'me', undefined, () => false)
    ).toBe(0);
    expect(convs.size).toBe(0);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain('grp-aaaa');
    warn.mockRestore();
  });

  /**
   * A SYSTEM NOTICE THE CURRENT USER'S OWN ACTION PRODUCED MUST NOT RAISE THE BADGE.
   *
   * Reported 2026-09-28: inviting someone into a community lit up the Discussions badge for the
   * inviter. A `memberAdded` notice is always written with `senderId: 'system'`, never the
   * inviter's own id, so `isOwn` is false for it even when the inviter caused it - `isUnreadForUser`
   * (`readState.ts`) already excludes `isSystem` for exactly this reason; this merge path, reached
   * when the notice arrives via the FCM cache rather than the live socket, did not.
   */
  it('never counts a system notice as unread, even the inviter own action produced', () => {
    const convs = new Map([['grp-aaaa-bbbb', existing()]]);

    expect(
      mergeFcmMessagesIntoConversations(
        [message({ senderId: 'system', content: JSON.stringify({ type: 'memberAdded' }) })],
        convs,
        'me',
        undefined,
        () => false
      )
    ).toBe(1);

    expect(convs.get('grp-aaaa-bbbb')?.unreadCount ?? 0).toBe(0);
  });

  it('does nothing, and says nothing, when there is nothing to merge', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(
      mergeFcmMessagesIntoConversations([], new Map(), 'me', placeholders(), () => false)
    ).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

/**
 * A ROW THE MERGE CREATES IS ANNOUNCED. Frames refused `absent-conversation` for a group joined in
 * the background wait on exactly that row, and on a resume nothing else re-fetches them (Pixel 6a,
 * prod 1.2.7, 2026-10-14).
 */
describe('mergeFcmMessagesAndAnnounce', () => {
  it('announces the conversation it created, once, for several of its messages', () => {
    const convs = new Map<string, Conversation>();
    const announce = vi.fn();

    mergeFcmMessagesAndAnnounce(
      [message(), message({ id: 'msg-2222-3333' })],
      convs,
      'me',
      placeholders(),
      announce,
      () => false
    );

    expect(announce).toHaveBeenCalledOnce();
    expect(announce).toHaveBeenCalledWith('grp-aaaa-bbbb');
  });

  it('control: a conversation already in memory is not announced', () => {
    const convs = new Map([['grp-aaaa-bbbb', existing()]]);
    const announce = vi.fn();

    mergeFcmMessagesAndAnnounce([message()], convs, 'me', placeholders(), announce, () => false);

    expect(announce).not.toHaveBeenCalled();
  });
});

describe('a system notice from the FCM cache is not activity', () => {
  it('leaves the seed where it was', () => {
    const conversations = new Map([['grp-aaaa-bbbb', existing({ lastMessageAt: 100 })]]);
    mergeFcmMessagesIntoConversations(
      [message({ id: 'n1', senderId: 'system', timestamp: 900 })],
      conversations,
      'me',
      undefined,
      () => false
    );
    expect(conversations.get('grp-aaaa-bbbb')?.lastMessageAt).toBe(100);
  });
});

/**
 * Each case below adds a FOREIGN, non-system row: the merge before 2026-11-11 counted every such row
 * (+1), so every case expecting 0 fails on it.
 */
describe('the badge a push merge adds is the one the next load derives', () => {
  /** My own reply, already on the row, which the server dated `at`. */
  const myReply = (at: number) =>
    ({
      id: 'r1',
      senderId: 'me',
      content: 'reply',
      isOwn: true,
      timestamp: new Date(at),
      serverTimestamp: at,
    }) as Conversation['messages'][number];

  it('counts a message past every point, the control', () => {
    const conversations = new Map([
      ['grp-aaaa-bbbb', existing({ messages: [myReply(500)], unreadCount: 0 })],
    ]);
    mergeFcmMessagesIntoConversations(
      [message({ id: 'm1', timestamp: 900, serverTimestamp: 900 })],
      conversations,
      'me',
      undefined,
      () => false
    );
    expect(conversations.get('grp-aaaa-bbbb')?.unreadCount).toBe(1);
  });

  it('does not count a late row the server holds before my own newest reply (no saved mark)', () => {
    const conversations = new Map([
      ['grp-aaaa-bbbb', existing({ messages: [myReply(2_000)], unreadCount: 0 })],
    ]);
    mergeFcmMessagesIntoConversations(
      [message({ id: 'm1', timestamp: 1_495, serverTimestamp: 1_500 })],
      conversations,
      'me',
      undefined,
      () => false
    );
    expect(conversations.get('grp-aaaa-bbbb')?.unreadCount).toBe(0);
  });

  it("does not count a row the upgrade's local seed covers", () => {
    const conversations = new Map([
      ['grp-aaaa-bbbb', existing({ localReadSeed: 1_000, unreadCount: 0 })],
    ]);
    mergeFcmMessagesIntoConversations(
      [message({ id: 'm1', timestamp: 895, serverTimestamp: 900 })],
      conversations,
      'me',
      undefined,
      () => false
    );
    expect(conversations.get('grp-aaaa-bbbb')?.unreadCount).toBe(0);
  });

  it('does not count a message the read point already covers (read in the shade or elsewhere)', () => {
    const conversations = new Map([
      ['grp-aaaa-bbbb', existing({ serverReadWatermarks: { me: 1_000 }, unreadCount: 0 })],
    ]);
    mergeFcmMessagesIntoConversations(
      [message({ id: 'm1', timestamp: 900, serverTimestamp: 900 })],
      conversations,
      'me',
      undefined,
      () => false
    );
    expect(conversations.get('grp-aaaa-bbbb')?.unreadCount).toBe(0);
  });
});

describe('a salon id is not an FCM-merge destination', () => {
  it('refuses a message for a channel_ conversation, with a warning, and creates nothing', () => {
    vi.mocked(appendLog).mockClear();
    const conversations = new Map<string, Conversation>();
    const merged = mergeFcmMessagesIntoConversations(
      [message({ conversationId: 'channel_c1' })],
      conversations,
      'me',
      new Map([['channel_c1', { name: 'Salon', contactName: 'Salon', updatedAt: 1 }]]),
      () => false
    );
    expect(merged).toBe(0);
    expect(conversations.size).toBe(0);
    expect(appendLog).toHaveBeenCalledTimes(1);
    expect(vi.mocked(appendLog).mock.calls[0][0]).toMatch(/^\[FCM_CACHE\] .*refused$/);
  });

  it('refuses it even when a row with that id is already in memory', () => {
    vi.mocked(appendLog).mockClear();
    const conversations = new Map([['channel_c1', existing({ id: 'channel_c1' })]]);
    const merged = mergeFcmMessagesIntoConversations(
      [message({ conversationId: 'channel_c1' })],
      conversations,
      'me',
      undefined,
      () => false
    );
    expect(merged).toBe(0);
    expect(conversations.get('channel_c1')?.messages).toEqual([]);
  });
});

describe('holdsOrUnknown', () => {
  it('treats an UNKNOWN held list as held (neutral), and otherwise asks the list', () => {
    const mls = (known: boolean, held: string[]) =>
      ({ heldGroupsKnown: () => known, getLocalGroups: () => held }) as never;
    expect(holdsOrUnknown(mls(false, []), 'g')).toBe(true);
    expect(holdsOrUnknown(mls(true, ['g']), 'g')).toBe(true);
    expect(holdsOrUnknown(mls(true, ['x']), 'g')).toBe(false);
  });
});
