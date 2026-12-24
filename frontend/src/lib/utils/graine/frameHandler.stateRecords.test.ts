// @vitest-environment happy-dom
import type { IStorage, StoredGraineSession } from '$lib/db/types';
import { canari } from '$lib/proto/canari';
import {
  channelScope,
  workspaceScope,
  type DistributionScope,
} from '$lib/mls-client/distributionScope';
import {
  decodeAppMessage,
  encodeAppMessage,
  mkGraine,
  mkGraineBundle,
  mkGraineRequest,
} from '$lib/proto/codec';
import { toBase64 } from '$lib/utils/hex';
import { encodeGraineEndorsementV2, graineSeedCommitment } from '$lib/crypto/graineV2';
import { ed25519PublicKeyOf, webCryptoEngine } from '$lib/crypto/graineV2.testEngine';
import { deferredSeedAnswersSettled, handleDistributionFrame as handleFrame } from './frameHandler';
import { clearParkedAsks } from './parkedAsks';
import {
  announceGraineRepair,
  markCommunityListed,
  registerChannelWorkspace,
  registerCommunityHistoryVisibility,
  setGraineRepairListener,
  setGraineStateSeedListener,
  holdGraineRepairs,
  releaseGraineRepairs,
  setGraineRuntime,
  scopeForChannel,
} from './runtime';
import { openStateRecord, sealStateRecord, type StateRecordBody } from './stateRecord';
import { stateChannelIdOf, type StateScope } from './stateScope';

/**
 * SEALED STATE RECORDS ON THE KEY GROUP (sealed-names, slice E1a).
 *
 * A record's seed is an ordinary Graine seed whose `channelId` is a reserved text. Every site that
 * decides by `channelId` must read it through ONE parser; a site that did not would drop a whole
 * bundle under `joined` (one floor refusal drops it all), park a record behind a salon listing that
 * will never name it, or serve it as history. Each row below is one of those sites.
 */

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const OTHER_WS = '7e1d3f20-2b4c-4a6d-8e9f-00aa11bb22cc';
const PUBLIC_SALON = '5d2c8e10-7a3b-4c6d-9e1f-abcdef012345';
const PRIVATE_SALON = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const UNLISTED_SALON = '11111111-2222-4333-8444-555555555555';

const graineHistoryFloor = vi.fn();
const listWorkspaceMembers = vi.fn();
vi.mock('$lib/services/ChannelService', () => ({
  ChannelService: class {
    graineHistoryFloor(...args: unknown[]) {
      return graineHistoryFloor(...args);
    }
    listWorkspaceMembers(...args: unknown[]) {
      return listWorkspaceMembers(...args);
    }
  },
}));
vi.mock('./graineMirror', () => ({ mirrorGraineSeed: vi.fn().mockResolvedValue(undefined) }));

const SEED = new Uint8Array(32).fill(3);
const CAROL_DEVICE_SECRET = Uint8Array.from({ length: 32 }, (_, i) => 100 + i);
const SESSION_SECRET = Uint8Array.from({ length: 32 }, (_, i) => 50 + i);
let CAROL_DEVICE_PK: Uint8Array;
let SESSION_PK: Uint8Array;

beforeAll(async () => {
  CAROL_DEVICE_PK = await ed25519PublicKeyOf(CAROL_DEVICE_SECRET);
  SESSION_PK = await ed25519PublicKeyOf(SESSION_SECRET);
});

/** carol's endorsed v2 fields for a seed of `channelId`/`sessionId`. */
async function v2SeedFor(channelId: string, sessionId: string, firstIndex = 1) {
  const descriptor = encodeGraineEndorsementV2({
    channelId,
    sessionId,
    minterUserId: 'carol',
    minterDeviceId: 'dev-c',
    signingPublicKey: SESSION_PK,
    seedCommitment: await graineSeedCommitment(SEED),
    createdAt: 1,
  });
  return {
    channelId,
    sessionId,
    seed: SEED,
    firstIndex,
    createdAt: 1,
    version: 2,
    minterUserId: 'carol',
    minterDeviceId: 'dev-c',
    signingPublicKey: SESSION_PK,
    endorsement: await webCryptoEngine.signWithSessionKey(CAROL_DEVICE_SECRET, descriptor),
  };
}

const tree = new Map<string, Uint8Array>();
function graineMls(extra: Record<string, unknown> = {}) {
  const everyone = ['alice:alice-laptop', 'bob:dev-b', 'carol:dev-c', 'newcomer:newcomer-web'];
  return {
    distributionGroupFor: (scope: DistributionScope) =>
      scope.kind === 'workspace' ? 'g-1' : 'g-private',
    memberSignatureKey: async (_g: string, identity: string) => tree.get(identity) ?? null,
    getGroupMemberIdentities: async () => everyone,
    getEpoch: () => 5,
    isGroupDrained: () => true,
    whenGroupDrained: async () => undefined,
    waitForGroupQueueIdle: async () => undefined,
    pinnedSignatureKeys: async () => null,
    removalEpochs: async () => [],
    fetchDeviceSignatureKeys: async () => ({ kind: 'keys', keys: [] }),
    graineSignatureEngine: () => webCryptoEngine,
    getDeviceId: () => 'alice-laptop',
    ...extra,
  } as never;
}

function memoryStorage(seed: StoredGraineSession[] = []) {
  const rows = new Map(seed.map((s) => [s.sessionId, s]));
  const storage = {
    getGraineSession: async (id: string) => rows.get(id) ?? null,
    readGraineSession: async (id: string) =>
      rows.has(id) ? { kind: 'held', session: rows.get(id) } : { kind: 'absent' },
    saveGraineSession: async (s: StoredGraineSession) => {
      rows.set(s.sessionId, s);
    },
    getGraineSessionsForWorkspace: async () => [...rows.values()],
    countGraineSessionsForWorkspace: async () => rows.size,
  } as unknown as IStorage;
  return { rows, storage };
}

function wire(storage: IStorage, userId = 'alice', extra: Record<string, unknown> = {}) {
  const sendMessage = vi.fn().mockResolvedValue(undefined);
  setGraineRuntime({
    storage,
    deviceKey: () => 'device-key',
    userId,
    mlsService: graineMls({ sendMessage, ...extra }),
  });
  return sendMessage;
}

async function handle(frame: Parameters<typeof handleFrame>[0]) {
  await handleFrame(frame);
  await deferredSeedAnswersSettled();
}

function seedFrame(
  wire: Awaited<ReturnType<typeof v2SeedFor>>,
  scope: DistributionScope = workspaceScope(WS)
) {
  return {
    scope,
    workspaceId: WS,
    groupId: scope.kind === 'workspace' ? 'g-1' : 'g-private',
    sender: 'Bob',
    plaintext: encodeAppMessage(mkGraine(wire)),
  };
}

const stateText = (scope: StateScope) => stateChannelIdOf(scope);

beforeEach(() => {
  localStorage.clear();
  tree.clear();
  tree.set('carol:dev-c', CAROL_DEVICE_PK);
  graineHistoryFloor.mockReset();
  listWorkspaceMembers.mockReset();
  listWorkspaceMembers.mockResolvedValue(
    ['alice', 'bob', 'carol', 'newcomer'].map((id) => ({
      id: `m-${id}`,
      userId: id,
      role: 'member',
      joinedAt: '2026-01-01T00:00:00.000Z',
    }))
  );
  markCommunityListed(WS);
  registerChannelWorkspace(PUBLIC_SALON, WS, false);
  registerChannelWorkspace(PRIVATE_SALON, WS, true);
  registerCommunityHistoryVisibility(WS, 'shared');
  // Warnings of a refused seed are asserted by their effect (nothing stored), not their text.
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  clearParkedAsks();
  setGraineRuntime(null);
});

describe('where a state record may be held (the seed placement)', () => {
  it('a community record is stored from the community group when it names that community', async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    const channelId = stateText({ kind: 'community', workspaceId: WS });

    await handle(seedFrame(await v2SeedFor(channelId, 's-community')));

    expect(rows.get('s-community')?.channelId).toBe(channelId);
  });

  it('a community or roles record naming ANOTHER community is refused, whoever carries it', async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    for (const kind of ['community', 'roles'] as const) {
      const channelId = stateText({ kind, workspaceId: OTHER_WS });
      await handle(seedFrame(await v2SeedFor(channelId, `s-${kind}`)));
    }
    expect(rows.size).toBe(0);
  });

  it('a community or roles record is refused on a private salon group', async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    const scope = channelScope(WS, PRIVATE_SALON);
    for (const kind of ['community', 'roles'] as const) {
      const channelId = stateText({ kind, workspaceId: WS });
      await handle(seedFrame(await v2SeedFor(channelId, `s-${kind}`), scope));
    }
    expect(rows.size).toBe(0);
  });

  it('a PUBLIC salon record is stored from the community group, as its salon seeds are', async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    const channelId = stateText({ kind: 'salon', channelId: PUBLIC_SALON });

    await handle(seedFrame(await v2SeedFor(channelId, 's-public')));

    expect(rows.has('s-public')).toBe(true);
  });

  it('a PRIVATE salon record is stored from the COMMUNITY group when this viewer is listed the salon (owner, 2026-12-16)', async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    const channelId = stateText({ kind: 'salon', channelId: PRIVATE_SALON });

    await handle(seedFrame(await v2SeedFor(channelId, 's-private')));

    expect(rows.get('s-private')?.channelId).toBe(channelId);
  });

  it("a salon record on a private salon's OWN group is refused, its own salon's included", async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    const scope = channelScope(WS, PRIVATE_SALON);

    for (const [salon, id] of [
      [PRIVATE_SALON, 's-own'],
      [PUBLIC_SALON, 's-other'],
    ] as const) {
      await handle(
        seedFrame(await v2SeedFor(stateText({ kind: 'salon', channelId: salon }), id), scope)
      );
    }

    expect(rows.size).toBe(0);
  });

  it('a salon record of ANOTHER community is refused on this community group', async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    registerChannelWorkspace(UNLISTED_SALON, OTHER_WS, false);

    await handle(
      seedFrame(
        await v2SeedFor(stateText({ kind: 'salon', channelId: UNLISTED_SALON }), 's-foreign')
      )
    );

    expect(rows.size).toBe(0);
  });

  it('a record of a salon this viewer is not listed is DROPPED, never parked, and not an error', async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    const channelId = stateText({ kind: 'salon', channelId: UNLISTED_SALON });
    const noise = vi.spyOn(console, 'info');

    await handle(seedFrame(await v2SeedFor(channelId, 's-dropped')));
    expect(rows.size).toBe(0);

    // No waiting list: the salon's registration later does NOT admit it (MUTATION: parking it under
    // the salon's id would store it here). The normal repair asks for it once the salon is listed.
    registerChannelWorkspace(UNLISTED_SALON, WS, true);
    await deferredSeedAnswersSettled();
    expect(rows.size).toBe(0);
    expect(console.error).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
    expect(noise).not.toHaveBeenCalledWith(expect.stringContaining('waits'));
  });

  it('a record of a salon is kept while the community listing has not answered yet', async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    const early = '3d3d3d3d-3333-4333-8333-333333333333';
    // A community whose listing never answered in this session.
    const scope = workspaceScope(OTHER_WS);
    const frame = {
      ...seedFrame(
        await v2SeedFor(stateText({ kind: 'salon', channelId: early }), 's-early'),
        scope
      ),
      workspaceId: OTHER_WS,
    };

    await handle(frame);

    expect(rows.has('s-early')).toBe(true);
  });

  it('resolves a state text to the COMMUNITY group for every salon (the read gate and the repair target)', () => {
    expect(scopeForChannel(stateText({ kind: 'community', workspaceId: WS }))).toEqual(
      workspaceScope(WS)
    );
    expect(scopeForChannel(stateText({ kind: 'roles', workspaceId: WS }))).toEqual(
      workspaceScope(WS)
    );
    expect(scopeForChannel(stateText({ kind: 'salon', channelId: PRIVATE_SALON }))).toEqual(
      workspaceScope(WS)
    );
    expect(scopeForChannel(stateText({ kind: 'salon', channelId: PUBLIC_SALON }))).toEqual(
      workspaceScope(WS)
    );
    expect(scopeForChannel(stateText({ kind: 'salon', channelId: UNLISTED_SALON }))).toBeNull();
  });
});

describe('a state record is no conversation', () => {
  it('is never announced to the listener that loads a conversation history', () => {
    const heard: string[][] = [];
    setGraineRepairListener((ids) => heard.push(ids));

    announceGraineRepair([stateText({ kind: 'salon', channelId: PUBLIC_SALON }), PUBLIC_SALON]);

    expect(heard).toEqual([[PUBLIC_SALON]]);
    setGraineRepairListener(null);
  });
});

describe('a state seed re-reads the opened names of its community (sealed-names E2)', () => {
  afterEach(() => setGraineStateSeedListener(null));

  it('a stored state seed of each kind names its community, once, with no conversation re-read', async () => {
    const { storage } = memoryStorage();
    wire(storage);
    const heard: string[][] = [];
    const conversations: string[][] = [];
    setGraineStateSeedListener((ids) => heard.push(ids));
    setGraineRepairListener((ids) => conversations.push(ids));

    await handle(
      seedFrame(await v2SeedFor(stateText({ kind: 'community', workspaceId: WS }), 's-c'))
    );
    await handle(seedFrame(await v2SeedFor(stateText({ kind: 'roles', workspaceId: WS }), 's-r')));
    await handle(
      seedFrame(await v2SeedFor(stateText({ kind: 'salon', channelId: PUBLIC_SALON }), 's-s'))
    );

    expect(heard).toEqual([[WS], [WS], [WS]]);
    expect(conversations).toEqual([]);
    setGraineRepairListener(null);
  });

  it('a seed that is refused re-reads nothing', async () => {
    const { storage } = memoryStorage();
    wire(storage);
    const heard: string[][] = [];
    setGraineStateSeedListener((ids) => heard.push(ids));

    await handle(
      seedFrame(await v2SeedFor(stateText({ kind: 'salon', channelId: UNLISTED_SALON }), 's-no'))
    );

    expect(heard).toEqual([]);
  });

  it('a seed whose endorsement signature is bad, or one already held, re-reads nothing', async () => {
    const { storage, rows } = memoryStorage();
    wire(storage);
    const heard: string[][] = [];
    setGraineStateSeedListener((ids) => heard.push(ids));
    const channelId = stateText({ kind: 'community', workspaceId: WS });

    const forged = await v2SeedFor(channelId, 's-forged');
    const bad = new Uint8Array(forged.endorsement);
    bad[0] ^= 0xff;
    await handle(seedFrame({ ...forged, endorsement: bad }));
    expect(rows.has('s-forged')).toBe(false);
    expect(heard).toEqual([]);

    // The same session again, at the same floor: held already, so nothing new to open.
    const good = await v2SeedFor(channelId, 's-good');
    await handle(seedFrame(good));
    expect(heard).toEqual([[WS]]);
    await handle(seedFrame(good));
    expect(heard).toEqual([[WS]]);
  });

  it('a listener that throws at the close of a drain neither loses the conversations nor the next announcement', () => {
    const conversations: string[][] = [];
    let calls = 0;
    setGraineRepairListener((ids) => conversations.push(ids));
    setGraineStateSeedListener(() => {
      calls += 1;
      throw new Error('boom');
    });

    holdGraineRepairs();
    announceGraineRepair([stateText({ kind: 'community', workspaceId: WS }), PUBLIC_SALON]);
    expect(() => releaseGraineRepairs()).not.toThrow();
    expect(calls).toBe(1);
    expect(conversations).toEqual([[PUBLIC_SALON]]);

    announceGraineRepair([stateText({ kind: 'roles', workspaceId: WS })]);
    expect(calls).toBe(2);
    setGraineRepairListener(null);
  });

  it('a sign-out inside a drain forgets the held communities: the next account flushes none of them', () => {
    const heard: string[][] = [];
    holdGraineRepairs();
    announceGraineRepair([stateText({ kind: 'community', workspaceId: WS })]);
    setGraineRuntime(null);
    setGraineStateSeedListener((ids) => heard.push(ids));
    releaseGraineRepairs();
    expect(heard).toEqual([]);
  });

  it('a seed that lands before the shell mounted is re-read when the listener is wired, once', () => {
    const heard: string[][] = [];
    announceGraineRepair([stateText({ kind: 'community', workspaceId: WS })]);
    expect(heard).toEqual([]);
    setGraineStateSeedListener((ids) => heard.push(ids));
    expect(heard).toEqual([[WS]]);
    setGraineStateSeedListener((ids) => heard.push(ids));
    expect(heard).toEqual([[WS]]);
  });

  it('a sign-out forgets the communities kept for a listener not yet wired', () => {
    const heard: string[][] = [];
    announceGraineRepair([stateText({ kind: 'community', workspaceId: WS })]);
    setGraineRuntime(null);
    setGraineStateSeedListener((ids) => heard.push(ids));
    expect(heard).toEqual([]);
  });

  it('inside a drain the communities are held and re-read once at its close', () => {
    const heard: string[][] = [];
    setGraineStateSeedListener((ids) => heard.push(ids));

    holdGraineRepairs();
    announceGraineRepair([
      stateText({ kind: 'community', workspaceId: WS }),
      stateText({ kind: 'salon', channelId: PUBLIC_SALON }),
      stateText({ kind: 'roles', workspaceId: WS }),
    ]);
    expect(heard).toEqual([]);
    releaseGraineRepairs();

    expect(heard).toEqual([[WS]]);
  });
});

describe('a state record under a community set to joined', () => {
  beforeEach(() => registerCommunityHistoryVisibility(WS, 'joined'));

  it('a bundle mixing ordinary and state seeds loses none, and no floor is asked for a state text', async () => {
    // The newcomer's side. One floor refusal drops a WHOLE bundle (`seedsWeMayKeep` fails closed),
    // so a state seed routed to the floor query would lose the ordinary seed beside it too.
    graineHistoryFloor.mockImplementation(async (channelId: string) => {
      if (channelId !== PUBLIC_SALON) throw new Error(`no such salon: ${channelId}`);
      return { 's-ordinary': 0 };
    });
    const { storage, rows } = memoryStorage();
    wire(storage, 'newcomer');
    const seeds = [
      await v2SeedFor(PUBLIC_SALON, 's-ordinary', 0),
      await v2SeedFor(stateText({ kind: 'community', workspaceId: WS }), 's-state'),
      await v2SeedFor(stateText({ kind: 'salon', channelId: PUBLIC_SALON }), 's-state-salon'),
    ];

    await handle({
      scope: workspaceScope(WS),
      workspaceId: WS,
      groupId: 'g-1',
      sender: 'alice',
      plaintext: encodeAppMessage(mkGraineBundle({ workspaceId: WS, requestId: 'r-1', seeds })),
    });

    expect([...rows.keys()].sort()).toEqual(['s-ordinary', 's-state', 's-state-salon']);
    for (const call of graineHistoryFloor.mock.calls) {
      expect(String(call[0])).not.toContain('state1:');
    }
  });

  it('answers a request for a state session by name, with no floor and no admission gate, and a newcomer opens the record end to end', async () => {
    // THE ANSWERER (alice) holds the record's session; the ASKER is a newcomer who arrived after
    // the write. Under `joined` an ordinary session minted before the arrival is withheld: a record
    // is CURRENT state and is handed whole.
    const channelId = stateText({ kind: 'community', workspaceId: WS });
    const body: StateRecordBody = {
      content: { kind: 'community', name: 'BDE', slug: 'bde' },
      origin: 'authored',
      basedOnPlainRev: 1,
    };
    const sealed = await sealStateRecord({
      scope: { kind: 'community', workspaceId: WS },
      counter: 7,
      body,
      seed: SEED,
      sessionId: 's-record',
      minterUserId: 'carol',
      sessionSecret: SESSION_SECRET,
      engine: webCryptoEngine,
    });
    const wireSeed = await v2SeedFor(channelId, 's-record', 7);
    const held: StoredGraineSession = {
      workspaceId: WS,
      channelId,
      sessionId: 's-record',
      senderId: 'carol',
      seedB64: toBase64(SEED),
      firstIndex: 7,
      createdAt: 1,
      v2: {
        minterDeviceId: 'dev-c',
        signingPublicKeyB64: toBase64(SESSION_PK),
        endorsementB64: toBase64(wireSeed.endorsement),
      },
    };
    graineHistoryFloor.mockRejectedValue(new Error('a state session never asks for a floor'));
    const answerer = memoryStorage([held]);
    const sendMessage = wire(answerer.storage, 'alice');

    await handle({
      scope: workspaceScope(WS),
      workspaceId: WS,
      groupId: 'g-1',
      sender: 'newcomer',
      senderDeviceId: 'newcomer-web',
      plaintext: encodeAppMessage(
        mkGraineRequest({
          workspaceId: WS,
          kind: canari.GraineRequestKind.GRAINE_REQUEST_KIND_SESSIONS,
          sessionIds: ['s-record'],
          answererUserId: 'alice',
          requestId: 'r-9',
        })
      ),
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    const answer = decodeAppMessage(sendMessage.mock.calls[0][1]);
    expect(answer?.graineBundle?.seeds?.map((s) => s.sessionId)).toEqual(['s-record']);
    expect(graineHistoryFloor).not.toHaveBeenCalled();

    // THE NEWCOMER absorbs that very answer under `joined`, then opens the record.
    const newcomer = memoryStorage();
    wire(newcomer.storage, 'newcomer');
    await handle({
      scope: workspaceScope(WS),
      workspaceId: WS,
      groupId: 'g-1',
      sender: 'alice',
      plaintext: sendMessage.mock.calls[0][1],
    });
    const stored = newcomer.rows.get('s-record');
    expect(stored?.senderId).toBe('carol');
    const opened = await openStateRecord({
      scope: { kind: 'community', workspaceId: WS },
      counter: 7,
      sessionId: 's-record',
      minterUserId: stored!.senderId,
      seed: Uint8Array.from(atob(stored!.seedB64), (c) => c.charCodeAt(0)),
      signingPublicKey: SESSION_PK,
      sealed,
      engine: webCryptoEngine,
    });
    expect(opened).toEqual(body);
  });

  it('a state session held for a salon the listing then did NOT name is answered MISSING, not in silence', async () => {
    // Stored while the listing had not answered; the listing then answered without that salon, so
    // this device may no longer carry it. Silence would leave the asker waiting; "missing" lets it
    // elect the next member. MUTATION: dropping the state branch of `gatherNamedSessions` sends
    // nothing at all.
    const channelId = stateText({ kind: 'salon', channelId: UNLISTED_SALON });
    const wireSeed = await v2SeedFor(channelId, 's-stale', 4);
    const held: StoredGraineSession = {
      workspaceId: WS,
      channelId,
      sessionId: 's-stale',
      senderId: 'carol',
      seedB64: toBase64(SEED),
      firstIndex: 4,
      createdAt: 1,
      v2: {
        minterDeviceId: 'dev-c',
        signingPublicKeyB64: toBase64(SESSION_PK),
        endorsementB64: toBase64(wireSeed.endorsement),
      },
    };
    const sendMessage = wire(memoryStorage([held]).storage, 'alice');

    await handle({
      scope: workspaceScope(WS),
      workspaceId: WS,
      groupId: 'g-1',
      sender: 'newcomer',
      senderDeviceId: 'newcomer-web',
      plaintext: encodeAppMessage(
        mkGraineRequest({
          workspaceId: WS,
          kind: canari.GraineRequestKind.GRAINE_REQUEST_KIND_SESSIONS,
          sessionIds: ['s-stale'],
          answererUserId: 'alice',
          requestId: 'r-10',
        })
      ),
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    const bundle = decodeAppMessage(sendMessage.mock.calls[0][1])?.graineBundle;
    expect(bundle?.seeds ?? []).toHaveLength(0);
    expect(bundle?.missingSessionIds).toEqual(['s-stale']);
  });

  it('a history ask is never answered with a state session, and a store of state sessions only answers "I hold nothing"', async () => {
    const channelId = stateText({ kind: 'community', workspaceId: WS });
    const wireSeed = await v2SeedFor(channelId, 's-record', 1);
    const held: StoredGraineSession = {
      workspaceId: WS,
      channelId,
      sessionId: 's-record',
      senderId: 'carol',
      seedB64: toBase64(SEED),
      firstIndex: 1,
      createdAt: 1,
      v2: {
        minterDeviceId: 'dev-c',
        signingPublicKeyB64: toBase64(SESSION_PK),
        endorsementB64: toBase64(wireSeed.endorsement),
      },
    };
    const answerer = memoryStorage([held]);
    const sendMessage = wire(answerer.storage, 'alice');
    const warn = vi.mocked(console.warn);

    await handle({
      scope: workspaceScope(WS),
      workspaceId: WS,
      groupId: 'g-1',
      sender: 'newcomer',
      senderDeviceId: 'newcomer-web',
      plaintext: encodeAppMessage(
        mkGraineRequest({
          workspaceId: WS,
          kind: canari.GraineRequestKind.GRAINE_REQUEST_KIND_HISTORY,
          answererUserId: 'alice',
          requestId: 'r-h',
        })
      ),
    });

    const answer = decodeAppMessage(sendMessage.mock.calls[0][1]);
    expect(answer?.graineBundle?.seeds ?? []).toEqual([]);
    // No state session is history: the answer is the true "nothing for you", not a silence, and no
    // false "seed rows do not open with this device's key" warning is raised.
    expect(answer?.graineBundle?.holdsNothing).toBe(true);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('do not open');
  });

  it('a mixed named ask hands the state session even when the ordinary one is floored away', async () => {
    registerCommunityHistoryVisibility(WS, 'joined');
    graineHistoryFloor.mockResolvedValue({}); // nothing readable of the ordinary session
    const channelId = stateText({ kind: 'salon', channelId: PUBLIC_SALON });
    const ordinary: StoredGraineSession = {
      workspaceId: WS,
      channelId: PUBLIC_SALON,
      sessionId: 's-ordinary',
      senderId: 'carol',
      seedB64: toBase64(SEED),
      firstIndex: 0,
      createdAt: 1,
      v2: {
        minterDeviceId: 'dev-c',
        signingPublicKeyB64: toBase64(SESSION_PK),
        endorsementB64: toBase64(new Uint8Array(64)),
      },
    };
    const state: StoredGraineSession = {
      ...ordinary,
      channelId,
      sessionId: 's-state',
      firstIndex: 3,
    };
    const sendMessage = wire(memoryStorage([ordinary, state]).storage, 'alice');

    await handle({
      scope: workspaceScope(WS),
      workspaceId: WS,
      groupId: 'g-1',
      sender: 'newcomer',
      senderDeviceId: 'newcomer-web',
      plaintext: encodeAppMessage(
        mkGraineRequest({
          workspaceId: WS,
          kind: canari.GraineRequestKind.GRAINE_REQUEST_KIND_SESSIONS,
          sessionIds: ['s-ordinary', 's-state'],
          answererUserId: 'alice',
          requestId: 'r-m',
        })
      ),
    });

    const answer = decodeAppMessage(sendMessage.mock.calls[0][1]);
    expect(answer?.graineBundle?.seeds?.map((s) => s.sessionId)).toEqual(['s-state']);
  });
});
