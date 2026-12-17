// @vitest-environment happy-dom
import type { EncryptedGraineRow } from '$lib/db/types';
import { resetGraineSweepState, sweepExpiredGraineSeeds } from './retention';
import { setGraineRuntime } from './runtime';
import { stateChannelIdOf } from './stateScope';
import { noteOpenedStateSession } from './stateSeedNotes';

/**
 * A sealed state record's session is named by no message, so the sweep would call it dead after a
 * year and a community not renamed for a year would lose its name (sealed-names, slice E1). What
 * keeps it is a durable local note of the session a record was OPENED from - never "every state
 * session", or any member could plant seeds kept for ever.
 */

const liveGraineSessions = vi.fn();
vi.mock('$lib/services/ChannelService', () => ({
  channelService: { liveGraineSessions: (...args: unknown[]) => liveGraineSessions(...args) },
}));
vi.mock('./graineMirror', () => ({
  mirrorGraineSeed: vi.fn(),
  forgetGraineChannelMirror: vi.fn(),
  forgetGraineMirroredSessions: vi.fn(),
}));

const DAY_MS = 24 * 60 * 60 * 1_000;
const NOW = 1_800_000_000_000;
const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const RECORD = stateChannelIdOf({ kind: 'community', workspaceId: WS });

function stateRow(sessionId: string, ageDays: number): EncryptedGraineRow {
  return {
    sessionId,
    workspaceId: WS,
    channelId: RECORD,
    senderId: 'carol',
    firstIndex: 1,
    createdAt: NOW - ageDays * DAY_MS,
    iv: new Uint8Array(12),
    cipherText: new Uint8Array(16),
  };
}

let rows: EncryptedGraineRow[];
let deleted: string[][];

beforeEach(() => {
  localStorage.clear();
  resetGraineSweepState();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  liveGraineSessions.mockReset();
  // The server's answer names NO state session: this is the case under test.
  liveGraineSessions.mockResolvedValue({ live: [], retentionDays: 365 });
  deleted = [];
  rows = [];
  setGraineRuntime({
    storage: {
      getAllEncryptedGraineRows: async () => rows.slice(),
      deleteGraineSessions: async (ids: readonly string[]) => {
        deleted.push([...ids]);
        rows = rows.filter((r) => !ids.includes(r.sessionId));
        return ids.length;
      },
    } as never,
    deviceKey: () => 'device-key',
    userId: 'alice',
    mlsService: {} as never,
  });
});

afterEach(() => {
  setGraineRuntime(null);
  vi.useRealTimers();
});

describe('the retention sweep and a state record session', () => {
  it('KEEPS a 366-day-old state session that a local note names, whatever the server answers', async () => {
    rows = [stateRow('s-noted', 366)];
    noteOpenedStateSession('alice', WS, RECORD, { counter: 3, sessionId: 's-noted' });

    await expect(sweepExpiredGraineSeeds()).resolves.toBe(0);

    expect(deleted).toEqual([]);
  });

  it('DROPS a 366-day-old state session that no note names (not yet opened, or superseded)', async () => {
    // MUTATION: exempting every `state1:` session instead of the noted one fails here - the
    // planting any member could do.
    rows = [stateRow('s-planted', 366)];

    await expect(sweepExpiredGraineSeeds()).resolves.toBe(1);

    expect(deleted).toEqual([['s-planted']]);
  });

  it('drops the session a newer counter replaced, and keeps the current one', async () => {
    rows = [stateRow('s-old', 400), stateRow('s-new', 400)];
    noteOpenedStateSession('alice', WS, RECORD, { counter: 1, sessionId: 's-old' });
    noteOpenedStateSession('alice', WS, RECORD, { counter: 2, sessionId: 's-new' });

    await expect(sweepExpiredGraineSeeds()).resolves.toBe(1);

    expect(deleted).toEqual([['s-old']]);
  });

  it('keeps a session the server names as the current record (the server half of the same rule)', async () => {
    rows = [stateRow('s-live', 400)];
    liveGraineSessions.mockResolvedValue({ live: ['s-live'], retentionDays: 365 });

    await expect(sweepExpiredGraineSeeds()).resolves.toBe(0);
  });

  it('keeps a noted session of ANOTHER account out of this account sweep decision', async () => {
    rows = [stateRow('s-bob', 400)];
    noteOpenedStateSession('bob', WS, RECORD, { counter: 1, sessionId: 's-bob' });

    await expect(sweepExpiredGraineSeeds()).resolves.toBe(1);
  });
});
