import type { IMlsService } from '$lib/mls-client/IMlsService';
import { appendLog } from '$lib/utils/sessionLog';
import { recordInPageHost } from './mlsHostIdentity';

/**
 * THE MLS HOST: the one surface every caller of the MLS client goes through
 * (docs/wiki/frontend/mls-shared-worker.md, slice 3, pull request 1).
 *
 * `IMlsService` IS the host interface: it is already what every one of its callers holds, through
 * the session's holder (`mlsHolder.ts`, built by `createMlsService`). What this file adds is the
 * enumeration of that interface as a runtime fact, which a type alone cannot give: a port-backed host
 * (pull request 2) must know, per member, what crosses the port, and the in-page host here must know
 * what to forward. Each member is one of:
 * - `async`: a method returning a promise - crosses a port as it is;
 * - `sync`: a method answering in the same turn - a port cannot, so each is a risk pull requests 2
 *   and 3 settle (the list is on the design page);
 * - `handler`: an assigned callback property (`onChannelEvent`), forwarded as a get and a set.
 */
export type MlsHostMemberKind = 'async' | 'sync' | 'handler';

/**
 * The members that are callback PROPERTIES rather than methods. A type cannot tell a method from a
 * function-typed property, so these are named; every other function-typed member is a method.
 */
type MlsHostHandlerMember = 'onChannelEvent';

/** The kind a member's TYPE implies: a promise-returning method is `async`, any other `sync`. */
type MethodKind<F> = [NonNullable<F>] extends [(...args: never[]) => infer R]
  ? [R] extends [PromiseLike<unknown>]
    ? 'async'
    : 'sync'
  : never;

/**
 * Every member of {@link IMlsService} with the kind its type implies. Computed, so the table below
 * cannot drift: a member added to the interface and not here, a member removed, or a kind written
 * wrong is a compile error, never a call the host silently fails to forward.
 */
export type MlsHostMemberKinds = {
  readonly [K in keyof IMlsService]-?: K extends MlsHostHandlerMember
    ? 'handler'
    : MethodKind<IMlsService[K]>;
};

/** The members `IMlsService` declares optional (`name?(...)`): a platform may lack them. */
type MlsHostOptionalMember = {
  [K in keyof IMlsService]-?: object extends Pick<IMlsService, K> ? K : never;
}[keyof IMlsService];

/**
 * The optional METHODS, held equal to the interface by the compiler. A method absent from the service
 * is expected only for these; any other absence is a platform that breaks the interface, accused.
 */
const MLS_HOST_OPTIONAL_METHODS: Record<
  Exclude<MlsHostOptionalMember, MlsHostHandlerMember>,
  true
> = {
  processIncomingMessagesBatch: true,
  fetchHistoryBatch: true,
  primeGroupRows: true,
  releasePrimedGroupRows: true,
};

/** The whole host surface, member by member, in the interface's order. */
export const MLS_HOST_MEMBERS: MlsHostMemberKinds = {
  init: 'async',
  createGroup: 'async',
  createRemoteGroup: 'async',
  persistCheckpoint: 'async',
  oweRow: 'async',
  addRowBuffer: 'sync',
  reloadStateFromDisk: 'async',
  holdForHandOff: 'async',
  closeHandOffExport: 'async',
  releaseHandOff: 'sync',
  resolveSessionDeviceKey: 'async',
  changeDeviceKey: 'async',
  openLocalStateWithKey: 'async',
  pointUnattendedUnlockAt: 'async',
  generateKeyPackage: 'async',
  republishKeyMaterial: 'async',
  reconcilePublishedKeyPackages: 'async',
  addMember: 'async',
  replaceMember: 'async',
  vetKeyPackage: 'async',
  leafHoldingKeyOf: 'async',
  takeDeviceEvents: 'async',
  setDeviceEventConsumer: 'sync',
  settleDeviceEvents: 'async',
  pinnedSignatureKeys: 'async',
  removalEpochs: 'async',
  membershipEvidence: 'async',
  addMembersBulk: 'async',
  processWelcome: 'async',
  sendMessage: 'async',
  processIncomingMessage: 'async',
  processIncomingMessagesBatch: 'async',
  createDecryptSession: 'async',
  runUnderMlsLock: 'async',
  returnBorrowedMlsLock: 'sync',
  runUnderGroupHold: 'async',
  exportSecret: 'async',
  exportSecretAtEpoch: 'async',
  connect: 'async',
  socketFence: 'sync',
  gatewaySocketSettled: 'async',
  markInboundReady: 'async',
  holdInboundUntilRowsSeeded: 'sync',
  endRowSeedingHold: 'sync',
  isWsOpen: 'sync',
  listUserDevices: 'async',
  fetchUserDevices: 'async',
  fetchDeviceKeyPackage: 'async',
  fetchDeviceSignatureKeys: 'async',
  publishKeyPackage: 'async',
  publishKeyPackages: 'async',
  sendWelcome: 'async',
  getEpoch: 'sync',
  registerMember: 'async',
  acquireAddLock: 'async',
  acquireAddLockAnswer: 'async',
  releaseAddLock: 'async',
  renewAddLock: 'async',
  fetchHistory: 'async',
  fetchHistoryBatch: 'async',
  primeGroupRows: 'async',
  releasePrimedGroupRows: 'async',
  commitAcceptedAt: 'async',
  ownRemovalAt: 'async',
  fetchCommitsSince: 'async',
  settleUnresolvedCommits: 'async',
  settleUnresolvedCommitFromLog: 'async',
  setOwedInvitationReplanner: 'sync',
  notifyCommitsApplied: 'sync',
  refreshGroupInfo: 'async',
  externalJoin: 'async',
  registerDistributionGroup: 'sync',
  isDistributionGroup: 'sync',
  isDistributionBaseSettled: 'sync',
  noteDistributionGroup: 'sync',
  forgetDistributionGroup: 'async',
  forgetDistributionGroupById: 'async',
  distributionGroupFor: 'sync',
  distributionScopes: 'sync',
  setDistributionGroupInfoTransport: 'sync',
  onDistributionFrame: 'sync',
  setDistributionGroupStore: 'sync',
  hydrateDistributionGroups: 'async',
  whenInitialDrainSettled: 'async',
  verifyDistributionEpoch: 'async',
  keyGroupWaitsOnKeptFrame: 'sync',
  whenDistributionEpochSettled: 'async',
  onDistributionGapVerdict: 'sync',
  ensureDistributionGroup: 'async',
  routeDistributionFrame: 'async',
  getDeviceId: 'sync',
  getUserId: 'sync',
  resolveDeviceId: 'async',
  fetchPendingMessages: 'async',
  waitForMessageQueueIdle: 'async',
  waitForGroupQueueIdle: 'async',
  waitForGroupReplayBarrier: 'async',
  isGroupDrained: 'sync',
  groupDrainedNow: 'sync',
  mailboxListing: 'sync',
  whenGroupDrained: 'async',
  leadGroup: 'sync',
  pullForGroup: 'async',
  ownCommitState: 'async',
  catchUpFromCommitLog: 'async',
  whenGroupFrameApplied: 'async',
  notifyConversationsRestored: 'sync',
  notifyConversationRowsSeeded: 'sync',
  notifyConversationAvailable: 'sync',
  getLocalGroups: 'sync',
  heldGroupsKnown: 'sync',
  isGroupActive: 'async',
  forgetGroup: 'sync',
  forceLeaveGroup: 'async',
  setGroupImage: 'async',
  deleteGroupOnServer: 'async',
  removeMemberFromServer: 'async',
  declineJoinRequest: 'async',
  removeMember: 'async',
  removeMemberDevice: 'async',
  removeDepartedMembers: 'async',
  getGroupMemberIdentities: 'async',
  getConversationKind: 'async',
  releaseHeldKind: 'async',
  memberSignatureKey: 'async',
  setAdmissionPolicy: 'async',
  graineRun: 'async',
  graineSignatureEngine: 'sync',
  historySealEngine: 'sync',
  signWithDeviceCredential: 'async',
  takeForkFindings: 'async',
  getGroupMembers: 'async',
  getGroupUserMembers: 'async',
  getGroupRosterAtGeneration: 'async',
  getGroupExclusions: 'async',
  getGroupWithheld: 'async',
  getGroupRosters: 'async',
  getRevokedLeaves: 'async',
  getUserGroups: 'async',
  getGroupMeta: 'async',
  getGroupServerStatus: 'async',
  getDismissedGroups: 'async',
  getEndedGroups: 'async',
  acknowledgeEndedGroups: 'async',
  dismissGroup: 'async',
  undismissGroup: 'async',
  getPendingInvitations: 'async',
  getDeviceMemberships: 'async',
  updateInvitationStatus: 'async',
  kickStaleDevice: 'async',
  deleteDeviceMembership: 'async',
  deleteAllDeviceMemberships: 'async',
  deleteDevice: 'async',
  updateDeviceMetadata: 'async',
  onChannelEvent: 'handler',
  onMessage: 'sync',
  onDisconnect: 'sync',
  onWelcomeProcessed: 'sync',
  noteWelcomeInstalled: 'sync',
  onWelcomeDelivered: 'sync',
  addBulkIngestObserver: 'sync',
  whenBulkIngestsClosed: 'async',
  beginBulkIngest: 'sync',
  endBulkIngest: 'async',
  sendWelcomeRequest: 'async',
  sendBaseRefreshRequest: 'async',
  onBaseRefreshRequest: 'sync',
  onWelcomeRequest: 'sync',
  onDeviceRevoked: 'sync',
  onPinResetElsewhere: 'sync',
  onKeyPackagesLow: 'sync',
  onCallRing: 'sync',
  isDeviceRevoked: 'async',
  revocationVerdict: 'async',
  sendHistoryRequest: 'async',
  onHistoryRequest: 'sync',
  sendDisconnect: 'sync',
  pauseSocket: 'sync',
  sendTyping: 'sync',
  logKeyPackageCensus: 'sync',
  destroy: 'sync',
  isDestroyed: 'sync',
};

/** The class of an in-page host: a class instance, so Svelte never proxies one put in a `$state`. */
class InPageMlsHost {}

/**
 * Wraps `service` in the IN-PAGE host: every member of {@link MLS_HOST_MEMBERS} forwarded to it, with
 * no behaviour of its own. A call reaches `service` with the same arguments, the same `this`, the
 * same return value and the same throw as a direct call: the method is looked up on `service` at
 * each call (never cached), so a spy installed later is honoured. An optional method `service` does
 * not have is left absent, so a caller's `?.` or `in` reads the same answer.
 *
 * The port-backed host of pull request 2 implements the same interface over a `MessagePort`.
 */
export function createInPageMlsHost(service: IMlsService): IMlsService {
  const host = new InPageMlsHost() as Record<string, unknown>;
  const target = service as unknown as Record<string, unknown>;
  const absent: string[] = [];
  for (const [name, kind] of Object.entries(MLS_HOST_MEMBERS) as [string, MlsHostMemberKind][]) {
    if (kind === 'handler') {
      Object.defineProperty(host, name, {
        get: () => target[name],
        set: (value: unknown) => {
          target[name] = value;
        },
        enumerable: true,
      });
      continue;
    }
    if (typeof target[name] !== 'function') {
      if (name in MLS_HOST_OPTIONAL_METHODS) {
        absent.push(name);
      } else {
        // Left absent, as the service has it, so the call fails where it always did - but named
        // here, at the build of the host, rather than as a TypeError at some later call site.
        console.error(`[MLS-HOST] the page's MLS client lacks the required member ${name}`);
        appendLog(`[MLS-HOST] ERROR: the page's MLS client lacks the required member ${name}`);
      }
      continue;
    }
    host[name] = (...args: unknown[]) =>
      (target[name] as (...a: unknown[]) => unknown).apply(service, args);
  }
  recordInPageHost(host, service);
  appendLog(
    `[MLS-HOST] in-page host over the page's MLS client: ${Object.keys(MLS_HOST_MEMBERS).length} members${absent.length > 0 ? `, optional and absent here: ${absent.join(', ')}` : ''}`
  );
  return host as unknown as IMlsService;
}
