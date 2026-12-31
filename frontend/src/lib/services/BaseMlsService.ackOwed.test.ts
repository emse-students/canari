// @vitest-environment happy-dom
// Same import-cycle break as the other BaseMlsService specs.
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
// The history marks are not this file's subject.
vi.mock('$lib/utils/chat/historySeenLedger', () => ({
  stagePendingHistoryMarks: vi.fn(() => 0),
  forgetSeenCipherCaches: vi.fn(),
  noteFrameConsumed: vi.fn(),
}));

import { BaseMlsService } from './BaseMlsService';
import { SEEN_LEDGERS_BYTE_BUDGET } from '$lib/utils/chat/seenLedgerBounds';
import {
  hydrateStateLedgers,
  readStateLedger,
  restageStateLedgers,
  resetStateLedgersForTests,
  takeStagedStateLedgers,
  APP_LEDGERS_BYTE_BUDGET,
  STATE_LEDGER,
  type StateLedgerChanges,
} from '$lib/mls-client/stateLedgers';
import {
  ACK_OWED_MAX_BYTES,
  decodeAckOwed,
  encodeAckOwed,
  resetAckOwedWarning,
  MAX_ACK_OWED_IDS,
  stageAckOwed,
} from '$lib/mls-client/ackOwedLedger';

/**
 * THE ACK A CHECKPOINT COVERS SURVIVES A TAB CLOSED BEFORE IT REACHED THE SERVER (2026-12-30).
 *
 * A drained frame is acknowledged after the checkpoint holding its effect, and the ack lived only in
 * memory: closed between the two, the next session met every frame again (`SecretReuseError`, each
 * healed by the seen ledger, but a mailbox that never shrank). The ids are written INTO the checkpoint
 * that covers them, and the first pull after load acknowledges them before it lists.
 */
abstract class Harness extends BaseMlsService {}
const U = 'user-a';

const makeService = (): BaseMlsService =>
  new (Harness as unknown as new (platform: 'web' | 'tauri') => BaseMlsService)('web');

const inner = (svc: BaseMlsService) =>
  svc as unknown as {
    userId: string;
    announceAck(ids: string[]): Promise<void>;
    fetchPendingMessages(): Promise<void>;
    appliedAwaitingAck: Map<string, number>;
    ackOwedFromState: Set<string>;
    openStateLedgers(): Promise<void>;
  };

/** What a checkpoint of this service would hand the platform's write (the staging half). */
function checkpointLedgers(svc: BaseMlsService): StateLedgerChanges | undefined {
  const s = inner(svc);
  const proto = BaseMlsService.prototype as unknown as {
    stageCheckpointLedgers(
      this: unknown,
      emitted: Record<string, number>
    ): StateLedgerChanges | undefined;
    sendRatchetsNotDurable: unknown;
  };
  return proto.stageCheckpointLedgers.call(
    {
      userId: U,
      ackOwedFromState: s.ackOwedFromState,
      appliedAwaitingAck: s.appliedAwaitingAck,
      owedSendBurns: new Map(),
      unprovenSendRatchets: new Set(),
      sendRatchetsNotDurable: proto.sendRatchetsNotDurable,
    },
    {}
  );
}

/** A server whose mailbox lists what was never acknowledged - the pull reads it, the ack shrinks it. */
function fakeServer(rows: string[]) {
  const mailbox = new Set(rows);
  const order: string[] = [];
  let ackSucceeds = true;
  return {
    mailbox,
    order,
    failAcks: () => {
      ackSucceeds = false;
    },
    delivery: {
      ackMessages: vi.fn(async (ids: string[]) => {
        order.push(`ack:${ids.join(',') || '(flush)'}`);
        if (!ackSucceeds) return ids;
        for (const id of ids) mailbox.delete(id);
        return [];
      }),
      pullPendingMessagesJson: vi.fn(async () => {
        order.push(`pull:${[...mailbox].join(',') || 'empty'}`);
      }),
    },
  };
}

describe('the ack-owed ledger', () => {
  beforeEach(() => {
    resetStateLedgersForTests();
    hydrateStateLedgers(U, {});
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('a checkpoint carries the ids it covers, and a tab rebuilt from that state acks them BEFORE it lists', async () => {
    // Session 1: two frames applied, the checkpoint lands, the ack never reaches the server.
    const first = makeService();
    const server = fakeServer(['q1', 'q2', 'q3']);
    Object.assign(first, { userId: U, delivery: server.delivery });
    inner(first).appliedAwaitingAck.set('q1', 1);
    inner(first).appliedAwaitingAck.set('q2', 2);

    const written = checkpointLedgers(first);
    expect(written?.[STATE_LEDGER.ackOwed]).toBe(JSON.stringify(['q1', 'q2']));
    // ...and the tab closes here: nothing acknowledged, q3 was never applied.
    expect([...server.mailbox]).toEqual(['q1', 'q2', 'q3']);

    // Session 2: a new document opens the state the checkpoint wrote.
    resetStateLedgersForTests();
    const second = makeService();
    Object.assign(second, {
      userId: U,
      delivery: server.delivery,
      readStateLedgers: async () => ({
        [STATE_LEDGER.format]: '1',
        [STATE_LEDGER.ackOwed]: written![STATE_LEDGER.ackOwed]!,
      }),
    });
    await inner(second).openStateLedgers();
    expect([...inner(second).ackOwedFromState]).toEqual(['q1', 'q2']);

    await inner(second).fetchPendingMessages();

    // The ack is issued first and lands, so the pull lists ONLY what was never applied.
    expect(server.order).toEqual(['ack:q1,q2', 'pull:q3']);
    expect(inner(second).ackOwedFromState.size).toBe(0);
  });

  it('an ack that gives up keeps the ids in the NEXT checkpoint; one that lands lets them go', async () => {
    const svc = makeService();
    const server = fakeServer(['q1']);
    Object.assign(svc, { userId: U, delivery: server.delivery });
    inner(svc).appliedAwaitingAck.set('q1', 1);
    checkpointLedgers(svc);

    server.failAcks();
    await inner(svc).announceAck(['q1']);
    // Persisted for a retry a tab close forgets: the ledger must still carry it.
    expect([...inner(svc).appliedAwaitingAck.keys()]).toEqual(['q1']);
    expect(checkpointLedgers(svc)).toBeUndefined();
    expect(readStateLedger(U, STATE_LEDGER.ackOwed)).toBe(JSON.stringify(['q1']));

    Object.assign(svc, {
      delivery: { ackMessages: vi.fn(async () => []) },
    });
    await inner(svc).announceAck(['q1']);
    expect(inner(svc).appliedAwaitingAck.size).toBe(0);
    expect(checkpointLedgers(svc)?.[STATE_LEDGER.ackOwed]).toBeNull();
  });

  it('a checkpoint with no news writes nothing more', () => {
    const svc = makeService();
    Object.assign(svc, { userId: U });
    inner(svc).appliedAwaitingAck.set('q1', 1);
    expect(checkpointLedgers(svc)).toBeDefined();
    expect(checkpointLedgers(svc)).toBeUndefined();
  });

  it('a failed or refused checkpoint restages the ledger for the next one', () => {
    const svc = makeService();
    Object.assign(svc, { userId: U });
    inner(svc).appliedAwaitingAck.set('q1', 1);
    const handed = checkpointLedgers(svc)!;
    expect(handed[STATE_LEDGER.ackOwed]).toBe(JSON.stringify(['q1']));

    // The write failed: what `checkpointBody` does with the ledgers it was handed.
    restageStateLedgers(U, handed);

    expect(takeStagedStateLedgers(U)?.[STATE_LEDGER.ackOwed]).toBe(JSON.stringify(['q1']));
  });

  it('keeps the NEWEST ids when capping, because acks go oldest first', () => {
    const many = Array.from({ length: MAX_ACK_OWED_IDS + 3 }, (_, i) => `q${i}`);
    const kept = JSON.parse(encodeAckOwed(many).value!) as string[];
    expect(kept[0]).toBe('q3');
    expect(kept[kept.length - 1]).toBe(`q${MAX_ACK_OWED_IDS + 2}`);
  });

  it('says the room warning ONCE per session, not per checkpoint', () => {
    resetAckOwedWarning();
    const many = Array.from({ length: MAX_ACK_OWED_IDS + 3 }, (_, i) => `q${i}`);
    stageAckOwed(U, many);
    stageAckOwed(U, [...many, 'more']);
    expect(
      vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes('not recorded'))
    ).toHaveLength(1);
  });

  it('fits the state budget at its fullest: seen ledgers at their budget + the ack-owed ledger at its cap + the send ledger room', () => {
    // 1 500 uuid ids, as CBOR stores key and value (a 5 byte header each, 39 bytes per id).
    const ids = Array.from(
      { length: MAX_ACK_OWED_IDS },
      (_, i) => `${String(i).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
    );
    const value = encodeAckOwed(ids).value!;
    const bytes = 5 + 'ack-owed'.length + 5 + value.length;
    // LITERALS, so a constant changed in one place cannot move the expectation with it:
    // 1500 ids of 38 bytes (quotes included) + 1499 commas + 2 brackets = 58501, plus the two
    // 5 byte headers and the 8 byte key.
    expect(bytes).toBe(58_519);
    expect(ACK_OWED_MAX_BYTES).toBe(61_440);
    expect(SEEN_LEDGERS_BYTE_BUDGET).toBe(921_600);
    expect(APP_LEDGERS_BYTE_BUDGET).toBe(1_048_576);
    // 921 600 + 61 440 + 65 536 (the send ledger's counts and the format key) = 1 048 576.
    expect(921_600 + 61_440 + 65_536).toBe(1_048_576);
  });

  it('records at most MAX_ACK_OWED_IDS and says what it left out', () => {
    resetAckOwedWarning();
    const many = Array.from({ length: MAX_ACK_OWED_IDS + 7 }, (_, i) => `q${i}`);
    const encoded = encodeAckOwed(many);
    expect(encoded.kept).toBe(MAX_ACK_OWED_IDS);
    expect(encoded.dropped).toBe(7);
    stageAckOwed(U, many);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('7 owed id(s) not recorded'));
  });

  it('decodes what it encoded, and ignores an unreadable ledger out loud', () => {
    const log = vi.fn();
    expect(decodeAckOwed(encodeAckOwed(['a', 'b', 'a']).value!, log)).toEqual(['a', 'b']);
    expect(decodeAckOwed(undefined, log)).toEqual([]);
    expect(decodeAckOwed('{not json', log)).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('unreadable'));
  });
});
