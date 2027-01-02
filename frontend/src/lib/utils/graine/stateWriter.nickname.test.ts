// @vitest-environment happy-dom
import { webCryptoEngine } from '$lib/crypto/graineV2.testEngine';
import type { StoredGraineSession } from '$lib/db/types';
import {
  StateRecordRefusal,
  type NicknameRecordPutBody,
  type NicknameRecordsAnswer,
} from '$lib/services/ChannelService';
import { sealBytes } from '$lib/encryption';
import { fromBase64, toBase64 } from '$lib/utils/hex';
import { openStateRecord } from './stateRecord';
import { stateChannelIdOf, type StateScope } from './stateScope';
import { notedStateCounter } from './stateSeedNotes';
import { pendingStateIntents, stateIntentOf } from './stateIntentJournal';
import {
  forgetWantedNicknamesOf,
  resealWantedNicknames,
  saveWantedNickname,
  wantedNicknamesOf,
} from './wantedNicknames';
import { holdStorageForKeyChange, gateStorage } from '$lib/db/deviceKeyGate';
import { ChannelApiError } from '$lib/services/ChannelService';
import { ACCOUNT_KEY } from '../accountLocalKeys';
import {
  resumeStateWrites,
  writeStateRecord,
  writeWantedNickname,
  type StateWriterDeps,
} from './stateWriter';

/**
 * The writer of a sealed NICKNAME record (sealed nicknames, N2): the names' machinery pointed at the
 * per-member table. Proves the seal opens as that member's record only, the PUT states what the seal
 * says (`isReset`), a lost reply is a win and never a second record, and a switch that is off writes
 * nothing.
 */

const calls: string[] = [];
/** Makes the device-key gate refuse, as it does in a tab whose key another tab retired. */
const gate = vi.hoisted(() => ({ stale: false }));
vi.mock('$lib/db/deviceKeyGate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/db/deviceKeyGate')>();
  return {
    ...actual,
    withDeviceKeyHeld: async <T>(userId: string, fn: () => Promise<T>) => {
      if (gate.stale) throw new actual.StaleDeviceKeyError();
      return actual.withDeviceKeyHeld(userId, fn);
    },
  };
});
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

const DEVICE_KEY = btoa('k'.repeat(32));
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
    deviceKey: () => DEVICE_KEY,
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
  gate.stale = false;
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

  it('a second write meeting an unended earlier one says so and starts nothing', async () => {
    confirmFails = () => new Error('network down');
    expect(await writeStateRecord(request, deps())).toBe('retry-later');
    expect(await writeStateRecord(request, deps())).toBe('earlier-unended');
    expect(putBodies).toHaveLength(1);
  });

  it('ends a plaintext-moved confirm as lost and drops the secret', async () => {
    confirmFails = () => new StateRecordRefusal(409, 'sealed_nickname_plain_moved', '{}', null);
    expect(await writeStateRecord(request, deps())).toBe('lost');
    expect(pendingStateIntents('carol')).toEqual([]);
    expect(sessions.size).toBe(0);
  });
});

describe('a wanted nickname is kept until a record or an intent carries it (N4 preparation)', () => {
  const wanted = { workspaceId: WS, memberId: MEMBER, nickname: 'Capitaine', plainRev: 3 };
  const newer = { ...wanted, nickname: 'Amiral', plainRev: 4 };
  const failingView = (error: Error): StateWriterDeps => {
    const d = deps();
    d.api.nicknames!.getNicknameRecords = async () => {
      throw error;
    };
    return d;
  };
  const openedText = async (put: NicknameRecordPutBody) => (await openPut(put))!.content;

  it('a write that failed before anything was journaled is sealed by the next resume, once', async () => {
    expect(await writeWantedNickname(wanted, failingView(new Error('offline')))).toBe(
      'retry-later'
    );
    expect(pendingStateIntents('carol')).toEqual([]);
    // MUTATION: dropping the entry on every retry-later leaves this resume nothing to seal.
    await resumeStateWrites(deps());
    expect(putBodies).toHaveLength(1);
    expect(await openedText(putBodies[0])).toEqual({ kind: 'nickname', nickname: 'Capitaine' });
    expect(wantedNicknamesOf('carol')).toEqual([]);
    await resumeStateWrites(deps());
    expect(putBodies).toHaveLength(1);
  });

  it('is not written a second time when its own intent carries it', async () => {
    confirmFails = () => new Error('network down');
    expect(await writeWantedNickname(wanted, deps())).toBe('retry-later');
    // MUTATION: keeping the entry beside its own intent puts a second record on the next resume.
    expect(wantedNicknamesOf('carol')).toEqual([]);
    confirmFails = null;
    await resumeStateWrites(deps());
    expect(putBodies).toHaveLength(1);
  });

  it('a newer edit behind an unended write is sealed by the resume that ends it', async () => {
    confirmFails = () => new Error('network down');
    await writeWantedNickname(wanted, deps());
    expect(await writeWantedNickname(newer, deps())).toBe('earlier-unended');
    confirmFails = null;
    await resumeStateWrites(deps());
    expect(putBodies.map((b) => b.basedOnPlainRev)).toEqual([3, 4]);
    expect(await openedText(putBodies[1])).toEqual({ kind: 'nickname', nickname: 'Amiral' });
    expect(wantedNicknamesOf('carol')).toEqual([]);
  });

  it("an edit in a follower tab whose leader was not reached is sealed by the leader's resume", async () => {
    const follower = { ...deps(), isLeader: () => false };
    follower.handOver = async () => 'leader-unreachable';
    expect(await writeWantedNickname(wanted, follower)).toBe('leader-unreachable');
    expect(wantedNicknamesOf('carol')).toHaveLength(1);
    await resumeStateWrites(deps());
    expect(putBodies).toHaveLength(1);
    expect(wantedNicknamesOf('carol')).toEqual([]);
  });

  it('a handed-over write, which the leader runs as its own, settles the shared entry', async () => {
    await saveWantedNickname('carol', () => DEVICE_KEY, wanted);
    await writeStateRecord({ ...request, expectedUserId: 'carol' }, deps());
    expect(wantedNicknamesOf('carol')).toEqual([]);
  });

  it('keeps the highest revision: a late older answer never replaces a newer one', async () => {
    await saveWantedNickname('carol', () => DEVICE_KEY, newer);
    await saveWantedNickname('carol', () => DEVICE_KEY, wanted);
    await resumeStateWrites(deps());
    expect(await openedText(putBodies[0])).toEqual({ kind: 'nickname', nickname: 'Amiral' });
  });

  const NEW_KEY = btoa('n'.repeat(32));
  const underNewKey = () => ({ ...deps(), deviceKey: () => NEW_KEY });

  it('rests sealed, and a PIN change re-seals it so the next resume still seals it', async () => {
    await saveWantedNickname('carol', () => DEVICE_KEY, wanted);
    expect(localStorage.getItem(ACCOUNT_KEY.stateWantedNicknames('carol'))).not.toContain(
      'Capitaine'
    );
    // MUTATION: leaving the entry under the old key drops it at the resume below.
    await resealWantedNicknames('carol', DEVICE_KEY, NEW_KEY, () => {});
    // A change resumed after an interruption finds it already moved, and leaves it.
    await resealWantedNicknames('carol', DEVICE_KEY, NEW_KEY, () => {});
    await resumeStateWrites(underNewKey());
    expect(await openedText(putBodies[0])).toEqual({ kind: 'nickname', nickname: 'Capitaine' });
  });

  it('an edit made DURING a PIN change waits at the gate and is sealed under the new key', async () => {
    // Keys of its own: the gate remembers a retired key for the life of the page.
    const [before, after] = [btoa('a'.repeat(32)), btoa('b'.repeat(32))];
    const store = gateStorage({} as never, 'carol');
    let release!: () => void;
    const change = holdStorageForKeyChange(
      store,
      before,
      after,
      () => new Promise<void>((resolve) => (release = resolve))
    );
    // The session still holds the OLD key while the change runs.
    const save = saveWantedNickname('carol', () => before, wanted);
    await Promise.resolve();
    expect(wantedNicknamesOf('carol')).toEqual([]);
    release();
    await Promise.all([change, save]);
    // MUTATION: sealing outside the gate rests it under the retired key, and it is dropped here.
    await resumeStateWrites({ ...deps(), deviceKey: () => after });
    expect(putBodies).toHaveLength(1);
  });

  it('an open waiting at the gate through a PIN change reads the re-sealed entry', async () => {
    const [before, after] = [btoa('c'.repeat(32)), btoa('d'.repeat(32))];
    const store = gateStorage({} as never, 'carol');
    await saveWantedNickname('carol', () => before, wanted);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const change = holdStorageForKeyChange(store, before, after, async () => {
      await released;
      await resealWantedNicknames('carol', before, after, () => {});
    });
    const resume = resumeStateWrites({ ...deps(), deviceKey: () => before });
    // The resume reaches the gate while the change still holds it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([change, resume]);
    // MUTATION: reading the entry before the gate opens the old bytes under the new key and drops
    // the re-sealed one.
    expect(putBodies).toHaveLength(1);
    expect(wantedNicknamesOf('carol')).toEqual([]);
  });

  it('a same-revision save landing while an open fails is not dropped with the bad entry', async () => {
    const key = ACCOUNT_KEY.stateWantedNicknames('carol');
    const entry = async (text: string) => {
      const sealed = await sealBytes(new TextEncoder().encode(text), DEVICE_KEY);
      const held = {
        plainRev: 3,
        iv: toBase64(sealed.iv),
        cipherText: toBase64(sealed.cipherText),
      };
      return JSON.stringify({ [WS]: { [MEMBER]: held } });
    };
    const newerSave = await entry('{"n":"Amiral"}');
    localStorage.setItem(key, await entry('nonsense'));
    // Another tab's save lands between the failed open and its drop, which asks for the lock.
    let saves = 1;
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async (name: string, run: () => unknown) => {
          if (name === key && saves-- > 0) localStorage.setItem(key, newerSave);
          return run();
        },
      },
    });
    try {
      // MUTATION: dropping by revision takes the newer entry with the bad one.
      await resumeStateWrites(deps());
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
    expect(wantedNicknamesOf('carol')).toHaveLength(1);
    await resumeStateWrites(deps());
    expect(await openedText(putBodies[0])).toEqual({ kind: 'nickname', nickname: 'Amiral' });
  });

  it('a member whose write section throws never stops the next one', async () => {
    await saveWantedNickname('carol', () => DEVICE_KEY, wanted);
    await saveWantedNickname('carol', () => DEVICE_KEY, { ...wanted, memberId: OTHER_MEMBER });
    // The first member is refused by the server, and the drop that follows meets a failing Web Lock:
    // that rejection leaves its serialized section.
    const d = deps();
    const view = d.api.nicknames!.getNicknameRecords;
    let views = 0;
    d.api.nicknames!.getNicknameRecords = async (ws) => {
      if (views++ === 0) throw new ChannelApiError(403, 'FORBIDDEN', 'no');
      return view(ws);
    };
    let failures = 1;
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async (name: string, run: () => unknown) => {
          if (name === ACCOUNT_KEY.stateWantedNicknames('carol') && failures-- > 0) {
            throw new Error('lock refused');
          }
          return run();
        },
      },
    });
    try {
      // MUTATION: without the per-member catch the first rejection ends the whole pass.
      await resumeStateWrites(d);
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
    expect(putBodies.map((b) => b.memberId)).toEqual([OTHER_MEMBER]);
    expect(wantedNicknamesOf('carol').map((w) => w.memberId)).toEqual([MEMBER]);
  });

  it('a device key that cannot be read once keeps that entry and seals the next', async () => {
    await saveWantedNickname('carol', () => DEVICE_KEY, wanted);
    await saveWantedNickname('carol', () => DEVICE_KEY, { ...wanted, memberId: OTHER_MEMBER });
    let reads = 0;
    await resumeStateWrites({
      ...deps(),
      deviceKey: () => {
        if (reads++ === 0) throw new Error('no session');
        return DEVICE_KEY;
      },
    });
    expect(putBodies.map((b) => b.memberId)).toEqual([OTHER_MEMBER]);
    expect(wantedNicknamesOf('carol').map((w) => w.memberId)).toEqual([MEMBER]);
  });

  it.each([
    ['is not JSON', 'nonsense'],
    ['holds no nickname', '{"n":5}'],
  ])('an entry that opens but %s is dropped, never sealed', async (_why, text) => {
    const sealed = await sealBytes(new TextEncoder().encode(text), DEVICE_KEY);
    localStorage.setItem(
      ACCOUNT_KEY.stateWantedNicknames('carol'),
      JSON.stringify({
        [WS]: {
          [MEMBER]: {
            plainRev: 3,
            iv: toBase64(sealed.iv),
            cipherText: toBase64(sealed.cipherText),
          },
        },
      })
    );
    await saveWantedNickname('carol', () => DEVICE_KEY, { ...wanted, memberId: OTHER_MEMBER });
    await resumeStateWrites(deps());
    expect(putBodies.map((b) => b.memberId)).toEqual([OTHER_MEMBER]);
    expect(wantedNicknamesOf('carol')).toEqual([]);
  });

  it('is kept when the gate refuses a retired key: the tab is ending, not the entry', async () => {
    await saveWantedNickname('carol', () => DEVICE_KEY, wanted);
    gate.stale = true;
    // MUTATION: treating the refusal as an unreadable entry drops it.
    await resumeStateWrites(deps());
    expect(putBodies).toHaveLength(0);
    expect(wantedNicknamesOf('carol')).toHaveLength(1);
  });

  it('one entry that cannot be read is dropped and never stops the others', async () => {
    const otherWanted = { ...wanted, memberId: OTHER_MEMBER };
    await saveWantedNickname('carol', () => btoa('z'.repeat(32)), wanted);
    await saveWantedNickname('carol', () => DEVICE_KEY, otherWanted);
    await resumeStateWrites(deps());
    expect(putBodies.map((b) => b.memberId)).toEqual([OTHER_MEMBER]);
    expect(wantedNicknamesOf('carol')).toEqual([]);
  });

  it('a community leaving forgets its entries however its id is cased', async () => {
    await saveWantedNickname('carol', () => DEVICE_KEY, {
      ...wanted,
      workspaceId: WS.toUpperCase(),
    });
    await forgetWantedNicknamesOf('carol', WS.toUpperCase());
    expect(wantedNicknamesOf('carol')).toEqual([]);
  });

  it('is kept on a 401: the session is to renew, the write was not refused', async () => {
    const expired = new ChannelApiError(401, null, 'no');
    expect(await writeWantedNickname(wanted, failingView(expired))).toBe('retry-later');
    expect(wantedNicknamesOf('carol')).toHaveLength(1);
  });

  it('is dropped when the server refuses to answer for the community (a 4xx)', async () => {
    const refused = new ChannelApiError(403, 'FORBIDDEN', 'no');
    expect(await writeWantedNickname(wanted, failingView(refused))).toBe('refused');
    expect(wantedNicknamesOf('carol')).toEqual([]);
  });
});
