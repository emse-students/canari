// A device key both tabs of the account hold (the handover seals a frame under it).
const deviceKey = vi.hoisted(() => ({ b64: '' }));
vi.mock('$lib/utils/graine/runtime', () => ({
  requireGraineRuntime: () => ({ deviceKey: () => deviceKey.b64 }),
}));

import { keySource } from '$lib/crypto/messageAuthorship.testKit';
import type { TabCommitEvent } from '$lib/mls-client/tabMessageSync';
import {
  createDelegationClient,
  createDelegationServer,
  createOrderKeys,
  type DelegatedCommitExecutors,
  type DelegationEnv,
  type DelegationLocks,
  type DelegationReadiness,
  type DelegationRecord,
  sessionDelegationReadiness,
} from './tabCommitDelegation';
import type { TabCommitStore } from './tabCommitStore';
import { frameHandoverExecutors, sealForHandover } from '$lib/mls-client/frameFromAnyTab';
import { DELIVERY } from '$lib/mls-client/frameDelivery';
import { toBase64 } from '$lib/utils/hex';
import { leadHoldsInFlight, resetLeadHoldsForTests } from '$lib/mls-client/leadHolds';

/** A service that reads no signing key: these handovers ask for no author proof. */
const NO_KEYS = {
  ...keySource({}),
  getUserId: () => 'alice',
  getDeviceId: () => 'dev-a',
  getGroupMemberIdentities: async (): Promise<string[]> => [],
};

/**
 * A FOLLOWER TAB'S COMMIT, DONE BY THE LEADER - two tabs simulated in one realm.
 *
 * What is modelled rather than stubbed, because the guarantees live there: ONE set of databases (the
 * origin's IndexedDB, each write visible to another document only once committed, turns later), ONE
 * lock manager whose locks belong to a DOCUMENT and are released when that document dies (the
 * browser's proof of death), and ONE channel that never delivers to the document that posted and
 * delivers to the others a turn later (a `BroadcastChannel`). A stub answering "free" or "held" would
 * pass over the very races this module exists for.
 */

/**
 * One "turn" of the simulated browser: a macrotask, but taken from `setImmediate`, never from a
 * timer. A `setTimeout(0)` turn is clamped to a real clock tick (about 15 ms on Windows, far more
 * under a loaded parallel suite) and 60 of them per `settle()` pushed single tests past the 5 s
 * default; an immediate turn keeps the exact ordering of separate macrotasks (commits, signals and
 * lock hand-offs still interleave turn by turn) and waits on no clock, so the duration of a test no
 * longer depends on the machine.
 */
const turn = (): Promise<void> => new Promise((r) => setImmediate(r));
/** Turns `settle()` yields: far above the deepest chain of commits, signals and lock hand-offs here. */
const SETTLE_TURNS = 60;

/**
 * The origin's IndexedDB, as this module sees it: one database per ACCOUNT, every transaction
 * serialised (IndexedDB orders `readwrite` transactions over the same store), each one taking a
 * different number of turns to commit - and its write VISIBLE to other documents only once it has.
 * Records are copied in and out, as a structured clone would.
 */
function sharedDatabases() {
  const databases = new Map<string, Map<string, DelegationRecord>>();
  let commits = 0;
  /** A commit takes 1 to 4 turns, deterministically varied, so no two paths line up by accident. */
  const commitDelay = async () => {
    commits += 1;
    for (let i = 0; i < 1 + (commits % 4); i++) await turn();
  };
  const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

  function storeFor(account: string): TabCommitStore<DelegationRecord> {
    let db = databases.get(account);
    if (!db) {
      db = new Map();
      databases.set(account, db);
    }
    const rows = db;
    let chain: Promise<unknown> = Promise.resolve();
    /** One transaction: runs after every earlier one of this database, commits after a delay. */
    const tx = <T>(body: () => T): Promise<T> => {
      const run = chain.then(async () => {
        const result = body();
        await commitDelay();
        return result;
      });
      chain = run.catch(() => undefined);
      return run;
    };
    return {
      get: (id) => tx(() => clone(rows.get(id)) ?? null),
      // `getAll` answers in KEY order, as IndexedDB does - never in the order records were written.
      list: () =>
        tx(() =>
          [...rows.entries()]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, record]) => clone(record))
        ),
      put: (record) => tx(() => void rows.set(record.id, clone(record))),
      delete: (id) => tx(() => void rows.delete(id)),
      update: (id, change) =>
        tx(() => {
          const next = change(clone(rows.get(id)) ?? null);
          if (next === 'delete') {
            rows.delete(id);
            return null;
          }
          if (next !== null) rows.set(id, clone(next));
          return clone(rows.get(id)) ?? null;
        }),
    };
  }
  return {
    storeFor,
    /** Every record of every account, for the assertions. */
    ids: () => [...databases.values()].flatMap((rows) => [...rows.keys()]),
  };
}

/** Exclusive Web Locks, owned by documents; `kill(doc)` releases everything that document held. */
function lockManager() {
  const holders = new Map<string, string>();
  const queues = new Map<string, Array<() => void>>();
  const releasers = new Map<string, Array<() => void>>();

  function release(name: string): void {
    holders.delete(name);
    const next = queues.get(name)?.shift();
    next?.();
  }

  function forDocument(doc: string): DelegationLocks {
    return {
      request<T>(
        name: string,
        options: { ifAvailable?: boolean },
        callback: (lock: unknown) => Promise<T> | T
      ): Promise<T> {
        const run = (): Promise<T> => {
          holders.set(name, doc);
          let released = false;
          const done = () => {
            if (released) return;
            released = true;
            release(name);
          };
          const list = releasers.get(doc) ?? [];
          list.push(done);
          releasers.set(doc, list);
          return Promise.resolve()
            .then(() => callback({ name }))
            .finally(done);
        };
        if (!holders.has(name)) return run();
        if (options.ifAvailable) return Promise.resolve(callback(null));
        return new Promise<T>((resolve, reject) => {
          const queue = queues.get(name) ?? [];
          queue.push(() => run().then(resolve, reject));
          queues.set(name, queue);
        });
      },
    };
  }

  return {
    forDocument,
    held: (name: string) => holders.has(name),
    /** The document goes away: every lock it holds is released, by the browser. */
    kill(doc: string) {
      for (const done of releasers.get(doc) ?? []) done();
      releasers.delete(doc);
    },
  };
}

/** A BroadcastChannel: delivers to every OTHER subscribed document, never back to the poster. */
function channelBus() {
  const subscribers = new Map<string, Set<(e: TabCommitEvent) => void>>();
  return {
    post(from: string, event: TabCommitEvent) {
      for (const [doc, handlers] of subscribers) {
        if (doc === from) continue;
        for (const h of handlers) setImmediate(() => h(event));
      }
    },
    subscribe(doc: string, handler: (e: TabCommitEvent) => void) {
      const set = subscribers.get(doc) ?? new Set();
      set.add(handler);
      subscribers.set(doc, set);
      return () => set.delete(handler);
    },
    deafen(doc: string) {
      subscribers.delete(doc);
    },
  };
}

/** How a simulated document stands: its election, the role its MLS state was LOADED with, its session. */
interface Role {
  leader: boolean;
  loaded?: 'leader' | 'follower' | 'unknown';
  account?: string;
  /** A value, or a function asked at each read - a session that ends between two reads. */
  readiness?: DelegationReadiness | (() => DelegationReadiness);
  /** The accounts whose data this document saw wiped. */
  wiped?: Set<string>;
  /** Request ids that sort against the order the requests were made in. */
  idsAgainstOrder?: boolean;
  /** The requester identity this page carried across its promotion reload (`adopts`). */
  carries?: string;
}

function makeWorld() {
  return { databases: sharedDatabases(), locks: lockManager(), bus: channelBus() };
}

/** One simulated tab. */
function tab(doc: string, world: ReturnType<typeof makeWorld>, role: Role) {
  let n = 0;
  const lines: { message: string; level?: 'warn' | 'error' }[] = [];
  const loaded = () => role.loaded ?? (role.leader ? 'leader' : 'follower');
  const env: DelegationEnv = {
    storeFor: (account) => world.databases.storeFor(account),
    locks: world.locks.forDocument(doc),
    post: (e) => world.bus.post(doc, e),
    subscribe: (h) => world.bus.subscribe(doc, h),
    account: () => role.account ?? 'alice',
    serves: () => role.leader && loaded() === 'leader',
    answers: () => role.leader && loaded() !== 'follower',
    readiness: () =>
      typeof role.readiness === 'function' ? role.readiness() : (role.readiness ?? 'ready'),
    wiped: (account) => role.wiped?.has(account) ?? false,
    // Ids that sort AGAINST the order the requests are made in, as random ones may: nothing may
    // hang on the store's key order.
    newId: () => (role.idsAgainstOrder ? `${doc}-req-${9999 - ++n}` : `${doc}-req-${++n}`),
    // A clock that never moves: the order holds by the per-tab counter alone.
    orderKey: createOrderKeys(() => 0),
    documentId: () => role.carries ?? doc,
    adopts: (requester) => role.carries !== undefined && requester === role.carries,
    log: (message, level) => void lines.push({ message, level }),
  };
  const client = createDelegationClient(env);
  return {
    env,
    role,
    lines,
    delegate: client.delegate,
    abandon: client.abandon,
    server: createDelegationServer(env),
    kill() {
      world.bus.deafen(doc);
      world.locks.kill(doc);
    },
  };
}

/** Lets every pending turn - commits, signals, lock hand-offs - run. */
async function settle(): Promise<void> {
  for (let i = 0; i < SETTLE_TURNS; i++) await turn();
}

/** Executors that record every run, answering at once. */
function recordingExecutors() {
  const runs: string[] = [];
  const executors: DelegatedCommitExecutors = {
    'create-group': async ({ name }) => {
      runs.push(`create-group:${name}`);
      return { ok: true, key: `g-${name}` };
    },
    'create-self': async () => {
      runs.push('create-self');
      return { ok: true, key: 'g-self' };
    },
    'start-direct': async ({ contact }) => {
      runs.push(`start-direct:${contact}`);
      return { ok: true, key: `dm-${contact}` };
    },
    invite: async ({ groupId, memberIds }) => {
      runs.push(`invite:${groupId}:${memberIds.join(',')}`);
      return { kind: 'added', addedUsers: memberIds };
    },
    remove: async ({ groupId, memberId }) => {
      runs.push(`remove:${groupId}:${memberId}`);
      return 'committed';
    },
    'enter-community-key-group': async ({ workspaceId }) => {
      runs.push(`key-group:${workspaceId}`);
      return 'entered';
    },
    'enter-salon-group': async ({ channelId }) => {
      runs.push(`salon:${channelId}`);
      return 'entered';
    },
    'emit-frame': async ({ groupId, delivery }) => {
      runs.push(`emit-frame:${groupId}:${delivery}`);
      return { receivedAt: 42 };
    },
    'seal-salon-message': async ({ channelId }, run) => {
      runs.push(`seal-salon-message:${channelId}${run?.adopted ? ':adopted' : ''}`);
      return { unavailable: 'key-group-not-held' };
    },
    'note-missing-seeds': async ({ seeds }) => {
      runs.push(`note-missing-seeds:${seeds.map((s) => s.sessionId).join(',')}`);
      return 'noted';
    },
    'write-state-record': async ({ request }) => {
      runs.push(`write-state-record:${request.iv}`);
      return { outcome: 'confirmed' };
    },
  };
  return { runs, executors };
}

/** A leader whose session is up, listening, with every executor registered. */
function servingLeader(doc: string, w: ReturnType<typeof makeWorld>, role: Partial<Role> = {}) {
  const leader = tab(doc, w, { leader: true, ...role });
  const recorded = recordingExecutors();
  leader.server.listen();
  leader.server.register(recorded.executors);
  return { leader, runs: recorded.runs };
}

describe('a follower tab hands its commits to the leader tab', () => {
  it.each([
    [
      { kind: 'create-group', name: 'club' } as const,
      'create-group:club',
      { ok: true, key: 'g-club' },
    ],
    [{ kind: 'create-self' } as const, 'create-self', { ok: true, key: 'g-self' }],
    [
      { kind: 'start-direct', contact: 'bob' } as const,
      'start-direct:bob',
      { ok: true, key: 'dm-bob' },
    ],
    [
      { kind: 'invite', groupId: 'g1', memberIds: ['bob'] } as const,
      'invite:g1:bob',
      { kind: 'added', addedUsers: ['bob'] },
    ],
    [{ kind: 'remove', groupId: 'g1', memberId: 'bob' } as const, 'remove:g1:bob', 'committed'],
    [{ kind: 'enter-community-key-group', workspaceId: 'w1' } as const, 'key-group:w1', 'entered'],
    [
      { kind: 'write-state-record', request: { iv: 'iv1', cipherText: 'ct' } } as const,
      'write-state-record:iv1',
      { outcome: 'confirmed' },
    ],
    [
      { kind: 'enter-salon-group', workspaceId: 'w1', channelId: 's1', isPrivate: true } as const,
      'salon:s1',
      'entered',
    ],
  ])('%o is run ONCE by the leader and its answer reaches the follower', async (op, run, value) => {
    const w = makeWorld();
    const { runs } = servingLeader('L', w);
    const follower = tab('F', w, { leader: false });

    const outcome = await follower.delegate(op as never);
    await settle();

    expect(outcome).toEqual({ status: 'done', value });
    expect(runs).toEqual([run]);
    // The follower deleted the answered record: nothing is left behind.
    expect(w.databases.ids()).toEqual([]);
  });

  it('a follower never runs anything itself, whatever it registered', async () => {
    const w = makeWorld();
    const { runs } = servingLeader('L', w);
    const follower = tab('F', w, { leader: false });
    const onFollower = recordingExecutors();
    follower.server.listen();
    follower.server.register(onFollower.executors);

    await follower.delegate({ kind: 'invite', groupId: 'g1', memberIds: ['bob'] });

    expect(runs).toHaveLength(1);
    expect(onFollower.runs).toEqual([]);
  });
});

describe('one request, one commit', () => {
  it('a repeated signal and repeated drains run the request once', async () => {
    const w = makeWorld();
    const { leader, runs } = servingLeader('L', w);
    const follower = tab('F', w, { leader: false });

    const answer = follower.delegate({ kind: 'remove', groupId: 'g1', memberId: 'bob' });
    await settle();
    // The follower's signal, repeated - as a retry would - and the leader draining on its own.
    follower.env.post({ type: 'tab_commit_requested', id: 'F-req-1', account: 'alice' });
    follower.env.post({ type: 'tab_commit_requested', id: 'F-req-1', account: 'alice' });
    await Promise.all([leader.server.drain('again'), leader.server.drain('and again')]);

    expect(await answer).toEqual({ status: 'done', value: 'committed' });
    await leader.server.drain('after the answer');
    await settle();
    expect(runs).toEqual(['remove:g1:bob']);
  });

  it('two documents that both believe they lead run the request once between them', async () => {
    // A stolen lock's old leader can still be finishing JavaScript when the new one drains.
    const w = makeWorld();
    const a = servingLeader('A', w);
    const b = servingLeader('B', w);
    const follower = tab('F', w, { leader: false });

    const answer = follower.delegate({ kind: 'create-group', name: 'club' });
    await Promise.all([a.leader.server.drain('a'), b.leader.server.drain('b')]);

    expect((await answer).status).toBe('done');
    await settle();
    expect(a.runs.length + b.runs.length).toBe(1);
  });

  it('a request made before any leader could run it is run by the leader that comes', async () => {
    const w = makeWorld();
    const follower = tab('F', w, { leader: false });
    const answer = follower.delegate({ kind: 'create-group', name: 'club' });
    await settle();

    // The leader's session comes up: its executors are registered, and that is what drains.
    const { runs } = servingLeader('L', w);

    expect(await answer).toEqual({ status: 'done', value: { ok: true, key: 'g-club' } });
    expect(runs).toEqual(['create-group:club']);
  });
});

describe('only a state LOADED as the leader runs a request', () => {
  it('a follower promoted in place runs and answers nothing; its reloaded successor runs it', async () => {
    const w = makeWorld();
    // P was a follower; its leader closed, so it leads now - on the copy it loaded as a follower.
    const promoted = servingLeader('P', w, { loaded: 'follower' });
    const follower = tab('F', w, { leader: false });

    const answer = follower.delegate({ kind: 'enter-community-key-group', workspaceId: 'w1' });
    await settle();
    await promoted.leader.server.drain('asked again');
    await settle();
    expect(promoted.runs).toEqual([]);
    expect(w.databases.ids()).toEqual(['F-req-1']);

    // Its promotion reload: the document goes, its successor loads the state as the leader.
    promoted.leader.kill();
    const reloaded = servingLeader('P2', w);

    expect(await answer).toEqual({ status: 'done', value: 'entered' });
    expect(reloaded.runs).toEqual(['key-group:w1']);
    expect(promoted.runs).toEqual([]);
  });

  it('a leader whose session is still starting keeps the request, and runs it once ready', async () => {
    const w = makeWorld();
    const { leader, runs } = servingLeader('L', w, { readiness: 'starting' });
    const follower = tab('F', w, { leader: false });

    const answer = follower.delegate({ kind: 'create-group', name: 'club' });
    await settle();
    expect(runs).toEqual([]);

    leader.role.readiness = 'ready';
    await leader.server.drain('the session is up');

    expect(await answer).toEqual({ status: 'done', value: { ok: true, key: 'g-club' } });
    expect(runs).toEqual(['create-group:club']);
  });
});

describe('a follower is answered by a leader that lives', () => {
  it.each([
    ['at the PIN gate, its state not loaded yet', 'unknown'],
    ['locked again after its session', 'leader'],
  ] as const)(
    'a leader %s runs nothing and answers nothing: the tab that takes the lead runs it (review of #4053)',
    async (_, loaded) => {
      // Such a leader still leads only while its last MLS work settles (`leadHolds.ts`), then gives
      // the lead up: answered `leader-unavailable` by it, the gesture would dead-end.
      const w = makeWorld();
      const { runs } = servingLeader('L', w, { loaded, readiness: 'unavailable' });
      const follower = tab('F', w, { leader: false });

      const answer = follower.delegate({ kind: 'create-group', name: 'club' });
      await settle();
      expect(runs).toEqual([]);
      expect(w.databases.ids()).toEqual(['F-req-1']);

      const next = servingLeader('N', w);
      expect(await answer).toEqual({ status: 'done', value: { ok: true, key: 'g-club' } });
      expect(next.runs).toEqual(['create-group:club']);
    }
  );

  it('a request no executor in the leader runs is answered not-delegable', async () => {
    const w = makeWorld();
    const leader = tab('L', w, { leader: true });
    leader.server.listen();
    leader.server.register({ invite: recordingExecutors().executors.invite });
    const follower = tab('F', w, { leader: false });

    expect(await follower.delegate({ kind: 'remove', groupId: 'g1', memberId: 'bob' })).toEqual({
      status: 'refused',
      reason: 'not-delegable',
    });
  });
});

// SECOND REVIEW OF #4053: a delegated salon seal waits on the salon's send gate, which only a
// session end wakes. Run inside a lead hold, that wait kept an ended session in the lead - and every
// follower's request with it. The executor takes NO hold: what it changes in the MLS state holds the
// lead where it changes it (the mutex, a join, a mint), and a wait on the gate changes nothing.
describe('a delegated gesture parked outside the MLS state holds no lead', () => {
  it('a salon seal waiting on its send gate leaves the hold count at 0', async () => {
    resetLeadHoldsForTests();
    const w = makeWorld();
    const leader = tab('L', w, { leader: true });
    leader.server.listen();
    let parked = false;
    leader.server.register({
      'seal-salon-message': () => {
        parked = true;
        // The gate's wait: nothing settles it here.
        return new Promise(() => {});
      },
    });
    const follower = tab('F', w, { leader: false });

    void follower.delegate({
      kind: 'seal-salon-message',
      channelId: 'c1',
      payload: { iv: 'aQ==', cipherText: 'aQ==' },
    });
    await settle();

    expect(parked).toBe(true);
    expect(leadHoldsInFlight()).toBe(0);
  });
});

describe('the leader goes away mid-request', () => {
  it('a request whose leader died while running it is answered leader-gone and NEVER run again', async () => {
    const w = makeWorld();
    const oldLeader = tab('L1', w, { leader: true });
    const follower = tab('F', w, { leader: false });
    let started = 0;
    oldLeader.server.listen();
    oldLeader.server.register({
      remove: () => {
        started += 1;
        // The leader reached the server, and its document ended before it answered.
        return new Promise<never>(() => {});
      },
    });

    const answer = follower.delegate({ kind: 'remove', groupId: 'g1', memberId: 'bob' });
    await settle();
    expect(started).toBe(1);
    oldLeader.kill();

    // The handover elects another tab; its session comes up and it drains.
    const { runs } = servingLeader('L2', w);

    expect(await answer).toEqual({ status: 'refused', reason: 'leader-gone' });
    expect(runs).toEqual([]);
  });

  it('a request still running in a live document is waited for, never answered leader-gone', async () => {
    const w = makeWorld();
    const slow = tab('L1', w, { leader: true });
    const follower = tab('F', w, { leader: false });
    let finish: (v: 'committed') => void = () => {};
    slow.server.listen();
    slow.server.register({
      remove: () => new Promise<'committed'>((resolve) => (finish = resolve)),
    });

    const answer = follower.delegate({ kind: 'remove', groupId: 'g1', memberId: 'bob' });
    await settle();

    // A second document that believes it leads drains meanwhile: the run lock is held.
    const other = servingLeader('L2', w);
    await settle();

    finish('committed');
    expect(await answer).toEqual({ status: 'done', value: 'committed' });
    await settle();
    expect(other.runs).toEqual([]);
  });

  it('a follower that asked and then went away leaves no record behind', async () => {
    const w = makeWorld();
    const leader = tab('L', w, { leader: true });
    const follower = tab('F', w, { leader: false });
    let finish: (v: 'entered') => void = () => {};
    leader.server.listen();
    leader.server.register({
      'enter-community-key-group': () => new Promise<'entered'>((resolve) => (finish = resolve)),
    });

    void follower.delegate({ kind: 'enter-community-key-group', workspaceId: 'w1' });
    await settle();
    follower.kill();
    finish('entered');
    await settle();
    expect(w.databases.ids()).toHaveLength(1);

    // The next drain finds the answered record with its requester gone, and removes it.
    await leader.server.drain('later');
    expect(w.databases.ids()).toEqual([]);
  });
});

describe('a request nobody waits for is never run', () => {
  it('a PENDING request whose tab closed is deleted by the leader that comes, and not run', async () => {
    const w = makeWorld();
    const follower = tab('F', w, { leader: false });
    void follower.delegate({ kind: 'create-group', name: 'club' });
    await settle();
    follower.kill();

    const { leader, runs } = servingLeader('L', w);
    await settle();

    expect(runs).toEqual([]);
    expect(w.databases.ids()).toEqual([]);
    expect(leader.lines.some((l) => l.level === 'warn' && l.message.includes('NOT run'))).toBe(
      true
    );
  });

  describe('the asker is the tab the lead goes to (review of #4053)', () => {
    /** L leads with a session that ended; F asks; the lead goes to F, whose promotion reloads it. */
    async function askThenPromoteTheAsker(op: Parameters<ReturnType<typeof tab>['delegate']>[0]) {
      const w = makeWorld();
      const old = servingLeader('L', w, { readiness: 'unavailable' });
      const asker = tab('F', w, { leader: false });
      void asker.delegate(op);
      await settle();
      expect(w.databases.ids()).toEqual(['F-req-1']);
      // L gives the lead up; F is promoted, and its promotion reload ends the page that asked -
      // freeing its requester lock. The page the reload starts is the same TAB: it carries F.
      old.leader.role.leader = false;
      asker.kill();
      const reloaded = servingLeader('F2', w, { carries: 'F' });
      await settle();
      return { w, reloaded };
    }

    it('the reloaded asker adopts its own gesture and runs it - never removed as a closed tab', async () => {
      const { w, reloaded } = await askThenPromoteTheAsker({
        kind: 'start-direct',
        contact: 'bob',
      });

      expect(reloaded.runs).toEqual(['start-direct:bob']);
      // Nobody reads the answer (the asking page is gone): the record is removed once run.
      expect(w.databases.ids()).toEqual([]);
      const said = reloaded.leader.lines.map((l) => l.message).join('\n');
      expect(said).toContain('adopted and run here');
      expect(reloaded.leader.lines.some((l) => l.level === 'warn')).toBe(false);
    });

    // Second review of #4053: none of a frame's callers (a forward, an invitation, a notice, an edit)
    // keeps a durable queue, so a frame dropped here was a gesture lost.
    it.each(['visible', 'mutation'] as const)(
      'a %s frame it asked for is sent, and the missing echo of the page that asked is said',
      async (delivery) => {
        const { w, reloaded } = await askThenPromoteTheAsker({
          kind: 'emit-frame',
          groupId: 'g1',
          frame: { iv: 'aQ==', cipherText: 'aQ==' },
          delivery,
        });

        expect(reloaded.runs).toHaveLength(1);
        expect(w.databases.ids()).toEqual([]);
        const warned = reloaded.leader.lines.filter((l) => l.level === 'warn');
        expect(warned.map((l) => l.message).join(' | ')).toContain(
          'its own record of the send is not written'
        );
      }
    );

    // Third review of #4053: a salon seal is decided by its CALLER. A reaction, an edit, a poll, a
    // forward or a notice has no queue to send it again, so it carries its post and is run (sealed
    // AND posted by the executor); the salon text queue re-sends its own, so that one is dropped.
    it('a salon seal that carries its post is run as adopted; one a queue re-sends is dropped', async () => {
      const carried = await askThenPromoteTheAsker({
        kind: 'seal-salon-message',
        channelId: 'c1',
        payload: { iv: 'aQ==', cipherText: 'aQ==' },
        postIfAdopted: { messageId: 'm1' },
      });
      expect(carried.reloaded.runs).toEqual(['seal-salon-message:c1:adopted']);
      expect(carried.w.databases.ids()).toEqual([]);

      const queued = await askThenPromoteTheAsker({
        kind: 'seal-salon-message',
        channelId: 'c1',
        payload: { iv: 'aQ==', cipherText: 'aQ==' },
      });
      expect(queued.reloaded.runs).toEqual([]);
      expect(queued.w.databases.ids()).toEqual([]);
    });

    it('a sealed-state record write it asked for is run by the page that adopts it', async () => {
      const { w, reloaded } = await askThenPromoteTheAsker({
        kind: 'write-state-record',
        request: { iv: 'iv9', cipherText: 'ct' },
      });
      expect(reloaded.runs).toEqual(['write-state-record:iv9']);
      expect(w.databases.ids()).toEqual([]);
    });

    it("a call's transport frame is not sent late: its call ended with the page", async () => {
      const { w, reloaded } = await askThenPromoteTheAsker({
        kind: 'emit-frame',
        groupId: 'g1',
        frame: { iv: 'aQ==', cipherText: 'aQ==' },
        delivery: 'transport',
      });

      expect(reloaded.runs).toEqual([]);
      expect(w.databases.ids()).toEqual([]);
    });

    it("another tab's orphan is still removed unrun by a reloaded leader", async () => {
      const w = makeWorld();
      const other = tab('X', w, { leader: false });
      void other.delegate({ kind: 'create-group', name: 'club' });
      await settle();
      other.kill();

      const reloaded = servingLeader('F2', w, { carries: 'F' });
      await settle();

      expect(reloaded.runs).toEqual([]);
      expect(w.databases.ids()).toEqual([]);
    });
  });

  it("a signed-out session's request is answered, deleted, and never run for the next one", async () => {
    const w = makeWorld();
    const follower = tab('F', w, { leader: false });
    const answer = follower.delegate({ kind: 'create-group', name: 'club' });
    await settle();

    expect(follower.abandon('signed out')).toBe(1);
    expect(await answer).toEqual({ status: 'refused', reason: 'leader-unavailable' });
    await settle();

    // The same account signs in again, and a leader comes: nothing of the old session runs.
    const { runs } = servingLeader('L', w);
    await settle();
    expect(runs).toEqual([]);
    expect(w.databases.ids()).toEqual([]);
  });
});

describe('the refusals that cannot be avoided', () => {
  it.each([
    ['signed in to another account', 'carol', 'not-delegable'],
    ['signed out', '', 'leader-unavailable'],
  ] as const)('a leader %s refuses the request and runs nothing', async (_, account, reason) => {
    const w = makeWorld();
    const { runs } = servingLeader('L', w, { account });
    const follower = tab('F', w, { leader: false, account: 'alice' });

    expect(await follower.delegate({ kind: 'create-group', name: 'club' })).toEqual({
      status: 'refused',
      reason,
    });
    expect(runs).toEqual([]);
  });

  it('an engine without Web Locks hands nothing over: no death could ever be proven', async () => {
    const w = makeWorld();
    const follower = tab('F', w, { leader: false });
    follower.env.locks = null;
    const client = createDelegationClient(follower.env);

    expect(await client.delegate({ kind: 'create-group', name: 'club' })).toEqual({
      status: 'refused',
      reason: 'not-delegable',
    });
    expect(w.databases.ids()).toEqual([]);
  });

  it('an executor that throws is settled failed, and said ONCE, at error', async () => {
    const w = makeWorld();
    const leader = tab('L', w, { leader: true });
    const follower = tab('F', w, { leader: false });
    leader.server.listen();
    leader.server.register({
      invite: async () => {
        throw new Error('a defect');
      },
    });

    const outcome = await follower.delegate({ kind: 'invite', groupId: 'g1', memberIds: ['bob'] });
    expect(outcome).toEqual({ status: 'refused', reason: 'failed' });
    const accusing = leader.lines.filter((l) => l.message.includes('a defect'));
    expect(accusing).toEqual([expect.objectContaining({ level: 'error' })]);
  });
});

describe('round 2 of the review of #3160', () => {
  it('a session that ends between the claim and the run runs nothing there: handed back, run by the next leader (review of #4053)', async () => {
    const w = makeWorld();
    let reads = 0;
    // Ready when the record is decided (two reads), signed out by the time the claim has committed -
    // the lead still held while the session's last MLS work settles (`leadHolds.ts`).
    const { runs } = servingLeader('L', w, {
      readiness: () => (++reads <= 2 ? 'ready' : 'unavailable'),
    });
    const follower = tab('F', w, { leader: false });

    const answer = follower.delegate({ kind: 'remove', groupId: 'g1', memberId: 'bob' });
    await settle();
    expect(runs).toEqual([]);
    expect(w.databases.ids()).toEqual(['F-req-1']);

    const next = servingLeader('N', w);
    expect(await answer).toEqual({ status: 'done', value: 'committed' });
    expect(next.runs).toEqual(['remove:g1:bob']);
  });

  it('a leader that gives the lead up between the claim and the run hands the request back, and the tab that takes the lead runs it (2026-11-24)', async () => {
    const w = makeWorld();
    let reads = 0;
    // Ready when the record is decided; by the time the claim committed, its session ended and it
    // gave the lead up (`setTabLeadEligibility`), which is what `answers` reads.
    const { leader, runs } = servingLeader('L', w, {
      readiness: () => {
        if (++reads <= 2) return 'ready';
        leader.role.leader = false;
        return 'unavailable';
      },
    });
    const follower = tab('F', w, { leader: false });

    const answer = follower.delegate({ kind: 'start-direct', contact: 'bob' });
    await settle();
    expect(runs).toEqual([]);
    // Not answered `leader-unavailable`: the record is pending again, for the next leader.
    expect(w.databases.ids()).toEqual(['F-req-1']);

    const next = servingLeader('N', w);
    expect(await answer).toEqual({ status: 'done', value: { ok: true, key: 'dm-bob' } });
    expect(next.runs).toEqual(['start-direct:bob']);
  });

  it("a wiped account's store is dropped and never read again", async () => {
    const w = makeWorld();
    const wiped = new Set<string>();
    const { leader } = servingLeader('L', w, { account: 'carol', wiped });
    const follower = tab('F', w, { leader: false, account: 'alice' });
    // Alice's request is heard: the leader now drains Alice's store too.
    await follower.delegate({ kind: 'create-group', name: 'club' });
    const read = vi.spyOn(w.databases, 'storeFor');

    wiped.add('alice');
    await leader.server.drain('after the wipe');

    expect(read.mock.calls.map(([account]) => account)).not.toContain('alice');
  });

  it.each([
    [true, false, 'ready'],
    [true, true, 'ready'],
    [false, true, 'starting'],
    [false, false, 'unavailable'],
  ] as const)(
    'a session logged in %s, login in progress %s, is %s',
    (isLoggedIn, isLoginInProgress, readiness) => {
      expect(sessionDelegationReadiness(isLoggedIn, isLoginInProgress)).toBe(readiness);
    }
  );
});

describe("one tab's requests run in the order it made them (review of #3371)", () => {
  const frame = { iv: '', cipherText: '' };

  it('several pending records of one follower are run in the order it made them, never in key order', async () => {
    const w = makeWorld();
    const { leader, runs } = servingLeader('L', w, { readiness: 'starting' });
    const follower = tab('F', w, { leader: false, idsAgainstOrder: true });

    // A call invitation, its hangup, then two salon messages typed quickly - all before the leader
    // can run anything, so all four rest in the store together.
    const answers = [
      follower.delegate({ kind: 'invite', groupId: 'g1', memberIds: ['bob'] }),
      follower.delegate({ kind: 'emit-frame', groupId: 'g1', frame, delivery: 'transport' }),
      follower.delegate({ kind: 'seal-salon-message', channelId: 's1', payload: frame }),
      follower.delegate({ kind: 'seal-salon-message', channelId: 's2', payload: frame }),
    ];
    await settle();
    expect(runs).toEqual([]);
    expect(w.databases.ids()).toHaveLength(4);

    leader.role.readiness = 'ready';
    await leader.server.drain('the session is up');
    await Promise.all(answers);

    expect(runs).toEqual([
      'invite:g1:bob',
      'emit-frame:g1:transport',
      'seal-salon-message:s1',
      'seal-salon-message:s2',
    ]);
  });

  it("a follower's later request waits while its earlier one runs in another document", async () => {
    const w = makeWorld();
    const slow = tab('L1', w, { leader: true });
    const follower = tab('F', w, { leader: false, idsAgainstOrder: true });
    const ran: string[] = [];
    let finish: (v: 'committed') => void = () => {};
    slow.server.listen();
    slow.server.register({
      remove: () => new Promise<'committed'>((resolve) => (finish = resolve)),
      'create-group': async ({ name }) => {
        ran.push(`L1:create-group:${name}`);
        return { ok: true, key: `g-${name}` };
      },
    });

    const first = follower.delegate({ kind: 'remove', groupId: 'g1', memberId: 'bob' });
    await settle();
    const second = follower.delegate({ kind: 'create-group', name: 'club' });
    await settle();

    // A second document that believes it leads drains: the first request's run lock is held, so the
    // second - made AFTER it - is held back rather than run ahead of it.
    const other = servingLeader('L2', w);
    await other.leader.server.drain('a second leader');
    await settle();
    expect(other.runs).toEqual([]);
    expect(
      other.leader.lines.some((l) => l.message.includes('an earlier request of the same tab'))
    ).toBe(true);

    finish('committed');
    expect(await first).toEqual({ status: 'done', value: 'committed' });
    expect(await second).toEqual({ status: 'done', value: { ok: true, key: 'g-club' } });
  });

  it('an order key only grows in one tab, whatever its clock does', () => {
    const times = [5, 5, 3, 7, 7];
    const next = createOrderKeys(() => times.shift() ?? 0);
    const keys = [next(), next(), next(), next(), next()];
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('a follower tab hands its MLS frames to the leader tab (2026-11-11)', () => {
  beforeEach(() => {
    deviceKey.b64 = toBase64(crypto.getRandomValues(new Uint8Array(32)));
  });

  it('the leader sends the very frame the follower sealed, on its own state, and answers its time', async () => {
    const w = makeWorld();
    const leader = tab('L', w, { leader: true });
    // What the two tabs share, read AS STORED at the moment the leader sends - the record is
    // deleted once answered, so it is read while it still exists.
    const stored: DelegationRecord[] = [];
    const leaderMls = {
      ...NO_KEYS,
      sendMessage: vi.fn(async () => {
        stored.push(...(await w.databases.storeFor('alice').list()));
        // Only the time is read from a sent frame here.
        return { receivedAt: 1234 } as never;
      }),
    };
    leader.server.listen();
    leader.server.register(frameHandoverExecutors(() => leaderMls));
    const follower = tab('F', w, { leader: false });
    const frame = new Uint8Array([7, 7, 7, 1]);

    const answer = await follower.delegate({
      kind: 'emit-frame',
      groupId: 'group-1',
      frame: await sealForHandover(frame),
      messageId: 'm-1',
      delivery: 'transport',
    });

    expect(answer).toEqual({ status: 'done', value: { receivedAt: 1234 } });
    expect(leaderMls.sendMessage).toHaveBeenCalledTimes(1);
    expect(leaderMls.sendMessage).toHaveBeenCalledWith('group-1', frame, 'm-1', DELIVERY.transport);
    // Nothing the member wrote rests in clear in the record the two tabs share.
    expect(stored).toHaveLength(1);
    expect(stored[0].op.kind).toBe('emit-frame');
    expect(JSON.stringify(stored[0])).not.toContain(toBase64(frame));
    const op = stored[0].op as Extract<DelegationRecord['op'], { kind: 'emit-frame' }>;
    expect(Object.keys(op.frame).sort()).toEqual(['cipherText', 'iv']);
    expect(op.frame.cipherText).not.toContain(toBase64(frame));
    expect(w.databases.ids()).toEqual([]);
  });

  it('a frame the leader cannot open (device key changed) is a typed answer, nothing sent, nothing said at error', async () => {
    const w = makeWorld();
    const leader = tab('L', w, { leader: true });
    const leaderMls = {
      ...NO_KEYS,
      sendMessage: vi.fn().mockResolvedValue({ receivedAt: 1 }),
    };
    leader.server.listen();
    leader.server.register(frameHandoverExecutors(() => leaderMls));
    const follower = tab('F', w, { leader: false });
    const sealed = await sealForHandover(new Uint8Array([1]));
    // The device key changed between the follower's seal and the leader's open.
    deviceKey.b64 = toBase64(crypto.getRandomValues(new Uint8Array(32)));

    const answer = await follower.delegate({
      kind: 'emit-frame',
      groupId: 'group-1',
      frame: sealed,
      delivery: 'visible',
    });

    expect(answer).toEqual({ status: 'done', value: { unopened: 'device-key-changed' } });
    expect(leaderMls.sendMessage).not.toHaveBeenCalled();
    expect(leader.lines.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('a leader that registered no frame executor answers not-delegable', async () => {
    const w = makeWorld();
    const leader = tab('L', w, { leader: true });
    leader.server.listen();
    leader.server.register({});
    const follower = tab('F', w, { leader: false });

    const answer = await follower.delegate({
      kind: 'note-missing-seeds',
      channelId: 'c',
      seeds: [{ sessionId: 's', senderId: 'u', reason: 'unreadable-row' }],
    });

    expect(answer).toEqual({ status: 'refused', reason: 'not-delegable' });
  });
});
