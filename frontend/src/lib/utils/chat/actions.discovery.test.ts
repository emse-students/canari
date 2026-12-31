// @vitest-environment happy-dom
import type { Conversation } from '$lib/types';
import type { IMlsService } from '$lib/mlsService';
import { discoverMissingGroups, uiKeptLatch } from './actions';
import {
  forgetMlsGroupIfPresent,
  purgeLocalConversationRecord,
  purgeOrphanGroup,
} from './groupActions';
import { enumerateNotReadyGroups, markGroupNotReady } from './notReadyRegistry';

vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));
import { showToast } from '$lib/stores/toast.svelte';

vi.mock('$lib/utils/hex', () => ({
  saveMlsState: vi.fn().mockResolvedValue(undefined),
}));

function makeMls(overrides: Partial<IMlsService> = {}): IMlsService {
  // BOTH HALVES OF ONE ACT, mirrored from `BaseMlsService`. Dropping a group goes through
  // `forgetDistributionGroupById`, which erases the tree AND the note classifying it as a seed
  // carrier - a note left behind would answer "distribution group" for state the device no longer
  // holds, and the sweep spares whatever that note names. A stub with only `forgetGroup` would turn
  // the call into a caught `TypeError` and every assertion here would pass for the wrong reason.
  //
  // The held-check is kept too, because "only when WASM knows the group" is a real claim: the real
  // method returns false, and forgets nothing, for a group this device holds nothing under. Read
  // lazily off the built object so a test overriding `getLocalGroups` or `forgetGroup` still gets a
  // consistent pair.
  const built: Record<string, unknown> = {
    getUserGroups: vi.fn().mockResolvedValue([]),
    getLocalGroups: vi.fn().mockReturnValue([]),
    getEpoch: vi.fn().mockReturnValue(0),
    forgetGroup: vi.fn(),
    persistCheckpoint: vi.fn().mockResolvedValue(undefined),
    getDismissedGroups: vi.fn().mockResolvedValue({ kind: 'listed', groupIds: [] }),
    getGroupServerStatus: vi.fn().mockResolvedValue('absent'),
    // Asked by the one-time name statement of an undated, named group (sealed-names.md, step 2):
    // drained, then the group row read above answers `absent`, so nothing is ever stated here.
    isGroupDrained: vi.fn().mockReturnValue(true),
    getGroupUserMembers: vi.fn().mockResolvedValue([]),
    isDistributionGroup: vi.fn().mockReturnValue(false),
    noteDistributionGroup: vi.fn(),
    // Creating a placeholder ANNOUNCES it: a frame already buffered `absent-conversation` for this
    // group becomes routable at exactly this instant. Stubbed here rather than per test because
    // every path through `ensureConversationForServerGroup` that creates a row calls it.
    notifyConversationAvailable: vi.fn(),
    registerDistributionGroup: vi.fn(),
    forgetDistributionGroupById: vi.fn(async (groupId: string) => {
      const local = (built.getLocalGroups as () => string[])();
      if (!local.includes(groupId)) return false;
      (built.forgetGroup as (id: string, minEpoch: number) => void)(groupId, 0);
      await (built.persistCheckpoint as () => Promise<void>)();
      return true;
    }),
    ...overrides,
  };
  return built as unknown as IMlsService;
}

describe('forgetMlsGroupIfPresent', () => {
  it('calls forgetGroup only when WASM knows the group', async () => {
    const mlsService = makeMls({
      getLocalGroups: vi.fn().mockReturnValue(['g1']),
    });
    expect(await forgetMlsGroupIfPresent(mlsService, 'g1')).toBe(true);
    expect(mlsService.forgetGroup).toHaveBeenCalledWith('g1', 0);
    expect(await forgetMlsGroupIfPresent(mlsService, 'missing')).toBe(false);
  });
});

describe('purgeLocalConversationRecord', () => {
  it('removes map entry and IndexedDB row without touching MLS', async () => {
    const conversations = new Map<string, Conversation>([
      [
        'g1',
        {
          id: 'g1',
          contactName: 'g1',
          name: 'Test',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
        },
      ],
    ]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls();

    await purgeLocalConversationRecord({
      conversations,
      contactKey: 'g1',
      groupId: 'g1',
      userId: 'user-a',
      deleteConversation,
    });

    expect(conversations.has('g1')).toBe(false);
    expect(deleteConversation).toHaveBeenCalledWith('g1');
    expect(mlsService.forgetGroup).not.toHaveBeenCalled();
  });

  it('drops the recovery marker with the row, so no re-add outlives the conversation (ADM-2)', async () => {
    const conversations = new Map<string, Conversation>([
      [
        'g1',
        {
          id: 'g1',
          contactName: 'g1',
          name: 'Test',
          messages: [],
          lifecycle: 'pending',
          mlsStateHex: null,
        },
      ],
    ]);
    localStorage.clear();
    markGroupNotReady('user-a', 'g1');
    markGroupNotReady('user-a', 'g2');

    await purgeLocalConversationRecord({
      conversations,
      contactKey: 'g1',
      groupId: 'g1',
      userId: 'user-a',
    });

    // The watchdog enumerates this registry; the other group's marker is not this row's to drop.
    expect(enumerateNotReadyGroups('user-a')).toEqual(['g2']);
  });
});

describe('purgeOrphanGroup', () => {
  it('forgets MLS then persists state then drops UI row', async () => {
    const conversations = new Map<string, Conversation>([
      [
        'g1',
        {
          id: 'g1',
          contactName: 'g1',
          name: 'Test',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
        },
      ],
    ]);
    const mlsService = makeMls({
      getLocalGroups: vi.fn().mockReturnValue(['g1']),
    });

    await purgeOrphanGroup({
      conversations,
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      contactKey: 'g1',
      groupId: 'g1',
    });

    expect(mlsService.forgetGroup).toHaveBeenCalledWith('g1', 0);
    // The forget has to reach disk, whatever "disk" means on this platform - which is exactly why
    // the assertion is on the checkpoint and not on `saveState`, whose result web still has to store.
    expect(mlsService.persistCheckpoint).toHaveBeenCalledWith();
    expect(conversations.has('g1')).toBe(false);
  });
});

describe('discoverMissingGroups - the reads of one sweep leave together (weak-network audit, 2026-11-10)', () => {
  it('asks every absent conversation its status before the first is answered, and the dismissed list beside the group list', async () => {
    const ids = ['a1', 'a2', 'a3'];
    const conversations = new Map<string, Conversation>(
      ids.map((id) => [
        id,
        { id, contactName: id, name: id, messages: [], lifecycle: 'active', mlsStateHex: null },
      ])
    );
    const pending: Array<() => void> = [];
    const getGroupServerStatus = vi.fn(
      (groupId: string) =>
        new Promise((resolve) =>
          pending.push(() => resolve({ groupId, deletedAt: '2026-01-01T00:00:00Z' }))
        )
    );
    let releaseGroups: (rows: unknown[]) => void = () => {};
    const getUserGroups = vi.fn(() => new Promise<unknown[]>((r) => (releaseGroups = r)));
    const mlsService = makeMls({
      getUserGroups,
      getGroupServerStatus,
    } as unknown as Partial<IMlsService>);

    const sweep = discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      saveConversation: vi.fn().mockResolvedValue(undefined),
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      log: vi.fn(),
    });
    // The group list is still unanswered, and the dismissed list has already left.
    await vi.waitFor(() => expect(getUserGroups).toHaveBeenCalledTimes(1));
    expect(mlsService.getDismissedGroups).toHaveBeenCalledTimes(1);
    releaseGroups([]);

    await vi.waitFor(() => expect(getGroupServerStatus).toHaveBeenCalledTimes(3));
    for (const release of pending) release();
    await sweep;

    expect(getGroupServerStatus.mock.calls.map((c) => c[0])).toEqual(ids);
    // Each answer still reached its own conversation: a tombstone keeps the row, retired.
    for (const id of ids) expect(conversations.get(id)?.lifecycle).toBe('removed');
  });

  const sweepOf = (mlsService: IMlsService, conversations: Map<string, Conversation>) =>
    discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      saveConversation: vi.fn().mockResolvedValue(undefined),
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      log: vi.fn(),
    });
  const row = (id: string): Conversation => ({
    id,
    contactName: id,
    name: id,
    messages: [],
    lifecycle: 'active',
    mlsStateHex: null,
  });

  it('never asks the status of a dismissed conversation: it is purged unasked', async () => {
    const conversations = new Map<string, Conversation>([
      ['gone', row('gone')],
      ['kept', row('kept')],
    ]);
    const mlsService = makeMls({
      getDismissedGroups: vi.fn().mockResolvedValue({ kind: 'listed', groupIds: ['gone'] }),
      getGroupServerStatus: vi.fn().mockResolvedValue('error'),
    });
    await sweepOf(mlsService, conversations);
    expect(vi.mocked(mlsService.getGroupServerStatus).mock.calls.map((c) => c[0])).toEqual([
      'kept',
    ]);
    expect(conversations.has('gone')).toBe(false);
  });

  it('asks a row that arrived DURING the reads at its turn in the loop, once', async () => {
    const conversations = new Map<string, Conversation>([['early', row('early')]]);
    const getGroupServerStatus = vi.fn(async (groupId: string) => {
      // A placeholder made while the sweep's reads were in flight: the prefetch never saw it.
      if (groupId === 'early') conversations.set('late', row('late'));
      return 'error' as const;
    });
    const mlsService = makeMls({ getGroupServerStatus });
    await sweepOf(mlsService, conversations);
    expect(getGroupServerStatus.mock.calls.map((c) => c[0])).toEqual(['early', 'late']);
  });

  it('says nothing about the dismissed list on a dead link, where nothing reads it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
      getDismissedGroups: vi.fn().mockResolvedValue({
        kind: 'failed',
        transport: true,
        error: new TypeError('Failed to fetch'),
      }),
    });
    await sweepOf(mlsService, new Map([['c1', row('c1')]]));
    expect(warn.mock.calls.flat().join(' ')).not.toContain('dismissed-groups');
    warn.mockRestore();
  });

  it('says a refused dismissed list once, where the list is used, and purges nothing on it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const conversations = new Map<string, Conversation>([['c1', row('c1')]]);
    const mlsService = makeMls({
      getDismissedGroups: vi.fn().mockResolvedValue({ kind: 'refused', status: 503 }),
      getGroupServerStatus: vi.fn().mockResolvedValue('error'),
    });
    await sweepOf(mlsService, conversations);
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('dismissed'));
    expect(lines).toEqual([expect.stringContaining('503')]);
    expect(conversations.has('c1')).toBe(true);
    warn.mockRestore();
  });
});

describe('discoverMissingGroups orphan cleanup', () => {
  it('marks an established conversation deletedRemotely (not purged) when it is a server tombstone', async () => {
    // A ready conversation absent from our membership BUT still present server-side with
    // deletedAt (deleted by a peer / us on another device). We land on a deletedRemotely
    // tombstone instead of a silent purge: the user keeps the row, sees the banner and
    // deletes it locally. (A silent purge would let them type into a dead group.) We only
    // purge if getGroupServerStatus confirms total absence ('absent').
    const conversations = new Map<string, Conversation>([
      [
        'orphan-id',
        {
          id: 'orphan-id',
          contactName: 'orphan-id',
          name: 'Orphelin',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
        },
      ],
    ]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const saveConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([]),
      getLocalGroups: vi.fn().mockReturnValue([]),
      // Tombstone: the dm_groups row still exists with deletedAt -> keep + banner.
      getGroupServerStatus: vi
        .fn()
        .mockResolvedValue({ groupId: 'orphan-id', deletedAt: '2026-01-01T00:00:00Z' }),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation,
      saveConversation,
      log: vi.fn(),
    });

    expect(conversations.has('orphan-id')).toBe(true);
    expect(conversations.get('orphan-id')?.lifecycle).toBe('removed');
    expect(deleteConversation).not.toHaveBeenCalled();
    expect(saveConversation).toHaveBeenCalledWith('orphan-id');
  });

  it("takes the avatar from the server's row, never a label - a placeholder included", async () => {
    // Sealed names, slice C: the server names no group. A list that still carries a name (an older
    // server) is never read for one: a row holding only its id stays a placeholder, drawn by its
    // members until a frame, the join push or the register answer names it. The avatar is seeded.
    const conversations = new Map<string, Conversation>([
      [
        'g1',
        {
          id: 'g1',
          contactName: 'g1',
          name: 'a'.repeat(64),
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
          conversationType: 'group',
          imageMediaId: null,
        },
      ],
    ]);
    const saveConversation = vi.fn().mockResolvedValue(undefined);
    const log = vi.fn();
    const mlsService = makeMls({
      getUserGroups: vi
        .fn()
        .mockResolvedValue([
          { groupId: 'g1', name: 'Les ROOTz', isGroup: true, imageMediaId: 'img-9' },
        ]),
      getLocalGroups: vi.fn().mockReturnValue(['g1']),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      saveConversation,
      log,
    });

    expect(conversations.get('g1')?.name).toBe('a'.repeat(64));
    expect(conversations.get('g1')?.imageMediaId).toBe('img-9');
    expect(saveConversation).toHaveBeenCalledWith('g1');
    const said = log.mock.calls.map((c) => String(c[0]));
    expect(said.some((l) => l.includes('relabelled'))).toBe(false);
    expect(said.join('\n')).not.toContain('Les ROOTz');
  });

  it('never wipes an ENCRYPTED picture a frame stated: the server names none, so its list says null', async () => {
    // The group picture is sealed (groupImage.ts): the list carries no id for it, and used to be the
    // authority on the picture - a sweep would have erased it on every connection.
    const REF = { key: 'a'.repeat(64), iv: 'b'.repeat(24), mimeType: 'image/jpeg', size: 10 };
    const conversations = new Map<string, Conversation>([
      [
        'g1',
        {
          id: 'g1',
          contactName: 'g1',
          name: 'Les ROOTz',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
          conversationType: 'group',
          imageMediaId: 'sealed-1',
          imageRef: REF,
          imageAt: 1_700_000_000_000,
        },
      ],
    ]);
    const saveConversation = vi.fn().mockResolvedValue(undefined);

    await discoverMissingGroups({
      mlsService: makeMls({
        getUserGroups: vi
          .fn()
          .mockResolvedValue([{ groupId: 'g1', name: '', isGroup: true, imageMediaId: null }]),
        getLocalGroups: vi.fn().mockReturnValue(['g1']),
      }),
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      saveConversation,
      log: vi.fn(),
    });

    expect(conversations.get('g1')).toMatchObject({ imageMediaId: 'sealed-1', imageRef: REF });
  });

  // THE WINDOW THE REVIEW NAMED: between a picture frame and its PATCH the list still serves the
  // OLDER public picture. Taking it would replace the encrypted picture (whose key only the frame
  // carried) and the next list, now null, would erase it: lost for good on this device.
  describe('a row a frame dated against a public picture the list names', () => {
    const REF = { key: 'a'.repeat(64), iv: 'b'.repeat(24), mimeType: 'image/jpeg', size: 10 };
    const FRAME_AT = 1_700_000_000_000;
    async function sweep(listed: { imageMediaId: string | null; imageAt?: number | null }) {
      const conversations = new Map<string, Conversation>([
        [
          'g1',
          {
            id: 'g1',
            contactName: 'g1',
            name: 'Les ROOTz',
            messages: [],
            lifecycle: 'active',
            mlsStateHex: null,
            conversationType: 'group',
            imageMediaId: 'sealed-1',
            imageRef: REF,
            imageAt: FRAME_AT,
          },
        ],
      ]);
      await discoverMissingGroups({
        mlsService: makeMls({
          getUserGroups: vi
            .fn()
            .mockResolvedValue([{ groupId: 'g1', name: '', isGroup: true, ...listed }]),
          getLocalGroups: vi.fn().mockReturnValue(['g1']),
        }),
        userId: 'user-a',
        deviceKeyB64: '1234',
        addMessageToChat: vi.fn().mockResolvedValue(undefined),
        conversations,
        deleteConversation: vi.fn().mockResolvedValue(undefined),
        saveConversation: vi.fn().mockResolvedValue(undefined),
        log: vi.fn(),
      });
      return conversations.get('g1');
    }

    it('keeps the encrypted picture when the list names an older public one', async () => {
      expect(await sweep({ imageMediaId: 'public-old', imageAt: FRAME_AT - 5_000 })).toMatchObject({
        imageMediaId: 'sealed-1',
        imageRef: REF,
        imageAt: FRAME_AT,
      });
    });

    it('keeps it when the list names a public picture it does not date at all', async () => {
      expect(await sweep({ imageMediaId: 'public-old' })).toMatchObject({
        imageMediaId: 'sealed-1',
        imageRef: REF,
      });
    });

    it('takes a public picture the list dates LATER (an older client set it after the frame)', async () => {
      const row = await sweep({ imageMediaId: 'public-new', imageAt: FRAME_AT + 5_000 });
      expect(row?.imageMediaId).toBe('public-new');
      expect(row?.imageRef).toBeUndefined();
    });

    it('never lets a newer-dated null erase it: that is a sealed statement or a removal it holds frames for', async () => {
      expect(await sweep({ imageMediaId: null, imageAt: FRAME_AT + 5_000 })).toMatchObject({
        imageMediaId: 'sealed-1',
        imageRef: REF,
      });
    });
  });

  // CONTROL: a name that already agrees with the server must move nothing and say nothing. Without
  // this, widening the repair to every active group (rather than only the missing ones) could log
  // once per group per sweep - noise that would train its reader to skip the line above.
  it('says nothing, and writes nothing, when the stored group name already agrees', async () => {
    const conversations = new Map<string, Conversation>([
      [
        'g1',
        {
          id: 'g1',
          contactName: 'Les ROOTz',
          name: 'Les ROOTz',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
          conversationType: 'group',
          imageMediaId: 'img-9',
        },
      ],
    ]);
    const saveConversation = vi.fn().mockResolvedValue(undefined);
    const log = vi.fn();

    await discoverMissingGroups({
      mlsService: makeMls({
        getUserGroups: vi
          .fn()
          .mockResolvedValue([
            { groupId: 'g1', name: 'Les ROOTz', isGroup: true, imageMediaId: 'img-9' },
          ]),
        getLocalGroups: vi.fn().mockReturnValue(['g1']),
      }),
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      saveConversation,
      log,
    });

    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain('relabelled');
    expect(saveConversation).not.toHaveBeenCalled();
  });

  // A NAME THE LIST DISAGREES WITH - dated by a frame, or undated - is neither relabelled nor said:
  // the list is not read for a group's name any more (sealed names, slice C), so a disagreement with
  // it is no fact, and a line on every sweep would be one its reader learns to skip.
  it('leaves every group name the list disagrees with, and says nothing about it', async () => {
    const base = {
      messages: [],
      lifecycle: 'active' as const,
      mlsStateHex: null,
      conversationType: 'group' as const,
      imageMediaId: null,
    };
    const conversations = new Map<string, Conversation>([
      [
        'g1',
        { ...base, id: 'g1', contactName: 'g1', name: 'Les ROOTz', nameAt: Date.UTC(2026, 10, 17) },
      ],
      ['g2', { ...base, id: 'g2', contactName: 'g2', name: 'Plus tard' }],
    ]);
    const log = vi.fn();
    await discoverMissingGroups({
      mlsService: makeMls({
        getUserGroups: vi.fn().mockResolvedValue([
          { groupId: 'g1', name: 'Groupe', isGroup: true, imageMediaId: null },
          { groupId: 'g2', name: 'Avant', isGroup: true, imageMediaId: null },
        ]),
        getLocalGroups: vi.fn().mockReturnValue(['g1', 'g2']),
      }),
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      saveConversation: vi.fn().mockResolvedValue(undefined),
      log,
    });
    expect(conversations.get('g1')?.name).toBe('Les ROOTz');
    expect(conversations.get('g2')?.name).toBe('Plus tard');
    const said = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(said).not.toContain('relabelled');
    expect(said).not.toContain('names it differently');
  });

  // CONTROL: a DM whose stored label differs from the server row must NOT be relabelled. The
  // server's name for a DM is the canonical `self::peer` KEY, so adopting it would put a pair of
  // uuids in the sidebar where a first name belongs - the defect the `isGroup` guard exists for.
  it('never relabels a DM from the server row', async () => {
    const conversations = new Map<string, Conversation>([
      [
        'peer-b',
        {
          id: 'dm1',
          contactName: 'peer-b',
          name: 'Bernard',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
          conversationType: 'direct',
          directPeerId: 'peer-b',
          imageMediaId: null,
        },
      ],
    ]);
    const saveConversation = vi.fn().mockResolvedValue(undefined);
    const log = vi.fn();

    await discoverMissingGroups({
      mlsService: makeMls({
        getUserGroups: vi
          .fn()
          .mockResolvedValue([{ groupId: 'dm1', name: 'user-a::peer-b', isGroup: false }]),
        getLocalGroups: vi.fn().mockReturnValue(['dm1']),
      }),
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      saveConversation,
      log,
    });

    expect(conversations.get('peer-b')?.name).toBe('Bernard');
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain('relabelled');
  });

  it("purge une conversation que l'utilisateur a dismissée (suppression/quitter manuel, regles 3/5)", async () => {
    const conversations = new Map<string, Conversation>([
      [
        'dismissed-id',
        {
          id: 'dismissed-id',
          contactName: 'dismissed-id',
          name: 'Dismissée',
          messages: [],
          lifecycle: 'removed', // even marked, an explicit dismiss purges it on all devices
          mlsStateHex: null,
        },
      ],
    ]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([]),
      getLocalGroups: vi.fn().mockReturnValue([]),
      getDismissedGroups: vi.fn().mockResolvedValue({ kind: 'listed', groupIds: ['dismissed-id'] }),
      // Even if the group still exists server-side, dismiss takes priority -> purge.
      getGroupServerStatus: vi.fn().mockResolvedValue({ groupId: 'dismissed-id', deletedAt: null }),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation,
      log: vi.fn(),
    });

    expect(conversations.has('dismissed-id')).toBe(false);
    expect(deleteConversation).toHaveBeenCalledWith('dismissed-id');
  });

  it('garde une conversation vivante ou on est ENCORE membre (snapshot perime, anti-race)', async () => {
    const conversations = new Map<string, Conversation>([
      [
        'fresh-id',
        {
          id: 'fresh-id',
          contactName: 'fresh-id',
          name: 'Fraiche',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
        },
      ],
    ]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const saveConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([]), // stale snapshot: does not list fresh-id
      getLocalGroups: vi.fn().mockReturnValue([]),
      getGroupServerStatus: vi.fn().mockResolvedValue({ groupId: 'fresh-id', deletedAt: null }),
      // Fresh dm_group_members: we are still a member -> keep active, DO NOT mark.
      getGroupUserMembers: vi.fn().mockResolvedValue([{ userId: 'user-a' }]),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation,
      saveConversation,
      log: vi.fn(),
    });

    expect(conversations.has('fresh-id')).toBe(true);
    expect(conversations.get('fresh-id')?.lifecycle).not.toBe('removed');
    expect(deleteConversation).not.toHaveBeenCalled();
  });

  it("marque deletedRemotely une exclusion (groupe vivant, on n'est PLUS membre)", async () => {
    const conversations = new Map<string, Conversation>([
      [
        'excluded-id',
        {
          id: 'excluded-id',
          contactName: 'excluded-id',
          name: 'Exclu',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
        },
      ],
    ]);
    const saveConversation = vi.fn().mockResolvedValue(undefined);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([]),
      getLocalGroups: vi.fn().mockReturnValue([]),
      getGroupServerStatus: vi.fn().mockResolvedValue({ groupId: 'excluded-id', deletedAt: null }),
      // Group alive but we are NOT in the members -> exclusion -> banner.
      getGroupUserMembers: vi.fn().mockResolvedValue([{ userId: 'someone-else' }]),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation,
      saveConversation,
      log: vi.fn(),
    });

    expect(conversations.has('excluded-id')).toBe(true);
    expect(conversations.get('excluded-id')?.lifecycle).toBe('removed');
    expect(deleteConversation).not.toHaveBeenCalled();
  });

  it('purges a placeholder (never-ready) UI row when absent from server', async () => {
    const conversations = new Map<string, Conversation>([
      [
        'orphan-id',
        {
          id: 'orphan-id',
          contactName: 'orphan-id',
          name: 'Orphelin',
          messages: [],
          lifecycle: 'pending',
          mlsStateHex: null,
        },
      ],
    ]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([]),
      getLocalGroups: vi.fn().mockReturnValue([]),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation,
      log: vi.fn(),
    });

    expect(conversations.has('orphan-id')).toBe(false);
    expect(deleteConversation).toHaveBeenCalledWith('orphan-id');
  });

  it('forgets phantom MLS group even without UI conversation row', async () => {
    const conversations = new Map<string, Conversation>();
    // THE SERVER LIST IS NOT EMPTY, AND IT USED TO BE. This test says "a local tree with no
    // conversation row is still swept", and it reached for `[]` as the shortest way to make
    // `phantom-mls` absent from it - which also made the list unusable as evidence under the guard
    // `initializeConnection` had all along and this side did not (D5). A live group it is not about
    // keeps the list believable and leaves the assertion measuring what it is named for.
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([{ groupId: 'live-elsewhere', name: 'x' }]),
      getLocalGroups: vi.fn().mockReturnValue(['phantom-mls']),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      log: vi.fn(),
    });

    expect(mlsService.forgetGroup).toHaveBeenCalledWith('phantom-mls', 0);
    // The forget has to reach disk, whatever "disk" means on this platform - which is exactly why
    // the assertion is on the checkpoint and not on `saveState`, whose result web still has to store.
    expect(mlsService.persistCheckpoint).toHaveBeenCalledWith();
  });

  it('purges a conversation row that the server identifies as a Graine distribution group', async () => {
    const conversations = new Map<string, Conversation>([
      [
        'graine-group',
        {
          id: 'graine-group',
          contactName: 'Graine',
          name: 'Graine',
          messages: [],
          lifecycle: 'pending',
          mlsStateHex: null,
        } as unknown as Conversation,
      ],
    ]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([{ groupId: 'live-elsewhere', name: 'x' }]),
      getGroupServerStatus: vi.fn().mockResolvedValue({
        groupId: 'graine-group',
        isGroup: true,
        deletedAt: null,
        distributionWorkspaceId: 'workspace-1',
      }),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation,
      log: vi.fn(),
    });

    expect(conversations.has('graine-group')).toBe(false);
    expect(deleteConversation).toHaveBeenCalledWith('graine-group');
    expect(mlsService.noteDistributionGroup).toHaveBeenCalledWith('graine-group');
    // THE KIND IS READ BEFORE THE ROSTER IS ASKED FOR. The server refuses `user-members` on a key
    // group with a 403, so asking first printed that refusal at every boot - for a question the
    // status row already in hand had answered.
    expect(mlsService.getGroupUserMembers).not.toHaveBeenCalledWith('graine-group');
  });

  it('purges nothing when the list is EMPTY while this device holds trees', async () => {
    // The guard `initializeConnection` has had since WP-GRAINE-1, which this sweep did not: an
    // account holding active MLS trees always has `dm_group_members` rows server-side, and leaving
    // or deleting a group drops the local tree in the same breath - so "empty list, local trees" is
    // a transient answer and never a state a user can reach. Before the fusion this purged every
    // group the device held, one `getGroupServerStatus` at a time, and each of those answers said
    // `dm_groups row alive` - a reason whose own words cite a precondition the caller had not
    // established.
    const conversations = new Map<string, Conversation>();
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([]),
      getLocalGroups: vi.fn().mockReturnValue(['held-1', 'held-2']),
      // The server is perfectly able to answer about each group - which is what makes this
      // dangerous rather than merely useless. A live row with no distribution scope is a `forget`.
      getGroupServerStatus: vi.fn().mockResolvedValue({ groupId: 'x', deletedAt: null }),
    });
    const log = vi.fn();

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      log,
    });

    expect(mlsService.getGroupServerStatus).not.toHaveBeenCalled();
    expect(mlsService.forgetGroup).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('WASM purge skipped'));
  });

  it('does not purge when server fetch failed', async () => {
    const conversations = new Map<string, Conversation>([
      [
        'orphan-id',
        {
          id: 'orphan-id',
          contactName: 'orphan-id',
          name: 'Orphelin',
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
        },
      ],
    ]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockRejectedValue(new Error('network')),
      getLocalGroups: vi.fn().mockReturnValue(['orphan-id']),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation,
      log: vi.fn(),
    });

    expect(conversations.has('orphan-id')).toBe(true);
    expect(deleteConversation).not.toHaveBeenCalled();
    expect(mlsService.forgetGroup).not.toHaveBeenCalled();
  });

  it('does NOT forget a group created while the server list was being fetched', async () => {
    // THE RACE THAT DESTROYED A REAL CONVERSATION, on prod on 2026-08-30. The purge compares local
    // groups against a server snapshot, so a group born DURING the fetch is absent from the snapshot
    // by construction - and the sweep used to read the local set afterwards, which is the only way
    // the two can disagree about a group that is seconds old. The creator held the sole copy of the
    // tree, so forgetting it left every member counted by the server and unable to ever join.
    let theFetchHasStarted = false;
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockImplementation(async () => {
        theFetchHasStarted = true;
        return [];
      }),
      // Empty when the server is asked, holding the new group by the time the loop would run.
      getLocalGroups: vi.fn(() => (theFetchHasStarted ? ['born-during-the-fetch'] : [])),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations: new Map<string, Conversation>(),
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      saveConversation: vi.fn().mockResolvedValue(undefined),
      log: vi.fn(),
    });

    expect(mlsService.forgetDistributionGroupById).not.toHaveBeenCalled();
    expect(mlsService.forgetGroup).not.toHaveBeenCalled();
  });
});

/**
 * DEL-10's second half. The deletion that never reached the server left the group standing there,
 * and the very next discovery saw a server group with no local row - which is exactly what phase 1
 * is built to repair - and re-created it as a placeholder. The user's deletion was undone by the
 * reconciler meant to serve it.
 *
 * On the wire the two cases are identical: a server group this client does not hold. The owed-exit
 * row is the only thing that tells them apart, which is why the guard reads it rather than guessing.
 */
describe('discoverMissingGroups - a group with an exit still owed', () => {
  const OWED = 'a0000000-0000-4000-8000-00000000000a';
  const FRESH = 'b0000000-0000-4000-8000-00000000000b';

  function serverGroups() {
    return [
      { groupId: OWED, name: 'Groupe supprime', isGroup: true },
      { groupId: FRESH, name: 'Groupe legitime', isGroup: true },
    ];
  }

  function storageOwing(ids: string[]) {
    return {
      getPendingGroupExits: vi.fn(async () =>
        ids.map((groupId) => ({ groupId, kind: 'delete' as const, requestedAt: 1 }))
      ),
    } as never;
  }

  it('is not re-created as a placeholder, and the reason is logged', async () => {
    const conversations = new Map<string, Conversation>();
    const log = vi.fn();
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue(serverGroups()),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      log,
      storage: storageOwing([OWED]),
    });

    expect(conversations.has(OWED)).toBe(false);
    // The other group proves the guard is a filter and not an outage: discovery still does its job.
    expect(conversations.has(FRESH)).toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('owes the server an exit'));
  });

  it('re-creates it again once nothing is owed - the guard is the row, not the group', async () => {
    const conversations = new Map<string, Conversation>();
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue(serverGroups()),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      log: vi.fn(),
      storage: storageOwing([]),
    });

    expect(conversations.has(OWED)).toBe(true);
    // The list still names it (an older server), and is not read for it (sealed names, slice C):
    // a new group row is labelled by its id until a member names it.
    expect(conversations.get(OWED)?.name).toBe(OWED);
  });

  // An unreadable table must not hide real groups from a user who never asked to leave them: the
  // cost of guessing empty is one placeholder the drain deletes a moment later.
  it('re-creates placeholders when the owed rows cannot be read at all', async () => {
    const conversations = new Map<string, Conversation>();
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue(serverGroups()),
    });

    await discoverMissingGroups({
      mlsService,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      log: vi.fn(),
      storage: {
        getPendingGroupExits: vi.fn(async () => {
          throw new Error('store closed');
        }),
      } as never,
    });

    expect(conversations.has(OWED)).toBe(true);
    expect(conversations.has(FRESH)).toBe(true);
  });
});

/**
 * THE USER'S REPORT OF 2026-08-23, AS A ROW OF ITS OWN.
 *
 * *"une conversation 1v1 avec quelqu'un [qui] avait ete en attente de suppression locale sur cet
 * appareil ... a fait barrage a la reception de la nouvelle conversation avec ce pair"*. The dedup
 * matched on the peer alone, and a `removed` record - deleted by the peer, an exclusion, or a local
 * deletion the server has not answered - stays in the store until a MANUAL deletion. So it was
 * matched like any live conversation, and the replacement was declined as its duplicate.
 */
describe('discoverMissingGroups - a 1v1 pending deletion must not block its replacement', () => {
  const PEER = 'peer-42';
  const OLD = 'a1000000-0000-4000-8000-00000000000a';
  const NEW = 'b1000000-0000-4000-8000-00000000000b';

  /**
   * BOTH GROUPS STAY ON THE SERVER LIST, and that is not decoration. Dropping the old one makes
   * discovery reconcile it as absent before the placeholder loop ever runs, so the live case would
   * pass for the wrong reason - the record it is supposed to be blocked by is gone by then.
   */
  const mlsWithPeer = () =>
    makeMls({
      getUserGroups: vi.fn().mockResolvedValue([
        { groupId: OLD, name: `user-a::${PEER}`, isGroup: false },
        { groupId: NEW, name: `user-a::${PEER}`, isGroup: false },
      ]),
      getGroupUserMembers: vi.fn().mockResolvedValue([{ userId: 'user-a' }, { userId: PEER }]),
    });

  it('creates the new conversation when the only match is a tombstone', async () => {
    const conversations = new Map<string, Conversation>([
      [
        OLD,
        {
          id: OLD,
          name: PEER,
          contactName: PEER,
          messages: [],
          lifecycle: 'removed',
          mlsStateHex: null,
          conversationType: 'direct',
          directPeerId: PEER,
        } as Conversation,
      ],
    ]);

    await discoverMissingGroups({
      mlsService: mlsWithPeer(),
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      log: vi.fn(),
    });

    // BOTH are present: the tombstone stays until a manual deletion, and the replacement exists.
    expect(conversations.has(NEW)).toBe(true);
    expect(conversations.has(OLD)).toBe(true);
  });

  it('still declines when the match is a LIVE conversation with that peer', async () => {
    // The anti-vacuity half: the guard is the lifecycle, not the peer. Without this the fix above
    // could be "stop de-duplicating", which resurrects the duplicate-DM defect it was written for.
    const conversations = new Map<string, Conversation>([
      [
        OLD,
        {
          id: OLD,
          name: PEER,
          contactName: PEER,
          messages: [],
          lifecycle: 'active',
          mlsStateHex: null,
          conversationType: 'direct',
          directPeerId: PEER,
        } as Conversation,
      ],
    ]);

    await discoverMissingGroups({
      mlsService: mlsWithPeer(),
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      log: vi.fn(),
    });

    expect(conversations.has(NEW)).toBe(false);
  });
});

/**
 * A CONVERSATION THIS ACCOUNT WAS NEVER ADMITTED TO: a declined joiner, or a link ask nobody
 * answered, kept a sidebar row captioned as an established channel that never existed. The server's
 * list says, of the account's seat, whether it is an invitation-link ask (`awaitingAdmission` on the
 * row, said whether or not this device holds a device row there); the row carries it durably, and a
 * never-admitted row the list stops naming goes.
 */
describe('discoverMissingGroups - a never-admitted conversation', () => {
  const row = (id: string, awaitingAdmission?: boolean): Conversation => ({
    id,
    contactName: id,
    name: 'Groupe',
    messages: [],
    lifecycle: 'pending',
    mlsStateHex: null,
    conversationType: 'group',
    ...(awaitingAdmission === undefined ? {} : { awaitingAdmission }),
  });
  const listed = (groupId: string, awaitingAdmission: boolean) => ({
    groupId,
    name: 'Groupe',
    isGroup: true,
    deviceMembership: {
      status: 'pending' as const,
      welcomeQueued: false,
      addInFlight: false,
      admitted: false,
      awaitingAdmission,
    },
    awaitingAdmission,
  });
  const run = (
    conversations: Map<string, Conversation>,
    mlsService: IMlsService,
    saveConversation = vi.fn().mockResolvedValue(undefined),
    deleteConversation = vi.fn().mockResolvedValue(undefined)
  ) =>
    discoverMissingGroups({
      mlsService,
      userId: 'joiner',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      saveConversation,
      deleteConversation,
      log: vi.fn(),
    });

  it('marks the row the list names as an ask, durably, and clears it once a member admits', async () => {
    const conversations = new Map([['ask-id', row('ask-id')]]);
    const saveConversation = vi.fn().mockResolvedValue(undefined);
    const getUserGroups = vi.fn().mockResolvedValue([listed('ask-id', true)]);

    await run(conversations, makeMls({ getUserGroups }), saveConversation);
    expect(conversations.get('ask-id')?.awaitingAdmission).toBe(true);
    expect(saveConversation).toHaveBeenCalledWith('ask-id');

    getUserGroups.mockResolvedValue([listed('ask-id', false)]);
    await run(conversations, makeMls({ getUserGroups }), saveConversation);
    expect(conversations.get('ask-id')?.awaitingAdmission).toBe(false);
  });

  it('removes it once the list stops naming it - a member declined - without asking anything', async () => {
    const conversations = new Map([['declined-id', row('declined-id', true)]]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([listed('other-id', false)]),
      // The group lives on, and a declined person reads no roster: this used to keep the row.
      getGroupServerStatus: vi.fn().mockResolvedValue({ groupId: 'declined-id', deletedAt: null }),
      getGroupUserMembers: vi.fn().mockRejectedValue(new Error('403')),
    });

    await run(conversations, mlsService, undefined, deleteConversation);

    expect(conversations.has('declined-id')).toBe(false);
    expect(deleteConversation).toHaveBeenCalledWith('declined-id');
    expect(mlsService.getGroupServerStatus).not.toHaveBeenCalledWith('declined-id');
  });

  it('tells the person once, in plain words, that the request was not accepted or expired', async () => {
    vi.mocked(showToast).mockClear();
    const conversations = new Map([['declined-id', row('declined-id', true)]]);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([listed('other-id', false)]),
    });

    await run(conversations, mlsService);
    // A second pass finds no row any more: nothing more is said.
    await run(conversations, mlsService);

    expect(showToast).toHaveBeenCalledTimes(1);
    const [text, type] = vi.mocked(showToast).mock.calls[0]!;
    expect(type).toBe('info');
    expect(text).toMatch(/pas été acceptée|was not accepted/);
    expect(text).not.toMatch(/session|MLS|epoch|serveur|server/i);
  });

  it('says nothing while the list cannot be believed, because nothing was removed', async () => {
    vi.mocked(showToast).mockClear();
    const conversations = new Map([['ask-id', row('ask-id', true)]]);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([]),
      getLocalGroups: vi.fn().mockReturnValue(['held-id']),
    });

    await run(conversations, mlsService);

    expect(showToast).not.toHaveBeenCalled();
  });

  it('leaves an unflagged placeholder absent from the list to the fate decision, as before', async () => {
    const conversations = new Map([['admitted-id', row('admitted-id', false)]]);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([listed('other-id', false)]),
    });

    await run(conversations, mlsService);

    expect(mlsService.getGroupServerStatus).toHaveBeenCalledWith('admitted-id');
  });

  it('keeps it while the list cannot be believed (empty while this device holds trees)', async () => {
    const conversations = new Map([['ask-id', row('ask-id', true)]]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const mlsService = makeMls({
      getUserGroups: vi.fn().mockResolvedValue([]),
      getLocalGroups: vi.fn().mockReturnValue(['held-id']),
    });

    await run(conversations, mlsService, undefined, deleteConversation);

    expect(conversations.has('ask-id')).toBe(true);
    expect(deleteConversation).not.toHaveBeenCalledWith('ask-id');
  });
});

describe('discoverMissingGroups - removed rows', () => {
  beforeEach(() => uiKeptLatch.reset());

  const removedRow = (id: string): Conversation => ({
    id,
    contactName: id,
    name: 'Groupe',
    messages: [],
    lifecycle: 'removed',
    mlsStateHex: null,
    conversationType: 'group',
  });
  const run = (conversations: Map<string, Conversation>, mls: IMlsService, log = vi.fn()) =>
    discoverMissingGroups({
      mlsService: mls,
      userId: 'user-a',
      deviceKeyB64: '1234',
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      conversations,
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      log,
    });

  it('says a removed row awaiting its manual deletion once, not on every connection', async () => {
    const conversations = new Map([['r1', removedRow('r1')]]);
    const log = vi.fn();
    for (let connection = 0; connection < 3; connection++) {
      await run(conversations, makeMls(), log);
    }
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes('manual deletion'))).toHaveLength(1);
    expect(conversations.has('r1')).toBe(true);
  });

  it('names six removed rows on ONE line, and says what the person owes', async () => {
    const ids = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];
    const conversations = new Map(ids.map((id) => [id, removedRow(id)]));
    const log = vi.fn();
    await run(conversations, makeMls(), log);
    const lines = log.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.includes('manual deletion'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('6 removed conversation(s)');
    expect(lines[0]).toContain('the person deletes each from the list');
  });

  it('drops the removed row of a registered key-distribution group - it is no conversation', async () => {
    const conversations = new Map([['kd1', removedRow('kd1')]]);
    const mls = makeMls({ isDistributionGroup: vi.fn((id: string) => id === 'kd1') });
    await run(conversations, mls);
    expect(conversations.has('kd1')).toBe(false);
    // The row only: the MLS state is the sweep's to spare or forget.
    expect(mls.forgetGroup).not.toHaveBeenCalled();
  });
});
