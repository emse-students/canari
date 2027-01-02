import type { IStorage, PendingGroupExit } from '$lib/db/types';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { GroupExitRefusedError } from '$lib/mls-client/mlsDeliveryApi';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { TransportFailureError } from '$lib/utils/transportFailure';
import {
  classifyExitFailure,
  clearPendingGroupExit,
  drainPendingGroupExits,
  owedFor,
  flushPendingGroupExits,
  logBestEffortGroupDeleteFailure,
  pendingGroupExitIds,
  recordPendingGroupExit,
  registerPendingGroupExitDrain,
  resetDrainGuardForTests,
  unregisterPendingGroupExitDrain,
} from './pendingGroupExits';

/**
 * A storage holding only the pending-exit table, because that is the whole of what this module
 * touches. Rows live in a Map so the tests can assert on what SURVIVED rather than on the calls
 * made - a drain that calls `delete` and leaves the row is the failure mode that matters.
 */
function makeStorage(seed: PendingGroupExit[] = []) {
  const rows = new Map(seed.map((e) => [e.groupId, e]));
  return {
    rows,
    savePendingGroupExit: vi.fn(async (e: PendingGroupExit) => {
      rows.set(e.groupId, e);
    }),
    getPendingGroupExits: vi.fn(async () =>
      [...rows.values()].sort((a, b) => a.requestedAt - b.requestedAt)
    ),
    deletePendingGroupExit: vi.fn(async (groupId: string) => {
      rows.delete(groupId);
    }),
  } as unknown as IStorage & { rows: Map<string, PendingGroupExit> };
}

function makeMls(over: Partial<IMlsService> = {}) {
  return {
    deleteGroupOnServer: vi.fn(async () => true),
    removeMemberFromServer: vi.fn(async () => undefined),
    dismissGroup: vi.fn(async () => undefined),
    ...over,
  } as unknown as IMlsService;
}

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';
const NET = new TransportFailureError(new TypeError('Failed to fetch'));
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  resetDrainGuardForTests();
  unregisterPendingGroupExitDrain();
});

describe('classifyExitFailure', () => {
  // The delivery service's own 403 is the one answer that means the end state is already reached,
  // and the reason the drain and `exitGroupAndCleanup` must not each hold their own copy of it.
  it("reads the delivery service's own 403 as the exit having already happened", () => {
    expect(classifyExitFailure(new GroupExitRefusedError(G1, 403, 'leave', 'gateway'))).toBe(
      'already-gone'
    );
    expect(classifyExitFailure(new GroupExitRefusedError(G1, 403, 'delete', 'gateway'))).toBe(
      'already-gone'
    );
  });

  // Neither exit route sends a 404, and an edge's or a portal's 403 page says nothing about the
  // group: forgetting the owed exit on either would drop the user's decision on a page nobody sent.
  it("keeps a 404 and an edge's 403 or 404 as a refusal, never as already gone", () => {
    expect(classifyExitFailure(new GroupExitRefusedError(G1, 404, 'delete', 'gateway'))).toBe(
      'refused'
    );
    expect(classifyExitFailure(new GroupExitRefusedError(G1, 403, 'leave', 'edge'))).toBe(
      'refused'
    );
    expect(classifyExitFailure(new GroupExitRefusedError(G1, 404, 'delete', 'edge'))).toBe(
      'refused'
    );
  });

  it('reads any other status as a reachable server refusing', () => {
    expect(classifyExitFailure(new GroupExitRefusedError(G1, 500, 'delete', 'gateway'))).toBe(
      'refused'
    );
    expect(classifyExitFailure(new GroupExitRefusedError(G1, 409, 'leave', 'gateway'))).toBe(
      'refused'
    );
  });

  it('reads a transport failure as no answer at all', () => {
    expect(classifyExitFailure(NET)).toBe('unreachable');
    // Tauri's network failure, typed at the throw; a sentence that SAYS network is not read.
    expect(
      classifyExitFailure(new TransportFailureError('error sending request for url (x)'))
    ).toBe('unreachable');
    expect(classifyExitFailure(new Error('network is unreachable'))).toBe('refused');
  });

  // A bug in this path throws too, and calling that "the network" would keep a row for ever while
  // blaming the link. It is a refusal: kept, and named as something to find.
  it('does not call a plain programming error a network problem', () => {
    expect(classifyExitFailure(new RangeError('index out of range'))).toBe('refused');
    expect(classifyExitFailure('a string nobody typed')).toBe('refused');
  });
});

describe('recording and reading what is owed', () => {
  it('writes one row per group, so deciding twice cannot queue two calls', async () => {
    const storage = makeStorage();
    await recordPendingGroupExit(storage, G1, 'delete', () => {});
    await recordPendingGroupExit(storage, G1, 'delete', () => {});
    expect(storage.rows.size).toBe(1);
    expect(await pendingGroupExitIds(storage)).toEqual(new Set([G1]));
  });

  // GRP-6 read this line as dirt on 2026-08-24 and was right to: it fired on every leave, said the
  // exit was "owed to the server", and the clear that discharged it a moment later said nothing. The
  // happy path is silent now, so an `[EXIT]` line is always an event worth reading.
  it('says nothing when the row is written, because that is the ordinary case', async () => {
    const lines: string[] = [];
    await recordPendingGroupExit(makeStorage(), G1, 'leave', (m) => lines.push(m));
    expect(lines).toEqual([]);
  });

  it('says so in the log when there is no storage to record into', async () => {
    const lines: string[] = [];
    await recordPendingGroupExit(null, G1, 'delete', (m) => lines.push(m));
    // The exit proceeds without a row - but that loss is the one thing a later reader needs.
    expect(lines.join('\n')).toContain('NOT recorded durably');
  });

  it('reports nothing owed when storage cannot be read, rather than inventing ids', async () => {
    const storage = {
      getPendingGroupExits: vi.fn(async () => {
        throw new Error('store closed');
      }),
    } as unknown as IStorage;
    expect(await pendingGroupExitIds(storage)).toEqual(new Set());
  });

  it('survives a delete that throws, because the exit itself is already done', async () => {
    const lines: string[] = [];
    const storage = {
      deletePendingGroupExit: vi.fn(async () => {
        throw new Error('store closed');
      }),
    } as unknown as IStorage;
    await clearPendingGroupExit(storage, G1, (m) => lines.push(m));
    expect(lines.join('\n')).toContain('could not clear its pending row');
  });
});

/**
 * THE ONE STATE THIS DESIGN DELIBERATELY ALLOWS IS AN EXIT OWED INDEFINITELY, and until these tests
 * nothing could tell that state from a link that flapped a second ago.
 *
 * There is no counter and no expiry, on purpose: a row deleted "after N tries" would be the DEL-10
 * defect wearing a budget. What follows from that is that the age is the ONLY evidence separating
 * "wait, the link is down" from "a reachable server has refused this on every reconnect for a week,
 * and somebody has to go and find out why". `requestedAt` has been written since this store existed
 * and was read for ordering alone.
 *
 * `owedFor` takes `now` as an argument so nothing here asserts a wall clock.
 */
describe('how long an exit has been owed', () => {
  const T = 1_700_000_000_000;

  it('answers in one coarse unit, because the question is minutes or weeks', () => {
    expect(owedFor(T, T + 41_000)).toBe('41s');
    expect(owedFor(T, T + 12 * 60_000)).toBe('12min');
    expect(owedFor(T, T + 3 * 60 * 60_000)).toBe('3h');
    expect(owedFor(T, T + 9 * DAY)).toBe('9d');
  });

  it('never reads negative, so a clock that moved backwards cannot print nonsense', () => {
    expect(owedFor(T, T - 60_000)).toBe('0s');
  });
});

describe('drainPendingGroupExits', () => {
  it('replays a delete and clears the row on the answer', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'delete', requestedAt: 1 }]);
    const mlsService = makeMls();
    const out = await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    expect(mlsService.deleteGroupOnServer).toHaveBeenCalledWith(G1);
    expect(mlsService.dismissGroup).toHaveBeenCalledWith(G1);
    expect(out).toEqual([{ groupId: G1, kind: 'delete', result: 'answered' }]);
    expect(storage.rows.size).toBe(0);
  });

  // "Mes notes" is deleted only by a request stating its kind: the verb carries it, since the row
  // that knew it is gone by the time a replay runs.
  it('replays the delete of "Mes notes" with its kind stated', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'delete-self', requestedAt: 1 }]);
    const mlsService = makeMls();
    const out = await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    expect(mlsService.deleteGroupOnServer).toHaveBeenCalledWith(G1, 'self');
    expect(out).toEqual([{ groupId: G1, kind: 'delete-self', result: 'answered' }]);
    expect(storage.rows.size).toBe(0);
  });

  it('replays a leave as a self-removal', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'leave', requestedAt: 1 }]);
    const mlsService = makeMls();
    await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    expect(mlsService.removeMemberFromServer).toHaveBeenCalledWith(G1, 'u1', undefined);
    expect(storage.rows.size).toBe(0);
  });

  it('replays a leave with the id of its notice, so the server records the departure', async () => {
    const storage = makeStorage([
      { groupId: G1, kind: 'leave', requestedAt: 1, noticeId: 'notice-1' },
    ]);
    const mlsService = makeMls();
    await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    expect(mlsService.removeMemberFromServer).toHaveBeenCalledWith(G1, 'u1', 'notice-1');
  });

  // THE DEFECT ITSELF: the row is what makes the lost deletion recoverable, so a server that never
  // answered must leave it exactly where it was.
  it('keeps the row when the server never answered', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'delete', requestedAt: 1 }]);
    const mlsService = makeMls({
      deleteGroupOnServer: vi.fn(async () => {
        throw NET;
      }),
    });
    const out = await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    expect(out).toEqual([{ groupId: G1, kind: 'delete', result: 'kept' }]);
    expect(storage.rows.get(G1)).toBeDefined();
  });

  it('keeps the row when a reachable server refuses, and says which of the two it was', async () => {
    const lines: string[] = [];
    const storage = makeStorage([{ groupId: G1, kind: 'leave', requestedAt: 1 }]);
    const mlsService = makeMls({
      removeMemberFromServer: vi.fn(async () => {
        throw new GroupExitRefusedError(G1, 500, 'leave', 'gateway');
      }),
    });
    const out = await drainPendingGroupExits({
      storage,
      mlsService,
      userId: 'u1',
      log: (m) => lines.push(m),
    });
    expect(out[0].result).toBe('kept');
    expect(storage.rows.get(G1)).toBeDefined();
    expect(lines.join('\n')).toContain('REFUSED by a reachable server');
    expect(lines.join('\n')).not.toContain('still unreachable');
  });

  // The re-entrancy safety net: a second pass over an already-landed call asks for a group that is
  // gone, and the 404 that comes back is what finally clears the row.
  it('says how long a refused exit has been owed, which is what makes the limbo findable', async () => {
    const lines: string[] = [];
    // Nine days of reconnects, every one of them answered with a refusal. Before this, the line was
    // character-for-character the same as the one a link flapping for a second produces.
    const storage = makeStorage([
      { groupId: G1, kind: 'leave', requestedAt: Date.now() - 9 * DAY },
    ]);
    const mlsService = makeMls({
      removeMemberFromServer: vi.fn(async () => {
        throw new GroupExitRefusedError(G1, 500, 'leave', 'gateway');
      }),
    });

    await drainPendingGroupExits({
      storage,
      mlsService,
      userId: 'u1',
      log: (m) => lines.push(m),
    });

    expect(lines.join('\n')).toContain('owed for 9d');
    // The header line too: the oldest is the aggregate a reader needs before any per-row detail.
    expect(lines[0]).toContain('oldest owed for 9d');
  });

  it('says it for an unreachable one just the same - the two differ in cause, not in age', async () => {
    const lines: string[] = [];
    const storage = makeStorage([
      { groupId: G1, kind: 'delete', requestedAt: Date.now() - 3 * DAY },
    ]);
    const mlsService = makeMls({
      deleteGroupOnServer: vi.fn(async () => {
        throw NET;
      }),
    });

    await drainPendingGroupExits({
      storage,
      mlsService,
      userId: 'u1',
      log: (m) => lines.push(m),
    });

    expect(lines.join('\n')).toContain('still unreachable');
    expect(lines.join('\n')).toContain('owed for 3d');
  });

  it('clears the row when the delivery service says the exit already happened', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'leave', requestedAt: 1 }]);
    const mlsService = makeMls({
      removeMemberFromServer: vi.fn(async () => {
        throw new GroupExitRefusedError(G1, 403, 'leave', 'gateway');
      }),
    });
    const out = await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    expect(out).toEqual([{ groupId: G1, kind: 'leave', result: 'answered' }]);
    expect(storage.rows.size).toBe(0);
  });

  // Same outcome as any service 403, but "already done server-side" would name something that did
  // not happen: a key-distribution group is ended with its community, never by this route.
  it('clears a KEY_DISTRIBUTION_GROUP refusal under its own line', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'delete', requestedAt: 1 }]);
    const mlsService = makeMls({
      deleteGroupOnServer: vi.fn(async () => {
        throw new GroupExitRefusedError(G1, 403, 'delete', 'gateway', 'KEY_DISTRIBUTION_GROUP');
      }),
    });
    const lines: string[] = [];
    const out = await drainPendingGroupExits({
      storage,
      mlsService,
      userId: 'u1',
      log: (l) => lines.push(l),
    });
    expect(out).toEqual([{ groupId: G1, kind: 'delete', result: 'answered' }]);
    expect(storage.rows.size).toBe(0);
    expect(lines.some((l) => l.includes('refused KEY_DISTRIBUTION_GROUP'))).toBe(true);
    expect(lines.some((l) => l.includes('already done server-side'))).toBe(false);
  });

  // An edge's HTML 403 or 404 (a portal, a WAF, a misrouted deploy) is not the service answering.
  it.each([
    ['delete', 404],
    ['delete', 403],
    ['leave', 403],
    ['leave', 404],
  ] as const)("keeps a %s row on an edge's HTML %i", async (kind, status) => {
    const storage = makeStorage([{ groupId: G1, kind, requestedAt: 1 }]);
    const refusal = async () => {
      throw new GroupExitRefusedError(G1, status, kind, 'edge');
    };
    const mlsService = makeMls(
      kind === 'delete'
        ? { deleteGroupOnServer: vi.fn(refusal) }
        : { removeMemberFromServer: vi.fn(refusal) }
    );
    const out = await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    expect(out[0].result).not.toBe('answered');
    expect(storage.rows.has(G1)).toBe(true);
  });

  it('does not keep a row because the per-user dismiss failed - the exit was answered', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'delete', requestedAt: 1 }]);
    const mlsService = makeMls({
      dismissGroup: vi.fn(async () => {
        throw NET;
      }),
    });
    const out = await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    expect(out[0].result).toBe('answered');
    expect(storage.rows.size).toBe(0);
  });

  it('replays every owed exit, not just the first', async () => {
    const storage = makeStorage([
      { groupId: G1, kind: 'delete', requestedAt: 1 },
      { groupId: G2, kind: 'leave', requestedAt: 2 },
    ]);
    const mlsService = makeMls();
    const out = await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    expect(out.map((o) => o.groupId)).toEqual([G1, G2]);
    expect(storage.rows.size).toBe(0);
  });

  // A flapping link fires the trigger repeatedly; two in-flight copies of the same call is what the
  // guard exists to prevent.
  it('makes one call when two drains overlap', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'delete', requestedAt: 1 }]);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const mlsService = makeMls({
      deleteGroupOnServer: vi.fn(async () => {
        await gate;
      }),
    });
    const lines: string[] = [];
    const first = drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: () => {} });
    const second = await drainPendingGroupExits({
      storage,
      mlsService,
      userId: 'u1',
      log: (m) => lines.push(m),
    });
    expect(second).toEqual([]);
    // AND IT SAYS SO. An empty array is what a trigger that never fired returns too, and DEL-10
    // spent a run unable to tell the two apart.
    expect(lines.join('\n')).toContain('a drain is already running');
    release();
    await first;
    expect(mlsService.deleteGroupOnServer).toHaveBeenCalledTimes(1);
  });

  it('says so, rather than returning empty, when there is no storage to read', async () => {
    const lines: string[] = [];
    const out = await drainPendingGroupExits({
      storage: null,
      mlsService: makeMls(),
      userId: 'u1',
      log: (m) => lines.push(m),
    });
    expect(out).toEqual([]);
    expect(lines.join('\n')).toContain('no storage');
  });

  // THE ONE SILENCE THAT IS KEPT, and it is kept deliberately: this branch runs on every reconnect
  // of every session that owes nothing, so a line here would be the noise that teaches a reader to
  // skip `[EXIT]` - and then to skip the one that matters.
  it('does nothing at all, and says nothing, when nothing is owed', async () => {
    const lines: string[] = [];
    const storage = makeStorage();
    const mlsService = makeMls();
    expect(
      await drainPendingGroupExits({
        storage,
        mlsService,
        userId: 'u1',
        log: (m) => lines.push(m),
      })
    ).toEqual([]);
    expect(mlsService.deleteGroupOnServer).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  it('replays nothing when the owed rows cannot be read', async () => {
    const lines: string[] = [];
    const storage = {
      getPendingGroupExits: vi.fn(async () => {
        throw new Error('store closed');
      }),
    } as unknown as IStorage;
    const mlsService = makeMls();
    await drainPendingGroupExits({ storage, mlsService, userId: 'u1', log: (m) => lines.push(m) });
    expect(mlsService.deleteGroupOnServer).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('pending exits unreadable');
  });
});

describe('the session lifecycle', () => {
  afterEach(() => {
    unregisterPendingGroupExitDrain();
  });

  it('replays on reconnect, which is an event and not a clock', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'delete', requestedAt: 1 }]);
    const mlsService = makeMls();
    registerPendingGroupExitDrain({
      getStorage: () => storage,
      ensureMls: () => mlsService,
      getUserId: () => 'u1',
      log: () => {},
    });
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    await vi.waitFor(() => expect(mlsService.deleteGroupOnServer).toHaveBeenCalledWith(G1));
  });

  // An app killed while offline comes back with the link already up: no `online` edge ever fires
  // for the exit it owes, which is why the startup pass is not redundant with the listener.
  it('replays on the explicit startup pass too', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'leave', requestedAt: 1 }]);
    const mlsService = makeMls();
    registerPendingGroupExitDrain({
      getStorage: () => storage,
      ensureMls: () => mlsService,
      getUserId: () => 'u1',
      log: () => {},
    });
    expect(await flushPendingGroupExits()).toEqual([
      { groupId: G1, kind: 'leave', result: 'answered' },
    ]);
  });

  // A listener left behind by a logout would replay one user's exits with the next user's token.
  it('replays nothing once the session is gone', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'delete', requestedAt: 1 }]);
    const mlsService = makeMls();
    registerPendingGroupExitDrain({
      getStorage: () => storage,
      ensureMls: () => mlsService,
      getUserId: () => 'u1',
      log: () => {},
    });
    unregisterPendingGroupExitDrain();
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    expect(await flushPendingGroupExits()).toEqual([]);
    expect(mlsService.deleteGroupOnServer).not.toHaveBeenCalled();
  });

  it('waits for a user id rather than replaying for nobody', async () => {
    const storage = makeStorage([{ groupId: G1, kind: 'delete', requestedAt: 1 }]);
    const mlsService = makeMls();
    registerPendingGroupExitDrain({
      getStorage: () => storage,
      ensureMls: () => mlsService,
      getUserId: () => '',
      log: () => {},
    });
    expect(await flushPendingGroupExits()).toEqual([]);
    expect(mlsService.deleteGroupOnServer).not.toHaveBeenCalled();
  });
});

/** A best-effort delete nothing retries still logs, at the level its typed outcome earns. */
describe('logBestEffortGroupDeleteFailure', () => {
  it('warns on no answer and on the service refusing; an error only for a defect of ours', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      logBestEffortGroupDeleteFailure(G1, NET, 'failed group creation');
      logBestEffortGroupDeleteFailure(
        G1,
        new GroupExitRefusedError(G1, 500, 'delete', 'gateway'),
        'failed group creation'
      );
      expect(warn).toHaveBeenCalledTimes(2);
      expect(error).not.toHaveBeenCalled();
      logBestEffortGroupDeleteFailure(G1, new TypeError('x is undefined'), 'merged duplicate 1:1');
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });
});
