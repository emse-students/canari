import { vi } from 'vitest';
import type { IMlsService } from '../../IMlsService';
import { fakeHistorySealEngine } from './fakeHistorySealEngine';

/** Builds an `IMlsService` mock with sensible defaults; shallow-merge `overrides` (e.g. `processWelcome`). */
export function createMlsServiceStub(
  overrides: Partial<Record<string, unknown>> = {}
): IMlsService {
  const stub = {
    init: vi.fn().mockResolvedValue(undefined),
    createGroup: vi.fn().mockResolvedValue(undefined),
    createRemoteGroup: vi.fn().mockResolvedValue('group-uuid'),
    // The whole checkpoint, and the only persistence this interface offers: the per-platform save
    // is not durable on web and needs no caller on native, which is why it is not declared here.
    persistCheckpoint: vi.fn().mockResolvedValue(undefined),
    generateKeyPackage: vi.fn().mockResolvedValue(new Uint8Array([9])),
    addMember: vi.fn().mockResolvedValue({ welcome: new Uint8Array([1]) }),
    replaceMember: vi.fn().mockResolvedValue({ welcome: new Uint8Array([1]) }),
    // Default: the package is the device's pinned one - a test about a refusal overrides it.
    vetKeyPackage: vi.fn().mockResolvedValue('pinned'),
    // Default: no leaf carries the package's key - a duplicate-key test names the holder.
    leafHoldingKeyOf: vi.fn().mockResolvedValue(null),
    takeDeviceEvents: vi.fn().mockResolvedValue([]),
    setDeviceEventConsumer: vi.fn(),
    settleDeviceEvents: vi.fn().mockResolvedValue(true),
    // Default: a device never seen - a verifier test overrides it with the key it pins.
    pinnedSignatureKeys: vi.fn().mockResolvedValue(null),
    // Default: no departure seen.
    removalEpochs: vi.fn().mockResolvedValue([]),
    // Default: this device never saw the user in the group, and holds no record of it.
    membershipEvidence: vi.fn().mockResolvedValue({ firstSeenEpoch: null, watchedFromEpoch: null }),
    // Default: every group drained - a test about a held commit overrides it.
    isGroupDrained: vi.fn().mockReturnValue(true),
    whenGroupDrained: vi.fn().mockResolvedValue(undefined),
    leadGroup: vi.fn(() => () => {}),
    pullForGroup: vi.fn(async () => 'listed' as const),
    ownCommitState: vi.fn(async () => 'none' as const),
    catchUpFromCommitLog: vi.fn(async () => 'healed' as const),
    groupDrainedNow: vi.fn().mockReturnValue(true),
    mailboxListing: vi.fn(() => 'listed' as const),
    // Never resolves by default: nothing of the group arrives in a test that does not say so.
    whenGroupFrameApplied: vi.fn(() => new Promise<void>(() => {})),
    addMembersBulk: vi.fn().mockResolvedValue({
      addedDeviceIds: [],
      skipped: [],
    }),
    processWelcome: vi.fn().mockResolvedValue('gid'),
    // Accepted, with the receive time the server answers every send (the own row's order key).
    sendMessage: vi
      .fn()
      .mockResolvedValue({ sealed: new Uint8Array(), receivedAt: 1_700_000_000_040 }),
    processIncomingMessage: vi.fn().mockResolvedValue(null),
    // No checkpoint holds the ledger in a unit test: the mark is taken at once, its settle a no-op.
    oweRow: vi.fn().mockResolvedValue(() => {}),
    addRowBuffer: vi.fn().mockReturnValue(() => {}),
    createDecryptSession: vi.fn().mockResolvedValue({
      decryptPage: vi.fn().mockResolvedValue([]),
      finish: vi.fn().mockResolvedValue(true),
    }),
    runUnderMlsLock: vi.fn((fn: () => Promise<unknown>) => fn()),
    returnBorrowedMlsLock: vi.fn(),
    exportSecret: vi.fn().mockResolvedValue(new Uint8Array(32)),
    exportSecretAtEpoch: vi.fn().mockResolvedValue({ secret: new Uint8Array(32), epoch: 0 }),
    connect: vi.fn().mockResolvedValue(undefined),
    isWsOpen: vi.fn().mockReturnValue(true),
    fetchUserDevices: vi.fn().mockResolvedValue([]),
    listUserDevices: vi.fn().mockResolvedValue([]),
    fetchDeviceKeyPackage: vi.fn().mockResolvedValue({ kind: 'none', reason: 'unregistered' }),
    publishKeyPackage: vi.fn().mockResolvedValue(undefined),
    publishKeyPackages: vi.fn().mockResolvedValue(undefined),
    republishKeyMaterial: vi.fn().mockResolvedValue(undefined),
    reconcilePublishedKeyPackages: vi.fn().mockResolvedValue(undefined),
    sendWelcome: vi.fn().mockResolvedValue(undefined),
    getEpoch: vi.fn().mockReturnValue(0),
    registerMember: vi.fn().mockResolvedValue(undefined),
    acquireAddLock: vi.fn().mockResolvedValue(true),
    acquireAddLockAnswer: vi.fn().mockResolvedValue('taken'),
    releaseAddLock: vi.fn().mockResolvedValue(undefined),
    renewAddLock: vi.fn().mockResolvedValue('not-held'),
    // A PAGE, not a bare array: the walk reads `rows` and pins its upper bound from `head`. The
    // stub is cast to `IMlsService`, so a stale shape here is invisible to the type checker and
    // only shows up as `undefined.length` inside whichever case forgot to override it.
    fetchHistory: vi.fn().mockResolvedValue({ rows: [] }),
    fetchHistoryBatch: vi.fn().mockResolvedValue(new Map()),
    commitAcceptedAt: vi.fn().mockResolvedValue({ kind: 'none' }),
    ownRemovalAt: vi.fn().mockResolvedValue({ kind: 'none' }),
    fetchCommitsSince: vi
      .fn()
      .mockResolvedValue({ commits: [], activeEpoch: 0, belowFloor: false }),
    // `null` IS a value of this contract and `undefined` never was: the publisher answers
    // `{ stored, baseEpoch } | null` since #571, and `null` means the publish did not land - which
    // is what a stub that publishes nowhere honestly did. A test about a base that LANDS overrides.
    // Default: no commit of this device has an unknown outcome.
    settleUnresolvedCommits: vi.fn().mockResolvedValue(undefined),
    settleUnresolvedCommitFromLog: vi.fn().mockResolvedValue('none'),
    setOwedInvitationReplanner: vi.fn(),
    refreshGroupInfo: vi.fn().mockResolvedValue(null),
    // The DEFAULT outcome is the one a test that does not care should get: no base published, so
    // nothing joined. A bare `false` no longer type-checks, and that is the point - every caller
    // reads the reason.
    externalJoin: vi.fn().mockResolvedValue({ joined: false, reason: 'no_base_published' }),
    // Default: NOT a key-distribution group. The inbound pipeline asks this of every frame before
    // anything else, so the default has to be the ordinary case; a test about seeds overrides it.
    registerDistributionGroup: vi.fn(),
    isDistributionGroup: vi.fn().mockReturnValue(false),
    // Default: SETTLED. The unsettled state lasts only for the create window of
    // `ensureDistributionGroup`, so a test that is not about that window must not have to say so.
    isDistributionBaseSettled: vi.fn().mockReturnValue(true),
    distributionGroupFor: vi.fn().mockReturnValue(null),
    distributionScopes: vi.fn().mockReturnValue([]),
    ensureDistributionGroup: vi
      .fn()
      .mockResolvedValue({ joined: false, reason: 'no_base_published' }),
    routeDistributionFrame: vi.fn().mockResolvedValue(true),
    setDistributionGroupInfoTransport: vi.fn(),
    onDistributionFrame: vi.fn(),
    setDistributionGroupStore: vi.fn(),
    hydrateDistributionGroups: vi.fn().mockResolvedValue(undefined),
    // Default: the drain has settled and every key group is CURRENT - the state a test that is not
    // about catching up must not have to arrange.
    whenInitialDrainSettled: vi.fn().mockResolvedValue(undefined),
    verifyDistributionEpoch: vi.fn().mockResolvedValue('current'),
    keyGroupWaitsOnKeptFrame: vi.fn().mockReturnValue(false),
    whenDistributionEpochSettled: vi.fn().mockResolvedValue(undefined),
    onDistributionGapVerdict: vi.fn(),
    getDeviceId: vi.fn().mockReturnValue('device-test'),
    getUserId: vi.fn().mockReturnValue('user-test'),
    // The seal's refusals without its cryptography - `fakeHistorySealEngine` says what it keeps.
    historySealEngine: vi.fn(() => fakeHistorySealEngine()),
    resolveDeviceId: vi.fn().mockResolvedValue('device-test'),
    fetchPendingMessages: vi.fn().mockResolvedValue(undefined),
    // Not destroyed by default: `openGatewayConnection` reads it outside its `try`.
    isDestroyed: () => false,
    waitForMessageQueueIdle: vi.fn().mockResolvedValue(undefined),
    waitForGroupReplayBarrier: vi.fn().mockResolvedValue(undefined),
    getLocalGroups: vi.fn().mockReturnValue([]),
    heldGroupsKnown: vi.fn().mockReturnValue(true),
    notifyConversationAvailable: vi.fn(),
    notifyCommitsApplied: vi.fn(),
    // Still a member by default: eviction is the exception, and a stub that answered `false` would
    // retire every conversation the commit path touches.
    isGroupActive: vi.fn().mockResolvedValue(true),
    forgetGroup: vi.fn(),
    // Reached whenever a row that is NOT `active` is upserted - a re-admission after an eviction is
    // exactly that, so the stub owes it or the Welcome path dies in a TypeError the handler then
    // classifies as an install failure.
    undismissGroup: vi.fn().mockResolvedValue(undefined),
    forceLeaveGroup: vi.fn().mockResolvedValue(undefined),
    setGroupImage: vi.fn().mockResolvedValue(undefined),
    deleteGroupOnServer: vi.fn().mockResolvedValue(undefined),
    removeMemberFromServer: vi.fn().mockResolvedValue(undefined),
    declineJoinRequest: vi.fn().mockResolvedValue('withdrawn'),
    removeMember: vi.fn().mockResolvedValue(undefined),
    removeMemberDevice: vi.fn().mockResolvedValue(undefined),
    removeDepartedMembers: vi.fn().mockResolvedValue(undefined),
    getGroupMembers: vi.fn().mockResolvedValue([]),
    getGroupMemberIdentities: vi.fn().mockResolvedValue([]),
    getConversationKind: vi.fn().mockResolvedValue({ state: 'absent' }),
    releaseHeldKind: vi.fn().mockResolvedValue(undefined),
    setAdmissionPolicy: vi.fn().mockResolvedValue(undefined),
    getGroupUserMembers: vi.fn().mockResolvedValue([]),
    getGroupRosterAtGeneration: vi.fn().mockResolvedValue({ members: [], seatGeneration: 0 }),
    getGroupExclusions: vi.fn().mockResolvedValue(new Map()),
    // As the server answers: the person asked `for` is counted, with nothing withheld.
    getGroupWithheld: vi.fn(
      async (_groupId: string, forUserId?: string) =>
        new Map(forUserId ? [[forUserId.toLowerCase(), []]] : [])
    ),
    // As every server since step A answers: addressed history answers are routed.
    getRevokedLeaves: vi.fn().mockResolvedValue([]),
    getGroupRosters: vi.fn().mockResolvedValue({
      rosters: new Map(),
      refused: new Set(),
      revoked: new Map(),
      awaiting: new Map(),
      departed: new Map(),
    }),
    getUserGroups: vi.fn().mockResolvedValue([]),
    getGroupMeta: vi.fn().mockResolvedValue(null),
    getPendingInvitations: vi.fn().mockResolvedValue([]),
    getDeviceMemberships: vi.fn().mockResolvedValue([]),
    updateInvitationStatus: vi.fn().mockResolvedValue({ kind: 'reported' }),
    kickStaleDevice: vi.fn().mockResolvedValue(undefined),
    deleteDeviceMembership: vi.fn().mockResolvedValue({ status: 'ok', affected: 0 }),
    deleteAllDeviceMemberships: vi.fn().mockResolvedValue({ status: 'ok', affected: 0 }),
    deleteDevice: vi.fn().mockResolvedValue({
      status: 'ok',
      groupsCleaned: 0,
      keyPackagesDeleted: 0,
      oneTimeKeyPackagesDeleted: 0,
    }),
    updateDeviceMetadata: vi.fn().mockResolvedValue({
      status: 'ok',
      deviceName: null,
      deviceOs: null,
      deviceAppVersion: null,
    }),
    onMessage: vi.fn(),
    onDisconnect: vi.fn(),
    onWelcomeProcessed: vi.fn(),
    noteWelcomeInstalled: vi.fn(),
    onWelcomeDelivered: vi.fn(),
    sendWelcomeRequest: vi.fn().mockResolvedValue(null),
    onWelcomeRequest: vi.fn(),
    onBaseRefreshRequest: vi.fn(),
    sendBaseRefreshRequest: vi.fn().mockResolvedValue({ noPeerOnline: false }),
    sendHistoryRequest: vi.fn().mockResolvedValue(undefined),
    onHistoryRequest: vi.fn(),
    sendDisconnect: vi.fn(),
    pauseSocket: vi.fn(),
    sendTyping: vi.fn(),
    onChannelEvent: undefined,
    addBulkIngestObserver: vi.fn(),
    whenBulkIngestsClosed: vi.fn(async () => {}),
    beginBulkIngest: vi.fn(),
    endBulkIngest: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn(),
    ...overrides,
  };
  return stub as unknown as IMlsService;
}
