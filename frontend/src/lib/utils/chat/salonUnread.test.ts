// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noteSalonRowRemoved } from './salonRemovals';
import type { Conversation } from '$lib/types';
import { flushSalonReadMarks, recordSalonReadMark } from './salonReadMarkQueue';
import {
  beginUnreadReconcile,
  clearSalonUnreadLocally,
  isSalonMuted,
  isSalonMentionsOnly,
  salonArrivalCounts,
  noteSalonNotificationLevel,
  communityUnreadUpTo,
  noteSalonOpened,
  noteUncountedSalonArrival,
  applySalonLastActivity,
  applySalonLastMessageIds,
  noteSalonStreamState,
  withdrawAllSalonLastMessageProofs,
  withdrawSalonLastMessageProof,
  parseSalonUnreadAnswer,
  reconcileSalonUnread,
  reconcileSalonUnreadFromServer,
  resetSalonUnread,
} from './salonUnread';

const ME = 'me';
const ME_UUID = 'b'.repeat(64);
const SALON = 'channel_aaaaaaaa-0000-0000-0000-000000000001';
const OTHER = 'channel_aaaaaaaa-0000-0000-0000-000000000002';

function convo(over: Partial<Conversation> = {}): Conversation {
  return { id: SALON, messages: [], unreadCount: 0, ...over } as unknown as Conversation;
}

function msg(id: string, serverTimestamp: number, over: Record<string, unknown> = {}) {
  return {
    id,
    senderId: 'someone',
    content: 'x',
    timestamp: new Date(serverTimestamp),
    serverTimestamp,
    isOwn: false,
    isSystem: false,
    ...over,
  };
}

/**
 * The unread count of a salon after a reload (2026-10-08). The live tally is empty after any
 * reload, so a salon with three unread messages drew nothing while the server's read mark said
 * otherwise; the server now counts and this merges its answer with what arrived live since.
 */
describe('reconcileSalonUnread', () => {
  beforeEach(() => resetSalonUnread());

  it('takes the server count for a salon this device never heard about', () => {
    const map = new Map([[SALON, convo()]]);
    const token = beginUnreadReconcile();
    const changed = reconcileSalonUnread(
      map,
      { asOf: 1000, counts: { 'aaaaaaaa-0000-0000-0000-000000000001': 3 } },
      null,
      ME,
      token
    );
    expect(changed).toEqual([SALON]);
    expect(map.get(SALON)?.unreadCount).toBe(3);
  });

  it('adds only what landed live AFTER the server counted, never what it already counted', () => {
    const map = new Map([[SALON, convo({ messages: [msg('a', 900), msg('b', 1100)] as never })]]);
    reconcileSalonUnread(
      map,
      { asOf: 1000, counts: { 'aaaaaaaa-0000-0000-0000-000000000001': 2 } },
      null,
      ME,
      beginUnreadReconcile()
    );
    // 2 counted by the server (a is among them) + b, which arrived after it counted.
    expect(map.get(SALON)?.unreadCount).toBe(3);
  });

  it('does not count own or system messages that arrived after the server counted', () => {
    const map = new Map([
      [
        SALON,
        convo({
          messages: [msg('o', 1100, { isOwn: true }), msg('s', 1200, { isSystem: true })] as never,
        }),
      ],
    ]);
    reconcileSalonUnread(map, { asOf: 1000, counts: {} }, null, ME, beginUnreadReconcile());
    expect(map.get(SALON)?.unreadCount).toBe(0);
  });

  it('lowers a count the server says is read - another device read it', () => {
    const map = new Map([[SALON, convo({ unreadCount: 4 })]]);
    reconcileSalonUnread(map, { asOf: 1000, counts: {} }, null, ME, beginUnreadReconcile());
    expect(map.get(SALON)?.unreadCount).toBe(0);
  });

  it('leaves the open salon to the receipt effect', () => {
    const map = new Map([[SALON, convo()]]);
    const changed = reconcileSalonUnread(
      map,
      { asOf: 1000, counts: { 'aaaaaaaa-0000-0000-0000-000000000001': 5 } },
      SALON,
      ME,
      beginUnreadReconcile()
    );
    expect(changed).toEqual([]);
    expect(map.get(SALON)?.unreadCount).toBe(0);
  });

  it('leaves a salon opened while the answer was in flight - its mark is not on the server yet', () => {
    const map = new Map([
      [SALON, convo()],
      [OTHER, convo({ id: OTHER })],
    ]);
    const token = beginUnreadReconcile();
    noteSalonOpened(SALON); // opened and closed again after the request left
    reconcileSalonUnread(
      map,
      {
        asOf: 1000,
        counts: {
          'aaaaaaaa-0000-0000-0000-000000000001': 5,
          'aaaaaaaa-0000-0000-0000-000000000002': 2,
        },
      },
      null,
      ME,
      token
    );
    expect(map.get(SALON)?.unreadCount).toBe(0);
    expect(map.get(OTHER)?.unreadCount).toBe(2);
  });

  it('a salon opened BEFORE the request was made is not exempt', () => {
    const map = new Map([[SALON, convo()]]);
    noteSalonOpened(SALON);
    reconcileSalonUnread(
      map,
      { asOf: 1000, counts: { 'aaaaaaaa-0000-0000-0000-000000000001': 1 } },
      null,
      ME,
      beginUnreadReconcile()
    );
    expect(map.get(SALON)?.unreadCount).toBe(1);
  });

  it('ignores a conversation that is not a salon', () => {
    const map = new Map([['some-group-id', convo({ id: 'some-group-id', unreadCount: 2 })]]);
    reconcileSalonUnread(map, { asOf: 1, counts: {} }, null, ME, beginUnreadReconcile());
    expect(map.get('some-group-id')?.unreadCount).toBe(2);
  });
});

describe('reconcileSalonUnreadFromServer', () => {
  it('drops an answer asked under a session that has since ended', async () => {
    resetSalonUnread();
    const map = new Map([[SALON, convo()]]);
    const logs: string[] = [];
    await reconcileSalonUnreadFromServer({
      conversations: map,
      selectedId: null,
      userId: ME,
      reason: 'test',
      log: (m) => logs.push(m),
      fetchCounts: async () => {
        resetSalonUnread();
        return { asOf: 1, counts: { [SALON.replace('channel_', '')]: 4 } };
      },
    });
    expect(map.get(SALON)?.unreadCount).toBe(0);
    expect(logs.join()).toContain('dropped');
  });
});

/**
 * "Marquer tout comme lu" on a community (2026-10-13). The clear covers what the screen COUNTED, on
 * the server's clock, and nothing later; and it empties the badge without moving the reader's own
 * watermark, which is the "Lu par" receipt the other members see.
 */
describe('communityUnreadUpTo', () => {
  beforeEach(() => resetSalonUnread());

  it('is 0 when nothing was ever counted - there is nothing to clear', () => {
    expect(communityUnreadUpTo(new Map([[SALON, convo()]]), [SALON])).toBe(0);
  });

  it('is the later of the last server count and the newest message held in those salons', async () => {
    const map = new Map([
      [SALON, convo({ messages: [msg('a', 1500)] as never })],
      [OTHER, convo({ id: OTHER, messages: [msg('z', 9000)] as never })],
    ]);
    await reconcileSalonUnreadFromServer({
      conversations: map,
      selectedId: null,
      userId: ME,
      reason: 'test',
      log: () => {},
      fetchCounts: async () => ({ asOf: 2000, counts: {} }),
    });
    // OTHER is not in this community: its newer message must not stretch the clear.
    expect(communityUnreadUpTo(map, [SALON])).toBe(2000);
    expect(communityUnreadUpTo(map, [SALON, OTHER])).toBe(9000);
  });

  it('forgets the last count when the session ends', async () => {
    const map = new Map([[SALON, convo()]]);
    await reconcileSalonUnreadFromServer({
      conversations: map,
      selectedId: null,
      userId: ME,
      reason: 'test',
      log: () => {},
      fetchCounts: async () => ({ asOf: 2000, counts: {} }),
    });
    resetSalonUnread();
    expect(communityUnreadUpTo(map, [SALON])).toBe(0);
  });
});

describe('clearSalonUnreadLocally', () => {
  it('empties a badge the server counted, and keeps the watermark where it was', () => {
    const map = new Map([[SALON, convo({ unreadCount: 4, readWatermarks: { me: 100 } })]]);
    const changed = clearSalonUnreadLocally(map, [SALON], 2000, ME);
    expect(changed).toEqual([SALON]);
    expect(map.get(SALON)?.unreadCount).toBe(0);
    expect(map.get(SALON)?.readWatermarks).toEqual({ me: 100 });
  });

  it('keeps a message that landed after the instant cleared', () => {
    const map = new Map([
      [SALON, convo({ unreadCount: 3, messages: [msg('a', 1500), msg('late', 2500)] as never })],
    ]);
    clearSalonUnreadLocally(map, [SALON], 2000, ME);
    expect(map.get(SALON)?.unreadCount).toBe(1);
  });

  it('never raises a count, and leaves salons outside the list alone', () => {
    const map = new Map([
      [SALON, convo({ unreadCount: 0, messages: [msg('late', 2500)] as never })],
      [OTHER, convo({ id: OTHER, unreadCount: 5 })],
    ]);
    expect(clearSalonUnreadLocally(map, [SALON], 2000, ME)).toEqual([]);
    expect(map.get(SALON)?.unreadCount).toBe(0);
    expect(map.get(OTHER)?.unreadCount).toBe(5);
  });

  it('ignores a key that is not a salon, and one this device does not hold', () => {
    const map = new Map([['some-group-id', convo({ id: 'some-group-id', unreadCount: 2 })]]);
    expect(clearSalonUnreadLocally(map, ['some-group-id', OTHER], 2000, ME)).toEqual([]);
    expect(map.get('some-group-id')?.unreadCount).toBe(2);
  });
});

describe('parseSalonUnreadAnswer', () => {
  it('reads the documented shape and drops non-positive counts', () => {
    expect(parseSalonUnreadAnswer({ asOf: 5, counts: { ABC: 2, def: 0 } })).toEqual({
      asOf: 5,
      counts: { abc: 2 },
      muted: [],
      mentionsOnly: [],
      lastAt: {},
      lastId: {},
    });
  });
  it('reads the newest-row time of each salon, dropping what is not a positive time', () => {
    const answer = parseSalonUnreadAnswer({
      asOf: 5,
      counts: {},
      lastAt: { ABC: 1700, def: 0, ghi: 'x' },
    });
    expect(answer?.lastAt).toEqual({ abc: 1700 });
  });
  it('refuses a shape it does not know rather than half-applying it', () => {
    expect(parseSalonUnreadAnswer(null)).toBeNull();
    expect(parseSalonUnreadAnswer({ counts: {} })).toBeNull();
    expect(parseSalonUnreadAnswer({ asOf: 'x', counts: {} })).toBeNull();
  });
});

/** 2026-10-18: a muted salon shows no badge, from the server's answer and from the live tally. */
describe('a muted salon', () => {
  const RAW = 'aaaaaaaa-0000-0000-0000-000000000001';
  beforeEach(() => resetSalonUnread());

  it('is cleared by the answer, whatever landed live after it', () => {
    const map = new Map([
      [SALON, convo({ unreadCount: 4, messages: [msg('late', 2000)] as never })],
      [OTHER, convo({ id: OTHER, unreadCount: 0 })],
    ]);
    const changed = reconcileSalonUnread(
      map,
      { asOf: 1000, counts: { 'aaaaaaaa-0000-0000-0000-000000000002': 2 }, muted: [RAW] },
      null,
      ME,
      beginUnreadReconcile()
    );
    expect(changed.sort()).toEqual([OTHER, SALON].sort());
    expect(map.get(SALON)?.unreadCount).toBe(0);
    expect(map.get(OTHER)?.unreadCount).toBe(2);
    expect(isSalonMuted(SALON)).toBe(true);
    expect(isSalonMuted(OTHER)).toBe(false);
  });

  it('is unmuted by a later answer that no longer names it', () => {
    const map = new Map([[SALON, convo()]]);
    reconcileSalonUnread(
      map,
      { asOf: 1, counts: {}, muted: [RAW] },
      null,
      ME,
      beginUnreadReconcile()
    );
    reconcileSalonUnread(map, { asOf: 2, counts: {}, muted: [] }, null, ME, beginUnreadReconcile());
    expect(isSalonMuted(SALON)).toBe(false);
  });

  it('follows a level the member chooses here, for either id spelling', () => {
    noteSalonNotificationLevel(RAW, 'none');
    expect(isSalonMuted(SALON)).toBe(true);
    expect(isSalonMuted(RAW)).toBe(true);
    noteSalonNotificationLevel(SALON, 'mentions');
    expect(isSalonMuted(SALON)).toBe(false);
  });

  // An answer asked BEFORE the member muted here, landing after, must not undo the mute (nor an
  // unmute): the local choice is newer than what the server counted.
  it('keeps a level chosen here after the answer was asked for', () => {
    const map = new Map([[SALON, convo({ unreadCount: 3 })]]);
    const token = beginUnreadReconcile();
    noteSalonNotificationLevel(RAW, 'none');
    reconcileSalonUnread(map, { asOf: 1, counts: { [RAW]: 3 }, muted: [] }, null, ME, token);
    expect(isSalonMuted(SALON)).toBe(true);
    expect(map.get(SALON)?.unreadCount).toBe(0);

    const token2 = beginUnreadReconcile();
    noteSalonNotificationLevel(RAW, 'all');
    reconcileSalonUnread(map, { asOf: 2, counts: {}, muted: [RAW] }, null, ME, token2);
    expect(isSalonMuted(SALON)).toBe(false);
  });

  it('follows an answer asked after the level was chosen here', () => {
    const map = new Map([[SALON, convo()]]);
    noteSalonNotificationLevel(RAW, 'none');
    reconcileSalonUnread(map, { asOf: 1, counts: {}, muted: [] }, null, ME, beginUnreadReconcile());
    expect(isSalonMuted(SALON)).toBe(false);
  });

  it('is read from the wire, an older server naming none included', () => {
    expect(
      parseSalonUnreadAnswer({ asOf: 1, counts: {}, muted: [RAW.toUpperCase(), 7] })?.muted
    ).toEqual([RAW]);
    expect(parseSalonUnreadAnswer({ asOf: 1, counts: {} })?.muted).toEqual([]);
  });
});

/** One `unread-counts` request per boot (2026-10-19): the community load and the live stream coming back ask together. */
describe('reconcileSalonUnreadFromServer - one request in flight', () => {
  beforeEach(() => resetSalonUnread());

  function ask(
    map: Map<string, Conversation>,
    fetchCounts: () => Promise<unknown>,
    settleOwedMarks?: () => Promise<number>,
    reason = 'test'
  ) {
    return reconcileSalonUnreadFromServer({
      conversations: map,
      selectedId: null,
      userId: ME,
      reason,
      log: () => {},
      fetchCounts,
      settleOwedMarks,
    });
  }

  it('joins a request already on the wire when nothing was owed, and asks again afterwards', async () => {
    const map = new Map([[SALON, convo()]]);
    let calls = 0;
    const answer = { asOf: 1, counts: { [SALON.replace('channel_', '')]: 2 } };
    const fetchCounts = async () => {
      calls++;
      return answer;
    };
    await Promise.all([
      ask(map, fetchCounts, async () => 0),
      ask(map, fetchCounts, async () => 0),
      ask(map, fetchCounts),
    ]);
    expect(calls).toBe(1);
    expect(map.get(SALON)?.unreadCount).toBe(2);
    // Nothing is held past the answer.
    await ask(map, fetchCounts);
    expect(calls).toBe(2);
  });

  it('does NOT join when this caller just delivered read marks: the request in flight predates them', async () => {
    const map = new Map([[SALON, convo()]]);
    let calls = 0;
    const fetchCounts = async () => {
      calls++;
      return { asOf: 1, counts: {} };
    };
    await Promise.all([ask(map, fetchCounts, async () => 0), ask(map, fetchCounts, async () => 1)]);
    expect(calls).toBe(2);
  });

  it('does not remember a failure: every joiner is refused, the next caller asks again', async () => {
    const map = new Map([[SALON, convo()]]);
    let calls = 0;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = async () => {
      calls++;
      throw new Error('offline');
    };
    await Promise.all([
      ask(map, failing, undefined, 'first'),
      ask(map, failing, undefined, 'second'),
    ]);
    expect(calls).toBe(1);
    // Each caller reports its own failure exactly once, under its own reason.
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringContaining('first: counts not refreshed'),
      expect.stringContaining('second: counts not refreshed'),
    ]);
    await ask(map, async () => {
      calls++;
      return { asOf: 1, counts: {} };
    });
    expect(calls).toBe(2);
    warn.mockRestore();
  });

  it('never hands an answer asked under an ended session to the next one', async () => {
    const map = new Map([[SALON, convo()]]);
    let calls = 0;
    const slow = ask(map, async () => {
      calls++;
      return { asOf: 1, counts: {} };
    });
    resetSalonUnread();
    await ask(map, async () => {
      calls++;
      return { asOf: 1, counts: {} };
    });
    await slow;
    expect(calls).toBe(2);
  });

  it('does NOT join a request sent before another caller delivered a mark (R0 on the wire, A flushed it, B owes nothing)', async () => {
    localStorage.clear();
    const map = new Map([[SALON, convo()]]);
    const key = SALON.replace('channel_', '');
    let serverHoldsMark = false;
    const requests: boolean[] = [];
    let releaseR0: () => void = () => {};
    const r0Gate = new Promise<void>((resolve) => (releaseR0 = resolve));
    let r0Started: () => void = () => {};
    const r0OnTheWire = new Promise<void>((resolve) => (r0Started = resolve));
    // The server counts against the marks it holds AT THE TIME OF THE REQUEST.
    const counted = () => {
      const held = serverHoldsMark;
      requests.push(held);
      return { asOf: 1, counts: { [key]: held ? 0 : 3 } };
    };
    const r0 = ask(
      map,
      async () => {
        r0Started();
        const answer = counted();
        await r0Gate;
        return answer;
      },
      async () => 0,
      'R0'
    );
    await r0OnTheWire;
    // A owes a mark: the REAL flush delivers it, but A's settle has not RETURNED yet (its caller is
    // still waiting), so R0 is still the entry on the wire when B arrives.
    recordSalonReadMark(ME, key, 500);
    let aDelivered: () => void = () => {};
    const aFlushed = new Promise<void>((resolve) => (aDelivered = resolve));
    let aReturn: () => void = () => {};
    const aMayReturn = new Promise<void>((resolve) => (aReturn = resolve));
    const a = ask(
      map,
      async () => counted(),
      async () => {
        const n = await flushSalonReadMarks(ME, async () => {
          serverHoldsMark = true;
        });
        aDelivered();
        await aMayReturn;
        return n;
      },
      'A'
    );
    await aFlushed;
    // B owes nothing (A already delivered it) and R0 predates the mark: B must ask for itself.
    await ask(
      map,
      async () => counted(),
      () => flushSalonReadMarks(ME, async () => {}),
      'B'
    );
    aReturn();
    await a;
    releaseR0();
    await r0;
    // R0, A, B: B asked for itself and its request was counted AFTER the mark reached the server.
    expect(requests).toEqual([false, true, true]);
    localStorage.clear();
  });
});

/**
 * A live salon message this device could not open (its seed had not landed: a salon granted, or a
 * community joined, a moment ago) raised no badge - read on the Mi 9T and the iPhone. Its badge is
 * the server's count, asked by a request sent AFTER the arrival: a request already on the wire may
 * have been counted before the row existed, so it is never joined.
 */
describe('an arrival this device could not count', () => {
  beforeEach(() => resetSalonUnread());

  const key = SALON.replace('channel_', '');

  it('raises the badge of a salon nothing counted, from the server', async () => {
    const map = new Map([[SALON, convo()]]);
    await noteUncountedSalonArrival(
      key,
      () =>
        reconcileSalonUnreadFromServer({
          conversations: map,
          selectedId: null,
          userId: ME,
          reason: 'test',
          log: () => {},
          fetchCounts: async () => ({ asOf: 10, counts: { [key]: 1 } }),
          joinInFlight: false,
        }),
      () => {}
    );
    expect(map.get(SALON)?.unreadCount).toBe(1);
  });

  it('never joins a counts request already on the wire: it may predate the row', async () => {
    const map = new Map([[SALON, convo()]]);
    let rowExists = false;
    let calls = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fetchCounts = async () => {
      calls++;
      const counted = rowExists ? 1 : 0;
      if (calls === 1) await gate;
      return { asOf: calls, counts: counted ? { [key]: counted } : {} };
    };
    const ask = (joinInFlight?: boolean) =>
      reconcileSalonUnreadFromServer({
        conversations: map,
        selectedId: null,
        userId: ME,
        reason: 'test',
        log: () => {},
        fetchCounts,
        ...(joinInFlight === undefined ? {} : { joinInFlight }),
      });
    // A community load's request, counted before the message was written.
    const before = ask();
    await Promise.resolve();
    rowExists = true;
    const after = noteUncountedSalonArrival(
      key,
      () => ask(false),
      () => {}
    );
    release();
    await Promise.all([before, after]);
    expect(calls).toBe(2);
    expect(map.get(SALON)?.unreadCount).toBe(1);
  });

  it('a burst costs the request running and ONE more after it, which counts every arrival', async () => {
    const map = new Map([[SALON, convo()]]);
    let rows = 1;
    let calls = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const log = vi.fn();
    const ask = async () => {
      calls++;
      const counted = rows;
      if (calls === 1) await gate;
      await reconcileSalonUnreadFromServer({
        conversations: map,
        selectedId: null,
        userId: ME,
        reason: 'test',
        log: () => {},
        fetchCounts: async () => ({ asOf: calls, counts: { [key]: counted } }),
        joinInFlight: false,
      });
    };
    const first = noteUncountedSalonArrival(key, ask, log);
    rows = 2;
    const second = noteUncountedSalonArrival(key, ask, log);
    rows = 3;
    const third = noteUncountedSalonArrival(key, ask, log);
    release();
    await Promise.all([first, second, third]);
    expect(calls).toBe(2);
    expect(map.get(SALON)?.unreadCount).toBe(3);
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringContaining('one more is owed'),
      expect.stringContaining('one more is owed'),
    ]);
  });
});

/** 2026-12-05: the home card orders salons by the server's newest-row time. */
describe('applySalonLastActivity', () => {
  const RAW = 'aaaaaaaa-0000-0000-0000-000000000001';

  it('raises serverLastMessageAt of a salon, and never lowers one', () => {
    const map = new Map([
      [SALON, convo()],
      [OTHER, convo({ id: OTHER, serverLastMessageAt: 9000 })],
    ]);
    const moved = applySalonLastActivity(map, {
      [RAW]: 5000,
      'aaaaaaaa-0000-0000-0000-000000000002': 4000,
    });
    expect(moved).toEqual([SALON]);
    expect(map.get(SALON)?.serverLastMessageAt).toBe(5000);
    expect(map.get(OTHER)?.serverLastMessageAt).toBe(9000);
  });

  it('does not rewrite a salon whose time did not move forward', () => {
    const open = convo({ serverLastMessageAt: 5000 });
    const map = new Map([[SALON, open]]);
    expect(applySalonLastActivity(map, { [RAW]: 5000 })).toEqual([]);
    expect(map.get(SALON)).toBe(open);
  });

  it('touches nothing for a server that sends no time, or a key that is not a salon', () => {
    const map = new Map([['plain-group', convo({ id: 'plain-group' })]]);
    expect(applySalonLastActivity(map, undefined)).toEqual([]);
    expect(applySalonLastActivity(map, { 'plain-group': 5 })).toEqual([]);
    expect(map.get('plain-group')?.serverLastMessageAt).toBeUndefined();
  });
});

/** 2026-12-08: the proof a stored row is the salon's current last message (a deleted one never is). */
describe('applySalonLastMessageIds', () => {
  const RAW = 'aaaaaaaa-0000-0000-0000-000000000001';

  it('sets the id the server names, replaces a changed one, and clears a salon it no longer names', () => {
    const map = new Map([[SALON, convo()]]);
    expect(applySalonLastMessageIds(map, { [RAW]: 'm1' })).toEqual([SALON]);
    expect(map.get(SALON)?.serverLastMessageId).toBe('m1');
    expect(applySalonLastMessageIds(map, { [RAW]: 'm2' })).toEqual([SALON]);
    expect(map.get(SALON)?.serverLastMessageId).toBe('m2');
    expect(applySalonLastMessageIds(map, {})).toEqual([SALON]);
    expect(map.get(SALON)?.serverLastMessageId).toBeUndefined();
  });

  it('never applies an id this session saw removed live', () => {
    noteSalonRowRemoved('m-gone');
    const map = new Map([[SALON, convo()]]);
    expect(applySalonLastMessageIds(map, { [RAW]: 'm-gone' })).toEqual([]);
    expect(map.get(SALON)?.serverLastMessageId).toBeUndefined();
  });

  it('leaves everything alone when the answer carries no ids at all', () => {
    const map = new Map([[SALON, convo({ serverLastMessageId: 'm1' })]]);
    expect(applySalonLastMessageIds(map, undefined)).toEqual([]);
    expect(map.get(SALON)?.serverLastMessageId).toBe('m1');
  });
});

/** 2026-12-08: a live delete or edit, or a lost stream, withdraws the proof - and no stale answer restores it. */
describe('the proof of a salon last message is withdrawn', () => {
  const RAW = 'aaaaaaaa-0000-0000-0000-000000000001';
  const run = (map: Map<string, Conversation>, fetchCounts: () => Promise<unknown>) =>
    reconcileSalonUnreadFromServer({
      conversations: map,
      selectedId: null,
      userId: ME,
      reason: 'test',
      log: () => {},
      fetchCounts,
    });

  beforeEach(() => {
    resetSalonUnread();
    noteSalonStreamState(true);
  });

  // The residual of the first connect: an answer asked while the stream was not up cannot know of a
  // delete made after it, so its proof is not trusted; the answer the stream coming up asks is.
  it('trusts no proof from an answer asked before the stream was up, nor one it dropped under', async () => {
    const map = new Map([[SALON, convo()]]);
    noteSalonStreamState(false);
    await run(map, async () => ({ asOf: 1, counts: {}, lastId: { [RAW]: 'm5' } }));
    expect(map.get(SALON)?.serverLastMessageId).toBeUndefined();

    noteSalonStreamState(true);
    await run(map, async () => ({ asOf: 2, counts: {}, lastId: { [RAW]: 'm5' } }));
    expect(map.get(SALON)?.serverLastMessageId).toBe('m5');

    // Dropped and back while the request was on the wire: the answer predates the gap.
    await run(map, async () => {
      noteSalonStreamState(false);
      noteSalonStreamState(true);
      return { asOf: 3, counts: {}, lastId: { [RAW]: 'm6' } };
    });
    expect(map.get(SALON)?.serverLastMessageId).toBe('m5');
  });

  it('a call that JOINS a request sent while the stream was down inherits that, not its own state', async () => {
    const map = new Map([[SALON, convo()]]);
    noteSalonStreamState(false);
    let release: (v: unknown) => void = () => {};
    const gate = new Promise((resolve) => (release = resolve));
    const first = run(map, () => gate);
    await Promise.resolve();
    // The stream comes up while the request is on the wire; the "stream back" reconcile joins it.
    noteSalonStreamState(true);
    const joined = run(map, async () => ({ asOf: 9, counts: {}, lastId: { [RAW]: 'm8' } }));
    release({ asOf: 1, counts: {}, lastId: { [RAW]: 'm8' } });
    await Promise.all([first, joined]);
    expect(map.get(SALON)?.serverLastMessageId).toBeUndefined();
  });

  it('only for the row it names, and a removal leaves the ledger of pages alone', () => {
    const map = new Map([[SALON, convo({ serverLastMessageId: 'm1' })]]);
    expect(withdrawSalonLastMessageProof(map, SALON, 'other', 'removed')).toBe(false);
    expect(map.get(SALON)?.serverLastMessageId).toBe('m1');
    expect(withdrawSalonLastMessageProof(map, SALON, 'm1', 'removed')).toBe(true);
    expect(map.get(SALON)?.serverLastMessageId).toBeUndefined();
  });

  it('survives an answer in flight: counted before a live delete, applied after it', async () => {
    const map = new Map([[SALON, convo()]]);
    await run(map, async () => {
      // The delete lands while the request is on the wire (the same two calls the live path makes).
      noteSalonRowRemoved('m1');
      withdrawSalonLastMessageProof(map, SALON, 'm1', 'removed');
      return { asOf: 1, counts: {}, lastAt: { [RAW]: 5000 }, lastId: { [RAW]: 'm1' } };
    });
    expect(map.get(SALON)?.serverLastMessageId).toBeUndefined();
    expect(map.get(SALON)?.serverLastMessageAt).toBe(5000);
  });

  it('survives an answer in flight: counted before a live edit, applied after it', async () => {
    const map = new Map([[SALON, convo()]]);
    await run(map, async () => {
      withdrawSalonLastMessageProof(map, SALON, 'm1', 'edited');
      return { asOf: 1, counts: {}, lastId: { [RAW]: 'm1' } };
    });
    expect(map.get(SALON)?.serverLastMessageId).toBeUndefined();
    // A later answer naming ANOTHER row proves that one as usual.
    await run(map, async () => ({ asOf: 2, counts: {}, lastId: { [RAW]: 'm2' } }));
    expect(map.get(SALON)?.serverLastMessageId).toBe('m2');
  });

  it('for every salon at once when the stream is lost, until the next answer proves one again', async () => {
    const map = new Map([
      [SALON, convo({ serverLastMessageId: 'm7' })],
      [OTHER, convo({ id: OTHER, serverLastMessageId: 'm9' })],
      ['plain', convo({ id: 'plain' })],
    ]);
    expect(withdrawAllSalonLastMessageProofs(map)).toBe(2);
    expect(map.get(SALON)?.serverLastMessageId).toBeUndefined();
    expect(map.get(OTHER)?.serverLastMessageId).toBeUndefined();
    await run(map, async () => ({ asOf: 3, counts: {}, lastId: { [RAW]: 'm7' } }));
    expect(map.get(SALON)?.serverLastMessageId).toBe('m7');
  });
});

/** 2026-12-08: a salon at `mentions` raises a badge only for an arrival that names the member. */
describe('a salon at mentions', () => {
  const RAW = 'aaaaaaaa-0000-0000-0000-000000000001';
  beforeEach(() => resetSalonUnread());

  it('counts an arrival only when it names the member', () => {
    noteSalonNotificationLevel(SALON, 'mentions');
    expect(salonArrivalCounts(SALON, false)).toBe(false);
    expect(salonArrivalCounts(SALON, true)).toBe(true);
    noteSalonNotificationLevel(SALON, 'all');
    expect(salonArrivalCounts(SALON, false)).toBe(true);
    noteSalonNotificationLevel(SALON, 'none');
    expect(salonArrivalCounts(SALON, true)).toBe(false);
  });

  it('adds, after the server count, only the live rows naming the member', () => {
    const map = new Map([
      [
        SALON,
        convo({
          messages: [
            msg('plain', 2000),
            msg('named', 2001, { content: `hello @[${ME_UUID}]` }),
            msg('all-unvouched', 2002, { content: '@[everyone]' }),
            msg('all-vouched', 2003, { content: '@[everyone]', everyoneVouched: true }),
          ] as never,
        }),
      ],
    ]);
    reconcileSalonUnread(
      map,
      { asOf: 1000, counts: { [RAW]: 1 }, mentionsOnly: [RAW] },
      null,
      ME_UUID,
      beginUnreadReconcile()
    );
    // The server's 1 plus the two live rows that name the member (a typed mention, a vouched @tous).
    expect(map.get(SALON)?.unreadCount).toBe(3);
    expect(isSalonMentionsOnly(SALON)).toBe(true);
  });

  it('counts every live row again once the level is back to all', () => {
    const map = new Map([[SALON, convo({ messages: [msg('plain', 2000)] as never })]]);
    reconcileSalonUnread(
      map,
      { asOf: 1000, counts: {}, mentionsOnly: [RAW] },
      null,
      ME,
      beginUnreadReconcile()
    );
    expect(map.get(SALON)?.unreadCount).toBe(0);
    reconcileSalonUnread(map, { asOf: 1000, counts: {} }, null, ME, beginUnreadReconcile());
    expect(map.get(SALON)?.unreadCount).toBe(1);
  });

  it('keeps a level chosen here over an answer asked before it, and reads the wire', () => {
    const map = new Map([[SALON, convo()]]);
    const token = beginUnreadReconcile();
    noteSalonNotificationLevel(RAW, 'mentions');
    reconcileSalonUnread(map, { asOf: 1, counts: {}, mentionsOnly: [] }, null, ME, token);
    expect(isSalonMentionsOnly(SALON)).toBe(true);
    expect(
      parseSalonUnreadAnswer({ asOf: 1, counts: {}, mentionsOnly: [RAW.toUpperCase(), 7] })
        ?.mentionsOnly
    ).toEqual([RAW]);
    expect(parseSalonUnreadAnswer({ asOf: 1, counts: {} })?.mentionsOnly).toEqual([]);
  });
});

/**
 * 2026-12-22: a live frame that names a salon re-reads THAT salon (`only`), through a request of
 * its own; the batch stays for a cold start and a stream-back. A per-salon answer speaks for one
 * salon, so nothing it does not name may move.
 */
describe('reconcileSalonUnreadFromServer - one salon (only)', () => {
  beforeEach(() => resetSalonUnread());
  const rawA = SALON.replace('channel_', '');
  const rawB = OTHER.replace('channel_', '');

  function scopedAsk(
    map: Map<string, Conversation>,
    fetchCounts: () => Promise<unknown>,
    only: string | undefined
  ) {
    return reconcileSalonUnreadFromServer({
      conversations: map,
      selectedId: null,
      userId: ME,
      reason: 'test',
      log: () => {},
      fetchCounts,
      ...(only ? { only } : {}),
    });
  }

  it('applies the one salon and leaves every other count, level and proof alone', async () => {
    const map = new Map([
      [SALON, convo({ unreadCount: 0 })],
      [OTHER, convo({ id: OTHER, unreadCount: 5, serverLastMessageId: 'keep' } as never)],
    ]);
    noteSalonStreamState(true);
    await scopedAsk(map, async () => ({ asOf: 10, counts: { [rawA]: 2 } }), SALON);
    expect(map.get(SALON)?.unreadCount).toBe(2);
    // The batch would have zeroed OTHER (absent from counts) and cleared its proof.
    expect(map.get(OTHER)?.unreadCount).toBe(5);
    expect((map.get(OTHER) as { serverLastMessageId?: string }).serverLastMessageId).toBe('keep');
  });

  it('does not touch the muted set of the salons it does not name', async () => {
    noteSalonNotificationLevel(OTHER, 'none');
    const map = new Map([[SALON, convo()]]);
    await scopedAsk(map, async () => ({ asOf: 10, counts: {}, muted: [rawA] }), SALON);
    expect(isSalonMuted(SALON)).toBe(true);
    // The batch answer would have unmuted OTHER (not in its muted list); a salon answer cannot.
    expect(isSalonMuted(OTHER)).toBe(true);
    await scopedAsk(map, async () => ({ asOf: 11, counts: {}, muted: [] }), SALON);
    expect(isSalonMuted(SALON)).toBe(false);
    expect(isSalonMuted(OTHER)).toBe(true);
  });

  it('never joins the batch on the wire, nor offers itself to one', async () => {
    const map = new Map([[SALON, convo()]]);
    let batchCalls = 0;
    let salonCalls = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const batch = scopedAsk(
      map,
      async () => {
        batchCalls++;
        await gate;
        return { asOf: 1, counts: {} };
      },
      undefined
    );
    await Promise.resolve();
    const one = scopedAsk(
      map,
      async () => {
        salonCalls++;
        return { asOf: 2, counts: { [rawA]: 1 } };
      },
      SALON
    );
    await one;
    expect(salonCalls).toBe(1);
    // A batch asked while only the per-salon one ran would find nothing to join; asked now it joins
    // the REAL batch still waiting.
    let batchJoins = 0;
    const joiner = scopedAsk(
      map,
      async () => {
        batchJoins++;
        return { asOf: 3, counts: {} };
      },
      undefined
    );
    release();
    await Promise.all([batch, joiner]);
    expect(batchCalls).toBe(1);
    expect(batchJoins).toBe(0);
  });

  it('bounds the clear of its own salon without raising the bound of every salon', async () => {
    const map = new Map([
      [SALON, convo()],
      [OTHER, convo({ id: OTHER })],
    ]);
    await scopedAsk(map, async () => ({ asOf: 7000, counts: {} }), SALON);
    expect(communityUnreadUpTo(map, [SALON])).toBe(7000);
    expect(communityUnreadUpTo(map, [OTHER])).toBe(0);
  });

  it('keeps an arrival ledger per salon: another salon never borrows a running answer', async () => {
    const asked: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = noteUncountedSalonArrival(
      rawA,
      async () => {
        asked.push(rawA);
        await gate;
      },
      () => {}
    );
    const second = noteUncountedSalonArrival(
      rawB,
      async () => {
        asked.push(rawB);
      },
      () => {}
    );
    release();
    await Promise.all([first, second]);
    expect(asked.sort()).toEqual([rawA, rawB].sort());
  });
});

/**
 * Review of #5180: the two kinds of answer are ordered by the server's own clock. A per-salon answer
 * applied after a batch is newer for its salon only; "Marquer tout comme lu" is bounded by the
 * OLDEST instant any of its salons speaks for; and an older batch never overwrites a newer salon.
 */
describe('mixed per-salon and batch answers', () => {
  beforeEach(() => resetSalonUnread());
  const rawA = SALON.replace('channel_', '');
  const rawB = OTHER.replace('channel_', '');
  const ask = (
    map: Map<string, Conversation>,
    answer: { asOf: number; counts: Record<string, number>; muted?: string[] },
    only?: string
  ) =>
    reconcileSalonUnreadFromServer({
      conversations: map,
      selectedId: null,
      userId: ME,
      reason: 'test',
      log: () => {},
      fetchCounts: async () => answer,
      ...(only ? { only } : {}),
    });

  it('clears a community only up to the OLDEST asOf of its salons, never up to one salon newer', async () => {
    const map = new Map([
      [SALON, convo()],
      [OTHER, convo({ id: OTHER })],
    ]);
    await ask(map, { asOf: 1000, counts: {} });
    await ask(map, { asOf: 9000, counts: {} }, SALON);
    // B was counted at 1000: a row of B created at 5000 was never shown in a badge.
    expect(communityUnreadUpTo(map, [SALON, OTHER])).toBe(1000);
    expect(communityUnreadUpTo(map, [SALON])).toBe(9000);
  });

  it('a batch older than a per-salon answer already applied does not overwrite that salon', async () => {
    const map = new Map([
      [SALON, convo()],
      [OTHER, convo({ id: OTHER })],
    ]);
    await ask(map, { asOf: 9000, counts: { [rawA]: 3 } }, SALON);
    await ask(map, { asOf: 5000, counts: { [rawA]: 1, [rawB]: 2 } });
    expect(map.get(SALON)?.unreadCount).toBe(3);
    // The other salon has no newer answer: the batch applies to it.
    expect(map.get(OTHER)?.unreadCount).toBe(2);
  });

  it('keeps the level of a salon a newer per-salon answer set, against an older batch', async () => {
    const map = new Map([[SALON, convo()]]);
    await ask(map, { asOf: 9000, counts: {}, muted: [rawA] }, SALON);
    await ask(map, { asOf: 5000, counts: {}, muted: [] });
    expect(isSalonMuted(SALON)).toBe(true);
  });

  it('a batch then a NEWER per-salon answer applies the salon answer', async () => {
    const map = new Map([[SALON, convo()]]);
    await ask(map, { asOf: 5000, counts: { [rawA]: 1 } });
    await ask(map, { asOf: 9000, counts: { [rawA]: 4 } }, SALON);
    expect(map.get(SALON)?.unreadCount).toBe(4);
  });

  it('a per-salon answer older than an applied batch is dropped', async () => {
    const map = new Map([[SALON, convo()]]);
    await ask(map, { asOf: 9000, counts: { [rawA]: 1 } });
    await ask(map, { asOf: 5000, counts: { [rawA]: 7 } }, SALON);
    expect(map.get(SALON)?.unreadCount).toBe(1);
  });
});
