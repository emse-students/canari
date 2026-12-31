import type { StateRecordsAnswer, WorkspaceDetailDto } from '$lib/services/ChannelService';
import { flushMacrotask } from '../../../test/flush';
import {
  autoHealCommunityState,
  drainAutoHeals,
  queueAutoHeal,
  healCommunityState,
  healCandidateScopes,
  type StateHealDeps,
} from './stateHeal';
import type { StateWriteOutcome, StateWriteRequest } from './stateWriter';

let graineReady = true;
let runtimeUser = 'carol';
const ended = vi.hoisted(() => ({
  fn: null as ((userId: string, workspaceId: string) => void) | null,
}));
vi.mock('./stateWriter', async (original) => ({
  ...(await original<typeof import('./stateWriter')>()),
  setStateIntentEndedListener: (fn: typeof ended.fn) => {
    ended.fn = fn;
  },
}));
vi.mock('./runtime', () => ({
  isGraineReady: () => graineReady,
  requireGraineRuntime: () => ({ userId: runtimeUser }),
}));

let liveIntents: { workspaceId: string; intent?: { kind: string } }[] = [];
vi.mock('./stateIntentJournal', () => ({
  pendingStateIntents: () => liveIntents.map((i) => ({ intent: { kind: 'community' }, ...i })),
}));

/**
 * The mirrored heal: which scopes it seals, in which order, from which tab, and what it refuses to
 * seal (sealed-names, protocol section 6).
 */

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const S1 = '11111111-1c2d-4e7f-8a90-123456789abc';
const S2 = '22222222-1c2d-4e7f-8a90-123456789abc';
/** A held record; `based` defaults to a revision no scope's plaintext has passed (a current record). */
const row = (kind: string, channelId: string | null = null, based = 99) =>
  ({
    kind,
    channelId,
    workspaceId: WS,
    counter: 1,
    sessionId: `s-${kind}`,
    basedOnPlainRev: based,
  }) as never;

let answer: StateRecordsAnswer;
/** What the second read of the revisions answers (defaults to the first, unchanged). */
let afterAnswer: StateRecordsAnswer | null;
let reads: number;
let detail: WorkspaceDetailDto;
let leader: boolean;
let user: string | null;
let written: StateWriteRequest[];
let outcomes: (StateWriteOutcome | (() => Promise<StateWriteOutcome>))[];
let inFlight: number;
let maxInFlight: number;
/** Signed revisions by record kind or salon id; a scope absent here signed what its served column says. */
let signed: Record<string, number>;
/** The counter this device noted, by scope kind (absent = nothing noted). */
let noted: Map<string, number>;

/** What this device opened: each served row's signed revision (the column unless `signed` overrides). */
function openedOf(a: StateRecordsAnswer) {
  const rev = (key: string, col: unknown) => signed[key] ?? Number(col);
  const c = a.records.find((r) => r.kind === 'community');
  const ro = a.records.find((r) => r.kind === 'roles');
  return {
    community: c
      ? { name: 'x', slug: 'x', basedOnPlainRev: rev('community', c.basedOnPlainRev) }
      : null,
    roles: ro ? { labels: {}, basedOnPlainRev: rev('roles', ro.basedOnPlainRev) } : null,
    salons: new Map(
      a.records
        .filter((r) => r.kind === 'salon' && r.channelId)
        .map((r) => [
          r.channelId!.toLowerCase(),
          { name: 'x', basedOnPlainRev: rev(r.channelId!.toLowerCase(), r.basedOnPlainRev) },
        ])
    ),
    plainRevs: a.plainRevs,
  };
}

function deps(): StateHealDeps {
  return {
    api: {
      getStateRecords: async () => {
        reads++;
        return reads >= 2 && afterAnswer ? afterAnswer : answer;
      },
      getWorkspaceDetailById: async () => detail,
    },
    write: async (request) => {
      written.push(request);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const next = outcomes.shift() ?? 'confirmed';
        return typeof next === 'function' ? await next() : next;
      } finally {
        inFlight--;
      }
    },
    readOpened: async (_ws, served) => openedOf(served),
    notedCounter: (_user, _ws, scope) => noted.get(scope.kind) ?? 0,
    isLeader: () => leader,
    currentUser: () => user,
  };
}

beforeEach(() => {
  reads = 0;
  afterAnswer = null;
  leader = true;
  user = 'carol';
  runtimeUser = 'carol';
  liveIntents = [];
  written = [];
  outcomes = [];
  inFlight = 0;
  maxInFlight = 0;
  signed = {};
  noted = new Map();
  answer = {
    writerEnabled: true,
    records: [],
    plainRevs: { community: 2, roles: 1, salons: { [S2]: 5, [S1]: 3 } },
  };
  detail = {
    workspace: { name: 'BDE', slug: 'bde' } as never,
    channels: [
      { id: S1, workspaceId: WS, name: 'general' },
      { id: S2, workspaceId: WS, name: 'bureau' },
    ] as never,
    members: [],
    roles: [
      { id: 'r1', name: 'Administrateur', displayLabel: 'Chefs' },
      { id: 'r2', name: 'Membre', displayLabel: null },
    ],
  };
});

describe('which scopes are missing', () => {
  it('lists the community, the roles and every salon without a current record, in a fixed order', () => {
    expect(healCandidateScopes(WS, answer, openedOf(answer))).toEqual([
      { kind: 'community', workspaceId: WS },
      { kind: 'roles', workspaceId: WS },
      { kind: 'salon', channelId: S1 },
      { kind: 'salon', channelId: S2 },
    ]);
  });

  it('leaves out what already has a record, whoever wrote it', () => {
    answer.records = [row('community'), row('salon', S1)];
    expect(healCandidateScopes(WS, answer, openedOf(answer))).toEqual([
      { kind: 'roles', workspaceId: WS },
      { kind: 'salon', channelId: S2 },
    ]);
  });

  it('lists a scope whose record is BEHIND the plaintext revision, and only that (owner, 2026-12-30)', () => {
    // MUTATION: the old rule (any record excludes the scope) leaves the stale community out.
    answer.records = [
      row('community', null, 1),
      row('roles', null, 1),
      row('salon', S1, 2),
      row('salon', S2, 5),
    ];
    // community 1 < 2 behind; roles 1 = 1 current; S1 2 < 3 behind; S2 5 = 5 current.
    expect(healCandidateScopes(WS, answer, openedOf(answer))).toEqual([
      { kind: 'community', workspaceId: WS },
      { kind: 'salon', channelId: S1 },
    ]);
  });

  it('decides from the SIGNED revision: a served column lowered by the server heals nothing', () => {
    // MUTATION: reading the served column (1 < 2) lists a community whose signed revision is current.
    answer.records = [row('community', null, 1), row('roles'), row('salon', S1), row('salon', S2)];
    signed = { community: 2 };
    expect(healCandidateScopes(WS, answer, openedOf(answer))).toEqual([]);
  });

  it('leaves a record this device could not open alone', () => {
    answer.records = [row('community', null, 1), row('roles'), row('salon', S1), row('salon', S2)];
    expect(healCandidateScopes(WS, answer, null)).toEqual([]);
  });

  it('a fully sealed community has nothing missing', () => {
    answer.records = [row('community'), row('roles'), row('salon', S1), row('salon', S2)];
    expect(healCandidateScopes(WS, answer, openedOf(answer))).toEqual([]);
  });
});

describe('the heal', () => {
  it('seals every missing scope as MIRRORED, against the revision read, with the served plaintext', async () => {
    const report = await healCommunityState(WS, deps());
    expect(report).toEqual({ missing: 4, sealed: 4, skipped: 0, stoppedBecause: null });
    expect(written.map((w) => w.origin)).toEqual(['mirrored', 'mirrored', 'mirrored', 'mirrored']);
    expect(written.map((w) => [w.scope.kind, w.basedOnPlainRev, w.content])).toEqual([
      ['community', 2, { kind: 'community', name: 'BDE', slug: 'bde' }],
      ['roles', 1, { kind: 'roles', labels: { r1: 'Chefs' } }],
      ['salon', 3, { kind: 'salon', name: 'general' }],
      ['salon', 5, { kind: 'salon', name: 'bureau' }],
    ]);
  });

  it('is SEQUENTIAL: the next write starts only after the previous one ended', async () => {
    // MUTATION: a Promise.all over the scopes starts all four before the first is resolved.
    const gates: (() => void)[] = [];
    outcomes = Array.from(
      { length: 4 },
      () => () => new Promise<StateWriteOutcome>((r) => gates.push(() => r('confirmed')))
    );
    const run = healCommunityState(WS, deps());
    for (let i = 0; i < 4; i++) {
      await flushMacrotask();
      expect(gates).toHaveLength(i + 1);
      expect(written).toHaveLength(i + 1);
      gates[i]();
    }
    await run;
    expect(maxInFlight).toBe(1);
  });

  it('writes NOTHING from a follower tab', async () => {
    // MUTATION: dropping the leader check writes four records from a tab that must not.
    leader = false;
    expect(await healCommunityState(WS, deps())).toMatchObject({ stoppedBecause: 'not-leader' });
    expect(written).toEqual([]);
    expect(reads).toBe(0);
  });

  it('writes nothing while the server switch is off', async () => {
    answer.writerEnabled = false;
    expect(await healCommunityState(WS, deps())).toMatchObject({ stoppedBecause: 'writer-off' });
    expect(written).toEqual([]);
  });

  it('a community with no record gets exactly one per scope, and a second run adds none', async () => {
    await healCommunityState(WS, deps());
    expect(written).toHaveLength(4);
    // The server now holds them all: the list answer reports nothing missing, so nothing is written.
    answer.records = [row('community'), row('roles'), row('salon', S1), row('salon', S2)];
    reads = 0;
    written = [];
    expect(await healCommunityState(WS, deps())).toEqual({
      missing: 0,
      sealed: 0,
      skipped: 0,
      stoppedBecause: null,
    });
    expect(written).toEqual([]);
  });

  it('re-seals a record behind the plaintext as mirrored, against the revision read', async () => {
    answer.records = [row('community', null, 1), row('roles'), row('salon', S1), row('salon', S2)];
    const report = await healCommunityState(WS, deps());
    expect(report).toEqual({ missing: 1, sealed: 1, skipped: 0, stoppedBecause: null });
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      origin: 'mirrored',
      basedOnPlainRev: 2,
      content: { kind: 'community', name: 'BDE', slug: 'bde' },
    });
  });

  it('skips a stale scope that an authored write brought current while the plaintext was read', async () => {
    answer.records = [row('community', null, 1), row('roles'), row('salon', S1), row('salon', S2)];
    // An authored write seals under a NEW session, so the record the second read serves is another one.
    afterAnswer = {
      ...answer,
      records: [
        { ...(row('community', null, 2) as object), sessionId: 's-community-2' } as never,
        ...answer.records.slice(1),
      ],
    };
    const report = await healCommunityState(WS, deps());
    expect(written).toEqual([]);
    expect(report).toEqual({ missing: 1, sealed: 0, skipped: 1, stoppedBecause: null });
  });

  it('leaves alone a scope whose row the server OMITTED while this device noted one (accused)', async () => {
    // MUTATION: without the noted-counter check the omitted community row is re-sealed as mirrored.
    answer.records = [row('roles'), row('salon', S1), row('salon', S2)];
    noted = new Map([['community', 3]]);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = await healCommunityState(WS, deps());
    expect(written).toEqual([]);
    expect(report.missing).toBe(0);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('ACCUSATION'));
    error.mockRestore();
  });

  it('heals a scope the server serves as an erased TOMBSTONE even when this device noted a record', async () => {
    // MUTATION: ignoring the tombstone turns an honestly erased scope into an accusation, never healed.
    answer.records = [row('roles'), row('salon', S1), row('salon', S2)];
    answer.erasedScopes = [{ kind: 'community', channelId: null, counter: 6 }];
    noted = new Map([['community', 3]]);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = await healCommunityState(WS, deps());
    expect(report.sealed).toBe(1);
    expect(written).toHaveLength(1);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('treats a tombstone BELOW the counter this device noted as a lie: accused, not healed', async () => {
    // MUTATION: trusting any tombstone heals a scope the server pretends was erased.
    // The roles scope: the accusation is once per session and scope, the community was used above.
    answer.records = [row('community'), row('salon', S1), row('salon', S2)];
    answer.erasedScopes = [{ kind: 'roles', channelId: null, counter: 2 }];
    noted = new Map([['roles', 3]]);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await healCommunityState(WS, deps());
    expect(written).toEqual([]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('ACCUSATION'));
    error.mockRestore();
  });

  it('never touches a scope that already holds a record', async () => {
    // MUTATION: walking every scope instead of the missing ones re-seals the authored record.
    answer.records = [row('community'), row('salon', S1)];
    await healCommunityState(WS, deps());
    expect(written.map((w) => w.scope.kind)).toEqual(['roles', 'salon']);
    expect((written[1].scope as { channelId: string }).channelId).toBe(S2);
  });

  it('skips a scope whose revision moved while the plaintext was read, and one that got a record', async () => {
    // MUTATION: sealing against the first revision regardless seals a name under a revision that names another text.
    afterAnswer = {
      ...answer,
      records: [row('roles')],
      plainRevs: { community: 3, roles: 1, salons: { [S1]: 3, [S2]: 5 } },
    };
    const report = await healCommunityState(WS, deps());
    expect(written.map((w) => w.scope.kind)).toEqual(['salon', 'salon']);
    expect(report).toEqual({ missing: 4, sealed: 2, skipped: 2, stoppedBecause: null });
  });

  it('skips a salon the plaintext read does not list, and logs it', async () => {
    detail.channels = detail.channels.filter((c) => c.id !== S2);
    const report = await healCommunityState(WS, deps());
    expect(written.map((w) => w.scope.kind)).toEqual(['community', 'roles', 'salon']);
    expect(report).toMatchObject({ sealed: 3, skipped: 1 });
  });

  it('stops at the first failure that the next scope would share, and reports what was sealed', async () => {
    outcomes = ['confirmed', 'key-group-unavailable'];
    const report = await healCommunityState(WS, deps());
    expect(written).toHaveLength(2);
    expect(report).toEqual({
      missing: 4,
      sealed: 1,
      skipped: 3,
      stoppedBecause: 'key-group-unavailable',
    });
  });

  it('a refusal of one scope (an authored record appeared) leaves the others to go on', async () => {
    outcomes = ['refused', 'already-sealed'];
    const report = await healCommunityState(WS, deps());
    expect(written).toHaveLength(4);
    expect(report).toEqual({ missing: 4, sealed: 2, skipped: 2, stoppedBecause: null });
  });

  it('is one flight per community: a second call joins the running one', async () => {
    let release: () => void = () => undefined;
    outcomes = [() => new Promise<StateWriteOutcome>((r) => (release = () => r('confirmed')))];
    const first = healCommunityState(WS, deps());
    const second = healCommunityState(WS, deps());
    await flushMacrotask();
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(written).toHaveLength(4);
  });

  it('never rejects: a failed read ends the run, logged', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = deps();
    failing.api.getWorkspaceDetailById = async () => {
      throw new Error('offline');
    };
    expect(await healCommunityState(WS, failing)).toMatchObject({ stoppedBecause: 'retry-later' });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('the heal failed'));
    error.mockRestore();
  });
});

describe('the automatic trigger', () => {
  it('runs the heal once per account and community, then answers null', async () => {
    // MUTATION: without the walked set every listing of the community runs the heal again.
    graineReady = true;
    const first = await autoHealCommunityState('11111111-0000-4000-8000-000000000001', deps());
    expect(first).toMatchObject({ sealed: 4 });
    reads = 0;
    expect(await autoHealCommunityState('11111111-0000-4000-8000-000000000001', deps())).toBeNull();
    expect(reads).toBe(0);
  });

  it('waits for the Graine runtime and does not count that as a run', async () => {
    graineReady = false;
    const ws = '11111111-0000-4000-8000-000000000002';
    expect(await autoHealCommunityState(ws, deps())).toBeNull();
    expect(reads).toBe(0);
    graineReady = true;
    expect(await autoHealCommunityState(ws, deps())).toMatchObject({ sealed: 4 });
  });

  it('is retried by a later listing when it stopped for a reason that may pass', async () => {
    const ws = '11111111-0000-4000-8000-000000000003';
    leader = false;
    expect(await autoHealCommunityState(ws, deps())).toMatchObject({
      stoppedBecause: 'not-leader',
    });
    leader = true;
    expect(await autoHealCommunityState(ws, deps())).toMatchObject({ sealed: 4 });
  });

  it('a stopped run is retried by the next listing even when the switch was off (a rollout needs no restart)', async () => {
    const ws = '11111111-0000-4000-8000-000000000004';
    answer.writerEnabled = false;
    expect(await autoHealCommunityState(ws, deps())).toMatchObject({
      stoppedBecause: 'writer-off',
    });
    answer.writerEnabled = true;
    expect(await autoHealCommunityState(ws, deps())).toMatchObject({ sealed: 4 });
  });

  it('keeps its mark while the writer holds an unended intent: the resume owns that retry', async () => {
    // MUTATION: forgetting the mark regardless re-runs the heal beside the resume.
    const ws = '11111111-0000-4000-8000-000000000005';
    outcomes = ['retry-later'];
    liveIntents = [{ workspaceId: ws }];
    expect(await autoHealCommunityState(ws, deps())).toMatchObject({
      stoppedBecause: 'retry-later',
    });
    reads = 0;
    expect(await autoHealCommunityState(ws, deps())).toBeNull();
    expect(reads).toBe(0);
  });
});

describe('a nickname intent is not the names heal to wait for', () => {
  it('a stuck nickname intent does not stop the names heal', async () => {
    // MUTATION: counting nickname intents keeps the mark and the community's names are never healed.
    const ws = '11111111-0000-4000-8000-0000000000e1';
    outcomes = ['retry-later'];
    liveIntents = [{ workspaceId: ws, intent: { kind: 'nickname' } }];
    expect(await autoHealCommunityState(ws, deps())).toMatchObject({
      stoppedBecause: 'retry-later',
    });
    outcomes = [];
    liveIntents = [];
    expect(await autoHealCommunityState(ws, deps())).toMatchObject({ sealed: 4 });
  });
});

describe('the queue of the automatic heal', () => {
  it('heals the queued communities one after the other, device-wide, and only when drained', async () => {
    // MUTATION: starting each community's heal at its own listing runs two at once.
    const one = '11111111-0000-4000-8000-0000000000a1';
    const two = '11111111-0000-4000-8000-0000000000a2';
    queueAutoHeal(one);
    queueAutoHeal(two);
    expect(written).toEqual([]);
    const gates: (() => void)[] = [];
    outcomes = Array.from(
      { length: 8 },
      () => () => new Promise<StateWriteOutcome>((r) => gates.push(() => r('confirmed')))
    );
    const first = drainAutoHeals(deps());
    expect(drainAutoHeals(deps())).toBe(first);
    for (let i = 0; i < 8; i++) {
      await flushMacrotask();
      expect(maxInFlight).toBe(1);
      expect(gates).toHaveLength(i + 1);
      gates[i]();
    }
    await first;
    expect(written.map((w) => w.workspaceId).filter((w, i, all) => all.indexOf(w) === i)).toEqual([
      one,
      two,
    ]);
  });
});

describe('an account switch in the middle of a run', () => {
  it('stops before the next scope is signed as the other user', async () => {
    // MUTATION: without the check the remaining scopes are written under the new account.
    outcomes = [
      () => {
        user = 'mallory';
        return Promise.resolve('confirmed' as StateWriteOutcome);
      },
    ];
    const report = await healCommunityState(WS, deps());
    expect(written).toHaveLength(1);
    expect(report).toMatchObject({ sealed: 1, stoppedBecause: 'retry-later' });
  });
});

describe('the queue belongs to an account', () => {
  const ws = '11111111-0000-4000-8000-0000000000b1';

  it('skips, with an accusation, a community queued under another account', async () => {
    // MUTATION: draining without the account check heals as the account that did not queue it.
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    queueAutoHeal(ws);
    runtimeUser = 'dave';
    await drainAutoHeals(deps());
    expect(written).toEqual([]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('another account'));
    error.mockRestore();
  });

  it('drops the entries of another account when a new one is queued', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    queueAutoHeal('11111111-0000-4000-8000-0000000000b2');
    runtimeUser = 'erin';
    queueAutoHeal(ws);
    await drainAutoHeals(deps());
    expect(new Set(written.map((w) => w.workspaceId))).toEqual(new Set([ws]));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('another account is dropped'));
    warn.mockRestore();
  });
});

describe('the drain loop', () => {
  it('a community queued while it runs is taken by the same flight', async () => {
    const one = '11111111-0000-4000-8000-0000000000c1';
    const two = '11111111-0000-4000-8000-0000000000c2';
    const gates: (() => void)[] = [];
    outcomes = Array.from(
      { length: 8 },
      () => () => new Promise<StateWriteOutcome>((r) => gates.push(() => r('confirmed')))
    );
    queueAutoHeal(one);
    const run = drainAutoHeals(deps());
    await flushMacrotask();
    queueAutoHeal(two);
    expect(drainAutoHeals(deps())).toBe(run);
    for (let i = 0; i < 8; i++) {
      await flushMacrotask();
      gates[i]();
    }
    await run;
    expect(new Set(written.map((w) => w.workspaceId))).toEqual(new Set([one, two]));
  });

  it('a community queued right after an EMPTY drain starts a new flight, not a finished one', async () => {
    // MUTATION: clearing the flight in a .finally leaves a window where this joins the finished promise.
    const ws = '11111111-0000-4000-8000-0000000000c3';
    const empty = drainAutoHeals(deps());
    queueAutoHeal(ws);
    const next = drainAutoHeals(deps());
    expect(next).not.toBe(empty);
    await next;
    expect(new Set(written.map((w) => w.workspaceId))).toEqual(new Set([ws]));
  });
});

describe('the resume ends a write the heal was waiting for', () => {
  it("frees the walk mark, so the next listing seals the community's other scopes", async () => {
    // MUTATION: without the listener the mark stays for ever and the other scopes are never walked.
    const ws = '11111111-0000-4000-8000-0000000000d1';
    outcomes = ['retry-later'];
    liveIntents = [{ workspaceId: ws }];
    await autoHealCommunityState(ws, deps());
    reads = 0;
    expect(await autoHealCommunityState(ws, deps())).toBeNull();
    liveIntents = [];
    ended.fn?.('carol', ws);
    expect(await autoHealCommunityState(ws, deps())).toMatchObject({ sealed: 4 });
  });
});

describe('the account the writes are decided for', () => {
  it('every write carries it, so the writer can refuse another account', async () => {
    await healCommunityState(WS, deps());
    expect(written.every((w) => w.expectedUserId === 'carol')).toBe(true);
  });

  it('no signed-in account: nothing is read, nothing is sealed', async () => {
    user = null;
    expect(await healCommunityState(WS, deps())).toMatchObject({ stoppedBecause: 'retry-later' });
    expect(written).toEqual([]);
  });
});
