// @vitest-environment happy-dom
import { decodeAppMessage } from '$lib/proto/codec';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { SvelteMap } from 'svelte/reactivity';
import type { WorkspaceDto, ChannelDto } from '$lib/services/ChannelService';
import { ChannelApiError } from '$lib/services/ChannelService';
import {
  RefreshFailedError,
  SessionExpiredError,
  SignOutInProgressError,
  TransientAnswerError,
} from '$lib/stores/auth';
import { GraineNotReadyError } from '$lib/utils/graine/runtime';
import { GraineUnknownChannelError } from '$lib/utils/graine/channelSeal';
import { showToast } from '$lib/stores/toast.svelte';
import { DeliveryUnreachableError } from '$lib/mls-client/mlsDeliveryApi';
import { FollowerTabCommitError } from '$lib/mls-client/commitSubmission';
import { conformPluginFetch } from '$lib/utils/transportFailure';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { getChannelReactions } from '$lib/stores/reactionStore.svelte';
import { activeReactions } from '$lib/utils/chat/messageReactions';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { resetOwedSalonWrites } from '$lib/utils/chat/salonOwed';

// THE ERROR CLASSES COME FROM THE REAL MODULE, not from the mock. `isRetryableLoadError` decides
// by `instanceof`, and a stand-in class would make every one of those tests pass against a type the
// application never throws - which is the whole failure the prose matching it replaced had.
vi.mock('$lib/stores/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/auth')>()),
  getToken: vi.fn().mockResolvedValue('test-token'),
  refresh: vi.fn().mockRejectedValue(new Error('refresh failed')),
  clearAuth: vi.fn(),
}));

vi.mock('$lib/paraglide/messages', () => ({
  m: {
    channel_action_community_load: vi.fn(() => 'Loading communities'),
    chat_mark_all_read_failed: vi.fn(() => 'mark-all-failed'),
    channel_action_community_mark_read: vi.fn(() => 'Marking community read'),
    channel_action_message_react: vi.fn(() => 'Reacting'),
    channel_action_channels_reorder: vi.fn(() => 'Reordering channels'),
    channel_action_community_reorder: vi.fn(() => 'Reordering communities'),
    channel_action_error_unknown: vi.fn(({ action }: { action: string }) => `${action}: unknown`),
    channel_action_error_session: vi.fn(
      ({ action }: { action: string }) => `${action}: session expired`
    ),
    channel_action_error_permission: vi.fn(
      ({ action, detail }: { action: string; detail: string }) =>
        `${action}: permission denied (${detail})`
    ),
    channel_action_error_network: vi.fn(
      ({ action }: { action: string }) => `${action}: network error`
    ),
    channel_action_error_generic: vi.fn(
      ({ action, detail }: { action: string; detail: string }) => `${action}: ${detail}`
    ),
    chat_send_error_seal_no_session: vi.fn(() => 'seal: no-session'),
    chat_send_error_seal_unknown_channel: vi.fn(() => 'seal: unknown-channel'),
    chat_send_error_seal_key_group_missing: vi.fn(() => 'seal: key-group-missing'),
    chat_send_error_seal_key_group_unsettled: vi.fn(() => 'seal: key-group-unsettled'),
    chat_send_error_seal_key_group_catching_up: vi.fn(() => 'seal: key-group-catching-up'),
    channel_action_error_conflict: vi.fn(({ action }: { action: string }) => `${action}: conflict`),
    chat_error_follower_tab: vi.fn(() => 'follower-tab'),
  },
}));

vi.mock('$lib/stores/toast.svelte', () => ({
  showToast: vi.fn(),
}));

vi.mock('$lib/utils/chat/channelCrypto', () => ({
  isChannelConversationId: (id: string) => id.startsWith('channel_'),
  sendEncryptedChannelMessage: (...args: unknown[]) => sendEncryptedChannelMessage(...args),
  sendChannelReaction: (...args: unknown[]) => sendChannelReaction(...args),
}));
const sendChannelReaction = vi.fn();
const sendEncryptedChannelMessage = vi.fn();

const listUserWorkspaces = vi.fn();
const listChannels = vi.fn();
/** What a load hands the walk: its listings (the route here) and the release it must run. */
const releaseBootReads = vi.fn();
const startCommunityBootReads = vi.fn(() => ({
  listChannels: (id: string) => listChannels(id),
  keyGroupVersion: async (_id: string): Promise<unknown> => null,
  salonKeyGroupVersion: async (_id: string): Promise<unknown> => null,
  release: releaseBootReads,
}));
const createWorkspace = vi.fn();
const createChannel = vi.fn();
const renameChannel = vi.fn();
const renameWorkspace = vi.fn();
const sealCommunityState = vi.fn();
const reorderChannels = vi.fn();
const reorderWorkspaces = vi.fn();
const clearWorkspaceUnread = vi.fn();
const listUnreadCounts = vi.fn();
const getSalonUnreadCount = vi.fn();
const inviteToChannel = vi.fn();
const deleteChannel = vi.fn();

// Same reason as the auth mock above: `ChannelApiError` must be the real class, because that is
// what `ChannelService.handleError` throws and what the code under test tests for.
vi.mock('$lib/services/ChannelService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/services/ChannelService')>()),
  ChannelService: class MockChannelService {
    listUserWorkspaces = listUserWorkspaces;
    listChannels = listChannels;
    startCommunityBootReads = startCommunityBootReads;
    createWorkspace = createWorkspace;
    createChannel = createChannel;
    renameChannel = renameChannel;
    renameWorkspace = renameWorkspace;
    reorderChannels = reorderChannels;
    reorderWorkspaces = reorderWorkspaces;
    clearWorkspaceUnread = clearWorkspaceUnread;
    inviteToChannel = inviteToChannel;
    deleteChannel = deleteChannel;
    // Every listing asks the unread counts at its end; a fake without them logged a TypeError there.
    listUnreadCounts = listUnreadCounts;
    getSalonUnreadCount = getSalonUnreadCount;
  },
}));

vi.mock('$lib/utils/users/displayName', () => ({
  resolveDisplayNames: vi.fn().mockResolvedValue((id: string) => id),
}));

/** The admission this device signs for an invitee (channel-encryption section 25). */
const signDirectAdmission = vi.fn();
vi.mock('$lib/utils/graine/admissionIssue', () => ({
  signDirectAdmission: (...args: unknown[]) => signDirectAdmission(...args),
}));

const ensureCommunityDistributionGroup = vi.fn().mockResolvedValue(true);
// The one entrance a private salon is entered through, at all three moments. Its own contract -
// that declining is as loud as entering, that an unchanged version skips - is driven in
// `distributionGroup.test.ts`; here it only has to succeed so the walk around it keeps going.
const enterPrivateSalonGroup = vi.fn().mockResolvedValue(true);
vi.mock('$lib/utils/graine/distributionGroup', () => ({
  ensureCommunityDistributionGroup: (...args: unknown[]) =>
    ensureCommunityDistributionGroup(...args),
  enterPrivateSalonGroup: (...args: unknown[]) => enterPrivateSalonGroup(...args),
}));

/**
 * The community purge's first await. Held by one test so a purge can still be running when a
 * listing prunes; resolved at once everywhere else, as the real one is with no Graine runtime.
 */
const forgetCommunityGraine = vi.fn().mockResolvedValue(0);
vi.mock('$lib/utils/graine/forget', () => ({
  forgetCommunityGraine: (...args: unknown[]) => forgetCommunityGraine(...args),
  settleOwedCommunityForgets: vi.fn().mockResolvedValue(0),
  snapshotOwedForgets: vi.fn().mockResolvedValue(null),
}));

const requestCommunityHistory = vi.fn().mockResolvedValue(undefined);
vi.mock('$lib/utils/graine/repair', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/graine/repair')>()),
  requestCommunityHistory: (...args: unknown[]) => requestCommunityHistory(...args),
}));

/** What the device's opened records say for a community, or null (the plaintext stays). */
let openedStateFor: unknown = null;
/** When set, each read waits for it (a slow apply), and gets its own number. */
let openedStateGate: ((call: number) => Promise<void>) | null = null;
let openedStateCalls = 0;
vi.mock('$lib/utils/graine/stateGestures', () => ({
  sealCommunityState: (...args: unknown[]) => sealCommunityState(...args),
  sealSalonState: vi.fn(),
  sealRoleLabelsState: vi.fn(),
}));

vi.mock('$lib/utils/graine/stateReader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/graine/stateReader')>()),
  readOpenedState: async () => {
    const call = ++openedStateCalls;
    const answer = openedStateFor;
    if (openedStateGate) await openedStateGate(call);
    return answer;
  },
}));

import {
  useChannelWorkspaces,
  writeFieldsOf,
  type ChannelWorkspaceContext,
} from './useChannelWorkspaces.svelte';
// NOT MOCKED, DELIBERATELY: the channel-to-community map is the fact the send path reads, so the
// test asserting it survives a failed join has to read the real one.
import { workspaceForChannel } from '$lib/utils/graine/runtime';
import {
  beginSalonListing,
  readSalonSendGate,
  resetSalonSendGate,
  salonSendWaiterCount,
  settleSalonListing,
  whenSalonSendable,
} from '$lib/utils/graine/salonSendGate';
import { flushMacrotask } from '../../test/flush';
import { buildConversationRow } from '$lib/utils/chat/conversations';
import { setMlsReady } from '$lib/composables/session/mlsReadiness';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { noteReaderGesture } from '$lib/utils/chat/readerGesture';

function makeContext(overrides: Partial<ChannelWorkspaceContext> = {}): ChannelWorkspaceContext {
  return {
    conversations: new SvelteMap<string, any>(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    selectConversation: vi.fn(),
    getSelectedConversationId: () => null,
    reloadChannelHistory: vi.fn().mockResolvedValue(undefined),
    invalidateChannelHistoryCache: vi.fn(),
    log: vi.fn(),
    ...overrides,
  };
}

function makeWorkspaceDto(id: string, name: string, slug: string): WorkspaceDto {
  return {
    _id: id,
    id,
    name,
    slug,
    imageMediaId: null,
    viewerCanManage: false,
    viewerCanModerate: false,
  } as WorkspaceDto;
}

function makeChannelDto(
  id: string,
  name: string,
  visibility: 'public' | 'private' = 'public'
): ChannelDto {
  return {
    _id: id,
    id,
    name,
    visibility,
  } as ChannelDto;
}

function tick() {
  return flushMacrotask();
}

describe('useChannelWorkspaces - loadChannelWorkspacesFromBackend', () => {
  beforeEach(() => {
    listUnreadCounts.mockReset().mockResolvedValue([]);
    getSalonUnreadCount.mockReset().mockResolvedValue({ asOf: 1, counts: {} });
    openedStateFor = null;
    openedStateGate = null;
    openedStateCalls = 0;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listUserWorkspaces.mockReset();
    listChannels.mockReset();
  });

  afterEach(() => {
    openedStateFor = null;
    openedStateGate = null;
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('updates channelWorkspaces and clears workspacesLoadError on success', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await promise;

    expect(store.workspacesLoadError).toBeNull();
    expect(store.channelWorkspaces).toHaveLength(1);
    expect(store.channelWorkspaces[0].channels[0].id).toBe('channel_ch1');
  });

  it("names the community and its salons from the device's opened records (sealed-names E2)", async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Plain', 'community')]);
    listChannels.mockResolvedValue([
      makeChannelDto('ch1', 'plain general'),
      makeChannelDto('ch2', 'plain two'),
    ]);
    openedStateFor = {
      community: { name: 'Sealed', slug: 'community', basedOnPlainRev: 1 },
      roles: null,
      salons: new Map([
        ['ch1', { name: 'sealed general', basedOnPlainRev: 1 }],
        // behind the plaintext (an old client renamed it later): the plaintext wins
        ['ch2', { name: 'sealed two', basedOnPlainRev: 0 }],
      ]),
      plainRevs: { community: 1, roles: 0, salons: { ch1: 1, ch2: 2 } },
    };
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await promise;
    await tick();

    const ws = store.channelWorkspaces[0];
    expect(ws.name).toBe('Sealed');
    expect(ws.channels.find((c) => c.id === 'channel_ch1')?.name).toBe('sealed general');
    expect(ws.channels.find((c) => c.id === 'channel_ch2')?.name).toBe('plain two');
    expect(ctx.conversations.get('channel_ch1')?.name).toBe('sealed general');
  });

  it('an apply from a SUPERSEDED listing is dropped: it never writes an older record name over a newer plaintext', async () => {
    const opened = (name: string, rev: number) => ({
      community: { name, slug: 'community', basedOnPlainRev: rev },
      roles: null,
      salons: new Map(),
      plainRevs: { community: rev, roles: 0, salons: {} },
    });
    // Listing 1: plaintext "Plain1", its apply is HELD (a slow read) and would name it "Old sealed".
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Plain1', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);
    openedStateFor = opened('Old sealed', 1);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    openedStateGate = (call) => (call === 1 ? held : Promise.resolve());
    const store = useChannelWorkspaces();
    const first = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await first;
    // Listing 2 lands first: the community was renamed (plaintext "Plain2"), its record is gone.
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Plain2', 'community')]);
    openedStateFor = null;
    const second = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await second;
    await tick();
    expect(store.channelWorkspaces[0].name).toBe('Plain2');
    // The first apply finally answers: it must not land.
    release();
    await tick();
    expect(store.channelWorkspaces[0].name).toBe('Plain2');
  });

  it('a rename heard live while the apply was reading is kept', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Plain', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'plain general')]);
    openedStateFor = {
      community: null,
      roles: null,
      salons: new Map([['ch1', { name: 'sealed general', basedOnPlainRev: 1 }]]),
      plainRevs: { community: 0, roles: 0, salons: { ch1: 1 } },
    };
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    openedStateGate = () => held;
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const loaded = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await loaded;
    store.handleChannelUpdated({ channelId: 'ch1', name: 'renamed live' });
    release();
    await tick();
    expect(store.channelWorkspaces[0].channels[0].name).toBe('renamed live');
  });

  describe('refreshOpenedNames - a live event re-reads one community (sealed-names E2b)', () => {
    async function listed() {
      listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Plain', 'community')]);
      listChannels.mockResolvedValue([makeChannelDto('ch1', 'plain general')]);
      openedStateFor = null;
      const store = useChannelWorkspaces();
      const ctx = makeContext();
      const loaded = store.loadChannelWorkspacesFromBackend(ctx);
      await tick();
      await loaded;
      await tick();
      return { store, ctx };
    }
    const salonRecord = (name: string, rev: number) => ({
      community: null,
      roles: null,
      salons: new Map([['ch1', { name, basedOnPlainRev: rev }]]),
      plainRevs: { community: 0, roles: 0, salons: { ch1: rev } },
    });

    it("names a row from the opened record the event pointed at, found by the salon's id", async () => {
      const { store, ctx } = await listed();
      // The event drew the row from its payload (plaintext); the record says otherwise.
      store.handleChannelUpdated({ channelId: 'ch1', name: 'event plaintext' });
      openedStateFor = salonRecord('sealed general', 1);
      store.refreshOpenedNames(ctx, { channelConversationId: 'channel_ch1' }, 'test');
      await tick();
      expect(store.channelWorkspaces[0].channels[0].name).toBe('sealed general');
    });

    it('a name heard AFTER the re-read started is kept over the record', async () => {
      const { store, ctx } = await listed();
      openedStateFor = salonRecord('sealed general', 1);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      openedStateGate = () => held;
      store.refreshOpenedNames(ctx, { channelConversationId: 'channel_ch1' }, 'test');
      store.handleChannelUpdated({ channelId: 'ch1', name: 'renamed meanwhile' });
      release();
      await tick();
      expect(store.channelWorkspaces[0].channels[0].name).toBe('renamed meanwhile');
    });

    it('a later listing supersedes a re-read still in flight: its older answer never lands', async () => {
      const { store, ctx } = await listed();
      openedStateFor = salonRecord('old sealed', 1);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      openedStateGate = (call) => (call === openedStateCalls ? held : Promise.resolve());
      store.refreshOpenedNames(ctx, { workspaceDbId: 'ws1' }, 'test');
      // A newer listing draws the SAME plaintext (so the row guard alone would let the old answer
      // land) and its own read finds no record: only the generation can drop the old answer.
      openedStateFor = null;
      openedStateGate = null;
      const again = store.loadChannelWorkspacesFromBackend(makeContext());
      await tick();
      await again;
      await tick();
      release();
      await tick();
      expect(store.channelWorkspaces[0].channels[0].name).toBe('plain general');
    });

    it('a burst of re-reads costs one read in flight and ONE queued, never one each', async () => {
      const { store, ctx } = await listed();
      openedStateFor = salonRecord('sealed general', 1);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      openedStateGate = (call) => (call === before + 1 ? held : Promise.resolve());
      const before = openedStateCalls;
      const target = { channelConversationId: 'channel_ch1' };
      const first = store.refreshOpenedNames(ctx, target, 'test');
      for (let i = 0; i < 50; i++) void store.refreshOpenedNames(ctx, target, 'test');
      release();
      await first;
      await tick();
      expect(openedStateCalls - before).toBe(2);
      expect(store.channelWorkspaces[0].channels[0].name).toBe('sealed general');
      // Settled: the next re-read starts afresh.
      await store.refreshOpenedNames(ctx, target, 'test');
      expect(openedStateCalls - before).toBe(3);
    });

    it('the record is written AFTER the event: the rename draws the row at once, and the RECORD event triggers exactly one read that names it', async () => {
      const { store, ctx } = await listed();
      const before = openedStateCalls;
      // The real order: the rename event first (it publishes inside the rename request) ...
      store.handleChannelUpdated({ channelId: 'ch1', name: 'renamed' });
      expect(openedStateCalls).toBe(before);
      expect(store.channelWorkspaces[0].channels[0].name).toBe('renamed');
      // ... the record lands later and its event (`workspace.state.written`, ids only) arrives: the
      // shell calls `refreshOpenedNames` with the community id, once.
      openedStateFor = salonRecord('sealed renamed', 2);
      await store.refreshOpenedNames(
        ctx,
        { workspaceDbId: 'ws1' },
        'a salon state record was written'
      );
      expect(openedStateCalls - before).toBe(1);
      expect(store.channelWorkspaces[0].channels[0].name).toBe('sealed renamed');
    });

    it('a record event met while a read of the PREVIOUS record is in flight queues one more read that names the row', async () => {
      const { store, ctx } = await listed();
      const before = openedStateCalls;
      // A read (a listing, a join) started before the record was written: it holds the old record.
      openedStateFor = salonRecord('sealed old', 1);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      openedStateGate = (call) => (call === before + 1 ? held : Promise.resolve());
      const first = store.refreshOpenedNames(ctx, { workspaceDbId: 'ws1' }, 'a join');
      store.handleChannelUpdated({ channelId: 'ch1', name: 'renamed' });
      openedStateFor = salonRecord('sealed renamed', 2);
      void store.refreshOpenedNames(
        ctx,
        { workspaceDbId: 'ws1' },
        'a salon state record was written'
      );
      release();
      await first;
      await tick();
      expect(openedStateCalls - before).toBe(2);
      expect(store.channelWorkspaces[0].channels[0].name).toBe('sealed renamed');
    });

    it('a burst of record events is never a read storm: one read in flight and one queued', async () => {
      // MUTATION: calling the read once per event (no coalescing) makes this 51 reads.
      const { store, ctx } = await listed();
      openedStateFor = salonRecord('sealed general', 1);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      const before = openedStateCalls;
      openedStateGate = (call) => (call === before + 1 ? held : Promise.resolve());
      const first = store.refreshOpenedNames(ctx, { workspaceDbId: 'ws1' }, 'a record was written');
      for (let i = 0; i < 50; i++) {
        void store.refreshOpenedNames(ctx, { workspaceDbId: 'ws1' }, 'a record was written');
      }
      release();
      await first;
      await tick();
      expect(openedStateCalls - before).toBe(2);
    });

    it("a join event into a salon this device already holds renames nothing (the event's plaintext is no newer)", async () => {
      const { store } = await listed();
      store.addChannelToWorkspace('community', {
        id: 'channel_ch1',
        name: 'event plaintext',
      } as never);
      expect(store.channelWorkspaces[0].channels[0].name).toBe('plain general');
      expect(store.salonNameOf('channel_ch1')).toBe('plain general');
      expect(store.salonNameOf('channel_none')).toBeNull();
    });

    it('a join into a salon held under ANOTHER community entry still names the row it appends', async () => {
      const { store } = await listed();
      // The same salon id under a second sidebar entry (the duplicated-community case).
      store.ensureWorkspaceForChannelEvent({ workspaceSlug: 'other', workspaceName: 'Other' });
      store.addChannelToWorkspace('other', { id: 'channel_ch1', name: 'event plaintext' } as never);
      const other = store.channelWorkspaces.find((w) => w.id === 'other');
      expect(other?.channels.find((c) => c.id === 'channel_ch1')?.name).toBe('event plaintext');
    });

    it('a real name replaces the placeholder of a community drawn from a nameless event, never another real name', async () => {
      const { store } = await listed();
      store.ensureWorkspaceForChannelEvent({ workspaceId: 'ws9', workspaceSlug: 'late' });
      expect(store.channelWorkspaces.find((w) => w.id === 'late')?.name).toBe('Community');
      store.ensureWorkspaceForChannelEvent({
        workspaceId: 'ws9',
        workspaceSlug: 'late',
        workspaceName: 'Real name',
      });
      expect(store.channelWorkspaces.find((w) => w.id === 'late')?.name).toBe('Real name');
      store.ensureWorkspaceForChannelEvent({
        workspaceId: 'ws9',
        workspaceSlug: 'late',
        workspaceName: 'Another event name',
      });
      expect(store.channelWorkspaces.find((w) => w.id === 'late')?.name).toBe('Real name');
    });

    it('an event naming a community this device holds never renames it', async () => {
      const { store } = await listed();
      store.ensureWorkspaceForChannelEvent({ workspaceId: 'ws1', workspaceName: 'Event name' });
      expect(store.channelWorkspaces[0].name).toBe('Plain');
    });

    it('an event for a community this device does not hold reads nothing', async () => {
      const { store, ctx } = await listed();
      const before = openedStateCalls;
      store.refreshOpenedNames(ctx, { channelConversationId: 'channel_unknown' }, 'test');
      await tick();
      expect(openedStateCalls).toBe(before);
    });
  });

  it('keeps the plaintext names when no record opened', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Plain', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'plain general')]);
    openedStateFor = null;
    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;
    await tick();
    expect(store.channelWorkspaces[0].name).toBe('Plain');
    expect(store.channelWorkspaces[0].channels[0].name).toBe('plain general');
  });

  // User report 2026-10-13: a message sent right after opening the app was refused as "not loaded
  // yet". The load is what ENTERS a salon, so it is what releases a send held for it - and its end
  // is what refuses one it did not enter.
  it('releases a send held for a salon the load enters, and refuses one it does not', async () => {
    resetSalonSendGate();
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);
    const listed = whenSalonSendable('channel_ch1');
    const gone = whenSalonSendable('channel_not-listed');

    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;

    expect(await listed).toEqual({ kind: 'ready' });
    expect(await gone).toEqual({ kind: 'refused', reason: 'not-listed' });
  });

  // Production web console 2026-10-12 (v1.2.5): 7 communities walked one after another, 21+
  // requests in a row, 2.87 s before `communities/channels loaded`. They now run side by side.
  it('asks every community for its salons before ANY of them has answered', async () => {
    listUserWorkspaces.mockResolvedValue([
      makeWorkspaceDto('ws1', 'One', 'one'),
      makeWorkspaceDto('ws2', 'Two', 'two'),
      makeWorkspaceDto('ws3', 'Three', 'three'),
    ]);
    const pending = new Map<string, (rows: ChannelDto[]) => void>();
    listChannels.mockImplementation(
      (workspaceId: string) =>
        new Promise<ChannelDto[]>((resolve) => pending.set(workspaceId, resolve))
    );

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();

    // Three listings in flight at once; the serial walk had exactly one here.
    expect(listChannels).toHaveBeenCalledTimes(3);
    // Every community row is already in the sidebar, in the server's order.
    expect(store.channelWorkspaces.map((ws) => ws.id)).toEqual(['one', 'two', 'three']);

    // Answered in REVERSE order: the sidebar order is still the server's.
    pending.get('ws3')!([makeChannelDto('c3', 'trois')]);
    pending.get('ws2')!([makeChannelDto('c2', 'deux')]);
    pending.get('ws1')!([makeChannelDto('c1', 'un')]);
    await promise;

    expect(store.channelWorkspaces.map((ws) => ws.id)).toEqual(['one', 'two', 'three']);
    expect(store.channelWorkspaces.map((ws) => ws.channels.map((c) => c.id))).toEqual([
      ['channel_c1'],
      ['channel_c2'],
      ['channel_c3'],
    ]);
    expect(store.workspacesLoadError).toBeNull();
  });

  // The rail's order is the ACCOUNT's: a reorder made on another device is in the next listing.
  it('the rail follows the order the server answers on a later listing', async () => {
    const three = [
      makeWorkspaceDto('ws1', 'One', 'one'),
      makeWorkspaceDto('ws2', 'Two', 'two'),
      makeWorkspaceDto('ws3', 'Three', 'three'),
    ];
    listUserWorkspaces.mockResolvedValue(three);
    listChannels.mockResolvedValue([]);
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);
    expect(store.channelWorkspaces.map((ws) => ws.id)).toEqual(['one', 'two', 'three']);

    listUserWorkspaces.mockResolvedValue([three[2], three[0], three[1]]);
    await store.loadChannelWorkspacesFromBackend(ctx);
    expect(store.channelWorkspaces.map((ws) => ws.id)).toEqual(['three', 'one', 'two']);
  });

  it('keeps a reorder made here while the listing was in flight (the answer predates it)', async () => {
    const two = [makeWorkspaceDto('ws1', 'One', 'one'), makeWorkspaceDto('ws2', 'Two', 'two')];
    listUserWorkspaces.mockResolvedValue(two);
    listChannels.mockResolvedValue([]);
    reorderWorkspaces.mockResolvedValue(undefined);
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);

    let answer!: (rows: WorkspaceDto[]) => void;
    listUserWorkspaces.mockReturnValue(new Promise<WorkspaceDto[]>((r) => (answer = r)));
    const pending = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await store.reorderWorkspaces([store.channelWorkspaces[1], store.channelWorkspaces[0]], ctx);
    answer(two);
    await pending;

    expect(store.channelWorkspaces.map((ws) => ws.id)).toEqual(['two', 'one']);
    expect(reorderWorkspaces).toHaveBeenCalledWith(['ws2', 'ws1']);
  });

  it('does not adopt the old server order while the reorder PATCH is still pending', async () => {
    const two = [makeWorkspaceDto('ws1', 'One', 'one'), makeWorkspaceDto('ws2', 'Two', 'two')];
    listUserWorkspaces.mockResolvedValue(two);
    listChannels.mockResolvedValue([]);
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);

    let commit!: () => void;
    reorderWorkspaces.mockReturnValue(new Promise<void>((r) => (commit = r)));
    const writing = store.reorderWorkspaces(
      [store.channelWorkspaces[1], store.channelWorkspaces[0]],
      ctx
    );
    // A listing STARTING inside the window reads the old order from the server.
    listUserWorkspaces.mockResolvedValue(two);
    await store.loadChannelWorkspacesFromBackend(ctx);
    expect(store.channelWorkspaces.map((ws) => ws.id)).toEqual(['two', 'one']);
    commit();
    await writing;
  });

  it('a failed reorder PATCH rolls back, and the next listing adopts the server order', async () => {
    const two = [makeWorkspaceDto('ws1', 'One', 'one'), makeWorkspaceDto('ws2', 'Two', 'two')];
    listUserWorkspaces.mockResolvedValue(two);
    listChannels.mockResolvedValue([]);
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);

    reorderWorkspaces.mockRejectedValue(new Error('boom'));
    await store.reorderWorkspaces([store.channelWorkspaces[1], store.channelWorkspaces[0]], ctx);
    expect(store.channelWorkspaces.map((ws) => ws.id)).toEqual(['one', 'two']);

    listUserWorkspaces.mockResolvedValue([two[1], two[0]]);
    await store.loadChannelWorkspacesFromBackend(ctx);
    expect(store.channelWorkspaces.map((ws) => ws.id)).toEqual(['two', 'one']);
  });

  it('a community that fails fails the attempt only once every sibling has settled', async () => {
    listUserWorkspaces.mockResolvedValue([
      makeWorkspaceDto('ws1', 'One', 'one'),
      makeWorkspaceDto('ws2', 'Two', 'two'),
    ]);
    let releaseSibling: (rows: ChannelDto[]) => void = () => {};
    listChannels.mockImplementation((workspaceId: string) =>
      workspaceId === 'ws1'
        ? Promise.reject(new SessionExpiredError())
        : new Promise<ChannelDto[]>((resolve) => (releaseSibling = resolve))
    );

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    let settled = false;
    const promise = store.loadChannelWorkspacesFromBackend(ctx).then(() => (settled = true));
    await tick();

    // ws1 has already failed, but ws2 is still loading: no retry may start beside it.
    expect(settled).toBe(false);
    expect(store.isLoadingWorkspaces).toBe(true);

    releaseSibling([makeChannelDto('c2', 'deux')]);
    await promise;
    expect(ctx.log).toHaveBeenCalledWith('[WORKSPACE-LOAD] 1/2 community(ies) failed to load');
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
    expect(store.workspacesLoadError).not.toBeNull();
  });

  it('asks the batched listing for exactly the walked communities and releases it when a chain fails', async () => {
    listUserWorkspaces.mockResolvedValue([
      makeWorkspaceDto('ws1', 'One', 'one'),
      makeWorkspaceDto('ws2', 'Two', 'two'),
    ]);
    listChannels.mockImplementation((workspaceId: string) =>
      workspaceId === 'ws1'
        ? Promise.reject(new SessionExpiredError())
        : Promise.resolve([makeChannelDto('c2', 'deux')])
    );

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);

    // The ids of THIS walk, and the load's own log (so a failed batch reaches the in-app log).
    expect(startCommunityBootReads).toHaveBeenCalledWith(['ws1', 'ws2'], ctx.log);
    // One failing chain does not skip the release: the walk's hold never outlives it.
    expect(releaseBootReads).toHaveBeenCalledTimes(1);
    expect(store.workspacesLoadError).not.toBeNull();
  });

  it('starts the batched listing without waiting for it: the key-group join runs while it is out', async () => {
    listUserWorkspaces.mockResolvedValue([
      makeWorkspaceDto('ws1', 'One', 'one'),
      makeWorkspaceDto('ws2', 'Two', 'two'),
    ]);
    const answerListing: ((rows: ChannelDto[]) => void)[] = [];
    startCommunityBootReads.mockImplementationOnce(() => ({
      // The batch is still on the wire: no listing has been handed out yet.
      listChannels: () => new Promise<ChannelDto[]>((resolve) => answerListing.push(resolve)),
      keyGroupVersion: async () => null,
      salonKeyGroupVersion: async () => null,
      release: releaseBootReads,
    }));
    ensureCommunityDistributionGroup.mockClear();

    setMlsReady(true);
    try {
      const store = useChannelWorkspaces();
      const ctx = makeContext({ ensureMls: vi.fn().mockResolvedValue({}) } as never);
      const promise = store.loadChannelWorkspacesFromBackend(ctx);
      await tick();
      await tick();

      // The chains began (and the join was reached) one round trip before the batch could answer.
      expect(startCommunityBootReads).toHaveBeenCalledTimes(1);
      expect(ensureCommunityDistributionGroup).toHaveBeenCalled();
      expect(releaseBootReads).not.toHaveBeenCalled();

      for (const answer of answerListing) answer([makeChannelDto('c1', 'un')]);
      await promise.catch(() => {});
      expect(releaseBootReads).toHaveBeenCalledTimes(1);
    } finally {
      setMlsReady(false);
    }
  });

  it('refreshes a channel already in the sidebar rather than ignoring it (COMM-13)', async () => {
    // THE ADMINISTRATOR JOIN, WHICH THE SERVER COMPLETED AND THE SCREEN NEVER SHOWED. The re-read
    // after `joinPrivateChannelAsAdmin` calls into the sidebar for every channel it just fetched,
    // and an entry already on screen used to be skipped as a duplicate - so the row went on
    // offering "Rejoindre" for the rest of the session while every server route said otherwise.
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([
      { ...makeChannelDto('ch1', 'salon', 'private'), viewerHasAccess: false } as ChannelDto,
    ]);

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);
    expect(store.channelWorkspaces[0].channels[0].hasAccess).toBe(false);

    // The badge is owned by the live event path and is not part of any reload, so the refresh must
    // not clear it - a blind overwrite would empty every unread count on each re-read.
    store.channelWorkspaces[0].channels[0].unreadCount = 3;

    listChannels.mockResolvedValue([
      { ...makeChannelDto('ch1', 'salon', 'private'), viewerHasAccess: true } as ChannelDto,
    ]);
    await store.loadChannelWorkspacesFromBackend(ctx);

    expect(store.channelWorkspaces[0].channels).toHaveLength(1);
    expect(store.channelWorkspaces[0].channels[0].hasAccess).toBe(true);
    expect(store.channelWorkspaces[0].channels[0].unreadCount).toBe(3);
  });

  it('retries on transient failure and succeeds on second attempt, preserving existing data', async () => {
    listUserWorkspaces
      .mockRejectedValueOnce(new TransportFailureError(new TypeError('Failed to fetch')))
      .mockResolvedValueOnce([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);

    const store = useChannelWorkspaces();
    const ctx = makeContext();

    // Seed existing data
    store.channelWorkspaces = [
      {
        id: 'existing',
        name: 'Existing',
        avatarUserId: 'Existing',
        channels: [{ id: 'channel_old', name: 'old' }],
      } as any,
    ];

    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await vi.advanceTimersByTimeAsync(1_000);
    await tick();
    await promise;

    expect(store.workspacesLoadError).toBeNull();
    expect(store.channelWorkspaces).toHaveLength(1);
    expect(store.channelWorkspaces[0].id).toBe('community');
    expect(listUserWorkspaces).toHaveBeenCalledTimes(2);
  });

  it('sets workspacesLoadError and preserves channelWorkspaces after 3 retryable failures', async () => {
    listUserWorkspaces.mockRejectedValue(
      new TransportFailureError(new TypeError('Network failure'))
    );

    const store = useChannelWorkspaces();
    const ctx = makeContext();

    const seeded = [
      {
        id: 'seeded',
        name: 'Seeded',
        avatarUserId: 'Seeded',
        channels: [{ id: 'channel_seed', name: 'seed' }],
      } as any,
    ];
    store.channelWorkspaces = seeded;

    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await vi.advanceTimersByTimeAsync(1_000 + 3_000 + 7_000);
    await tick();
    await promise;

    expect(store.workspacesLoadError).not.toBeNull();
    expect(store.channelWorkspaces).toHaveLength(1);
    expect(store.channelWorkspaces[0].id).toBe('seeded');
    expect(listUserWorkspaces).toHaveBeenCalledTimes(4);
  });

  it('does not retry on 401/403 and sets workspacesLoadError', async () => {
    // THE ERROR THE SERVICE ACTUALLY THROWS. This used to be a bare `Error` whose message was a
    // JSON envelope, which `ChannelService` has never produced - it throws `ChannelApiError`. The
    // test passed because the code under test re-parsed that message; both were reading a shape
    // nothing writes, and the test could not have caught the status being read wrongly.
    listUserWorkspaces.mockRejectedValue(
      new ChannelApiError(401, null, JSON.stringify({ statusCode: 401, message: 'Unauthorized' }))
    );

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await promise;

    expect(store.workspacesLoadError).not.toBeNull();
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
    expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining('non-retryable'));
  });

  /**
   * THE CASE THE WORD LIST GOT WRONG IN BOTH DIRECTIONS.
   *
   * Retryability was decided by looking for `fetch`, `network`, `timeout`, `abort` or
   * `err_internet_disconnected` in the message, and then by hunting any three-digit number in it
   * for a status. A 403 is a decision - the server has ruled on this device and will rule the same
   * way again - but a 403 whose body explains that the community is unreachable over the network
   * was read as transient and asked three more times; and a 502 whose body says only
   * `Bad Gateway` was retried because the words `API Error 502` happen to contain digits, not
   * because anyone classified it.
   *
   * Both are now decided by `ChannelApiError.status`, which the throw has been carrying all along.
   */
  it('reads the status off the error, not words out of its body', async () => {
    listUserWorkspaces.mockRejectedValue(
      new ChannelApiError(403, null, 'Network policy: this community is not reachable from here')
    );

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await promise;

    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
    expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining('non-retryable'));
  });

  it('retries a Bad Gateway whose body carries no digits at all', async () => {
    listUserWorkspaces
      .mockRejectedValueOnce(new ChannelApiError(502, null, 'Bad Gateway'))
      .mockResolvedValueOnce([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await vi.advanceTimersByTimeAsync(1_000);
    await tick();
    await promise;

    expect(store.workspacesLoadError).toBeNull();
    expect(listUserWorkspaces).toHaveBeenCalledTimes(2);
  });

  /**
   * A refresh that answered 502 is not a dead session, and the load path must keep asking.
   *
   * `apiFetch` used to flatten every refresh failure into one French sentence, so this arrived
   * carrying neither a status nor a type and was given up on at the first attempt - during a
   * deploy, which is exactly when the sidebar empties and stays empty.
   */
  it('retries a refresh that failed for a transient reason', async () => {
    listUserWorkspaces
      .mockRejectedValueOnce(new TransientAnswerError(502))
      .mockResolvedValueOnce([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await vi.advanceTimersByTimeAsync(1_000);
    await tick();
    await promise;

    expect(store.workspacesLoadError).toBeNull();
    expect(listUserWorkspaces).toHaveBeenCalledTimes(2);
  });

  it("does not ask again after the app's own 4xx refusal of the refresh - a verdict", async () => {
    listUserWorkspaces.mockRejectedValue(new RefreshFailedError(404));

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await vi.advanceTimersByTimeAsync(1_000);
    await tick();
    await promise;

    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
    expect(store.workspacesLoadError).not.toBeNull();
  });

  it('gives up at once on a dead session and reports it as one', async () => {
    listUserWorkspaces.mockRejectedValue(new SessionExpiredError());

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await promise;

    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
    // Not the generic arm: the session message, chosen from the TYPE, since a `SessionExpiredError`
    // carries no HTTP status of its own.
    expect(store.workspacesLoadError).toContain('session expired');
  });

  it('returns false and does not issue a second request while a load is already in flight', async () => {
    const store = useChannelWorkspaces();
    const ctx = makeContext();

    // Start a load that will never resolve, then synchronously issue a second call.
    // Because `isLoadingWorkspaces` is set before the first `await`, the second call
    // must hit the guard and return `false` without any network request.
    listUserWorkspaces.mockImplementationOnce(() => new Promise(() => {}));

    // The first load never settles, so it is deliberately left dangling.
    void store.loadChannelWorkspacesFromBackend(ctx);

    await expect(store.loadChannelWorkspacesFromBackend(ctx)).resolves.toBe(false);
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
  });
});

describe('useChannelWorkspaces - online/foreground refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listUserWorkspaces.mockReset();
    listChannels.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('reloads workspaces when load error exists and refresh is triggered externally', async () => {
    listUserWorkspaces
      .mockRejectedValueOnce(new TransportFailureError(new TypeError('Offline')))
      .mockRejectedValueOnce(new TransportFailureError(new TypeError('Offline')))
      .mockRejectedValueOnce(new TransportFailureError(new TypeError('Offline')))
      .mockRejectedValueOnce(new TransportFailureError(new TypeError('Offline')))
      .mockResolvedValueOnce([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);

    const store = useChannelWorkspaces();
    const ctx = makeContext();

    // First load fails and exhausts retries
    const first = store.loadChannelWorkspacesFromBackend(ctx);
    await vi.advanceTimersByTimeAsync(1_000 + 3_000 + 7_000);
    await tick();
    await first;
    expect(store.workspacesLoadError).not.toBeNull();

    // Simulate online/foreground handler: re-invoke when an error is present
    const retry = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await retry;

    expect(store.workspacesLoadError).toBeNull();
    expect(store.channelWorkspaces[0].id).toBe('community');
  });

  /**
   * THE MI 9T READING OF `v1.2.7-alpha.1` (2026-10-14). After an offline start, the `online` event's
   * listing was rejected by Tauri `plugin-http` with the bare string `error sending request for url
   * (...)`, which was neither a TypeError nor a DeliveryUnreachableError, and gave up as
   * `non-retryable`: 2.5 min online with an empty community rail and every salon send refused.
   * The failure is built by the real wrapper the app installs, so the test reads the shape the
   * phone produced.
   */
  async function tauriNetworkFailure(): Promise<unknown> {
    const plugin = vi
      .fn()
      .mockRejectedValue(
        'error sending request for url (https://canari.emse.fr/api/channels/workspaces/user/me)'
      );
    return conformPluginFetch(plugin)(
      'https://canari.emse.fr/api/channels/workspaces/user/me'
    ).catch((e: unknown) => e);
  }

  it("retries the Tauri plugin's network failure instead of giving up as non-retryable", async () => {
    listUserWorkspaces
      .mockRejectedValueOnce(await tauriNetworkFailure())
      .mockResolvedValueOnce([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const promise = store.loadChannelWorkspacesFromBackend(ctx);
    await vi.advanceTimersByTimeAsync(1_000);
    await tick();
    await promise;

    expect(ctx.log).not.toHaveBeenCalledWith(expect.stringContaining('non-retryable'));
    expect(listUserWorkspaces).toHaveBeenCalledTimes(2);
    expect(store.workspacesLoadError).toBeNull();
  });

  it('a listing that reached nobody HOLDS salon sends, and the reconnect lists again and releases them', async () => {
    resetSalonSendGate();
    const failure = await tauriNetworkFailure();
    listUserWorkspaces
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);
    const held = whenSalonSendable('channel_ch1');

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const first = store.loadChannelWorkspacesFromBackend(ctx);
    await vi.advanceTimersByTimeAsync(1_000 + 3_000 + 7_000);
    await tick();
    await first;

    // Gave up - but on the link, not on an answer: the send is still held, not refused.
    expect(store.workspacesLoadError).not.toBeNull();
    expect(readSalonSendGate('channel_ch1')).toEqual({ kind: 'wait' });
    expect(salonSendWaiterCount('channel_ch1')).toBe(1);

    // The reconnect (`connectivity.onReconnect` in ChatBackgroundService) lists again.
    store.retryFailedListing(ctx, 'reconnect');
    await vi.waitFor(() => expect(store.workspacesLoadError).toBeNull());
    expect(await held).toEqual({ kind: 'ready' });
    expect(listUserWorkspaces).toHaveBeenCalledTimes(5);
  });

  it('a reconnect DURING a listing that then gives up is owed one more listing', async () => {
    resetSalonSendGate();
    const failure = await tauriNetworkFailure();
    listUserWorkspaces
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    const first = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    // Not doubled: the listing in flight is still the only one.
    store.retryFailedListing(ctx, 'reconnect');
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000 + 3_000 + 7_000);
    await first;
    await vi.waitFor(() => expect(store.workspacesLoadError).toBeNull());
    expect(listUserWorkspaces).toHaveBeenCalledTimes(5);
    expect(store.channelWorkspaces[0].id).toBe('community');
  });

  it('a listing the server FAILED still refuses the held sends - an answer is a decision', async () => {
    resetSalonSendGate();
    listUserWorkspaces.mockRejectedValue(new ChannelApiError(403, null, 'Forbidden'));
    const held = whenSalonSendable('channel_ch1');

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);

    expect(await held).toEqual({ kind: 'refused', reason: 'listing-failed' });
  });

  it('the reconnect does nothing when the last listing answered', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);

    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);
    store.retryFailedListing(ctx, 'reconnect');

    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
  });

  // THE BOUND (review of #1843). A reconnect is any answer after a transport failure, so an endpoint
  // that keeps failing while other calls answer would cycle for ever: give up -> unreachable -> a
  // probe answers -> reconnect -> list again. One reconnect retry per give-up, none for the give-up
  // of a reconnect's own listing.
  it('a persistently failing listing stops after ONE reconnect retry, however many reconnects follow', async () => {
    resetSalonSendGate();
    listUserWorkspaces.mockRejectedValue(await tauriNetworkFailure());
    const store = useChannelWorkspaces();
    const ctx = makeContext();

    const first = store.loadChannelWorkspacesFromBackend(ctx);
    await vi.advanceTimersByTimeAsync(1_000 + 3_000 + 7_000);
    await first;
    expect(listUserWorkspaces).toHaveBeenCalledTimes(4);

    for (let reconnect = 0; reconnect < 5; reconnect++) {
      store.retryFailedListing(ctx, 'reconnect');
      await vi.advanceTimersByTimeAsync(1_000 + 3_000 + 7_000);
      await vi.waitFor(() => expect(store.isLoadingWorkspaces).toBe(false));
    }

    // The first listing (4 attempts) and its ONE reconnect retry (4 attempts) - and nothing more.
    expect(listUserWorkspaces).toHaveBeenCalledTimes(8);
    expect(ctx.log).toHaveBeenCalledWith(
      expect.stringContaining('NOT listing again: this give-up already had its one reconnect retry')
    );
    // The foreground - the member's return - still lists again, and earns a new reconnect retry.
    store.retryFailedListing(ctx, 'foreground');
    await vi.advanceTimersByTimeAsync(1_000 + 3_000 + 7_000);
    await vi.waitFor(() => expect(store.isLoadingWorkspaces).toBe(false));
    expect(listUserWorkspaces).toHaveBeenCalledTimes(12);
  });

  it("owes nothing to a reconnect that lands while the listing's own request is on the wire", async () => {
    resetSalonSendGate();
    let fail: (e: unknown) => void = () => {};
    listUserWorkspaces.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const store = useChannelWorkspaces();
    const ctx = makeContext();

    const first = store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    // The listing's request is in flight: this reconnect may be its own answer.
    store.retryFailedListing(ctx, 'reconnect');
    fail(new ChannelApiError(403, null, 'Forbidden'));
    await first;
    await tick();

    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
    expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining('nothing owed'));
  });

  // A ROLE CHANGE PUSHED TO THE PERSON IT IS ABOUT, applied without a round trip.
  //
  // Measured on prod 2026-08-20 (COMM-5) before the push existed: the answer arrived on the next
  // full load and not before, so a DEMOTED administrator kept every control they had just lost for
  // as long as their tab stayed open. The value is applied from the event rather than refetched
  // because a refetch can fail, can be declined while a load is in flight, and lands whenever the
  // network allows - and what it would return is exactly what the event already carries.
  it('applies a pushed role change to the community it names, and to no other', async () => {
    listUserWorkspaces.mockResolvedValue([
      makeWorkspaceDto('ws1', 'One', 'one'),
      makeWorkspaceDto('ws2', 'Two', 'two'),
    ]);
    listChannels.mockResolvedValue([]);

    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Administrateur',
      canManage: true,
      permissions: ['workspace.manage'],
    });

    const byId = (id: string) => store.channelWorkspaces.find((w) => w.workspaceDbId === id);
    expect(byId('ws1')?.viewerCanManage).toBe(true);
    expect(byId('ws2')?.viewerCanManage).toBe(false);
  });

  it('takes the capability AWAY on a demotion, which is the direction that matters', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'One', 'one')]);
    listChannels.mockResolvedValue([]);

    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Administrateur',
      canManage: true,
      permissions: ['workspace.manage'],
    });
    expect(store.channelWorkspaces[0].viewerCanManage).toBe(true);

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Membre',
      canManage: false,
      permissions: [],
    });
    expect(store.channelWorkspaces[0].viewerCanManage).toBe(false);
  });

  // The salon settings panel reads this flag. It moves with the event when the server sends it, and
  // an older server that does not send it must not be read as a demotion.
  it('applies canManageChannels from the event, and leaves it alone when the event omits it', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'One', 'one')]);
    listChannels.mockResolvedValue([]);

    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Gestion des salons',
      canManage: false,
      canManageChannels: true,
      permissions: ['channel.manage'],
    });
    expect(store.channelWorkspaces[0].viewerCanManageChannels).toBe(true);

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Gestion des salons',
      canManage: false,
      permissions: ['channel.manage'],
    });
    expect(store.channelWorkspaces[0].viewerCanManageChannels).toBe(true);

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Membre',
      canManage: false,
      canManageChannels: false,
      permissions: [],
    });
    expect(store.channelWorkspaces[0].viewerCanManageChannels).toBe(false);
  });

  // The pin and delete affordances on OTHER members' messages follow this flag. A moderator demoted
  // to Membre kept them until a reload when the event did not carry it (2026-10-05).
  it('applies canModerate from the event, and leaves it alone when the event omits it', async () => {
    listUserWorkspaces.mockResolvedValue([
      { ...makeWorkspaceDto('ws1', 'One', 'one'), viewerCanModerate: true },
    ]);
    listChannels.mockResolvedValue([]);

    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;
    expect(store.channelWorkspaces[0].viewerCanModerate).toBe(true);

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Modérateur',
      canManage: false,
      permissions: ['channel.moderate'],
    });
    expect(store.channelWorkspaces[0].viewerCanModerate).toBe(true);

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Membre',
      canManage: false,
      canManageChannels: false,
      canModerate: false,
      permissions: [],
    });
    expect(store.channelWorkspaces[0].viewerCanModerate).toBe(false);
  });

  // Production 2026-11-10: a moderator's role lost its moderation grant, the three flags moved, and
  // the composer of every "admins and moderators" salon stayed open - each post came back a 403.
  it('redraws every salon composer from the event, by the salon own policy', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'One', 'one')]);
    listChannels.mockResolvedValue([
      { ...makeChannelDto('open', 'general'), writePolicy: 'everyone', viewerCanWrite: true },
      {
        ...makeChannelDto('mods', 'bureau'),
        writePolicy: 'admins_moderators',
        viewerCanWrite: true,
      },
      { ...makeChannelDto('adm', 'annonces'), writePolicy: 'admins', viewerCanWrite: false },
    ]);

    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;
    const canWrite = () =>
      Object.fromEntries(store.channelWorkspaces[0].channels.map((c) => [c.id, c.canWrite]));
    expect(canWrite()).toEqual({ channel_open: true, channel_mods: true, channel_adm: false });

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Modérateur',
      canManage: false,
      canModerate: false,
      canWriteByPolicy: { everyone: true, admins_moderators: false, admins: false },
      permissions: [],
    });
    expect(canWrite()).toEqual({ channel_open: true, channel_mods: false, channel_adm: false });

    // A row that does not know its policy keeps its verdict: absent is unchanged, never "everyone".
    store.handleChannelWriteRefused('channel_open', 'admins');
    store.channelWorkspaces = store.channelWorkspaces.map((ws) => ({
      ...ws,
      channels: ws.channels.map((c) =>
        c.id === 'channel_open' ? { ...c, writePolicy: undefined } : c
      ),
    }));
    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Membre',
      canManage: false,
      canWriteByPolicy: { everyone: true, admins_moderators: false, admins: false },
      permissions: [],
    });
    expect(canWrite().channel_open).toBe(false);

    // An older server sends no table: every composer stays where the last listing put it.
    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'Administrateur',
      canManage: true,
      permissions: ['workspace.manage'],
    });
    expect(canWrite()).toEqual({ channel_open: false, channel_mods: false, channel_adm: false });
  });

  it('turns only the write fields an answer states into row fields', () => {
    expect(writeFieldsOf({ writePolicy: 'admins', viewerCanWrite: false })).toEqual({
      writePolicy: 'admins',
      canWrite: false,
    });
    // Nothing stated, nothing written: a merge must not put `undefined` over a known value.
    expect(writeFieldsOf({})).toEqual({});
  });

  it('takes the composer from a salon whose post was refused by its write policy', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'One', 'one')]);
    listChannels.mockResolvedValue([
      { ...makeChannelDto('mods', 'bureau'), writePolicy: 'everyone', viewerCanWrite: true },
    ]);

    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;

    store.handleChannelWriteRefused('channel_mods', 'admins_moderators');

    expect(store.channelWorkspaces[0].channels[0]).toMatchObject({
      canWrite: false,
      writePolicy: 'admins_moderators',
    });
  });

  // An event for a community this device does not hold must change nothing at all - not throw, and
  // not create a phantom entry in the sidebar.
  it('ignores a role change for a community it does not have', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'One', 'one')]);
    listChannels.mockResolvedValue([]);

    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;

    store.handleWorkspaceRoleChanged({
      workspaceId: 'ws-elsewhere',
      roleName: 'Administrateur',
      canManage: true,
      permissions: ['workspace.manage'],
    });

    expect(store.channelWorkspaces).toHaveLength(1);
    expect(store.channelWorkspaces[0].viewerCanManage).toBe(false);
  });
});

describe('useChannelWorkspaces - createNewCommunity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ensureCommunityDistributionGroup.mockResolvedValue(true);
  });

  /**
   * The creator posts in the community it just made, BEFORE anything reloads - so the group has to
   * exist by then. Until 2026-08-20 only the workspace LOAD and the creation of a PRIVATE salon
   * ensured it, and the first message in a brand-new community was refused with "community <id> has
   * no distribution group on this device". COMM-1 caught it; this keeps it caught.
   */
  it('prepares the community distribution group as part of creating the community', async () => {
    createWorkspace.mockResolvedValue(makeWorkspaceDto('ws-new', 'Nouvelle', 'nouvelle'));
    listChannels.mockResolvedValue([makeChannelDto('chan-general', 'general')]);

    const mls = { marker: 'the-mls-service' };
    const ctx = makeContext({ ensureMls: vi.fn().mockResolvedValue(mls) } as never);
    const api = useChannelWorkspaces();

    await api.createNewCommunity('Nouvelle', ctx);

    expect(ensureCommunityDistributionGroup).toHaveBeenCalledTimes(1);
    expect(ensureCommunityDistributionGroup.mock.calls[0][0]).toBe(mls);
    expect(ensureCommunityDistributionGroup.mock.calls[0][2]).toBe('ws-new');
  });

  /**
   * BEFORE THE CHANNELS ARE LISTED, for the reason the load path gives: a seed frame arriving on a
   * group this device has not registered is answered as an unknown conversation. Order is the whole
   * point of where the call sits, so it is asserted rather than left to the diff.
   */
  it('registers the group before it lists the channels', async () => {
    const order: string[] = [];
    createWorkspace.mockResolvedValue(makeWorkspaceDto('ws-order', 'Ordre', 'ordre'));
    ensureCommunityDistributionGroup.mockImplementation(async () => {
      order.push('ensure');
      return true;
    });
    listChannels.mockImplementation(async () => {
      order.push('listChannels');
      return [];
    });

    const ctx = makeContext({ ensureMls: vi.fn().mockResolvedValue({}) } as never);
    await useChannelWorkspaces().createNewCommunity('Ordre', ctx);

    expect(order).toEqual(['ensure', 'listChannels']);
  });

  /**
   * NEVER FATAL. A community that fails to prepare must still reach the sidebar - the salons then
   * refuse to send with a named cause, instead of the community itself vanishing.
   */
  it('still creates the community when the group cannot be prepared', async () => {
    createWorkspace.mockResolvedValue(makeWorkspaceDto('ws-soft', 'Souple', 'souple'));
    listChannels.mockResolvedValue([]);
    ensureCommunityDistributionGroup.mockResolvedValue(false);

    const ctx = makeContext({ ensureMls: vi.fn().mockResolvedValue({}) } as never);
    const api = useChannelWorkspaces();
    await api.createNewCommunity('Souple', ctx);

    expect(api.channelWorkspaces.some((w) => w.workspaceDbId === 'ws-soft')).toBe(true);
  });
});

describe('useChannelWorkspaces - a listing that predates a creation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listUserWorkspaces.mockReset();
    listChannels.mockReset();
    ensureCommunityDistributionGroup.mockResolvedValue(true);
  });

  /**
   * THE PRUNE IS THE DANGEROUS HALF OF THE LOAD. Between the listing going out and the deletion of
   * everything it did not mention, the load awaits an MLS group join and a channel listing per
   * community - seconds on a real account. A community created in that window is absent from an
   * answer that was already on its way, and until 2026-08-20 it was deleted for it: measured on
   * production, the community vanished from the sidebar 1.5 s after it was created and the app
   * dropped the user into an unrelated one. Every gesture afterwards went to the wrong community.
   */
  it('keeps a community created while a workspace listing was in flight', async () => {
    let releaseListing: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces.mockImplementationOnce(
      () =>
        new Promise<WorkspaceDto[]>((resolve) => {
          releaseListing = resolve;
        })
    );
    listChannels.mockResolvedValue([]);
    createWorkspace.mockResolvedValue(makeWorkspaceDto('ws-late', 'Tardive', 'tardive'));

    const ctx = makeContext({ ensureMls: vi.fn().mockResolvedValue({}) } as never);
    const api = useChannelWorkspaces();

    const loading = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await api.createNewCommunity('Tardive', ctx);
    releaseListing([]);
    await loading;

    expect(api.channelWorkspaces.some((w) => w.id === 'tardive')).toBe(true);
  });

  /**
   * THE NEGATIVE CONTROL, without which the line above is satisfied by a load that prunes nothing.
   * A community that existed when the listing was requested and is missing from the answer really
   * was deleted, and must go.
   */
  it('still prunes a community the server no longer lists', async () => {
    listChannels.mockResolvedValue([]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();

    listUserWorkspaces.mockResolvedValueOnce([makeWorkspaceDto('ws-gone', 'Partie', 'partie')]);
    await api.loadChannelWorkspacesFromBackend(ctx);
    expect(api.channelWorkspaces.some((w) => w.id === 'partie')).toBe(true);

    listUserWorkspaces.mockResolvedValueOnce([]);
    await api.loadChannelWorkspacesFromBackend(ctx);
    expect(api.channelWorkspaces.some((w) => w.id === 'partie')).toBe(false);
  });
});

/**
 * WHAT IS LEARNED LIVE WHILE A LISTING IS IN FLIGHT IS NEWER THAN ITS ANSWER (dev, 2026-10-26).
 *
 * Found by the rig on the Mi 9T: a community joined in-session started a listing, the server created
 * a salon 2.4 s into it, the phone heard it (`Joined channel <id>`), and the listing's prune deleted
 * it 3.8 s later, without a line - only salons CREATED on this device were dated against the request.
 * Each case drives an explicit order - listing asked, live fact, listing answered - with the listing
 * held on a promise: no clock decides anything here.
 */
describe('useChannelWorkspaces - a live fact heard while a listing is in flight', () => {
  const ws = makeWorkspaceDto('ws1', 'Com', 'com');

  /** One listing that answered `channels`, so the next one has something to prune. */
  async function primed(channels: ChannelDto[], overrides: Partial<ChannelWorkspaceContext> = {}) {
    listUserWorkspaces.mockResolvedValueOnce([ws]);
    listChannels.mockResolvedValueOnce(channels);
    const api = useChannelWorkspaces();
    const ctx = makeContext(overrides);
    await api.loadChannelWorkspacesFromBackend(ctx);
    return { api, ctx };
  }

  /** Starts a listing whose community answer is held until `release` - the in-flight window. */
  async function listingInFlight(
    api: ReturnType<typeof useChannelWorkspaces>,
    ctx: ChannelWorkspaceContext
  ) {
    let release: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces.mockImplementationOnce(
      () => new Promise<WorkspaceDto[]>((resolve) => (release = resolve))
    );
    const loading = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    expect(listUserWorkspaces).toHaveBeenCalled();
    return { loading, release: (answer: WorkspaceDto[]) => release(answer) };
  }

  /**
   * What `onChannelMemberJoined` does to local state (`ChatBackgroundService.svelte`) - through the
   * same two exported calls, which the source guard below holds the handler to.
   */
  function hearSalon(
    api: ReturnType<typeof useChannelWorkspaces>,
    ctx: ChannelWorkspaceContext,
    id: string,
    event: { workspaceId: string; workspaceSlug: string } = {
      workspaceId: 'ws1',
      workspaceSlug: 'com',
    }
  ) {
    const workspace = api.ensureWorkspaceForChannelEvent(event);
    api.addChannelToWorkspace(workspace.id, { id: `channel_${id}`, name: id });
    ctx.conversations.set(
      `channel_${id}`,
      buildConversationRow({
        id: `channel_${id}`,
        lifecycle: 'active',
        identity: { contactName: `channel_${id}`, displayName: id },
      })
    );
  }

  const rail = (api: ReturnType<typeof useChannelWorkspaces>, slug = 'com') =>
    api.channelWorkspaces.find((w) => w.id === slug)?.channels.map((c) => c.id) ?? [];

  /** Every line `ctx.log` was given that matches `pattern`. */
  const logged = (ctx: ChannelWorkspaceContext, pattern: RegExp) =>
    vi
      .mocked(ctx.log)
      .mock.calls.map(([line]) => line)
      .filter((line) => pattern.test(line));

  let warn: { mock: { calls: unknown[][] }; mockRestore: () => void };
  const warned = (pattern: RegExp) =>
    warn.mock.calls
      .map((args: unknown[]) => String(args[0]))
      .filter((line: string) => pattern.test(line));

  beforeEach(() => {
    vi.clearAllMocks();
    listUserWorkspaces.mockReset();
    listChannels.mockReset();
    forgetCommunityGraine.mockResolvedValue(0);
    ensureCommunityDistributionGroup.mockResolvedValue(true);
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it('keeps a salon heard of after the request, and says so in the session log', async () => {
    const { api, ctx } = await primed([makeChannelDto('c1', 'general')]);
    const listing = await listingInFlight(api, ctx);

    hearSalon(api, ctx, 'c2');
    listChannels.mockResolvedValueOnce([makeChannelDto('c1', 'general')]);
    listing.release([ws]);
    await listing.loading;

    expect(ctx.conversations.has('channel_c2')).toBe(true);
    expect(rail(api)).toEqual(['channel_c1', 'channel_c2']);
    expect(
      logged(
        ctx,
        /^\[WORKSPACE-LOAD\] kept salon channel_c2 \(conversation, row\): not listed by the server/
      )
    ).toHaveLength(1);
    expect(warned(/channel_c2/)).toEqual([]);
  });

  /**
   * THE CONTROL: a salon that existed when the listing was asked, is missing from its answer and was
   * not heard of since really is gone - pruned, and said ONCE at warn, beside the one that is kept.
   */
  it('still prunes a salon gone server-side and not heard of during the listing, at warn', async () => {
    const { api, ctx } = await primed([
      makeChannelDto('c1', 'general'),
      makeChannelDto('c3', 'gone'),
    ]);
    expect(ctx.conversations.has('channel_c3')).toBe(true);
    const listing = await listingInFlight(api, ctx);

    hearSalon(api, ctx, 'c2');
    listChannels.mockResolvedValueOnce([makeChannelDto('c1', 'general')]);
    listing.release([ws]);
    await listing.loading;

    expect(ctx.conversations.has('channel_c3')).toBe(false);
    expect(rail(api)).toEqual(['channel_c1', 'channel_c2']);
    expect(warned(/channel_c3/)).toEqual([
      expect.stringMatching(
        /^\[WORKSPACE-LOAD\] pruned salon channel_c3 \(conversation, row\): not listed by the server, and neither created nor heard of/
      ),
    ]);
  });

  /** A salon heard of BEFORE the request is the listing's to judge: absent from it, it goes. */
  it('prunes a salon heard of before the request when the answer does not name it', async () => {
    const { api, ctx } = await primed([makeChannelDto('c1', 'general')]);
    hearSalon(api, ctx, 'c2');
    const listing = await listingInFlight(api, ctx);

    listChannels.mockResolvedValueOnce([makeChannelDto('c1', 'general')]);
    listing.release([ws]);
    await listing.loading;

    expect(ctx.conversations.has('channel_c2')).toBe(false);
    expect(rail(api)).toEqual(['channel_c1']);
  });

  /**
   * ONE LINE PER SALON, WHATEVER HELD IT. A salon deleted while the app was shut sits in up to three
   * stores - conversation, row, stored page - and used to be said once per store. The stored page of
   * a salon heard of during the listing is kept; one nothing names any more is deleted.
   */
  it('decides each salon once across its stores, and sweeps or keeps its stored page', async () => {
    const storedSalonPageIds = vi.fn().mockResolvedValue([]);
    const deleteConversation = vi.fn().mockResolvedValue(undefined);
    const { api, ctx } = await primed(
      [makeChannelDto('c1', 'general'), makeChannelDto('c3', 'gone')],
      { storedSalonPageIds, deleteConversation }
    );
    const listing = await listingInFlight(api, ctx);

    hearSalon(api, ctx, 'c2');
    storedSalonPageIds.mockResolvedValue(['channel_c2', 'channel_c3', 'channel_c9']);
    listChannels.mockResolvedValueOnce([makeChannelDto('c1', 'general')]);
    listing.release([ws]);
    await listing.loading;

    expect(deleteConversation.mock.calls.map(([id]) => id).sort()).toEqual([
      'channel_c3',
      'channel_c9',
    ]);
    expect(warned(/pruned salon/)).toEqual([
      expect.stringMatching(/pruned salon channel_c3 \(conversation, row, stored page\)/),
      expect.stringMatching(/pruned salon channel_c9 \(stored page\)/),
    ]);
    expect(logged(ctx, /kept salon channel_c2 \(conversation, row, stored page\)/)).toHaveLength(1);
  });

  it('does not resurrect a salon removed live during the listing', async () => {
    const { api, ctx } = await primed([
      makeChannelDto('c1', 'general'),
      makeChannelDto('c4', 'deleted'),
    ]);
    const listing = await listingInFlight(api, ctx);

    // What `onChannelDeleted` does (`ChatBackgroundService.svelte`).
    ctx.conversations.delete('channel_c4');
    api.removeChannelFromWorkspaces('channel_c4');
    // The answer predates the deletion, so it still names the salon.
    listChannels.mockResolvedValueOnce([
      makeChannelDto('c1', 'general'),
      makeChannelDto('c4', 'deleted'),
    ]);
    listing.release([ws]);
    await listing.loading;

    expect(ctx.conversations.has('channel_c4')).toBe(false);
    expect(rail(api)).toEqual(['channel_c1']);
    expect(logged(ctx, /^\[WORKSPACE-LOAD\] salon channel_c4 not restored: /)).toHaveLength(1);
  });

  /**
   * A DELETION MADE HERE IS DATED BEFORE ITS STORE DELETE IS AWAITED. A listing answered while
   * `deleteConversation` runs used to set the conversation back, and nothing removed it again.
   */
  it('does not draw back a salon deleted here while its store delete is awaited', async () => {
    const { api, ctx } = await primed([
      makeChannelDto('c1', 'general'),
      makeChannelDto('c4', 'deleted'),
    ]);
    let releaseStore: () => void = () => {};
    ctx.deleteConversation = vi.fn(
      () => new Promise<void>((resolve) => (releaseStore = () => resolve()))
    );
    deleteChannel.mockResolvedValue(undefined);
    const listing = await listingInFlight(api, ctx);

    const deleting = api.deleteCurrentChannel('channel_c4', ctx);
    await vi.waitFor(() => expect(ctx.deleteConversation).toHaveBeenCalledWith('channel_c4'));
    listChannels.mockResolvedValueOnce([
      makeChannelDto('c1', 'general'),
      makeChannelDto('c4', 'deleted'),
    ]);
    listing.release([ws]);
    await listing.loading;
    releaseStore();
    await deleting;

    expect(ctx.conversations.has('channel_c4')).toBe(false);
    expect(rail(api)).toEqual(['channel_c1']);
  });

  /** The last fact wins: removed, then heard of again, during the same listing - it is there. */
  it('draws a salon removed then heard of again during the listing', async () => {
    const { api, ctx } = await primed([makeChannelDto('c1', 'general')]);
    const listing = await listingInFlight(api, ctx);

    ctx.conversations.delete('channel_c1');
    api.removeChannelFromWorkspaces('channel_c1');
    hearSalon(api, ctx, 'c1');
    listChannels.mockResolvedValueOnce([makeChannelDto('c1', 'general')]);
    listing.release([ws]);
    await listing.loading;

    expect(ctx.conversations.has('channel_c1')).toBe(true);
    expect(rail(api)).toEqual(['channel_c1']);
  });

  /**
   * EACH ATTEMPT DATES ITS OWN REQUEST. A salon heard of during the back-off of a failed attempt is
   * OLDER than the retry's question, so the retry's answer is the truth about it.
   */
  it('re-reads the tick on a retried attempt', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { api, ctx } = await primed([makeChannelDto('c1', 'general')]);
      listUserWorkspaces.mockRejectedValueOnce(
        new TransportFailureError(new TypeError('Failed to fetch'))
      );
      const loading = api.loadChannelWorkspacesFromBackend(ctx);
      await vi.waitFor(() =>
        expect(ctx.log).toHaveBeenCalledWith(
          '[WORKSPACE-LOAD] retryable failure - next attempt in 1000ms'
        )
      );

      hearSalon(api, ctx, 'c5');
      listUserWorkspaces.mockResolvedValueOnce([ws]);
      listChannels.mockResolvedValueOnce([makeChannelDto('c1', 'general')]);
      await vi.advanceTimersByTimeAsync(1_000);
      await loading;

      expect(ctx.conversations.has('channel_c5')).toBe(false);
      expect(warned(/pruned salon channel_c5/)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a community heard of after the request, and prunes one that was not', async () => {
    listUserWorkspaces.mockResolvedValueOnce([ws, makeWorkspaceDto('ws-old', 'Old', 'old')]);
    listChannels.mockResolvedValue([]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    await api.loadChannelWorkspacesFromBackend(ctx);
    const listing = await listingInFlight(api, ctx);

    hearSalon(api, ctx, 'n1', { workspaceId: 'ws-new', workspaceSlug: 'heard' });
    listing.release([ws]);
    await listing.loading;

    expect(api.channelWorkspaces.map((w) => w.id).sort()).toEqual(['com', 'heard']);
    expect(rail(api, 'heard')).toEqual(['channel_n1']);
    expect(ctx.conversations.has('channel_n1')).toBe(true);
    expect(
      logged(ctx, /^\[WORKSPACE-LOAD\] kept community heard \(rail\): not listed by the server/)
    ).toHaveLength(1);
    expect(warned(/^\[WORKSPACE-LOAD\] pruned community old \(rail\): /)).toHaveLength(1);
  });

  /**
   * A COMMUNITY FIRST DRAWN FROM AN EVENT whose slug is not the server's is ONE entry once listed,
   * under the server's id, with the salon heard during the listing still in it.
   */
  it('folds a placeholder community into the listed one when the slugs differ', async () => {
    const { api, ctx } = await primed([makeChannelDto('c1', 'general')]);
    const listing = await listingInFlight(api, ctx);

    hearSalon(api, ctx, 'n1', { workspaceId: 'ws-new', workspaceSlug: 'from-event' });
    listChannels.mockImplementation(async (workspaceId: string) =>
      workspaceId === 'ws1' ? [makeChannelDto('c1', 'general')] : [makeChannelDto('n1', 'n1')]
    );
    listing.release([ws, makeWorkspaceDto('ws-new', 'New', 'real')]);
    await listing.loading;

    expect(api.channelWorkspaces.map((w) => w.id).sort()).toEqual(['com', 'real']);
    expect(rail(api, 'real')).toEqual(['channel_n1']);
    expect(ctx.conversations.has('channel_n1')).toBe(true);
  });

  it('does not resurrect a community removed live during the listing, nor its salons', async () => {
    const { api, ctx } = await primed([makeChannelDto('c1', 'general')]);
    const listing = await listingInFlight(api, ctx);

    await api.handleWorkspaceDeleted({ workspaceId: 'ws1' }, ctx);
    // The answer predates the deletion, so it still names the community and its salon.
    listChannels.mockResolvedValueOnce([makeChannelDto('c1', 'general')]);
    listing.release([ws]);
    await listing.loading;

    expect(api.channelWorkspaces.some((w) => w.id === 'com')).toBe(false);
    expect(ctx.conversations.has('channel_c1')).toBe(false);
    expect(listChannels).toHaveBeenCalledTimes(1);
    expect(logged(ctx, /^\[WORKSPACE-LOAD\] community com not restored: /)).toHaveLength(1);
  });

  /**
   * REMOVED WHILE ITS SALONS ARE BEING LISTED: the community rows were drawn, its salon listing and
   * its key group are on their way, and the purge lands in between. Nothing more is written for it -
   * no conversation, no channel map, no key-group join.
   */
  it('gives a community removed while its salons are listed nothing more', async () => {
    setMlsReady(true);
    try {
      const ensureMls = vi.fn().mockResolvedValue({});
      const { api, ctx } = await primed([], { ensureMls } as never);
      let releaseMls: () => void = () => {};
      ensureMls.mockImplementationOnce(
        () => new Promise((resolve) => (releaseMls = () => resolve({})))
      );
      let releaseSalons: (value: ChannelDto[]) => void = () => {};
      listChannels.mockImplementationOnce(
        () => new Promise<ChannelDto[]>((resolve) => (releaseSalons = resolve))
      );
      listUserWorkspaces.mockResolvedValueOnce([ws]);
      ensureCommunityDistributionGroup.mockClear();

      const loading = api.loadChannelWorkspacesFromBackend(ctx);
      await vi.waitFor(() => expect(listChannels).toHaveBeenCalledTimes(2));
      await api.handleWorkspaceDeleted({ workspaceId: 'ws1' }, ctx);
      releaseSalons([makeChannelDto('cz1', 'general')]);
      releaseMls();
      await loading;

      expect(ctx.conversations.has('channel_cz1')).toBe(false);
      expect(workspaceForChannel('cz1')).toBeNull();
      expect(ensureCommunityDistributionGroup).not.toHaveBeenCalled();
      expect(api.channelWorkspaces.some((w) => w.id === 'com')).toBe(false);
      expect(logged(ctx, /^\[WORKSPACE-LOAD\] community com not restored: /)).toHaveLength(1);
    } finally {
      setMlsReady(false);
    }
  });

  /**
   * A REMOVAL HEARD LIVE WHOSE PURGE IS STILL RUNNING AT PRUNE TIME is the live removal it is, never
   * a server deletion this device "did not hear": the prune reads the ledger before it accuses.
   */
  it('does not blame a live removal still finishing at prune time as unheard', async () => {
    const { api, ctx } = await primed([makeChannelDto('c1', 'general')]);
    const listing = await listingInFlight(api, ctx);

    let releaseForget: () => void = () => {};
    forgetCommunityGraine.mockImplementationOnce(
      () => new Promise<number>((resolve) => (releaseForget = () => resolve(0)))
    );
    const purging = api.handleWorkspaceDeleted({ workspaceId: 'ws1' }, ctx);
    listing.release([ws]);
    await listing.loading;
    releaseForget();
    await purging;

    expect(warned(/pruned (community com|salon channel_c1)/)).toEqual([]);
    expect(
      logged(
        ctx,
        /^\[WORKSPACE-LOAD\] community com \(rail\) removed on this device after the listing was asked/
      )
    ).toHaveLength(1);
    expect(
      logged(
        ctx,
        /^\[WORKSPACE-LOAD\] salon channel_c1 \(conversation\) removed on this device after/
      )
    ).toHaveLength(1);
    expect(api.channelWorkspaces.some((w) => w.id === 'com')).toBe(false);
    expect(ctx.conversations.has('channel_c1')).toBe(false);
  });
});

/**
 * THE SOCKET HANDLERS WRITE THROUGH THE RECORDING CALLS. The ledger dates what the four exported
 * entrances are given; a handler that drew or removed a salon by hand would be the live fact the
 * listing cannot see - the defect itself, one handler away. The tests above call the same entrances
 * (`hearSalon`), so this is what keeps them describing the app.
 */
describe('ChatBackgroundService - the live handlers go through the recording calls', () => {
  const src = readFileSync(
    join(process.cwd(), 'src', 'lib', 'components', 'layout', 'ChatBackgroundService.svelte'),
    'utf8'
  );
  const handler = (name: string, next: string) => {
    const start = src.indexOf(`      ${name}: `);
    const end = src.indexOf(`      ${next}: `, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return src.slice(start, end);
  };

  it('dates a salon heard of, and its community, through the exported calls', () => {
    const joined = handler('onChannelMemberJoined', 'onChannelMemberKicked');
    expect(joined).toContain('globalChannels.ensureWorkspaceForChannelEvent(');
    expect(joined).toContain('globalChannels.addChannelToWorkspace(');
    expect(joined).not.toContain('globalChannels.channelWorkspaces =');
  });

  it('dates every removal through the exported calls', () => {
    const kicked = handler('onChannelMemberKicked', 'onRolePermissionsChanged');
    expect(kicked).toContain('globalChannels.removeChannelFromWorkspaces(');
    expect(kicked).toContain('globalChannels.handleRemovedFromWorkspace(');
    const deleted = handler('onChannelDeleted', 'onWorkspaceUpdated');
    expect(deleted).toContain('globalChannels.removeChannelFromWorkspaces(');
    const workspaceDeleted = handler('onWorkspaceDeleted', 'onChannelMessageDeleted');
    expect(workspaceDeleted).toContain('globalChannels.handleWorkspaceDeleted(');
  });
});

/**
 * A SALON JOINED IN-SESSION AND THE GROUP ITS SEEDS TRAVEL ON.
 *
 * `registerJoinedChannel` is the in-session sibling of the per-workspace body of
 * `executeWorkspaceLoadAttempt`, reached from the real-time `channel.member.joined` event. The walk
 * at startup does three things per community, and this path used to do two: it mapped the channel
 * to its community and it entered a PRIVATE salon's own group, and it never entered the COMMUNITY's
 * key-distribution group - the one a PUBLIC salon's seeds travel on.
 *
 * Measured on the local estate 2026-09-21: the peer was invited, its community appeared in its
 * sidebar, `#general` opened - and the server logged `[SEND] No message queued after validation -
 * recipients=0 - the group named no other device` for the seed the owner distributed seconds later.
 * The roster held one device until the peer's app was RELOADED, at which point the startup walk ran
 * and the join landed in 1 s. So every seed minted in between reached everyone except the person
 * who had just been added, and the salon read `nouveau message` for all of them.
 */
describe('useChannelWorkspaces - a salon joined in-session enters the group its seeds travel on', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ensureCommunityDistributionGroup.mockResolvedValue(true);
  });

  it("enters the COMMUNITY's distribution group for a public salon", async () => {
    const api = useChannelWorkspaces();
    const ensureMls = vi.fn().mockResolvedValue({});
    const log = vi.fn();

    await api.registerJoinedChannel('ch-public', 'ws1', false, ensureMls, log);

    // THE ARGUMENTS MATTER AS MUCH AS THE CALL: the scope is the COMMUNITY, not the channel, and
    // the log is the session's - the same one every other GRAINE line lands in.
    expect(ensureCommunityDistributionGroup).toHaveBeenCalledTimes(1);
    expect(ensureCommunityDistributionGroup).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'ws1',
      log
    );
  });

  /**
   * A PRIVATE SALON NEEDS BOTH, and that is not a redundancy. Its own seeds travel on its own
   * group, and the community's group is still what carries every public salon of the same
   * community - including the ones this device may join later in the same session.
   */
  it("enters the community's group for a private salon too, beside the salon's own", async () => {
    const api = useChannelWorkspaces();
    const ensureMls = vi.fn().mockResolvedValue({});

    await api.registerJoinedChannel('ch-private', 'ws1', true, ensureMls, vi.fn());

    expect(ensureCommunityDistributionGroup).toHaveBeenCalledTimes(1);
  });

  /**
   * NO MLS CLIENT IS NOT A JOIN WITH NO CLIENT. The startup walk guards the same call the same way;
   * a call with an undefined service would throw inside the join and lose the channel-to-community
   * mapping this function's first line just wrote.
   */
  it('does not reach for the group when this load has no MLS client', async () => {
    const api = useChannelWorkspaces();

    await api.registerJoinedChannel('ch-public', 'ws1', false, undefined, vi.fn());

    expect(ensureCommunityDistributionGroup).not.toHaveBeenCalled();
  });

  /**
   * THE MAPPING IS WRITTEN BEFORE THE JOIN, AND A FAILED JOIN STAYS VISIBLE.
   *
   * Two statements in one case, because they are the same ordering. The map is what the send path
   * reads, so losing it would refuse the first message with `GraineUnknownChannelError` on top of
   * the blind seed - two failures from one cause. And the rejection is NOT caught here: the one
   * caller (`onChannelMemberJoined`) already logs it as `[GRAINE] could not prepare joined channel`,
   * and a `try` added here would make that line unreachable and the failure silent.
   */
  it('maps the channel before the join, and lets a failed join be seen', async () => {
    ensureCommunityDistributionGroup.mockRejectedValueOnce(new Error('group-info refused'));
    const api = useChannelWorkspaces();

    await expect(
      api.registerJoinedChannel('ch-public', 'ws1', false, vi.fn().mockResolvedValue({}), vi.fn())
    ).rejects.toThrow('group-info refused');

    expect(workspaceForChannel('ch-public')).toBe('ws1');
  });

  /**
   * A FOLLOWER TAB MAY NOT ENTER THE GROUP (`FollowerTabCommitError`, from `createGroup` or
   * `externalJoin`): the join of the salon still completes, and the member is told the main tab is
   * where it happens - not a failed join, and not silence.
   */
  it('tells the member, and completes the join, when a follower tab may not enter the group', async () => {
    vi.mocked(showToast).mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ensureCommunityDistributionGroup.mockRejectedValueOnce(new FollowerTabCommitError('kg-1'));
    const api = useChannelWorkspaces();

    await api.registerJoinedChannel(
      'ch-public',
      'ws1',
      false,
      vi.fn().mockResolvedValue({}),
      vi.fn()
    );

    expect(workspaceForChannel('ch-public')).toBe('ws1');
    expect(showToast).toHaveBeenCalledExactlyOnceWith('follower-tab');
  });

  /**
   * THE EVENT DRAWS THE SALON BEFORE THE JOINS END. A send typed in that window, after the last
   * listing settled without the salon, used to be refused as `not-listed`: it waits for the entry.
   */
  it('holds a send typed while the salon is being entered, then releases it', async () => {
    resetSalonSendGate();
    settleSalonListing(beginSalonListing(), 'loaded');
    let releaseJoin: (value: boolean) => void = () => {};
    ensureCommunityDistributionGroup.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (releaseJoin = resolve))
    );
    const api = useChannelWorkspaces();

    const entering = api.registerJoinedChannel(
      'ch-public',
      'ws1',
      false,
      vi.fn().mockResolvedValue({}),
      vi.fn()
    );
    const held = whenSalonSendable('channel_ch-public');
    await tick();
    expect(salonSendWaiterCount('ch-public')).toBe(1);

    releaseJoin(true);
    await entering;
    expect(await held).toEqual({ kind: 'ready' });
  });
});

/**
 * A COMMUNITY JOINED IN-SESSION LISTS EVERY SALON THE MEMBER MAY READ (measured 2026-10-08, UNR-11).
 *
 * Accepting an invitation link makes the server publish ONE `channel.member.joined`, for one
 * representative public salon. Handled alone it left the sidebar with that salon and every message
 * in the others "received for an unknown channel" until a reload.
 */
describe('useChannelWorkspaces - hydrateJoinedCommunity', () => {
  const event = { workspaceId: 'ws-new', workspaceSlug: 'unr-11', workspaceName: 'UNR-11' };

  beforeEach(() => {
    listUserWorkspaces.mockReset();
    listChannels.mockReset();
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws-new', 'UNR-11', 'unr-11')]);
    listChannels.mockResolvedValue([
      makeChannelDto('c1', 'general'),
      makeChannelDto('c2', 'salon-a'),
      makeChannelDto('c3', 'salon-b'),
    ]);
  });

  it('knows a community by its first sight only', () => {
    const api = useChannelWorkspaces();
    expect(api.isCommunityUnknownToEvent(event)).toBe(true);
    api.ensureWorkspaceForChannelEvent(event);
    expect(api.isCommunityUnknownToEvent(event)).toBe(false);
  });

  it('gives the community every salon, with a conversation row each, in ONE listing', async () => {
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    api.ensureWorkspaceForChannelEvent(event);
    api.addChannelToWorkspace('unr-11', { id: 'channel_c1', name: 'general' });

    await api.hydrateJoinedCommunity(ctx);

    const ws = api.channelWorkspaces.find((w) => w.id === 'unr-11');
    expect(ws?.channels.map((c) => c.id)).toEqual(['channel_c1', 'channel_c2', 'channel_c3']);
    expect([...ctx.conversations.keys()].sort()).toEqual([
      'channel_c1',
      'channel_c2',
      'channel_c3',
    ]);
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
  });

  it('holds the listing while the app is off screen and runs it once at the return', async () => {
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    api.ensureWorkspaceForChannelEvent(event);
    (window as unknown as Record<string, unknown>).__canariForeground = false;
    try {
      await api.hydrateJoinedCommunity(ctx);
      await api.resyncAfterLiveStreamGap(ctx);
      // A parked network cannot answer: nothing is asked while nobody is looking.
      expect(listUserWorkspaces).not.toHaveBeenCalled();
      expect(listChannels).not.toHaveBeenCalled();
    } finally {
      delete (window as unknown as Record<string, unknown>).__canariForeground;
    }
    await api.listOnReturn(ctx);
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
    // Owed once, not per event: a second return lists nothing.
    await api.listOnReturn(ctx);
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
  });

  it('a return makes ONE listing: the held join, the held gap and the foreground retry fold together', async () => {
    let release: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces.mockReset();
    listUserWorkspaces.mockImplementationOnce(
      () =>
        new Promise<WorkspaceDto[]>((resolve) => {
          release = resolve;
        })
    );
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws-new', 'UNR-11', 'unr-11')]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    (window as unknown as Record<string, unknown>).__canariForeground = false;
    try {
      await api.hydrateJoinedCommunity(ctx);
      await api.resyncAfterLiveStreamGap(ctx);
    } finally {
      delete (window as unknown as Record<string, unknown>).__canariForeground;
    }
    // The screen edge: the one owner lists, once, for everything it held.
    const back = api.listOnReturn(ctx);
    await tick();
    release([makeWorkspaceDto('ws-new', 'UNR-11', 'unr-11')]);
    await back;
    await vi.waitFor(() => expect(api.isLoadingWorkspaces).toBe(false));
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
  });

  it('a gap return heard AFTER the return listing started re-lists once: its read predates the join', async () => {
    let release: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces.mockReset();
    listUserWorkspaces.mockImplementationOnce(
      () =>
        new Promise<WorkspaceDto[]>((resolve) => {
          release = resolve;
        })
    );
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws-new', 'UNR-11', 'unr-11')]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    (window as unknown as Record<string, unknown>).__canariForeground = false;
    try {
      await api.hydrateJoinedCommunity(ctx);
    } finally {
      delete (window as unknown as Record<string, unknown>).__canariForeground;
    }
    const back = api.listOnReturn(ctx);
    await tick();
    // The stream comes up while that listing's read is on the wire: nobody's answer holds a join
    // published between the two.
    await api.resyncAfterLiveStreamGap(ctx);
    release([makeWorkspaceDto('ws-new', 'UNR-11', 'unr-11')]);
    await back;
    await vi.waitFor(() => expect(listUserWorkspaces).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(api.isLoadingWorkspaces).toBe(false));
    expect(listUserWorkspaces).toHaveBeenCalledTimes(2);
  });

  it('owes the join one more listing when one was already in flight', async () => {
    let releaseFirst: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces.mockReset();
    listUserWorkspaces.mockImplementationOnce(
      () =>
        new Promise<WorkspaceDto[]>((resolve) => {
          releaseFirst = resolve;
        })
    );
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws-new', 'UNR-11', 'unr-11')]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();

    resetSalonSendGate();
    const startup = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await api.hydrateJoinedCommunity(ctx);
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
    // A send typed into a salon only the OWED listing knows waits through the first one's end.
    const held = whenSalonSendable('channel_c2');

    // The startup answer predates the join: it knows no community, and the owed listing does.
    releaseFirst([]);
    await startup;
    expect(await held).toEqual({ kind: 'ready' });
    await vi.waitFor(() =>
      expect(api.channelWorkspaces.find((w) => w.id === 'unr-11')?.channels).toHaveLength(3)
    );
    expect(listUserWorkspaces).toHaveBeenCalledTimes(2);
  });

  it('draws a community joined elsewhere while the socket was down, when the stream returns', async () => {
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    expect(api.channelWorkspaces).toHaveLength(0);

    await api.resyncAfterLiveStreamGap(ctx);

    expect(api.channelWorkspaces.find((w) => w.id === 'unr-11')?.channels).toHaveLength(3);
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);
    expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining('live stream back after a gap'));
  });

  it('owes the return one more listing when one was already in flight', async () => {
    let releaseFirst: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces.mockReset();
    listUserWorkspaces.mockImplementationOnce(
      () => new Promise<WorkspaceDto[]>((resolve) => (releaseFirst = resolve))
    );
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws-new', 'UNR-11', 'unr-11')]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();

    resetSalonSendGate();
    const startup = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await api.resyncAfterLiveStreamGap(ctx);
    expect(listUserWorkspaces).toHaveBeenCalledTimes(1);

    releaseFirst([]);
    await startup;
    await vi.waitFor(() =>
      expect(api.channelWorkspaces.find((w) => w.id === 'unr-11')?.channels).toHaveLength(3)
    );
    expect(listUserWorkspaces).toHaveBeenCalledTimes(2);
  });
});

/**
 * A LISTING BELONGS TO ITS SESSION. `globalChannels` is a singleton: a listing still running when
 * its account signs out used to keep `isLoadingWorkspaces` against the next account (whose
 * post-login listing was refused, so its salon sends stayed `pending` for good behind the send
 * gate) and to write the previous account's communities into the sidebar, the runtime and the gate.
 */
describe('useChannelWorkspaces - a listing that outlives its session', () => {
  beforeEach(() => {
    listUserWorkspaces.mockReset();
    listChannels.mockReset();
    resetSalonSendGate();
  });

  it('lets the next account list and send, and writes nothing of the account that left', async () => {
    let releaseOld: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces.mockImplementationOnce(
      () => new Promise<WorkspaceDto[]>((resolve) => (releaseOld = resolve))
    );
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws-b', 'Bravo', 'bravo')]);
    listChannels.mockImplementation(async (workspaceId: string) =>
      workspaceId === 'ws-b'
        ? [makeChannelDto('salon-b', 'general')]
        : [makeChannelDto('salon-a', 'general')]
    );
    const api = useChannelWorkspaces();
    const ctx = makeContext();

    // Account A's post-login listing is in flight when A signs out.
    const oldListing = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    resetSalonSendGate();

    // Account B signs in: its listing RUNS, and a send typed meanwhile waits for it.
    const held = whenSalonSendable('channel_salon-b');
    expect(await api.loadChannelWorkspacesFromBackend(ctx)).toBe(true);
    expect(listUserWorkspaces).toHaveBeenCalledTimes(2);
    expect(await held).toEqual({ kind: 'ready' });

    // A's answer lands afterwards: nothing of it is written, and B's state is left alone.
    releaseOld([makeWorkspaceDto('ws-a', 'Alpha', 'alpha')]);
    expect(await oldListing).toBe(false);
    expect(api.channelWorkspaces.map((w) => w.id)).toEqual(['bravo']);
    expect(workspaceForChannel('salon-a')).toBeNull();
    expect(readSalonSendGate('channel_salon-a')).toEqual({
      kind: 'refused',
      reason: 'not-listed',
    });
    expect(api.workspacesLoadError).toBeNull();
    expect(api.isLoadingWorkspaces).toBe(false);
  });

  it('does not hand the next session a superseded listing flag', async () => {
    let releaseOld: (value: WorkspaceDto[]) => void = () => {};
    let releaseNew: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces
      .mockImplementationOnce(() => new Promise<WorkspaceDto[]>((r) => (releaseOld = r)))
      .mockImplementationOnce(() => new Promise<WorkspaceDto[]>((r) => (releaseNew = r)));
    listChannels.mockResolvedValue([]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();

    const oldListing = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    resetSalonSendGate();
    const newListing = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();

    // The old one ends first: the flag is the new listing's, so a third call is still refused.
    releaseOld([]);
    expect(await oldListing).toBe(false);
    expect(api.isLoadingWorkspaces).toBe(true);
    expect(await api.loadChannelWorkspacesFromBackend(ctx)).toBe(false);

    releaseNew([]);
    expect(await newListing).toBe(true);
    expect(api.isLoadingWorkspaces).toBe(false);
  });

  it("drops the reload a join owed the listing once that join's session signed out", async () => {
    let releaseOld: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces.mockImplementationOnce(
      () => new Promise<WorkspaceDto[]>((resolve) => (releaseOld = resolve))
    );
    listUserWorkspaces.mockResolvedValue([]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();

    const oldListing = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    await api.hydrateJoinedCommunity(ctx);
    resetSalonSendGate();
    releaseOld([]);
    await oldListing;
    // The next account's own listing ends without paying the leaving account's owed reload.
    expect(await api.loadChannelWorkspacesFromBackend(ctx)).toBe(true);
    await tick();

    expect(listUserWorkspaces).toHaveBeenCalledTimes(2);
    expect(api.isLoadingWorkspaces).toBe(false);
  });

  it('records no failure for the next session when the old listing fails after the sign-out', async () => {
    let failOld: (error: unknown) => void = () => {};
    listUserWorkspaces.mockImplementationOnce(
      () => new Promise<WorkspaceDto[]>((_, reject) => (failOld = reject))
    );
    const api = useChannelWorkspaces();
    const ctx = makeContext();

    const oldListing = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    resetSalonSendGate();
    failOld(new SessionExpiredError());

    expect(await oldListing).toBe(false);
    expect(api.workspacesLoadError).toBeNull();
    expect(api.isLoadingWorkspaces).toBe(false);
  });
});

describe('useChannelWorkspaces - salon names and order', () => {
  const FREE_NAME = 'Général 🎉 Équipe';

  async function loadedStore() {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Promo', 'promo')]);
    listChannels.mockResolvedValue([
      makeChannelDto('c1', 'one'),
      makeChannelDto('c2', 'two'),
      makeChannelDto('c3', 'three'),
    ]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    await api.loadChannelWorkspacesFromBackend(ctx);
    return { api, ctx };
  }

  const names = (api: ReturnType<typeof useChannelWorkspaces>) =>
    api.channelWorkspaces[0].channels.map((c) => c.name);

  beforeEach(() => {
    vi.clearAllMocks();
    reorderChannels.mockReset();
  });

  it('creates a salon with the name exactly as typed, case, accents and emoji included', async () => {
    const { api, ctx } = await loadedStore();
    createChannel.mockResolvedValue({ id: 'c4', name: FREE_NAME });

    await api.createNewChannel('ws1', `  ${FREE_NAME}  `, ctx);

    expect(createChannel).toHaveBeenCalledWith(expect.objectContaining({ name: FREE_NAME }));
    expect(names(api)).toContain(FREE_NAME);
  });

  it('renames a salon with the name exactly as typed', async () => {
    const { api, ctx } = await loadedStore();
    renameChannel.mockResolvedValue({ success: true });

    await api.renameCurrentChannel('channel_c1', FREE_NAME, ctx);

    expect(renameChannel).toHaveBeenCalledWith('channel_c1', FREE_NAME);
    expect(names(api)[0]).toBe(FREE_NAME);
  });

  it('applies a reorder at once and sends the new order to the server', async () => {
    const { api, ctx } = await loadedStore();
    reorderChannels.mockResolvedValue(undefined);
    const channels = api.channelWorkspaces[0].channels;

    await api.reorderChannels('promo', [channels[2], channels[0], channels[1]], ctx);

    expect(names(api)).toEqual(['three', 'one', 'two']);
    expect(reorderChannels).toHaveBeenCalledWith('ws1', ['channel_c3', 'channel_c1', 'channel_c2']);
  });

  it('rolls the order back, and says so, when the server refuses', async () => {
    const { api, ctx } = await loadedStore();
    reorderChannels.mockRejectedValue(new Error('nope'));
    const channels = api.channelWorkspaces[0].channels;

    await api.reorderChannels('promo', [channels[2], channels[1], channels[0]], ctx);

    expect(names(api)).toEqual(['one', 'two', 'three']);
    expect(ctx.log).toHaveBeenCalled();
  });

  it('names a seal that this device cannot make yet, by its TYPE, instead of the nameless arm', async () => {
    const { api, ctx } = await loadedStore();
    const channels = api.channelWorkspaces[0].channels;

    for (const [failure, said] of [
      [new GraineNotReadyError('cannot seal'), 'seal: no-session'],
      [new GraineUnknownChannelError('c1c1c1c1c1'), 'seal: unknown-channel'],
    ] as const) {
      vi.mocked(showToast).mockClear();
      reorderChannels.mockRejectedValue(failure);
      await api.reorderChannels('promo', [channels[2], channels[1], channels[0]], ctx);
      // The toast names WHICH fact was missing, from the reason the refusal carries.
      expect(showToast).toHaveBeenCalledWith(said, 'error');
    }
  });

  it('raises no error toast when the action stopped because the user is signing out', async () => {
    const { api, ctx } = await loadedStore();
    const channels = api.channelWorkspaces[0].channels;
    vi.mocked(showToast).mockClear();
    reorderChannels.mockRejectedValue(new SignOutInProgressError('request'));

    await api.reorderChannels('promo', [channels[2], channels[1], channels[0]], ctx);

    expect(showToast).not.toHaveBeenCalled();
  });

  it('logs the cause of a failure it cannot name, which the sentence cannot carry', async () => {
    const { api, ctx } = await loadedStore();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    reorderChannels.mockRejectedValue(new Error('nope'));

    await api.reorderChannels('promo', [], ctx);

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('unclassified'), expect.any(Error));
    spy.mockRestore();
  });

  it('follows another member rearranging, from its own filtered list', async () => {
    const { api } = await loadedStore();
    listChannels.mockResolvedValue([
      makeChannelDto('c2', 'two'),
      makeChannelDto('c3', 'three'),
      makeChannelDto('c1', 'one'),
    ]);

    await api.refreshChannelOrder('ws1');

    expect(names(api)).toEqual(['two', 'three', 'one']);
  });
});

describe('useChannelWorkspaces - a reaction that could not be sent', () => {
  const standingOn = (messageId: string) =>
    activeReactions(getChannelReactions(messageId)).filter((r) => r.userId === 'u1');

  // Each case states its own send outcome and its own link: a rejection another test left on the
  // mock, or a store an earlier test left offline, would decide the outcome instead of the case.
  beforeEach(() => {
    vi.clearAllMocks();
    sendChannelReaction.mockReset();
    connectivity.reset();
    resetOwedSalonWrites();
    setCurrentUserId('u1');
  });

  // A lost answer with the link up is an UNKNOWN outcome (WP-OFF-4, `nothingLeftTheDevice`): the
  // server may hold the frame and peers may have it, so the pill stays and only the toast speaks.
  it('names a transport failure by its TYPE, with the network sentence, and keeps the pill', async () => {
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    sendChannelReaction.mockRejectedValue(
      new DeliveryUnreachableError('error sending request for url (https://x/api/mls/send)')
    );

    await api.toggleChannelReaction('channel_c1', 'm-rollback-1', '👍', ctx);

    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('network error'), 'error');
    expect(standingOn('m-rollback-1')).toHaveLength(1);
  });

  it('puts a removed reaction back when the server refused the removal', async () => {
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    sendChannelReaction.mockResolvedValueOnce(undefined);
    await api.toggleChannelReaction('channel_c1', 'm-rollback-2', '👍', ctx);
    expect(standingOn('m-rollback-2')).toHaveLength(1);

    sendChannelReaction.mockRejectedValue(new ChannelApiError(403, null, 'Forbidden'));
    await api.toggleChannelReaction('channel_c1', 'm-rollback-2', '👍', ctx);

    expect(standingOn('m-rollback-2')).toHaveLength(1);
  });

  it('keeps the pill when the failure may have reached peers', async () => {
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    sendChannelReaction.mockRejectedValue(new Error('Message send HTTP error: 500'));

    await api.toggleChannelReaction('channel_c1', 'm-rollback-3', '👍', ctx);

    expect(standingOn('m-rollback-3')).toHaveLength(1);
  });
});

describe('useChannelWorkspaces - the membership notice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setCurrentUserId('inviter');
    inviteToChannel.mockResolvedValue({ alreadyMember: true });
    sendEncryptedChannelMessage.mockResolvedValue(null);
  });

  // The row is encrypted, so the server cannot tell a notice from a message: the sender says so.
  // Sent as an ordinary row it counted as unread for every member of the salon (and rang their
  // phones) until each opened it - the "X joined" badge of 2026-10-08.
  it('is sent SILENT, so it neither counts as unread nor rings anyone', async () => {
    await useChannelWorkspaces().inviteMemberToChannel(
      'channel_c1',
      'newcomer',
      'member',
      makeContext()
    );

    expect(sendEncryptedChannelMessage).toHaveBeenCalledTimes(1);
    const [channelId, , , , , options] = sendEncryptedChannelMessage.mock.calls[0];
    expect(channelId).toBe('channel_c1');
    expect(options).toEqual({ silent: true });
  });

  // Every build at the floor (1.7.0) reads the id shape (`channelSystemEnvelope`), so the invitation
  // sends the ids, drawn by each reader in its own language (legacy-compatibility history).
  it('sends the ids of the newcomer, never a localized sentence', async () => {
    await useChannelWorkspaces().inviteMemberToChannel(
      'channel_c1',
      'newcomer',
      'member',
      makeContext()
    );

    const bytes = sendEncryptedChannelMessage.mock.calls[0][1] as Uint8Array;
    const sent = decodeAppMessage(bytes)!;
    expect(sent.system?.event).toBe('memberAdded');
    expect(JSON.parse(sent.system?.data ?? '')).toEqual({ newUsers: ['newcomer'] });
  });

  // A notice with no id is a duplicate waiting for a replay or a re-fetch: it carries a minted one,
  // like every group notice (`mkVisibleSystem`), and a fresh one per invitation.
  it('carries a minted message id and send time, a new one each time', async () => {
    const api = useChannelWorkspaces();
    await api.inviteMemberToChannel('channel_c1', 'newcomer', 'member', makeContext());
    await api.inviteMemberToChannel('channel_c1', 'newcomer', 'member', makeContext());

    const [first, second] = sendEncryptedChannelMessage.mock.calls.map((c) =>
      decodeAppMessage(c[1] as Uint8Array)!
    );
    expect(first.messageId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number(first.sentAt)).toBeGreaterThan(0);
    expect(second.messageId).not.toBe(first.messageId);
  });

  // A member hands the newcomer the past only on a proof it can check: the admission this device
  // signs travels WITH the invitation and is stored on the newcomer's membership row.
  it('sends the admission this device signed with the invitation (channel-encryption section 25)', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('c1', 'general')]);
    signDirectAdmission.mockResolvedValue('dm91Y2hlcg');
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    await api.loadChannelWorkspacesFromBackend(ctx);

    await api.inviteMemberToChannel('channel_c1', 'Newcomer', 'member', ctx);

    expect(signDirectAdmission).toHaveBeenCalledWith('ws1', 'newcomer');
    expect(inviteToChannel).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ targetUserId: 'newcomer', admissionVoucher: 'dm91Y2hlcg' })
    );
  });

  it('still invites, and says so, when the admission could not be signed', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Community', 'community')]);
    listChannels.mockResolvedValue([makeChannelDto('c1', 'general')]);
    signDirectAdmission.mockRejectedValue(new Error('no messaging layer'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    await api.loadChannelWorkspacesFromBackend(ctx);

    await api.inviteMemberToChannel('channel_c1', 'newcomer', 'member', ctx);

    expect(inviteToChannel).toHaveBeenCalledWith(
      'c1',
      expect.not.objectContaining({ admissionVoucher: expect.anything() })
    );
    expect(error.mock.calls.flat().join(' ')).toContain('NOT signed');
    error.mockRestore();
  });

  // An ordinary invitation names no role: the server grants the community's base role, whatever
  // that role is called there. A role is named only when the inviter picked one.
  it('names no role for an ordinary invitation, and the picked one otherwise', async () => {
    await useChannelWorkspaces().inviteMemberToChannel(
      'channel_c1',
      'newcomer',
      'member',
      makeContext()
    );
    expect(inviteToChannel.mock.calls[0][1]).toEqual({ targetUserId: 'newcomer' });

    await useChannelWorkspaces().inviteMemberToChannel(
      'channel_c1',
      'second',
      'moderator',
      makeContext()
    );
    expect(inviteToChannel.mock.calls[1][1]).toEqual({
      targetUserId: 'second',
      roleName: 'Modérateur',
    });
  });
});

describe('useChannelWorkspaces - the history rule moving under an open session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listUserWorkspaces.mockReset();
    listChannels.mockReset();
  });

  async function loadedWith(historyVisibility: 'shared' | 'joined') {
    listUserWorkspaces.mockResolvedValue([
      { ...makeWorkspaceDto('ws1', 'Community', 'community'), historyVisibility },
    ]);
    listChannels.mockResolvedValue([makeChannelDto('ch1', 'general')]);
    const store = useChannelWorkspaces();
    const promise = store.loadChannelWorkspacesFromBackend(makeContext());
    await tick();
    await promise;
    requestCommunityHistory.mockClear();
    return store;
  }

  // 2026-10-22: a switch to `shared` never reached the members already in - they held seeds
  // floored at their arrival, and nothing asked for the past again. The broadcast is the moment.
  it('asks the seed layer for the history again when the broadcast moves the rule', async () => {
    const store = await loadedWith('joined');

    store.handleWorkspaceUpdated({ workspaceId: 'ws1', historyVisibility: 'shared' });

    expect(requestCommunityHistory).toHaveBeenCalledWith('ws1');
  });

  it('asks nothing when the broadcast repeats the rule already held', async () => {
    const store = await loadedWith('shared');

    store.handleWorkspaceUpdated({ workspaceId: 'ws1', historyVisibility: 'shared' });
    store.handleWorkspaceUpdated({ workspaceId: 'ws1', imageMediaId: 'img-2' });

    expect(requestCommunityHistory).not.toHaveBeenCalled();
  });

  it("keeps the community's own role names current from the announcement, and resets on null", () => {
    const store = useChannelWorkspaces();
    store.setRoleLabels({ r1: 'Presidence', r2: null });

    // A permission edit announced by an older server carries no name: the name stays.
    store.handleRolePermissionsChanged({ roleId: 'r1', permissions: ['workspace.manage'] });
    expect(store.roleLabels).toEqual({ r1: 'Presidence', r2: null });

    store.handleRolePermissionsChanged({ roleId: 'r2', permissions: [], label: 'Musicien' });
    expect(store.roleLabels.r2).toBe('Musicien');

    store.handleRolePermissionsChanged({ roleId: 'r1', permissions: [], label: null });
    expect(store.roleLabels.r1).toBeNull();

    // The server's own answer to a rename applies idempotently, announcement or not.
    store.setRoleLabel('r2', 'Bureau');
    store.setRoleLabel('r2', 'Bureau');
    expect(store.roleLabels.r2).toBe('Bureau');
  });
});

describe('useChannelWorkspaces - a live removal is noted for the pages in hand', () => {
  it('notes the removal even when no copy of the row is on screen to mark', async () => {
    const { watchSalonRemovals } = await import('$lib/utils/chat/salonRemovals');
    const store = useChannelWorkspaces();
    const watch = watchSalonRemovals();
    const ctx = makeContext();
    ctx.conversations.set('channel_c1', { id: 'channel_c1', messages: [] } as never);

    store.handleChannelMessageDeleted({ channelId: 'c1', messageId: 'row-not-drawn' }, ctx);
    store.handleChannelMessageDeleted(
      { channelId: 'c-unknown', messageId: 'row-of-no-salon' },
      ctx
    );

    expect(watch.has('row-not-drawn')).toBe(true);
    expect(watch.has('row-of-no-salon')).toBe(true);
    watch.close();
  });
});

describe('useChannelWorkspaces - a deleted message is never the salon preview', () => {
  it('clears the salon last-message id when that very row is removed live', () => {
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    ctx.conversations.set('channel_c1', {
      id: 'channel_c1',
      messages: [],
      serverLastMessageId: 'row-last',
    } as never);

    store.handleChannelMessageDeleted({ channelId: 'c1', messageId: 'row-other' }, ctx);
    expect(ctx.conversations.get('channel_c1')?.serverLastMessageId).toBe('row-last');

    store.handleChannelMessageDeleted({ channelId: 'c1', messageId: 'row-last' }, ctx);
    expect(ctx.conversations.get('channel_c1')?.serverLastMessageId).toBeUndefined();
  });
});

describe('useChannelWorkspaces - the key-group version a load hands each pass', () => {
  // The version is what a converged pass is recorded against (`keyGroupConvergence.ts`), so it must
  // be read BEFORE the pass reads anything, and the checks that guard the pass - the session, a
  // community removed live - must be asked AFTER the version arrived, not before it was asked.
  const version = { version: 'v-ws1', groupId: 'g-ws1', activeEpoch: 3, baseEpoch: 3 };
  let keyGroupVersion: ReturnType<typeof vi.fn<(id: string) => Promise<unknown>>>;
  const salonVersion = { version: 'v-ch1', groupId: 'g-ch1', activeEpoch: 2, baseEpoch: 2 };
  const salonKeyGroupVersion = vi.fn(async (id: string): Promise<unknown> =>
    id === 'ch1' ? salonVersion : null
  );
  let answerVersion: (v: unknown) => void = () => {};

  beforeEach(() => {
    vi.clearAllMocks();
    listUserWorkspaces.mockReset();
    listChannels.mockReset();
    ensureCommunityDistributionGroup.mockResolvedValue(true);
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Com', 'com')]);
    listChannels.mockResolvedValue([]);
    const pending = new Promise((resolve) => (answerVersion = resolve));
    keyGroupVersion = vi.fn((_id: string) => pending);
    startCommunityBootReads.mockImplementationOnce(() => ({
      listChannels: (id: string) => listChannels(id),
      keyGroupVersion,
      salonKeyGroupVersion,
      release: releaseBootReads,
    }));
    setMlsReady(true);
  });
  afterEach(() => setMlsReady(false));

  async function loadUntilTheVersionIsAsked() {
    const api = useChannelWorkspaces();
    const ctx = makeContext({ ensureMls: vi.fn().mockResolvedValue({}) } as never);
    const loading = api.loadChannelWorkspacesFromBackend(ctx);
    await vi.waitFor(() => expect(keyGroupVersion).toHaveBeenCalledWith('ws1'));
    return { api, ctx, loading };
  }

  it('hands the server version to the pass, and starts the pass only once it arrived', async () => {
    const { loading } = await loadUntilTheVersionIsAsked();
    await tick();
    // The version is on the wire: no reference or roster has been read for this community.
    expect(ensureCommunityDistributionGroup).not.toHaveBeenCalled();

    answerVersion(version);
    await loading;

    expect(ensureCommunityDistributionGroup).toHaveBeenCalledTimes(1);
    expect(ensureCommunityDistributionGroup.mock.calls[0][2]).toBe('ws1');
    expect(ensureCommunityDistributionGroup.mock.calls[0][4]).toEqual(version);
  });

  it('passes nothing for a community removed live while its version was on the wire', async () => {
    const { api, ctx, loading } = await loadUntilTheVersionIsAsked();
    await api.handleWorkspaceDeleted({ workspaceId: 'ws1' }, ctx);
    answerVersion(version);
    await loading;

    expect(ensureCommunityDistributionGroup).not.toHaveBeenCalled();
  });

  it('passes nothing for a session that signed out while the version was on the wire', async () => {
    const { api, loading } = await loadUntilTheVersionIsAsked();
    api.forgetAccount(vi.fn());
    answerVersion(version);
    await loading.catch(() => {});

    expect(ensureCommunityDistributionGroup).not.toHaveBeenCalled();
  });

  // The 1.8.0-alpha.1 reading: the salons' two reads were what a resume still paid once the
  // communities skipped. The walk hands each private salon its own version from the same answer.
  it("hands each private salon it enters that salon's version, and asks none for a salon it may not read", async () => {
    listChannels.mockResolvedValue([
      { ...makeChannelDto('ch1', 'salon', 'private'), viewerHasAccess: true } as ChannelDto,
      { ...makeChannelDto('ch2', 'seen', 'private'), viewerHasAccess: false } as ChannelDto,
    ]);
    const { loading } = await loadUntilTheVersionIsAsked();
    answerVersion(version);
    await loading;

    expect(salonKeyGroupVersion).toHaveBeenCalledWith('ch1');
    expect(salonKeyGroupVersion).not.toHaveBeenCalledWith('ch2');
    const entered = enterPrivateSalonGroup.mock.calls.find((c) => c[2] === 'ch1');
    expect(entered?.[3]).toMatchObject({ version: salonVersion });
    const declined = enterPrivateSalonGroup.mock.calls.find((c) => c[2] === 'ch2');
    expect(declined?.[3]).toMatchObject({ version: null });
  });
});

/**
 * A FIELD HEARD LIVE WHILE A LISTING IS IN FLIGHT IS NEWER THAN THE LISTING'S ROW (2026-11-25).
 *
 * The existence ledger dates a whole row; a rename, a role change or a cover/history change heard
 * in the window was overwritten by the older answer until the next listing - a demoted administrator
 * kept their controls for one listing. Each case drives an explicit order (asked, heard, answered)
 * with the listing held on a promise; no clock decides anything.
 */
describe('useChannelWorkspaces - a field heard while a listing is in flight', () => {
  const ws = makeWorkspaceDto('ws1', 'Com', 'com');
  const adminWs = { ...ws, viewerCanManage: true } as WorkspaceDto;

  async function primed() {
    listUserWorkspaces.mockReset();
    listChannels.mockReset();
    listUserWorkspaces.mockResolvedValueOnce([adminWs]);
    listChannels.mockResolvedValueOnce([makeChannelDto('ch1', 'general')]);
    const api = useChannelWorkspaces();
    const ctx = makeContext();
    await api.loadChannelWorkspacesFromBackend(ctx);
    return { api, ctx };
  }

  async function listing(
    api: ReturnType<typeof useChannelWorkspaces>,
    ctx: ChannelWorkspaceContext
  ) {
    let release: (value: WorkspaceDto[]) => void = () => {};
    listUserWorkspaces.mockImplementationOnce(
      () => new Promise<WorkspaceDto[]>((resolve) => (release = resolve))
    );
    const loading = api.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    return { loading, release: (answer: WorkspaceDto[]) => release(answer) };
  }

  it('a demoted administrator does not get their controls back from the older answer', async () => {
    const { api, ctx } = await primed();
    expect(api.channelWorkspaces[0].viewerCanManage).toBe(true);
    listChannels.mockResolvedValueOnce([makeChannelDto('ch1', 'general')]);
    const { loading, release } = await listing(api, ctx);
    api.handleWorkspaceRoleChanged({
      workspaceId: 'ws1',
      roleName: 'member',
      canManage: false,
      permissions: [],
    });
    release([adminWs]);
    await loading;
    expect(api.channelWorkspaces[0].viewerCanManage).toBe(false);
  });

  it('a rename heard in the window survives the older name, and a later listing takes the server back', async () => {
    const { api, ctx } = await primed();
    listChannels.mockResolvedValueOnce([makeChannelDto('ch1', 'general')]);
    const { loading, release } = await listing(api, ctx);
    api.handleChannelUpdated({ channelId: 'ch1', name: 'annonces' });
    release([adminWs]);
    await loading;
    expect(api.channelWorkspaces[0].channels[0].name).toBe('annonces');

    // The next listing was asked AFTER the rename: its answer is the truth again.
    listUserWorkspaces.mockResolvedValueOnce([adminWs]);
    listChannels.mockResolvedValueOnce([makeChannelDto('ch1', 'renamed-elsewhere')]);
    await api.loadChannelWorkspacesFromBackend(ctx);
    expect(api.channelWorkspaces[0].channels[0].name).toBe('renamed-elsewhere');
  });

  it('a history rule heard in the window survives the older answer', async () => {
    const { api, ctx } = await primed();
    listChannels.mockResolvedValueOnce([makeChannelDto('ch1', 'general')]);
    const { loading, release } = await listing(api, ctx);
    api.handleWorkspaceUpdated({ workspaceId: 'ws1', historyVisibility: 'shared' });
    release([{ ...adminWs, historyVisibility: 'joined' } as WorkspaceDto]);
    await loading;
    expect(api.channelWorkspaces[0].historyVisibility).toBe('shared');
  });

  it('negative control: a field NOT heard is taken from the listing', async () => {
    const { api, ctx } = await primed();
    listChannels.mockResolvedValueOnce([makeChannelDto('ch1', 'general')]);
    const { loading, release } = await listing(api, ctx);
    api.handleChannelUpdated({ channelId: 'ch1', name: 'annonces' });
    release([{ ...adminWs, viewerCanManage: false } as WorkspaceDto]);
    await loading;
    expect(api.channelWorkspaces[0].viewerCanManage).toBe(false);
  });
});

/**
 * A CREATION SELECTS WHAT IT MADE ONLY IF THE READER MADE NO NEWER GESTURE WHILE IT RAN
 * (`selectionTurn.ts`, review of #4224): a community's first salon, a new salon. Either awaits the
 * server first; a tap meanwhile is the reader's newer choice and keeps the screen.
 */
describe('useChannelWorkspaces - a creation yields to a gesture made while it ran', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ensureCommunityDistributionGroup.mockResolvedValue(true);
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  /** A server answer held until `release`. */
  function held<T>(mock: ReturnType<typeof vi.fn>, value: T) {
    let release: () => void = () => {};
    mock.mockImplementation(() => new Promise<T>((r) => (release = () => r(value))));
    return () => release();
  }

  for (const tapped of [false, true]) {
    it(`a new community ${tapped ? 'does not open' : 'opens'} its first salon${tapped ? ' over a tap made meanwhile' : ''}`, async () => {
      const release = held(createWorkspace, makeWorkspaceDto('ws-new', 'Nouvelle', 'nouvelle'));
      listChannels.mockResolvedValue([makeChannelDto('chan-general', 'general')]);
      const ctx = makeContext({ ensureMls: vi.fn().mockResolvedValue({}) } as never);
      const api = useChannelWorkspaces();

      const done = api.createNewCommunity('Nouvelle', ctx);
      if (tapped) noteReaderGesture({ label: 'g-tapped...', from: 'tap' });
      release();
      await done;

      if (tapped) {
        expect(ctx.selectConversation).not.toHaveBeenCalled();
        expect(api.selectedChannelConversationId).not.toBe('channel_chan-general');
      } else {
        expect(ctx.selectConversation).toHaveBeenCalledWith(
          'channel_chan-general',
          'channel-autoselect'
        );
      }
    });

    it(`a new salon ${tapped ? 'is not opened over a tap made meanwhile' : 'is opened'}`, async () => {
      listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Promo', 'promo')]);
      listChannels.mockResolvedValue([makeChannelDto('c1', 'one')]);
      const api = useChannelWorkspaces();
      const ctx = makeContext();
      await api.loadChannelWorkspacesFromBackend(ctx);
      const release = held(createChannel, { id: 'c4', name: 'quatre' });

      const done = api.createNewChannel('ws1', 'quatre', ctx);
      if (tapped) noteReaderGesture({ label: 'g-tapped...', from: 'tap' });
      release();
      await done;

      if (tapped) {
        expect(ctx.selectConversation).not.toHaveBeenCalled();
      } else {
        expect(ctx.selectConversation).toHaveBeenCalledWith('channel_c4', 'group-create');
        expect(api.selectedChannelConversationId).toBe('channel_c4');
      }
    });
  }
});

describe('useChannelWorkspaces - markAllCommunitiesRead (owner, 2026-12-09)', () => {
  it('clears each community that has a badge with ONE request and skips the others', async () => {
    listUserWorkspaces.mockResolvedValue([
      makeWorkspaceDto('ws1', 'Alpha', 'alpha'),
      makeWorkspaceDto('ws2', 'Beta', 'beta'),
    ]);
    listChannels.mockImplementation(async (id: string) =>
      id === 'ws1'
        ? [makeChannelDto('a1', 'one'), makeChannelDto('a2', 'two')]
        : [makeChannelDto('b1', 'one')]
    );
    clearWorkspaceUnread.mockReset().mockResolvedValue({});
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);
    const row = (id: string, unreadCount: number) => ({
      id,
      unreadCount,
      messages: [{ id: `${id}-m`, senderId: 'peer', timestamp: new Date(5_000), isOwn: false }],
    });
    ctx.conversations.set('channel_a1', row('channel_a1', 2) as never);
    ctx.conversations.set('channel_a2', row('channel_a2', 1) as never);
    ctx.conversations.set('channel_b1', row('channel_b1', 0) as never);

    await store.markAllCommunitiesRead(ctx);

    expect(clearWorkspaceUnread).toHaveBeenCalledTimes(1);
    expect(clearWorkspaceUnread.mock.calls[0][0]).toBe('ws1');
    expect((ctx.conversations.get('channel_a1') as { unreadCount: number }).unreadCount).toBe(0);
    expect((ctx.conversations.get('channel_a2') as { unreadCount: number }).unreadCount).toBe(0);
  });

  it('one refused community never drops the others, and ONE toast is raised', async () => {
    listUserWorkspaces.mockResolvedValue([
      makeWorkspaceDto('ws1', 'Alpha', 'alpha'),
      makeWorkspaceDto('ws2', 'Beta', 'beta'),
      makeWorkspaceDto('ws3', 'Gamma', 'gamma'),
    ]);
    listChannels.mockImplementation(async (id: string) => [makeChannelDto(`${id}-c`, 'one')]);
    clearWorkspaceUnread.mockReset().mockImplementation(async (id: string) => {
      if (id === 'ws1') throw new Error('refused');
      return {};
    });
    vi.mocked(showToast).mockClear();
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);
    for (const id of ['ws1', 'ws2', 'ws3']) {
      ctx.conversations.set(`channel_${id}-c`, {
        id: `channel_${id}-c`,
        unreadCount: 1,
        messages: [{ id: `${id}-m`, senderId: 'peer', timestamp: new Date(5_000), isOwn: false }],
      } as never);
    }

    await expect(store.markAllCommunitiesRead(ctx)).resolves.toBeUndefined();

    expect(clearWorkspaceUnread).toHaveBeenCalledTimes(3);
    expect(showToast).toHaveBeenCalledExactlyOnceWith('mark-all-failed', 'error');
  });

  it('a community whose clear THROWS is logged and counted; the others still go out', async () => {
    listUserWorkspaces.mockResolvedValue([
      makeWorkspaceDto('ws1', 'Alpha', 'alpha'),
      makeWorkspaceDto('ws2', 'Beta', 'beta'),
    ]);
    listChannels.mockImplementation(async (id: string) => [makeChannelDto(`${id}-c`, 'one')]);
    clearWorkspaceUnread.mockReset().mockResolvedValue({});
    vi.mocked(showToast).mockClear();
    const log = vi.fn((line: string) => {
      if (line.includes('community ws1:') && line.includes('upTo=')) throw new Error('log boom');
    });
    const store = useChannelWorkspaces();
    const ctx = makeContext({ log });
    await store.loadChannelWorkspacesFromBackend(ctx);
    for (const id of ['ws1', 'ws2']) {
      ctx.conversations.set(`channel_${id}-c`, {
        id: `channel_${id}-c`,
        unreadCount: 1,
        messages: [{ id: `${id}-m`, senderId: 'peer', timestamp: new Date(5_000), isOwn: false }],
      } as never);
    }

    await expect(store.markAllCommunitiesRead(ctx)).resolves.toBeUndefined();

    expect(clearWorkspaceUnread).toHaveBeenCalledWith('ws2', expect.any(Number));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('community alpha clear threw'));
    expect(showToast).toHaveBeenCalledExactlyOnceWith('mark-all-failed', 'error');
  });

  it('sends nothing when no community has a badge', async () => {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Alpha', 'alpha')]);
    listChannels.mockResolvedValue([makeChannelDto('a1', 'one')]);
    clearWorkspaceUnread.mockReset();
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);
    await store.markAllCommunitiesRead(ctx);
    expect(clearWorkspaceUnread).not.toHaveBeenCalled();
  });
});

// What raises a re-read of unread counts names a salon when it can (2026-12-22, backlog entry
// "repeated reads of the same answer", item 1): the event asks for that salon alone, the batch stays
// for the community load.
describe('useChannelWorkspaces - which unread read an event asks', () => {
  beforeEach(() => {
    listUserWorkspaces.mockReset().mockResolvedValue([makeWorkspaceDto('ws1', 'Alpha', 'alpha')]);
    listChannels.mockReset().mockResolvedValue([makeChannelDto('ch1', 'one')]);
    listUnreadCounts.mockReset().mockResolvedValue([]);
    getSalonUnreadCount.mockReset().mockResolvedValue({ asOf: 1, counts: {} });
  });

  it('an arrival that could not be opened re-reads ONE salon, never the batch', async () => {
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    listUnreadCounts.mockClear();
    getSalonUnreadCount.mockClear();

    await store.refreshSalonUnreadForUncountedArrival(ctx, 'ch1');

    expect(getSalonUnreadCount).toHaveBeenCalledExactlyOnceWith('ch1');
    expect(listUnreadCounts).not.toHaveBeenCalled();
  });

  it('a clear naming one salon re-reads that salon alone', async () => {
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    listUnreadCounts.mockClear();
    getSalonUnreadCount.mockClear();

    await store.refreshSalonUnreadFor(ctx, 'channel_ch1', 'salon cleared on a device');

    expect(getSalonUnreadCount).toHaveBeenCalledExactlyOnceWith('ch1');
    expect(listUnreadCounts).not.toHaveBeenCalled();
  });

  it('the community load and a stream-back still read the batch', async () => {
    const store = useChannelWorkspaces();
    const ctx = makeContext();
    await store.loadChannelWorkspacesFromBackend(ctx);
    await tick();
    expect(listUnreadCounts).toHaveBeenCalled();
    expect(getSalonUnreadCount).not.toHaveBeenCalled();
    listUnreadCounts.mockClear();

    await store.refreshSalonUnread(ctx, 'community cleared on a device');

    expect(listUnreadCounts).toHaveBeenCalledTimes(1);
    expect(getSalonUnreadCount).not.toHaveBeenCalled();
  });
});

describe('useChannelWorkspaces - renaming a community (owner, 2026-12-30)', () => {
  async function loadedStore() {
    listUserWorkspaces.mockResolvedValue([makeWorkspaceDto('ws1', 'Promo', 'promo')]);
    listChannels.mockResolvedValue([]);
    const api = useChannelWorkspaces();
    await api.loadChannelWorkspacesFromBackend(makeContext());
    return api;
  }

  beforeEach(() => {
    renameWorkspace.mockReset();
    sealCommunityState.mockReset();
  });

  it('seals the name the administrator TYPED with the slug and revision the SERVER answered, then shows the name', async () => {
    const api = await loadedStore();
    renameWorkspace.mockResolvedValue({
      success: true,
      workspaceId: 'ws1',
      name: 'Nouveau (echo)',
      slug: 'promo',
      plainRev: 3,
    });

    await api.renameCurrentWorkspace('ws1', '  Nouveau  ');

    // MUTATION: sealing at revision 0 (the creation's) leaves the record behind the plaintext at once.
    expect(renameWorkspace).toHaveBeenCalledWith('ws1', 'Nouveau');
    // MUTATION: sealing `renamed.name` (the echo) seals "Nouveau (echo)", a name nobody typed.
    expect(sealCommunityState).toHaveBeenCalledWith('ws1', 'Nouveau', 'promo', 3);
    expect(api.channelWorkspaces[0].name).toBe('Nouveau (echo)');
  });

  it('a refusal rejects, seals nothing and leaves the name as it was', async () => {
    const api = await loadedStore();
    renameWorkspace.mockRejectedValue(new Error('403'));

    await expect(api.renameCurrentWorkspace('ws1', 'Nouveau')).rejects.toThrow('403');

    expect(sealCommunityState).not.toHaveBeenCalled();
    expect(api.channelWorkspaces[0].name).toBe('Promo');
  });

  it('an empty name asks nothing', async () => {
    const api = await loadedStore();
    await api.renameCurrentWorkspace('ws1', '   ');
    expect(renameWorkspace).not.toHaveBeenCalled();
  });

  it('a rename heard live changes the name of the entry', async () => {
    const api = await loadedStore();
    api.handleWorkspaceUpdated({ workspaceId: 'ws1', name: 'Entendu' });
    expect(api.channelWorkspaces[0].name).toBe('Entendu');
  });
});
