// @vitest-environment happy-dom
import { readHistoryEntries, readHistoryMessages, withoutDeviceLocal } from './groupActions';
import { historyStateKey } from './historyStateKey';
import { fromMessagePayload, toMessagePayload } from '$lib/db/messagePayload';
import type { IStorage, StoredMessage } from '$lib/db';

/**
 * A DEVICE-LOCAL row (the outbox's failure lines, the eviction notice, the device-notice contact
 * line) must be absent from every history exchange: the digest, the state key, the diff and the
 * bundle all read through `readHistoryMessages`, so one test of that funnel covers the four.
 */

const GROUP = 'g1';
const row = (id: string, extra: Partial<StoredMessage> = {}): StoredMessage => ({
  id,
  conversationId: GROUP,
  senderId: 'system',
  content: '{}',
  timestamp: 1_000,
  ...extra,
});

function deps(rows: StoredMessage[]) {
  const storage = {
    getMessages: vi.fn().mockResolvedValue(rows),
    getMessagesSince: vi.fn().mockResolvedValue(rows),
  } as unknown as IStorage;
  return { storage, deviceKeyB64: 'k', log: vi.fn() } as never;
}

describe('device-local rows stay out of every history exchange', () => {
  const rows = [row('shared'), row('local', { deviceLocal: true })];

  it('the funnel drops them, whole store and windowed read alike', async () => {
    const all = await readHistoryMessages(GROUP, deps(rows));
    const since = await readHistoryMessages(GROUP, deps(rows), 500);
    expect(all?.map((m) => m.id)).toEqual(['shared']);
    expect(since?.map((m) => m.id)).toEqual(['shared']);
  });

  it('the digest entries never name one', async () => {
    const entries = await readHistoryEntries(GROUP, deps(rows));
    expect(entries?.map((e) => e.id)).toEqual(['shared']);
  });

  it('the state key is the same with or without one', async () => {
    const held = (await readHistoryMessages(GROUP, deps(rows)))!;
    expect(await historyStateKey(held)).toBe(await historyStateKey([row('shared')]));
  });

  it('withoutDeviceLocal keeps rows unflagged or flagged false', () => {
    expect(withoutDeviceLocal([row('a'), row('b', { deviceLocal: false })])).toHaveLength(2);
  });

  it('the flag is sealed with the row and read back', () => {
    const payload = toMessagePayload(row('local', { deviceLocal: true }));
    expect(payload.deviceLocal).toBe(true);
    const back = fromMessagePayload(
      { id: 'local', conversationId: GROUP, timestamp: 1_000 },
      payload
    );
    expect(back.deviceLocal).toBe(true);
    expect(toMessagePayload(row('plain')).deviceLocal).toBeUndefined();
  });
});
