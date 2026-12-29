import type { IMlsService } from '$lib/mls-client';
import { Log } from '$lib/utils/Log';
import { getStorage } from '$lib/db';
import { demoConversations, demoMessages, demoParticipants } from './fixtures/chats';
import { hydrateStateLedgers } from '$lib/mls-client/stateLedgers';

/** Methods already reported once, so the console names each missing one a single time. */
const REPORTED = new Set<string>();

/** Lifecycle calls a session makes on every sign-in that the demo answers with nothing, silently. */
const QUIET = [
  'sendMessage',
  'holdInboundUntilRowsSeeded',
  'endRowSeedingHold',
  'connect',
  'gatewaySocketSettled',
  'hydrateDistributionGroups',
  'logKeyPackageCensus',
  'markInboundReady',
  'settleUnresolvedCommits',
  'notifyConversationRowsSeeded',
  'notifyConversationsRestored',
  'beginBulkIngest',
  'endBulkIngest',
  'generateKeyPackage',
  'reconcilePublishedKeyPackages',
  'waitForMessageQueueIdle',
  'acknowledgeEndedGroups',
  'sendHistoryRequest',
  'persistCheckpoint',
  'registerDistributionGroup',
  'whenDistributionEpochSettled',
  'distributionGroupFor',
  'fetchHistory',
  'destroy',
];

/**
 * Writes the fictional conversations into the local store the session opened, under the device key
 * the PIN derived: the list and the open conversation are read from there, as for any account.
 */
async function seedLocalStore(userId: string, deviceKeyB64: string): Promise<void> {
  Log.d('DEMO', 'seeding the local store with the fictional conversations');
  // The real service opens the ledgers its MLS state carries; the demo has none, so they open empty.
  hydrateStateLedgers(userId, {});
  const storage = await getStorage(userId);
  for (const conversation of demoConversations()) await storage.saveConversation(conversation);
  const byConversation = Map.groupBy(demoMessages(), (m) => m.conversationId);
  for (const messages of byConversation.values()) {
    await storage.saveMessagesIfAbsent(messages, deviceKeyB64);
  }
}

/**
 * What the demo's MLS service answers by name. Everything not listed resolves to `undefined` and is
 * SAID once on the console: the demo carries no cryptography, so a screen that needs a real answer
 * is a screen the demo does not cover yet, and that is information, never a silent empty result.
 */
const ANSWERS: Record<string, ((...args: unknown[]) => unknown) | undefined> = {
  ...Object.fromEntries(QUIET.map((name) => [name, async () => undefined])),
  // The reads below are CONSUMED, never ignored (`.kind`, `.filter`, `.get`): an `undefined` answer
  // threw in three boot paths on every launch, so each answers the typed "nothing here" of the
  // interface (a listed-and-empty read, an empty list, an empty map).
  getPendingInvitations: async () => [],
  getDismissedGroups: async () => ({ kind: 'listed', groupIds: [] }),
  getEndedGroups: async () => ({
    kind: 'listed',
    entries: [],
    through: '0',
    more: false,
    pending: 0,
  }),
  getGroupWithheld: async () => new Map(),
  isDeviceRevoked: async () => false,
  revocationVerdict: async () => 'not-revoked',
  init: async (userId, deviceKeyB64) => seedLocalStore(String(userId), String(deviceKeyB64)),
  getUserGroups: async () => [],
  isDestroyed: () => false,
  getDeviceId: () => 'demo-device',
  resolveDeviceId: async () => 'demo-device',
  getLocalGroups: () => demoConversations().map((c) => c.id),
  isGroupActive: async () => true,
  getGroupMemberIdentities: async () => [],
  getConversationKind: async () => ({ state: 'absent' as const }),
  deviceKeyPackagesLackingKind: async () => [],
  releaseHeldKind: async () => {},
  getGroupUserMembers: async (groupId) =>
    demoParticipants(String(groupId)).map((userId) => ({ userId, deviceState: 'active' as const })),
  ensureDistributionGroup: async () => ({ joined: true, alreadyHeld: true }),
  fetchHistoryBatch: undefined,
  heldGroupsKnown: () => true,
  isWsOpen: () => true,
  socketFence: () => 0,
  isGroupDrained: () => true,
  groupDrainedNow: () => true,
  getEpoch: () => 1,
  isDistributionGroup: () => false,
  distributionScopes: () => [],
  fetchPendingMessages: async () => undefined,
  takeDeviceEvents: async () => [],
  // Mints a fixed pair so an ask that would be sent (and goes nowhere) does not log an error.
  historySealEngine: () => ({
    newAnswerKeyPair: async () => ({ secret: new Uint8Array(32), publicKey: new Uint8Array(32) }),
    seal: async () => new Uint8Array(0),
    open: async () => {
      throw new Error('the demo carries no cryptography');
    },
  }),
};

/**
 * The fictional MLS service of the demo build, typed as the app's own {@link IMlsService}.
 *
 * It is a Proxy over an empty object: a method named in {@link ANSWERS} answers, any other method is
 * a logged no-op returning a resolved promise. The interface is too large to implement for a demo
 * that never encrypts, and listing every method would only copy it; the cost of the Proxy is that a
 * renamed interface method no longer breaks the demo at `bun run check`, which is why the FAKE API
 * (the part with data) is typed by value and this one is not.
 */
export class DemoMlsService {
  constructor() {
    return new Proxy(this, {
      get(target, prop, receiver) {
        if (typeof prop === 'symbol' || prop === 'then') return Reflect.get(target, prop, receiver);
        if (prop in ANSWERS) return ANSWERS[prop];
        // `onX(handler)` and `setX(handler)` register a listener: nothing ever fires one, and what
        // they hand back is the way to unregister it.
        if (/^(on|set|add)[A-Z]/.test(prop)) return () => () => undefined;
        return (..._args: unknown[]) => {
          if (!REPORTED.has(prop)) {
            REPORTED.add(prop);
            Log.w('DEMO', `MlsService.${prop}() has no demo implementation, answered with nothing`);
          }
          return Promise.resolve(undefined);
        };
      },
    }) as unknown as IMlsService & DemoMlsService;
  }
}
