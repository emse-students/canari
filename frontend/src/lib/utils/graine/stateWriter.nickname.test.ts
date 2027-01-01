// @vitest-environment happy-dom
import { webCryptoEngine } from '$lib/crypto/graineV2.testEngine';
import type { StoredGraineSession } from '$lib/db/types';
import {
  StateRecordRefusal,
  type NicknameRecordPutBody,
  type NicknameRecordsAnswer,
} from '$lib/services/ChannelService';
import { fromBase64 } from '$lib/utils/hex';
import { openStateRecord } from './stateRecord';
import { stateChannelIdOf, type StateScope } from './stateScope';
import { notedStateCounter } from './stateSeedNotes';
import { pendingStateIntents, stateIntentOf } from './stateIntentJournal';
import {
  resumeStateWrites,
  setNicknameIntentEndedListener,
  writeStateRecord,
  type StateWriterDeps,
} from './stateWriter';

/**
 * The writer of a sealed NICKNAME record (sealed nicknames, N2): the names' machinery pointed at the
 * per-member table. Proves the seal opens as that member's record only, the PUT states what the seal
 * says (`isReset`), a lost reply is a win and never a second record, and a switch that is off writes
 * nothing.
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
const MEMBER = '7c1d2e3f-0a1b-4c5d-8e9f-0123456789ab';
const OTHER_MEMBER = '8d2e3f40-1b2c-4d6e-9fa0-123456789abc';
const scope = { kind: 'nickname', workspaceId: WS, memberId: MEMBER } as const;
const REC = stateChannelIdOf(scope);
const request = {
  workspaceId: WS,
  scope,
  content: { kind: 'nickname', nickname: 'Capitaine' } as const,
  basedOnPlainRev: 3,
};

let sessions: Map<string, StoredGraineSession>;
let answer: NicknameRecordsAnswer;
let putBodies: NicknameRecordPutBody[];
let confirmFails: (() => unknown) | null;
let namesRouteCalls: string[];

function deps(): StateWriterDeps {
  return {
    userId: 'carol',
    mls: { graineSignatureEngine: () => webCryptoEngine } as never,
    storage: {
      saveGraineSession: async (s: StoredGraineSession) => {
        sessions.set(s.sessionId, s);
      },
      getGraineSession: async (id: string) => sessions.get(id) ?? null,
      getGraineSessions: async (channelId: string) =>
        [...sessions.values()].filter((s) => s.channelId === channelId),
      deleteGraineSessions: async (ids: readonly string[]) => {
        ids.forEach((id) => sessions.delete(id));
        return ids.length;
      },
    } as never,
    deviceKey: () => 'key',
    api: {
      // The names' routes: a nickname write must never reach them.
      getStateRecords: async () => {
        namesRouteCalls.push('get');
        throw new Error('the names route was used');
      },
      putStateRecord: async () => {
        namesRouteCalls.push('put');
        throw new Error('the names route was used');
      },
      confirmStateRecord: async () => {
        namesRouteCalls.push('confirm');
        throw new Error('the names route was used');
      },
      nicknames: {
        getNicknameRecords: async () => answer,
        putNicknameRecord: async (_ws, body) => {
          calls.push('put');
          putBodies.push(body);
          answer.myPending?.push({
            memberId: body.memberId,
            counter: body.counter,
            sessionId: body.sessionId,
          });
        },
        confirmNicknameRecord: async (_ws, body) => {
          calls.push('confirm');
          if (confirmFails) throw confirmFails();
          const put = putBodies.find((b) => b.sessionId === body.sessionId)!;
          answer.myPending = answer.myPending?.filter((p) => p.sessionId !== body.sessionId);
          answer.records = answer.records.filter((r) => r.memberId !== body.memberId);
          answer.records.push({
            ...put,
            minterUserId: 'carol',
          });
        },
      },
    },
    isLeader: () => true,
    readOpened: async () => null,
    now: () => 1_800_000_000_000,
  };
}

beforeEach(async () => {
  localStorage.clear();
  calls.length = 0;
  sessions = new Map();
  putBodies = [];
  confirmFails = null;
  namesRouteCalls = [];
  answer = { writerEnabled: true, records: [], myPending: [] };
  const mod = await import('./seedDistribution');
  vi.mocked(mod.distributeGraineSeed).mockImplementation(async () => {
    calls.push('distribute');
    return { groupId: 'g1', protoB64: 'AAAA' };
  });
});

async function openPut(put: NicknameRecordPutBody, as: StateScope = scope) {
  const session = sessions.get(put.sessionId)!;
  return openStateRecord({
    scope: as,
    counter: put.counter,
    sessionId: put.sessionId,
    minterUserId: 'carol',
    seed: fromBase64(session.seedB64),
    signingPublicKey: fromBase64(session.v2!.signingPublicKeyB64),
    sealed: { nonce: put.nonce, ciphertext: put.ciphertext, signature: put.signature },
    engine: webCryptoEngine,
  });
}

describe('writing a nickname record', () => {
  it('puts, distributes, confirms in that order, on the nickname routes, and what it puts opens', async () => {
    expect(await writeStateRecord(request, deps())).toBe('confirmed');
    expect(calls).toEqual(['put', 'distribute', 'confirm']);
    expect(namesRouteCalls).toEqual([]);
    const put = putBodies[0];
    expect(put).toMatchObject({ memberId: MEMBER, counter: 1, basedOnPlainRev: 3, isReset: false });
    expect(await openPut(put)).toEqual({
      content: { kind: 'nickname', nickname: 'Capitaine' },
      origin: 'authored',
      basedOnPlainRev: 3,
    });
    // The seal is bound to THIS member: it opens as no other member's record.
    await expect(
      openPut(put, { kind: 'nickname', workspaceId: WS, memberId: OTHER_MEMBER })
    ).rejects.toThrow();
    expect(notedStateCounter('carol', WS, REC)).toBe(1);
    expect(pendingStateIntents('carol')).toEqual([]);
  });

  it('states a reset as isReset on the PUT, matching the sealed null', async () => {
    // MUTATION: a PUT that always says isReset=false lets a member's own clear be refused as a set.
    await writeStateRecord({ ...request, content: { kind: 'nickname', nickname: null } }, deps());
    expect(putBodies[0].isReset).toBe(true);
    expect((await openPut(putBodies[0])).content).toEqual({ kind: 'nickname', nickname: null });
  });

  it('writes nothing, not even a seed, when the nickname switch is off', async () => {
    // MUTATION: a writer that skips the writerEnabled read mints and journals a record while off.
    answer.writerEnabled = false;
    expect(await writeStateRecord(request, deps())).toBe('writer-off');
    expect(calls).toEqual([]);
    expect(sessions.size).toBe(0);
    expect(pendingStateIntents('carol')).toEqual([]);
  });

  it('takes the counter above the member row it is served', async () => {
    answer.records = [
      {
        memberId: MEMBER,
        counter: 7,
        sessionId: 'old',
        minterUserId: 'bob',
        basedOnPlainRev: 2,
        isReset: false,
        nonce: '',
        ciphertext: '',
        signature: '',
      },
      // another member's record never moves this one's counter
      {
        memberId: OTHER_MEMBER,
        counter: 99,
        sessionId: 'x',
        minterUserId: 'bob',
        basedOnPlainRev: 1,
        isReset: false,
        nonce: '',
        ciphertext: '',
        signature: '',
      },
    ];
    await writeStateRecord(request, deps());
    expect(putBodies[0].counter).toBe(8);
  });

  it('refuses, sending nothing, when no nickname route is wired', async () => {
    const d = deps();
    delete d.api.nicknames;
    expect(await writeStateRecord(request, d)).toBe('refused');
    expect(calls).toEqual([]);
    expect(sessions.size).toBe(0);
  });

  it('refuses a nickname scope that names another community than the request, before anything is minted', async () => {
    // MUTATION: without the check a record is sealed and distributed on the wrong community's key group.
    const OTHER_WS = '1a2b3c4d-1c2d-4e7f-8a90-123456789abc';
    expect(await writeStateRecord({ ...request, workspaceId: OTHER_WS }, deps())).toBe('refused');
    expect(calls).toEqual([]);
    expect(sessions.size).toBe(0);
    expect(pendingStateIntents('carol')).toEqual([]);
  });

  it('a names write with the nickname routes also wired never calls a nickname route', async () => {
    const d = deps();
    const touched: string[] = [];
    d.api.nicknames = {
      getNicknameRecords: async () => {
        touched.push('get');
        return answer;
      },
      putNicknameRecord: async () => void touched.push('put'),
      confirmNicknameRecord: async () => void touched.push('confirm'),
    };
    d.api.getStateRecords = async () => ({
      writerEnabled: true,
      records: [],
      plainRevs: { community: 0, roles: 0, salons: {} },
    });
    d.api.putStateRecord = async () => void calls.push('names-put');
    d.api.confirmStateRecord = async () => void calls.push('names-confirm');
    await writeStateRecord(
      {
        workspaceId: WS,
        scope: { kind: 'community', workspaceId: WS },
        content: { kind: 'community', name: 'BDE', slug: 'bde' },
        basedOnPlainRev: 0,
      },
      d
    );
    expect(calls).toContain('names-put');
    expect(touched).toEqual([]);
  });

  it('refuses a mirrored nickname write: a nickname has no heal', async () => {
    expect(await writeStateRecord({ ...request, origin: 'mirrored' }, deps())).toBe('refused');
    expect(calls).toEqual([]);
  });
});

describe('a lost reply and a crash', () => {
  it('a lost confirm reply is a WIN when the row is its own session: no second record', async () => {
    // MUTATION: treating the not-pending 409 as a loss ends a record that already landed.
    confirmFails = () => {
      const current = putBodies[0].sessionId;
      // the confirm landed server-side, its reply was lost, the retry meets "not pending"
      answer.records = [{ ...putBodies[0], minterUserId: 'carol' }];
      return new StateRecordRefusal(409, 'sealed_nickname_not_pending', '{}', current);
    };
    expect(await writeStateRecord(request, deps())).toBe('won-by-a-lost-response');
    expect(putBodies).toHaveLength(1);
    expect(pendingStateIntents('carol')).toEqual([]);
    expect([...sessions.values()][0].v2?.signingSecretKeyB64).toBeUndefined();
  });

  it('a lost PUT reply is a win when the counter is stale against its own session', async () => {
    const d = deps();
    const put = d.api.nicknames!.putNicknameRecord;
    d.api.nicknames!.putNicknameRecord = async (ws, body) => {
      await put(ws, body);
      answer.records = [{ ...body, minterUserId: 'carol' }];
      throw new StateRecordRefusal(409, 'sealed_nickname_counter_stale', '{}', null, body.counter);
    };
    expect(await writeStateRecord(request, d)).toBe('won-by-a-lost-response');
    expect(calls).not.toContain('confirm');
  });

  it('a transport failure keeps the intent, and the resume finishes it without putting again', async () => {
    confirmFails = () => new Error('network down');
    expect(await writeStateRecord(request, deps())).toBe('retry-later');
    const kept = stateIntentOf('carol', WS, REC)!;
    expect(kept).toMatchObject({ kind: 'nickname', isReset: false, phase: 'distributed' });
    confirmFails = null;
    expect(await resumeStateWrites(deps())).toBe(1);
    expect(putBodies).toHaveLength(1);
    expect(calls.filter((c) => c === 'confirm')).toHaveLength(2);
    expect(pendingStateIntents('carol')).toEqual([]);
  });

  it('a newer edit meeting an unended earlier write waits (retry-later), and the resume that ENDS the earlier one says so, with the member (N4 preparation)', async () => {
    const ended = vi.fn();
    setNicknameIntentEndedListener(ended);
    try {
      confirmFails = () => new Error('network down');
      expect(await writeStateRecord(request, deps())).toBe('retry-later');
      // The writer says WHICH: the first kept its own intent, the second met an earlier one.
      expect(await writeStateRecord(request, deps())).toBe('earlier-unended');
      expect(ended).not.toHaveBeenCalled();
      confirmFails = null;
      await resumeStateWrites(deps());
      // MUTATION: dropping the listener call in the resume leaves the newer edit unsealed for good.
      expect(ended).toHaveBeenCalledWith(
        'carol',
        WS,
        request.scope.kind === 'nickname' ? request.scope.memberId : ''
      );
    } finally {
      setNicknameIntentEndedListener(null);
    }
  });

  it('ends a plaintext-moved confirm as lost and drops the secret', async () => {
    confirmFails = () => new StateRecordRefusal(409, 'sealed_nickname_plain_moved', '{}', null);
    expect(await writeStateRecord(request, deps())).toBe('lost');
    expect(pendingStateIntents('carol')).toEqual([]);
    expect(sessions.size).toBe(0);
  });
});
