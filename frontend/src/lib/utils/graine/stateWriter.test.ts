// @vitest-environment happy-dom
import { webCryptoEngine } from '$lib/crypto/graineV2.testEngine';
import type { StoredGraineSession } from '$lib/db/types';
import { StateRecordRefusal, type StateRecordsAnswer } from '$lib/services/ChannelService';
import { fromBase64 } from '$lib/utils/hex';
import { openStateRecord } from './stateRecord';
import { stateChannelIdOf } from './stateScope';
import { noteOpenedStateSession, notedStateCounter } from './stateSeedNotes';
import { pendingStateIntents } from './stateIntentJournal';
import {
  createStateWriteExecutors,
  resumeStateWrites,
  writeStateRecord,
  type StateWriterDeps,
} from './stateWriter';

/**
 * The writer of a sealed state record: the order of its steps, what survives a crash, and the proof
 * that what it PUTs opens (sealed-names, slice E1b, design section 5 and 10).
 */

const calls: string[] = [];
vi.mock('$lib/mls-client/frameFromAnyTab', () => ({
  sealForHandover: async (b: Uint8Array) => ({ iv: 'iv', cipherText: new TextDecoder().decode(b) }),
  openHandedOver: async (s: { cipherText: string }) => new TextEncoder().encode(s.cipherText),
}));
vi.mock('./seedDistribution', () => ({
  readDistributionEpoch: () => ({ epoch: 3 }),
  readKeyGroupRun: async () => ({ runId: 'run1', epochFingerprint: 'fp', epoch: 3 }),
  distributeGraineSeed: vi.fn(async () => {
    calls.push('distribute');
    return { groupId: 'g1', protoB64: 'AAAA' };
  }),
}));
vi.mock('./endorseSession', () => ({
  endorseNewSession: async () => {
    const { secret, publicKey } = await webCryptoEngine.newSessionKeyPair();
    const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
    return {
      minterDeviceId: 'dev1',
      signingPublicKeyB64: b64(publicKey),
      endorsementB64: 'AA==',
      signingSecretKeyB64: b64(secret),
    };
  },
}));
vi.mock('./graineMirror', () => ({
  mirrorGraineSeed: vi.fn(),
  forgetGraineMirroredSessions: vi.fn(),
  forgetGraineChannelMirror: vi.fn(),
}));

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const REC = stateChannelIdOf({ kind: 'community', workspaceId: WS });
const scope = { kind: 'community', workspaceId: WS } as const;
const request = {
  workspaceId: WS,
  scope,
  content: { kind: 'community', name: 'BDE', slug: 'bde' } as const,
  basedOnPlainRev: 4,
};

let sessions: Map<string, StoredGraineSession>;
let answer: StateRecordsAnswer;
let putBodies: Parameters<StateWriterDeps['api']['putStateRecord']>[1][];
let leader: boolean;
let confirmFails: (() => unknown) | null;
let distributeFails: boolean;
let deleteFails: boolean;
let onDistribute: (() => void) | null;
/** An erased tombstone's counter: a PUT at or below it is refused as stale, with the floor named. */
let tombstoneFloor: number | null;
/** A refusal the next PUT answers with, once (a typed 409 of the server). */
let putRefusal: StateRecordRefusal | null;
/** The revision the held community record SIGNED; null = the served column's value (honest server). */
let signedRev: number | null | 'unopened';

function deps(): StateWriterDeps {
  return {
    userId: 'carol',
    mls: { graineSignatureEngine: () => webCryptoEngine } as never,
    storage: {
      saveGraineSession: async (s: StoredGraineSession) => {
        calls.push('save');
        sessions.set(s.sessionId, s);
      },
      getGraineSession: async (id: string) => sessions.get(id) ?? null,
      getGraineSessions: async (channelId: string) =>
        [...sessions.values()].filter((s) => s.channelId === channelId),
      deleteGraineSessions: async (ids: readonly string[]) => {
        if (deleteFails) throw new Error('disk');
        calls.push(`delete:${ids.join(',')}`);
        ids.forEach((id) => sessions.delete(id));
        return ids.length;
      },
    } as never,
    deviceKey: () => 'key',
    api: {
      getStateRecords: async () => answer,
      putStateRecord: async (_ws, body) => {
        calls.push('put');
        if (putRefusal) throw putRefusal;
        if (tombstoneFloor !== null && body.counter <= tombstoneFloor) {
          throw new StateRecordRefusal(
            409,
            'sealed_state_counter_stale',
            '{}',
            null,
            tombstoneFloor
          );
        }
        putBodies.push(body);
        answer.myPending?.push({
          kind: body.kind,
          channelId: body.channelId ?? null,
          counter: body.counter,
          sessionId: body.sessionId,
        });
      },
      confirmStateRecord: async () => {
        calls.push('confirm');
        if (confirmFails) throw confirmFails();
      },
    },
    isLeader: () => leader,
    readOpened: async () => {
      const held = answer.records.find((r) => r.kind === 'community');
      if (!held || signedRev === 'unopened') return null;
      return {
        community: {
          name: 'x',
          slug: 'x',
          basedOnPlainRev: signedRev ?? Number(held.basedOnPlainRev),
        },
        roles: null,
        salons: new Map(),
        plainRevs: answer.plainRevs,
      };
    },
    now: () => 1_800_000_000_000,
  };
}

beforeEach(async () => {
  localStorage.clear();
  calls.length = 0;
  sessions = new Map();
  putBodies = [];
  leader = true;
  confirmFails = null;
  distributeFails = false;
  deleteFails = false;
  onDistribute = null;
  tombstoneFloor = null;
  signedRev = null;
  putRefusal = null;
  answer = {
    writerEnabled: true,
    records: [],
    plainRevs: { community: 4, roles: 0, salons: {} },
  };
  const mod = await import('./seedDistribution');
  vi.mocked(mod.distributeGraineSeed).mockImplementation(async () => {
    calls.push('distribute');
    onDistribute?.();
    if (distributeFails) throw new Error('network down');
    return { groupId: 'g1', protoB64: 'AAAA' };
  });
});

describe('writing a state record', () => {
  it('puts, distributes, confirms in that order, and what it puts opens', async () => {
    expect(await writeStateRecord(request, deps())).toBe('confirmed');
    expect(calls.filter((c) => ['put', 'distribute', 'confirm'].includes(c))).toEqual([
      'put',
      'distribute',
      'confirm',
    ]);
    const put = putBodies[0];
    expect(put).toMatchObject({ kind: 'community', counter: 1, basedOnPlainRev: 4 });
    const session = sessions.get(put.sessionId)!;
    const opened = await openStateRecord({
      scope,
      counter: put.counter,
      sessionId: put.sessionId,
      minterUserId: 'carol',
      seed: fromBase64(session.seedB64),
      signingPublicKey: fromBase64(session.v2!.signingPublicKeyB64),
      sealed: { nonce: put.nonce, ciphertext: put.ciphertext, signature: put.signature },
      engine: webCryptoEngine,
    });
    expect(opened).toEqual({
      content: { kind: 'community', name: 'BDE', slug: 'bde' },
      origin: 'authored',
      basedOnPlainRev: 4,
    });
  });

  it('drops the signing secret at confirmation and notes the session it now reads from', async () => {
    await writeStateRecord(request, deps());
    const [session] = [...sessions.values()];
    expect(session.v2?.signingSecretKeyB64).toBeUndefined();
    expect(notedStateCounter('carol', WS, REC)).toBe(1);
    expect(pendingStateIntents('carol')).toEqual([]);
  });

  it('keeps the signing secret while the write is unconfirmed', async () => {
    distributeFails = true;
    expect(await writeStateRecord(request, deps())).toBe('retry-later');
    const [session] = [...sessions.values()];
    expect(session.v2?.signingSecretKeyB64).toBeTruthy();
  });

  it('takes max(server counter, its own memory) + 1', async () => {
    noteOpenedStateSession('carol', WS, REC, { counter: 40, sessionId: 'mine' });
    answer.records = [{ kind: 'community', counter: 7, sessionId: 'x' } as never];
    await writeStateRecord(request, deps());
    expect(putBodies[0].counter).toBe(41);
  });

  it('deletes the older state seed only AFTER the confirm', async () => {
    sessions.set('old', {
      workspaceId: WS,
      channelId: REC,
      sessionId: 'old',
      senderId: 'carol',
      seedB64: 'AA==',
      firstIndex: 1,
      createdAt: 1,
    });
    noteOpenedStateSession('carol', WS, REC, { counter: 1, sessionId: 'old' });
    await writeStateRecord(request, deps());
    expect(calls.indexOf('confirm')).toBeGreaterThan(-1);
    expect(calls.indexOf('delete:old')).toBeGreaterThan(calls.indexOf('confirm'));
    expect(sessions.has('old')).toBe(false);
  });

  it('writes nothing when the server switch is off, and nothing when not the leader', async () => {
    answer.writerEnabled = false;
    expect(await writeStateRecord(request, deps())).toBe('writer-off');
    leader = false;
    expect(await writeStateRecord(request, deps())).toBe('not-leader');
    expect(calls).toEqual([]);
    expect(sessions.size).toBe(0);
  });

  it("the leader half of a follower's handover runs the write to its PUT", async () => {
    const executors = createStateWriteExecutors(deps);
    const answer = await executors['write-state-record'](
      {
        kind: 'write-state-record',
        request: { iv: 'iv', cipherText: JSON.stringify(request) },
      },
      undefined
    );
    expect(answer).toEqual({ outcome: 'confirmed' });
    expect(putBodies).toHaveLength(1);
    expect(calls).toContain('confirm');
  });

  it('lets nothing leave when the journal cannot be written', async () => {
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(await writeStateRecord(request, deps())).toBe('retry-later');
    spy.mockRestore();
    expect(calls).not.toContain('put');
    expect(sessions.size).toBe(0);
  });
});

describe('the account a write was decided for', () => {
  it('refuses when the runtime resolved later belongs to another account', async () => {
    // MUTATION: without the check the write is sealed and signed as the other user.
    expect(await writeStateRecord({ ...request, expectedUserId: 'mallory' }, deps())).toBe(
      'refused'
    );
    expect(calls).toEqual([]);
    expect(sessions.size).toBe(0);
  });

  it('goes through for the same account', async () => {
    expect(await writeStateRecord({ ...request, expectedUserId: 'carol' }, deps())).toBe(
      'confirmed'
    );
  });
});

describe('a mirrored write (the heal)', () => {
  it('puts it labelled mirrored, and the sealed body says so too', async () => {
    // MUTATION: a writer that hardcodes `authored` sends the wrong hint and seals the wrong origin.
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe('confirmed');
    const put = putBodies[0];
    expect(put.originHint).toBe('mirrored');
    const session = sessions.get(put.sessionId)!;
    const opened = await openStateRecord({
      scope,
      counter: put.counter,
      sessionId: put.sessionId,
      minterUserId: 'carol',
      seed: fromBase64(session.seedB64),
      signingPublicKey: fromBase64(session.v2!.signingPublicKeyB64),
      sealed: { nonce: put.nonce, ciphertext: put.ciphertext, signature: put.signature },
      engine: webCryptoEngine,
    });
    expect(opened.origin).toBe('mirrored');
  });

  it('is skipped, nothing sent, when the server already holds a record current against the plaintext', async () => {
    // MUTATION: without the check a mirrored write replaces the record that is there.
    answer.records = [
      { kind: 'community', counter: 3, sessionId: 'x', basedOnPlainRev: 4 } as never,
    ];
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe(
      'already-sealed'
    );
    expect(calls).toEqual([]);
    expect(sessions.size).toBe(0);
  });

  it('is written, above the held counter, when the held record is BEHIND the plaintext (owner, 2026-12-30)', async () => {
    // MUTATION: a skip on ANY held record (the old rule) answers already-sealed and sends nothing.
    answer.records = [
      {
        kind: 'community',
        counter: 3,
        sessionId: 'x',
        basedOnPlainRev: 3,
        originHint: 'authored',
      } as never,
    ];
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe('confirmed');
    expect(putBodies[0]).toMatchObject({
      originHint: 'mirrored',
      counter: 4,
      basedOnPlainRev: 4,
    });
  });

  it('trusts the SIGNED revision, not a served column a server lowered (owner, 2026-12-30)', async () => {
    // MUTATION: deciding from the served column (3 < 4) re-seals a record that signed revision 4.
    answer.records = [
      { kind: 'community', counter: 3, sessionId: 'x', basedOnPlainRev: 3 } as never,
    ];
    signedRev = 4;
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe(
      'already-sealed'
    );
    expect(calls).toEqual([]);
  });

  it('refuses to seal over a row the server OMITTED while this device noted one (accused)', async () => {
    // MUTATION: without the noted-counter check the omitted row is re-sealed as mirrored.
    answer.records = [];
    noteOpenedStateSession('carol', request.workspaceId, stateChannelIdOf(scope), {
      counter: 3,
      sessionId: 'x',
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe('refused');
    expect(calls).toEqual([]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('ACCUSATION'));
    error.mockRestore();
  });

  it('seals a scope the server serves as an erased TOMBSTONE, even when this device noted a record', async () => {
    // MUTATION: ignoring the tombstone refuses (and accuses) an honestly erased scope for ever.
    answer.records = [];
    // The server refuses a PUT at or below the tombstone's floor: the write must start ABOVE it, once.
    answer.erasedScopes = [{ kind: 'community', channelId: null, counter: 5 }];
    tombstoneFloor = 5;
    noteOpenedStateSession('carol', request.workspaceId, stateChannelIdOf(scope), {
      counter: 3,
      sessionId: 'x',
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe('confirmed');
    // MUTATION: a floor without the tombstone counter sends counter 4, is refused, and retries.
    expect(calls.filter((c) => c === 'put')).toHaveLength(1);
    expect(putBodies[0].counter).toBe(6);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('refuses a tombstone BELOW the counter this device noted (a provable lie)', async () => {
    answer.records = [];
    answer.erasedScopes = [{ kind: 'community', channelId: null, counter: 2 }];
    noteOpenedStateSession('carol', request.workspaceId, stateChannelIdOf(scope), {
      counter: 3,
      sessionId: 'x',
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe('refused');
    expect(calls).toEqual([]);
    error.mockRestore();
  });

  it('leaves a held record it could not open alone', async () => {
    answer.records = [
      { kind: 'community', counter: 3, sessionId: 'x', basedOnPlainRev: 1 } as never,
    ];
    signedRev = 'unopened';
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe(
      'already-sealed'
    );
    expect(calls).toEqual([]);
  });

  it('an authored write still goes over a held record (only the heal defers)', async () => {
    answer.records = [
      { kind: 'community', counter: 3, sessionId: 'x', basedOnPlainRev: 4 } as never,
    ];
    expect(await writeStateRecord(request, deps())).toBe('confirmed');
    expect(putBodies[0]).toMatchObject({ originHint: 'authored', counter: 4 });
  });
});

describe('the older of two racing renames', () => {
  it('ends lost at INFO, with no warning, when a newer pending revision holds the scope', async () => {
    // MUTATION: without the typed code the refusal is thrown and the write ends at warn level.
    putRefusal = new StateRecordRefusal(409, 'sealed_state_superseded_pending', '{}', null, null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(await writeStateRecord(request, deps())).toBe('lost');
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('a newer rename holds the pending row')
    );
    warn.mockRestore();
    info.mockRestore();
  });
});

describe('a record erased to a tombstone', () => {
  it('is written again ABOVE the floor the 409 names, once, and then confirmed', async () => {
    // MUTATION: without the floor the write ends lost at counter 1 for ever.
    tombstoneFloor = 7;
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe('confirmed');
    expect(calls.filter((c) => c === 'put')).toHaveLength(2);
    expect(putBodies.map((b) => b.counter)).toEqual([8]);
    expect(pendingStateIntents('carol')).toEqual([]);
  });

  it('a second refusal is a real one: no loop', async () => {
    tombstoneFloor = 1_000_000;
    // The floor named is above what the retry sends only if the server moved again: here it is named
    // once and the retry (floor + 1) clears it, so force the refusal to repeat.
    const repeating = deps();
    repeating.api.putStateRecord = async (_ws, body) => {
      putBodies.push(body);
      throw new StateRecordRefusal(409, 'sealed_state_counter_stale', '{}', null, 5);
    };
    expect(await writeStateRecord(request, repeating)).toBe('lost');
    expect(putBodies).toHaveLength(2); // the first attempt and ONE retry above the floor
  });
});

describe('a floor never outlives the refusal that named it', () => {
  it('a hostile floor far above what this device knows is ignored: one attempt, lost', async () => {
    // MUTATION: accepting any named floor lets a server pin a scope at 2^32.
    tombstoneFloor = 4_000_000_000;
    expect(await writeStateRecord(request, deps())).toBe('lost');
    expect(calls.filter((c) => c === 'put')).toHaveLength(1);
  });

  it('a later write that is lost for another reason is never retried above an old floor', async () => {
    // MUTATION: a floor kept in a side map would make this second write retry over the winner.
    tombstoneFloor = 7;
    expect(await writeStateRecord(request, deps())).toBe('confirmed');
    tombstoneFloor = null;
    putBodies.length = 0;
    confirmFails = () =>
      new StateRecordRefusal(409, 'sealed_state_not_pending', '{}', 'another-session');
    expect(await writeStateRecord(request, deps())).toBe('lost');
    expect(putBodies).toHaveLength(1);
  });
});

describe('a crash and a lost response', () => {
  it('resumes after the PUT without putting again, and ends confirmed', async () => {
    distributeFails = true;
    await writeStateRecord(request, deps());
    expect(pendingStateIntents('carol')[0].intent.phase).toBe('put');
    distributeFails = false;
    calls.length = 0;
    expect(await resumeStateWrites(deps())).toBe(1);
    expect(calls.filter((c) => c === 'put')).toEqual([]);
    expect(calls).toContain('confirm');
    expect(pendingStateIntents('carol')).toEqual([]);
  });

  it('counts a lost confirm response as a win when the row is its own session', async () => {
    confirmFails = () => {
      const sid = putBodies[0].sessionId;
      return new StateRecordRefusal(409, 'sealed_state_not_pending', '{}', sid);
    };
    expect(await writeStateRecord(request, deps())).toBe('won-by-a-lost-response');
    expect(pendingStateIntents('carol')).toEqual([]);
    expect(notedStateCounter('carol', WS, REC)).toBe(1);
  });

  it('ends without confirming when another writer replaced its pending row', async () => {
    confirmFails = () =>
      new StateRecordRefusal(409, 'sealed_state_not_pending', '{}', 'someone-else');
    expect(await writeStateRecord(request, deps())).toBe('lost');
    expect(pendingStateIntents('carol')).toEqual([]);
    expect(sessions.size).toBe(0);
    expect(notedStateCounter('carol', WS, REC)).toBe(0);
  });

  it.each(['put', 'confirm'])(
    'keeps the intent on a 401 at the %s: the session is to renew',
    async (step) => {
      const expired = new StateRecordRefusal(401, null, '{}', null);
      if (step === 'put') putRefusal = expired;
      else confirmFails = () => expired;
      // MUTATION: counting 401 as a refusal ends the intent and drops its session.
      expect(await writeStateRecord(request, deps())).toBe('retry-later');
      expect(pendingStateIntents('carol')).toHaveLength(1);
      expect(sessions.size).toBe(1);
    }
  );

  it('keeps the intent on a transport failure of the confirm', async () => {
    confirmFails = () => new Error('offline');
    expect(await writeStateRecord(request, deps())).toBe('retry-later');
    expect(pendingStateIntents('carol')[0].intent.phase).toBe('distributed');
  });
});

describe('what the sealed record is sealed against', () => {
  it('seals the content and the revision the gesture carries, not a revision read afterwards', async () => {
    // The server's revision has moved on to 9 since this gesture's write produced revision 1.
    answer.plainRevs = { community: 9, roles: 9, salons: {} };
    await writeStateRecord({ ...request, basedOnPlainRev: 1 }, deps());
    expect(putBodies[0].basedOnPlainRev).toBe(1);
  });

  it('two racing gestures: the older one is refused at the confirm, the newer one is the record', async () => {
    const serverRev = 2;
    const confirmed: string[] = [];
    const d = deps();
    d.api.confirmStateRecord = async () => {
      calls.push('confirm');
      const last = putBodies[putBodies.length - 1];
      // The server refuses a pending row whose revision is below the plaintext's.
      if (last.basedOnPlainRev < serverRev) {
        throw new StateRecordRefusal(409, 'sealed_state_plain_moved', '{}', null);
      }
      confirmed.push(last.sessionId);
    };
    const a = writeStateRecord(
      { ...request, content: { kind: 'community', name: 'a', slug: 'a' }, basedOnPlainRev: 1 },
      d
    );
    const b = writeStateRecord(
      { ...request, content: { kind: 'community', name: 'b', slug: 'b' }, basedOnPlainRev: 2 },
      d
    );
    expect(await a).toBe('lost');
    expect(await b).toBe('confirmed');
    expect(confirmed).toEqual([putBodies[1].sessionId]);
    expect(pendingStateIntents('carol')).toEqual([]);
  });
});

describe('an unended write is never overwritten', () => {
  it('a retry-later intent is resumed first, and a new gesture does not mint a second session', async () => {
    confirmFails = () => new Error('offline');
    expect(await writeStateRecord(request, deps())).toBe('retry-later');
    const first = pendingStateIntents('carol')[0].intent.sessionId;
    const sessionsBefore = sessions.size;
    // Still offline: the resume cannot end the intent, so the new write must not start.
    const outcome = await writeStateRecord(
      { ...request, content: { kind: 'community', name: 'B', slug: 'b' }, basedOnPlainRev: 5 },
      deps()
    );
    // The writer says WHICH retry: an earlier write is unended (this one was not started).
    expect(outcome).toBe('earlier-unended');
    expect(pendingStateIntents('carol')).toHaveLength(1);
    expect(pendingStateIntents('carol')[0].intent.sessionId).toBe(first);
    expect(sessions.size).toBe(sessionsBefore);
    // Back online: the old write finishes, and nothing is left with a signing secret.
    confirmFails = null;
    await resumeStateWrites(deps());
    expect(pendingStateIntents('carol')).toEqual([]);
    expect([...sessions.values()].some((s) => s.v2?.signingSecretKeyB64)).toBe(false);
  });
});

describe('concurrent resumes and the switch going off', () => {
  it('two resumes fired together are one run (single-flight): the intent is confirmed once', async () => {
    confirmFails = () => new Error('offline');
    expect(await writeStateRecord(request, deps())).toBe('retry-later');
    confirmFails = null;
    calls.length = 0;
    const [a, b] = await Promise.all([resumeStateWrites(deps()), resumeStateWrites(deps())]);
    expect(a).toBe(1);
    expect(b).toBe(1);
    expect(calls.filter((c) => c === 'confirm')).toHaveLength(1);
    expect(pendingStateIntents('carol')).toEqual([]);
  });

  it('a resume racing a new gesture never orphans a session or its signing secret', async () => {
    confirmFails = () => new Error('offline');
    await writeStateRecord(request, deps());
    confirmFails = null;
    const d = deps();
    await Promise.all([
      resumeStateWrites(d),
      writeStateRecord(
        { ...request, content: { kind: 'community', name: 'B', slug: 'b' }, basedOnPlainRev: 5 },
        d
      ),
    ]);
    expect(pendingStateIntents('carol')).toEqual([]);
    expect([...sessions.values()].some((s) => s.v2?.signingSecretKeyB64)).toBe(false);
    expect(sessions.size).toBe(1);
  });

  it('ends the intent and drops the secret when the server says its switch is off', async () => {
    confirmFails = () => {
      answer.writerEnabled = false;
      return new Error('503');
    };
    expect(await writeStateRecord(request, deps())).toBe('writer-off');
    expect(pendingStateIntents('carol')).toEqual([]);
    expect(sessions.size).toBe(0);
  });
});

describe('termination, orphans and the single flight', () => {
  const stuck = () => {
    answer.myPending = [];
    distributeFails = true;
  };

  it('keeps an intent the server still shows a pending row for', async () => {
    stuck();
    expect(await writeStateRecord(request, deps())).toBe('retry-later');
    expect(pendingStateIntents('carol')).toHaveLength(1);
  });

  it('ends the intent and drops the secret when a distribution failure meets a row that is gone', async () => {
    stuck();
    onDistribute = () => {
      answer.myPending = [];
    };
    expect(await writeStateRecord(request, deps())).toBe('lost');
    expect(pendingStateIntents('carol')).toEqual([]);
    expect(sessions.size).toBe(0);
  });

  it('distributes nothing for a pending row the server no longer holds', async () => {
    stuck();
    await writeStateRecord(request, deps());
    answer.myPending = [];
    distributeFails = false;
    calls.length = 0;
    await resumeStateWrites(deps());
    expect(calls).not.toContain('distribute');
    expect(pendingStateIntents('carol')).toEqual([]);
    expect(sessions.size).toBe(0);
  });

  it('drops a session whose drop failed after the intent ended, at the next resume', async () => {
    confirmFails = () => new StateRecordRefusal(409, 'sealed_state_plain_moved', '{}', null);
    deleteFails = true;
    expect(await writeStateRecord(request, deps())).toBe('lost');
    expect(pendingStateIntents('carol')).toEqual([]);
    expect([...sessions.values()].some((x) => x.v2?.signingSecretKeyB64)).toBe(true);
    deleteFails = false;
    await resumeStateWrites(deps());
    expect(sessions.size).toBe(0);
  });

  it('single flight: two resumes fired together run the resume once', async () => {
    let runs = 0;
    const d = { ...deps(), isLeader: () => (runs++, true) };
    await Promise.all([resumeStateWrites(d), resumeStateWrites(d)]);
    expect(runs).toBe(1);
  });

  it('the single flight is per account: another account is not joined to the first one', async () => {
    let runs = 0;
    const d = { ...deps(), isLeader: () => (runs++, true) };
    await Promise.all([resumeStateWrites(d), resumeStateWrites({ ...d, userId: 'dave' })]);
    expect(runs).toBe(2);
  });
  it('never ends a write whose confirm committed between the two reads of the answer', async () => {
    answer.myPending = [];
    let reads = 0;
    let staleLeft = 0;
    const d = deps();
    d.api = {
      ...d.api,
      getStateRecords: async () => {
        reads++;
        if (staleLeft > 0) {
          staleLeft--;
          // The torn answer: the OLD current row, and no pending row (the confirm just promoted it).
          return {
            ...answer,
            myPending: [],
            records: [{ kind: 'community', counter: 0, sessionId: 'old' } as never],
          };
        }
        if (calls.includes('confirm')) {
          return {
            ...answer,
            myPending: [],
            records: [
              { kind: 'community', counter: 1, sessionId: putBodies[0].sessionId } as never,
            ],
          };
        }
        return answer;
      },
    };
    confirmFails = () => {
      staleLeft = 1;
      return new Error('response lost');
    };
    expect(await writeStateRecord(request, d)).toBe('won-by-a-lost-response');
    expect(pendingStateIntents('carol')).toEqual([]);
    expect(notedStateCounter('carol', WS, REC)).toBe(1);
    expect(sessions.size).toBe(1);
    expect(reads).toBeGreaterThan(2);
  });

  it('gives up on a session whose drop keeps failing: one ERROR, then no more retries', async () => {
    confirmFails = () => new StateRecordRefusal(409, 'sealed_state_plain_moved', '{}', null);
    deleteFails = true;
    await writeStateRecord(request, deps());
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (let i = 0; i < 8; i++) await resumeStateWrites(deps());
    const stuck = err.mock.calls.filter((c) => String(c[0]).includes('STUCK DROP'));
    err.mockRestore();
    expect(stuck).toHaveLength(1);
    const del = calls.filter((c) => c.startsWith('delete:')).length;
    deleteFails = false;
    await resumeStateWrites(deps());
    expect(calls.filter((c) => c.startsWith('delete:')).length).toBe(del);
    expect(sessions.size).toBe(1);
  });
});
