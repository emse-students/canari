import { describe, expect, it, vi } from 'vitest';
import { mkNoticeEnvelope, serializeEnvelope } from '$lib/envelope';
import type { PageKey, StoredMessage } from '$lib/db/types';
import {
  grantStanding,
  grantedNewcomersIn,
  isHistoryCarriedRow,
  sendableBefore,
  sendGrantsPerPerson,
  sortedByLastName,
  storeHoldsSendableBefore,
} from './historyOffer';

const T = 1_700_000_000_000;
const noticeContent = serializeEnvelope(
  mkNoticeEnvelope('x added y', { event: 'memberAdded', actor: 'a', targets: ['y'] })
);

const text = (id: string, at: number, extra: Partial<StoredMessage> = {}): StoredMessage => ({
  id,
  conversationId: 'g',
  senderId: 'alice',
  content: 'hello',
  timestamp: at,
  serverTimestamp: at,
  pageKey: { orderAt: at, id, provisional: false },
  ...extra,
});
const notice = (id: string, at: number): StoredMessage =>
  text(id, at, { senderId: 'system', content: noticeContent });

describe('isHistoryCarriedRow', () => {
  it('is false for a system notice and for a deleted message, true for a message', () => {
    expect(isHistoryCarriedRow(notice('n', T))).toBe(false);
    expect(isHistoryCarriedRow(text('m', T, { isDeleted: true }))).toBe(false);
    expect(isHistoryCarriedRow(text('m', T))).toBe(true);
  });

  it('keeps a call record, which is conversation activity', () => {
    const call = text('c', T, {
      senderId: 'system',
      content: JSON.stringify({
        kind: 'system',
        text: 'Missed call',
        callEvent: { callId: 'c1', starterId: 'alice', startedAt: T },
      }),
    });
    expect(isHistoryCarriedRow(call)).toBe(true);
  });
});

describe('sendableBefore', () => {
  it('is false for the start of a conversation: only system lines precede the addition', () => {
    expect(sendableBefore([notice('created', T), notice('renamed', T + 1)], T + 5)).toBe(false);
  });

  it('is true once one message precedes the addition', () => {
    expect(sendableBefore([notice('created', T), text('m', T + 2)], T + 5)).toBe(true);
  });

  it('is false for a message dated after the addition (a second addition keeps its own answer)', () => {
    expect(sendableBefore([text('m', T + 9)], T + 5)).toBe(false);
    expect(sendableBefore([text('m', T + 2), text('m2', T + 9)], T + 5)).toBe(true);
  });
});

describe('storeHoldsSendableBefore', () => {
  /** A store paged newest first, `size` rows a page, below the cursor it is handed. */
  const storeOf = (rows: StoredMessage[], size: number) => {
    const sorted = [...rows].sort((a, b) => b.timestamp - a.timestamp);
    return vi.fn(async (before: PageKey | undefined) =>
      sorted.filter((r) => !before || r.timestamp < before.orderAt).slice(0, size)
    );
  };

  it('finds a message below the loaded page: older pages exist but are not loaded', async () => {
    const rows = [
      text('old', T),
      ...Array.from({ length: 4 }, (_, i) => notice(`n${i}`, T + 10 + i)),
    ];
    const read = storeOf(rows, 2);
    expect(await storeHoldsSendableBefore(read, undefined, T + 100, 2)).toBe(true);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('answers false when the store runs out with nothing but system lines', async () => {
    const read = storeOf([notice('a', T), notice('b', T + 1), notice('c', T + 2)], 2);
    expect(await storeHoldsSendableBefore(read, undefined, T + 100, 2)).toBe(false);
  });

  it('answers false on a store that does not move its cursor, without looping', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stuck = vi.fn(async () => [notice('a', T), notice('b', T)]);
    expect(await storeHoldsSendableBefore(stuck, undefined, T + 100, 2)).toBe(false);
    expect(stuck).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });
});

describe('the people of one addition', () => {
  const grantedNotice = (target: string) =>
    serializeEnvelope(
      mkNoticeEnvelope('sent', {
        event: 'historyGranted',
        actor: 'alice',
        targets: [target],
        since: 0,
      })
    );
  const id = (s: string) => s.toLowerCase();

  it('reads a grant already given from the notices held, and a person off the roster as gone', () => {
    const granted = grantedNewcomersIn([{ content: grantedNotice('Bob') }, { content: 'x' }], id);
    expect(granted).toEqual(new Set(['bob']));
    expect(grantStanding('bob', { onRoster: true, grantedTo: granted })).toBe('received');
    expect(grantStanding('carl', { onRoster: true, grantedTo: granted })).toBe('available');
    expect(grantStanding('bob', { onRoster: false, grantedTo: granted })).toBe('left');
  });

  it('orders by last name, then first name', () => {
    const out = sortedByLastName([
      { id: 'a', name: 'Zoe Martin' },
      { id: 'b', name: 'Ana Durand' },
      { id: 'c', name: 'Bea Durand' },
    ]);
    expect(out.map((p) => p.id)).toEqual(['b', 'c', 'a']);
  });

  it('sends per person: a failure stops no one and a retry never sends twice', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const done = new Set<string>();
    const sent: string[] = [];
    let bobFails = true;
    const send = async (who: string) => {
      if (who === 'bob' && bobFails) throw new Error('offline');
      sent.push(who);
    };
    const first = await sendGrantsPerPerson(['ann', 'bob', 'cat'], done, send);
    expect([...first.keys()]).toEqual(['bob']);
    expect(sent).toEqual(['ann', 'cat']);
    bobFails = false;
    const retry = await sendGrantsPerPerson(['ann', 'bob', 'cat'], done, send);
    expect(retry.size).toBe(0);
    expect(sent).toEqual(['ann', 'cat', 'bob']);
    err.mockRestore();
  });
});
