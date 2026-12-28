// @vitest-environment happy-dom
import { webCryptoEngine } from '$lib/crypto/graineV2.testEngine';
import { newGraineSeed, newGraineSessionId } from '$lib/crypto/graine';
import type { StoredGraineSession } from '$lib/db/types';
import type { StateRecordRowDto, StateRecordsAnswer } from '$lib/services/ChannelService';
import { toBase64 } from '$lib/utils/hex';
import { resetStateAsks } from './stateReadLedger';
import { sealStateRecord, type StateRecordBody } from './stateRecord';
import {
  listedName,
  listedRoleLabels,
  readOpenedState,
  resolveListedNames,
  type StateReaderDeps,
} from './stateReader';
import { stateChannelIdOf, type NameStateScope } from './stateScope';
import { notedStateCounter } from './stateSeedNotes';
import { setGraineRuntime } from './runtime';

/**
 * The device's reader of the sealed state (sealed-names, slice E2): a list shows the opened
 * record's name, a newer plaintext wins, a missing record is asked once, not per read.
 */

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const CH = '5d2c8e10-7a3b-4c6d-9e1f-abcdef012345';
const CH2 = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const OTHER_WS = '7e1d3f20-2b4c-4a6d-8e9f-00aa11bb22cc';

let sessions: Map<string, StoredGraineSession>;
let answer: StateRecordsAnswer;
let asks: string[];
let fetches: number;
let engineUses: number;

/** Seals a record the way the writer does and stores its session as a reader would hold it. */
async function serve(
  scope: NameStateScope,
  body: StateRecordBody,
  opts: {
    counter?: number;
    minter?: string;
    store?: boolean;
    endorsedAs?: string;
    rowWorkspace?: string;
    sessionWorkspace?: string;
    sessionChannel?: string;
  } = {}
): Promise<StateRecordRowDto> {
  const counter = opts.counter ?? 1;
  const minter = opts.minter ?? 'carol';
  const seed = newGraineSeed();
  const sessionId = newGraineSessionId();
  const { secret, publicKey } = await webCryptoEngine.newSessionKeyPair();
  const sealed = await sealStateRecord({
    scope,
    counter,
    body,
    seed,
    sessionId,
    minterUserId: minter,
    sessionSecret: secret,
    engine: webCryptoEngine,
  });
  const channelId = stateChannelIdOf(scope);
  if (opts.store !== false) {
    sessions.set(sessionId, {
      workspaceId: opts.sessionWorkspace ?? WS,
      channelId: opts.sessionChannel ?? channelId,
      sessionId,
      senderId: opts.endorsedAs ?? minter,
      seedB64: toBase64(seed),
      firstIndex: counter,
      createdAt: 1,
      v2: {
        minterDeviceId: 'dev1',
        signingPublicKeyB64: toBase64(publicKey),
        endorsementB64: 'AA==',
      },
    });
  }
  return {
    id: sessionId,
    kind: scope.kind,
    workspaceId: opts.rowWorkspace ?? WS,
    channelId: scope.kind === 'salon' ? scope.channelId : null,
    counter,
    sessionId,
    minterUserId: minter,
    basedOnPlainRev: body.basedOnPlainRev,
    originHint: body.origin,
    nonce: sealed.nonce,
    ciphertext: sealed.ciphertext,
    signature: sealed.signature,
    updatedAt: '2026-12-22T00:00:00Z',
  };
}

const salonBody = (name: string, rev = 0): StateRecordBody => ({
  content: { kind: 'salon', name },
  origin: 'authored',
  basedOnPlainRev: rev,
});

function deps(): StateReaderDeps {
  return {
    userId: 'dave',
    storage: { getGraineSession: async (id: string) => sessions.get(id) ?? null },
    deviceKey: () => 'key',
    engine: () => {
      engineUses++;
      return webCryptoEngine;
    },
    api: {
      getStateRecords: async () => {
        fetches++;
        return answer;
      },
    },
    askForSeed: (stateChannelId, sessionId) => asks.push(`${stateChannelId}|${sessionId}`),
  };
}

beforeEach(() => {
  localStorage.clear();
  resetStateAsks();
  sessions = new Map();
  asks = [];
  fetches = 0;
  engineUses = 0;
  answer = { writerEnabled: true, records: [], plainRevs: { community: 0, roles: 0, salons: {} } };
});

describe('readOpenedState', () => {
  it('opens the community, salon and roles records a device holds the seeds of', async () => {
    answer.records = [
      await serve(
        { kind: 'community', workspaceId: WS },
        {
          content: { kind: 'community', name: 'BDE Sealed', slug: 'bde' },
          origin: 'authored',
          basedOnPlainRev: 2,
        }
      ),
      await serve({ kind: 'salon', channelId: CH }, salonBody('general sealed', 1)),
      await serve(
        { kind: 'roles', workspaceId: WS },
        {
          content: { kind: 'roles', labels: { r1: 'Bureau' } },
          origin: 'authored',
          basedOnPlainRev: 3,
        }
      ),
    ];
    const state = await readOpenedState(WS, deps());
    expect(state?.community).toMatchObject({ name: 'BDE Sealed', slug: 'bde' });
    expect(state?.salons.get(CH)).toEqual({ name: 'general sealed', basedOnPlainRev: 1 });
    expect(state?.roles?.labels).toEqual({ r1: 'Bureau' });
    expect(asks).toEqual([]);
  });

  it('notes the session it opened, so the retention sweep keeps it', async () => {
    answer.records = [
      await serve({ kind: 'salon', channelId: CH }, salonBody('x'), { counter: 4 }),
    ];
    await readOpenedState(WS, deps());
    expect(notedStateCounter('dave', WS, stateChannelIdOf({ kind: 'salon', channelId: CH }))).toBe(
      4
    );
  });

  it('asks for a missing record ONCE, however many times the list is read', async () => {
    answer.records = [
      await serve({ kind: 'salon', channelId: CH }, salonBody('x'), { store: false }),
    ];
    for (let i = 0; i < 5; i++) {
      const state = await readOpenedState(WS, deps());
      expect(state?.salons.size).toBe(0);
    }
    expect(fetches).toBe(5);
    expect(asks).toHaveLength(1);
  });

  it('asks again for a record that left the listing and came back, and for a newly listed one', async () => {
    const first = await serve({ kind: 'salon', channelId: CH }, salonBody('x'), { store: false });
    answer.records = [first];
    await readOpenedState(WS, deps());
    answer.records = [];
    await readOpenedState(WS, deps());
    answer.records = [first];
    await readOpenedState(WS, deps());
    expect(asks).toHaveLength(2);
    const second = await serve({ kind: 'salon', channelId: CH2 }, salonBody('y'), { store: false });
    answer.records = [first, second];
    await readOpenedState(WS, deps());
    await readOpenedState(WS, deps());
    expect(asks).toHaveLength(3);
  });

  it('opens on the read after the seed lands, with no second ask', async () => {
    const row = await serve({ kind: 'salon', channelId: CH }, salonBody('late'));
    const held = sessions.get(row.sessionId)!;
    sessions.delete(row.sessionId);
    answer.records = [row];
    expect((await readOpenedState(WS, deps()))?.salons.size).toBe(0);
    // The seed arrives (the repair answered): the next list read opens it and asks nothing more.
    sessions.set(row.sessionId, held);
    expect((await readOpenedState(WS, deps()))?.salons.get(CH)?.name).toBe('late');
    expect(asks).toHaveLength(1);
  });

  it('refuses a row whose minter is not the one the session endorses', async () => {
    answer.records = [
      await serve({ kind: 'salon', channelId: CH }, salonBody('forged'), { endorsedAs: 'mallory' }),
    ];
    const state = await readOpenedState(WS, deps());
    expect(state?.salons.size).toBe(0);
    expect(asks).toEqual([]);
    // THE CHECK ITSELF: refused before any open is attempted (it is not the signature failing).
    expect(engineUses).toBe(0);
  });

  it('refuses a row whose clear origin differs from the origin the writer signed', async () => {
    // MUTATION: without the check a record signed authored but stated mirrored (or the reverse) is shown.
    const row = await serve({ kind: 'salon', channelId: CH }, salonBody('liar'));
    answer.records = [
      { ...row, originHint: row.originHint === 'authored' ? 'mirrored' : 'authored' },
    ];
    expect((await readOpenedState(WS, deps()))?.salons.size).toBe(0);
    // A refused row never advances the floor this device keeps for the record.
    expect(notedStateCounter('dave', WS, stateChannelIdOf({ kind: 'salon', channelId: CH }))).toBe(
      0
    );
  });

  it('refuses a session stored for another text, before any open', async () => {
    answer.records = [
      await serve({ kind: 'salon', channelId: CH }, salonBody('x'), {
        sessionChannel: stateChannelIdOf({ kind: 'salon', channelId: CH2 }),
      }),
    ];
    expect((await readOpenedState(WS, deps()))?.salons.size).toBe(0);
    expect(engineUses).toBe(0);
  });

  it("refuses ANOTHER community's records served in this community's answer, and notes nothing", async () => {
    const foreign = { kind: 'community', workspaceId: OTHER_WS } as const;
    answer.records = [
      await serve(
        foreign,
        {
          content: { kind: 'community', name: 'Foreign', slug: 'f' },
          origin: 'authored',
          basedOnPlainRev: 0,
        },
        { rowWorkspace: OTHER_WS, sessionWorkspace: OTHER_WS }
      ),
      await serve(
        { kind: 'roles', workspaceId: OTHER_WS },
        {
          content: { kind: 'roles', labels: { r1: 'Foreign' } },
          origin: 'authored',
          basedOnPlainRev: 0,
        },
        { rowWorkspace: OTHER_WS, sessionWorkspace: OTHER_WS }
      ),
      // a salon row of another community, stamped with this one's id by the server
      await serve({ kind: 'salon', channelId: CH2 }, salonBody('foreign salon'), {
        sessionWorkspace: OTHER_WS,
      }),
    ];
    const state = await readOpenedState(WS, deps());
    expect(state?.community).toBeNull();
    expect(state?.roles).toBeNull();
    expect(state?.salons.size).toBe(0);
    expect(engineUses).toBe(0);
    expect(notedStateCounter('dave', WS, stateChannelIdOf(foreign))).toBe(0);
    expect(notedStateCounter('dave', OTHER_WS, stateChannelIdOf(foreign))).toBe(0);
  });

  it('refuses a fork: the noted counter served under another session', async () => {
    answer.records = [
      await serve({ kind: 'salon', channelId: CH }, salonBody('mine'), { counter: 3 }),
    ];
    await readOpenedState(WS, deps());
    answer.records = [
      await serve({ kind: 'salon', channelId: CH }, salonBody('fork'), { counter: 3 }),
    ];
    expect((await readOpenedState(WS, deps()))?.salons.size).toBe(0);
  });

  it('ignores a record below the counter this device already opened', async () => {
    answer.records = [
      await serve({ kind: 'salon', channelId: CH }, salonBody('new'), { counter: 5 }),
    ];
    await readOpenedState(WS, deps());
    answer.records = [
      await serve({ kind: 'salon', channelId: CH }, salonBody('old'), { counter: 2 }),
    ];
    expect((await readOpenedState(WS, deps()))?.salons.size).toBe(0);
  });

  it('a ciphertext that does not open leaves the plaintext, and never throws', async () => {
    const row = await serve({ kind: 'salon', channelId: CH }, salonBody('x'));
    answer.records = [
      { ...row, ciphertext: row.ciphertext.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) },
    ];
    const state = await readOpenedState(WS, deps());
    expect(state?.salons.size).toBe(0);
  });

  it('answers null when the records cannot be read', async () => {
    const d = deps();
    d.api.getStateRecords = async () => {
      throw new Error('503');
    };
    expect(await readOpenedState(WS, d)).toBeNull();
  });
});

describe('listedName, who is the authority', () => {
  it('the opened record wins when it mirrors the current plaintext revision', () => {
    expect(listedName('old', { name: 'sealed', basedOnPlainRev: 3 }, 3)).toBe('sealed');
    expect(listedName('old', { name: 'sealed', basedOnPlainRev: 4 }, 3)).toBe('sealed');
  });

  it('a newer plaintext wins: an old client renamed after the record was written', () => {
    expect(listedName('renamed by old client', { name: 'sealed', basedOnPlainRev: 2 }, 3)).toBe(
      'renamed by old client'
    );
  });

  it('no record, or an unknown plaintext revision, leaves the plaintext', () => {
    expect(listedName('plain', null, 3)).toBe('plain');
    expect(listedName('plain', { name: 'sealed', basedOnPlainRev: 9 }, undefined)).toBe('plain');
  });
});

describe('resolveListedNames and listedRoleLabels', () => {
  it('a salon the answer reports no revision for keeps its plaintext (one rule)', async () => {
    answer.plainRevs = { community: 0, roles: 0, salons: {} };
    answer.records = [await serve({ kind: 'salon', channelId: CH }, salonBody('sealed', 0))];
    const state = (await readOpenedState(WS, deps()))!;
    const change = resolveListedNames(state, {
      workspaceName: 'p',
      salons: [{ id: CH, name: 'plain' }],
    });
    expect(change.salons.size).toBe(0);
  });

  it('a list shows the opened names, and names only what changes', async () => {
    answer.plainRevs = { community: 2, roles: 3, salons: { [CH]: 1, [CH2]: 5 } };
    answer.records = [
      await serve(
        { kind: 'community', workspaceId: WS },
        {
          content: { kind: 'community', name: 'Sealed', slug: 's' },
          origin: 'authored',
          basedOnPlainRev: 2,
        }
      ),
      await serve({ kind: 'salon', channelId: CH }, salonBody('sealed general', 1)),
      // behind: the plaintext of CH2 is at revision 5
      await serve({ kind: 'salon', channelId: CH2 }, salonBody('stale sealed', 4)),
    ];
    const state = (await readOpenedState(WS, deps()))!;
    const change = resolveListedNames(state, {
      workspaceName: 'plain',
      salons: [
        { id: CH, name: 'plain general' },
        { id: CH2, name: 'newer plain' },
      ],
    });
    expect(change.workspaceName).toBe('Sealed');
    expect([...change.salons]).toEqual([[CH, 'sealed general']]);
  });

  it('role labels come from the roles record against the roles revision', async () => {
    answer.plainRevs = { community: 0, roles: 3, salons: {} };
    answer.records = [
      await serve(
        { kind: 'roles', workspaceId: WS },
        {
          content: { kind: 'roles', labels: { r1: 'Bureau' } },
          origin: 'authored',
          basedOnPlainRev: 3,
        }
      ),
    ];
    const state = await readOpenedState(WS, deps());
    const roles = [
      { id: 'r1', displayLabel: 'plain' },
      { id: 'r2', displayLabel: null },
    ];
    expect(listedRoleLabels(roles, state)).toEqual([
      { id: 'r1', displayLabel: 'Bureau' },
      { id: 'r2', displayLabel: null },
    ]);
    expect(listedRoleLabels(roles, null)).toEqual(roles);
    state!.plainRevs.roles = 4;
    expect(listedRoleLabels(roles, state)[0].displayLabel).toBe('plain');
  });
});

describe('the ask ledger belongs to the account', () => {
  it('a sign-out forgets what was asked, so the next account asks for its own', async () => {
    answer.records = [
      await serve({ kind: 'salon', channelId: CH }, salonBody('x'), { store: false }),
    ];
    await readOpenedState(WS, deps());
    await readOpenedState(WS, deps());
    expect(asks).toHaveLength(1);
    setGraineRuntime(null);
    await readOpenedState(WS, deps());
    expect(asks).toHaveLength(2);
  });
});
