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
import {
  hydrateStateLedgers,
  readStateLedger,
  resetStateLedgersForTests,
  STATE_LEDGER,
  type StateLedgerChanges,
} from '$lib/mls-client/stateLedgers';
import {
  decodeAckOwed,
  encodeAckOwed,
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

  it('records at most MAX_ACK_OWED_IDS and says what it left out', () => {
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
