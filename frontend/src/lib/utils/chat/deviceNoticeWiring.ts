import { invoke } from '@tauri-apps/api/core';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import type { AddMessageToChatOptions, Conversation, ConversationLifecycle } from '$lib/types';
import type { SvelteMap } from 'svelte/reactivity';
import { resolveDisplayNames } from '$lib/utils/users/displayName';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { listRefusedDevices, setRefusedDeviceListener } from '$lib/mls-client/refusedDevices';
import { isNewToItsOwner, keyFingerprintOf, type KeyFirstSight } from '$lib/mls-client/deviceTrust';
import {
  canonicalIdentity,
  canonicalUserId,
  deviceIdOfLeaf,
  userIdOfLeaf,
} from '$lib/mls-client/leafIdentity';
import {
  isOwnDeviceBaselined,
  missPendingDevice,
  pendingBaselineDevices,
  recordOwnDeviceKeys,
  resolvePendingDevice,
} from './ownDeviceFingerprints';
import { Log } from '$lib/utils/Log';
import {
  deliverDeviceEvents,
  dropNoticesOfRevokedDevices,
  forgetDeviceNotices,
  loadDeviceNotices,
  noteRefusedOwnDevices,
  type KeyAge,
} from './deviceNotices.svelte';

/** The MLS service the notices consume events from, while an account is signed in. */
let registeredMls: IMlsService | null = null;
/** Whether the revoked-device check was asked before an account registered and is still owed. */
let dropOwedAtRegistration = false;

/** The signed-in account and this device, read live, while the notices are registered. */
let registeredSession: Pick<DeviceNoticeSession, 'getUserId' | 'getMyDeviceId'> | null = null;

/**
 * "NOT ME": the owner says a device the alert names is not theirs, and it is REVOKED - the same
 * revocation as the device list's (`deleteDevice`): its id is banned, its logins end, its seats go
 * server-side, and every member's stray collector (`removeStrayLeaves`) takes its leaf out of each
 * conversation, since it holds no seat any more. Never this device itself.
 *
 * @returns whether the server answered the revocation done; a refusal or a failure is logged at a
 *   level that accuses, and the alert stays so the owner can retry or use the list.
 */
export async function revokeNoticedDevice(deviceId: string): Promise<boolean> {
  const mls = registeredMls;
  const session = registeredSession;
  if (!mls || !session) {
    console.error('[DEVICE_NOTICE] "not me" with no account registered - nothing revoked');
    return false;
  }
  if (deviceId === session.getMyDeviceId()) {
    console.error('[DEVICE_NOTICE] "not me" named this very device - refused, nothing revoked');
    return false;
  }
  const short = deviceId.slice(0, 8);
  console.warn(`[DEVICE_NOTICE] the owner says ${short}... is not theirs - revoking it`);
  try {
    const result = await mls.deleteDevice(session.getUserId(), deviceId);
    if (result.status === 'device_deleted') {
      console.warn(
        `[DEVICE_NOTICE] ${short}... revoked: ${result.groupsCleaned} seat(s) withdrawn, its leaves go with the stray collector`
      );
      return true;
    }
    console.error(`[DEVICE_NOTICE] revocation of ${short}... answered status=${result.status}`);
    return false;
  } catch (e) {
    console.error(`[DEVICE_NOTICE] revocation of ${short}... failed: ${String(e).slice(0, 160)}`);
    return false;
  }
}

/**
 * Drops the alerts of devices revoked since they were raised ({@link dropNoticesOfRevokedDevices}),
 * asked of the server for the signed-in account. Called when the notifications list opens, the one
 * place the alerts are read; with no account registered there is nothing to ask about.
 */
export async function dropAlertsOfRevokedDevices(): Promise<void> {
  const mls = registeredMls;
  const session = registeredSession;
  if (!mls || !session) {
    // The notifications view can open BEFORE the session registers (a cold start or a reload lands
    // on it directly): the check is owed, and `registerDeviceNotices` runs it once the account is
    // there. Read on the Mi 9T 2026-11-14: without this the alert of a revoked device stayed.
    dropOwedAtRegistration = true;
    console.log(
      '[DEVICE_NOTICE] revoked-device check deferred: no account registered yet, it runs at registration'
    );
    return;
  }
  const userId = session.getUserId();
  await dropNoticesOfRevokedDevices(userId, (deviceId) => mls.isDeviceRevoked(userId, deviceId));
}

/**
 * Unbinds the notices from the account that signs out: no more consumer, so the device events stay
 * in the MLS state until an account consumes them, and no more refusal listener.
 */
export function unregisterDeviceNotices(): void {
  registeredMls?.setDeviceEventConsumer(null);
  registeredMls = null;
  registeredSession = null;
  dropOwedAtRegistration = false;
  setRefusedDeviceListener(null);
  forgetDeviceNotices();
}

/** What the session hands to {@link registerDeviceNotices}; read live, never captured. */
export interface DeviceNoticeSession {
  getUserId: () => string;
  getMyDeviceId: () => string;
  conversations: SvelteMap<string, Conversation>;
  /** The durable conversation row of a group (`IStorage.getConversation`). */
  storedConversation: (groupId: string) => Promise<{ lifecycle: ConversationLifecycle } | null>;
  addMessageToChat: (
    senderId: string,
    content: string,
    contactName: string,
    options?: AddMessageToChatOptions
  ) => Promise<void>;
}

/**
 * Claims owner-alert keys in the ledger the phone's background engines share - so a push that
 * replays a commit the app has already shown raises no local notification (`claim_device_notices`,
 * `mobile/device_notice.rs`). Phones only: elsewhere there is no background engine to agree with.
 */
async function claimNativeDeviceNotices(keys: string[]): Promise<void> {
  const fresh = await invoke<string[]>('claim_device_notices', { keys });
  console.debug(
    `[DEVICE_NOTICE] native ledger: ${fresh.length} of ${keys.length} key(s) were not yet announced`
  );
}

/**
 * The name the account gave one of its devices, from the device list - best effort: the alert is
 * shown without a name when the list cannot be read, and that is logged.
 */
async function deviceLabelOf(
  mls: IMlsService,
  userId: string,
  deviceId: string
): Promise<string | undefined> {
  try {
    const devices = await mls.listUserDevices(userId);
    return devices.find((d) => d.deviceId === deviceId)?.deviceName?.trim() || undefined;
  } catch (e) {
    console.warn('[DEVICE_NOTICE] device list unreadable - alert shown without a name:', e);
    return undefined;
  }
}

/**
 * One device's published keys by fingerprint, and the first sight of those the history dated -
 * `dated` is `null` when the server sent no ages at all.
 */
interface KeyFacts {
  fingerprints: string[];
  dated: Array<{ fingerprint: string; at: number }> | null;
}

/**
 * The server's keys of one device with their fingerprints and ages, or `unanswered` - a server that
 * could not be reached establishes nothing, and the event is decided at the next delivery.
 */
async function keyFactsOf(
  mls: IMlsService,
  userId: string,
  deviceId: string
): Promise<KeyFacts | 'unanswered'> {
  const answer = await mls.fetchDeviceSignatureKeys(userId, deviceId);
  if (answer.kind === 'unanswered') {
    console.warn(
      `[DEVICE_NOTICE] key ages of ${deviceId.slice(0, 12)}... unanswered: ${answer.detail}`
    );
    return 'unanswered';
  }
  const firstSeen = answer.firstSeen;
  if (firstSeen === undefined) {
    console.warn(
      `[DEVICE_NOTICE] the server sends no key ages for ${deviceId.slice(0, 12)}... - its keys are unknown, so announced`
    );
  }
  const [fingerprints, dated] = await Promise.all([
    Promise.all(answer.keys.map((k) => keyFingerprintOf(k))),
    firstSeen === undefined
      ? null
      : Promise.all(
          firstSeen.map(async (f) => ({
            fingerprint: await keyFingerprintOf(f.key),
            at: f.firstSeenAt,
          }))
        ),
  ]);
  return { fingerprints, dated };
}

/** What `facts` say about the key with `fingerprint` ({@link KeyFirstSight}). */
function firstSightIn(facts: KeyFacts, fingerprint: string): KeyFirstSight {
  const match = facts.dated?.find((k) => k.fingerprint === fingerprint);
  if (match) return { kind: 'dated', at: match.at };
  if (facts.dated !== null && facts.fingerprints.includes(fingerprint)) {
    return { kind: 'before-history' };
  }
  return { kind: 'unknown' };
}

/**
 * When the server first saw the key with `fingerprint` of `userId:deviceId` - the evidence
 * `isNewToItsOwner` weighs ({@link KeyFirstSight}): a key the server lists undated predates its
 * history; one it does not list at all is `unknown`, which a notice reads as new.
 */
export async function keyAgeOf(
  mls: IMlsService,
  userId: string,
  deviceId: string,
  fingerprint: string
): Promise<KeyAge> {
  const facts = await keyFactsOf(mls, userId, deviceId);
  if (facts === 'unanswered') return { kind: 'unanswered' };
  return firstSightIn(facts, fingerprint);
}

/**
 * When THIS device enrolled, as the server saw it: the first sight of its oldest dated key. `null`
 * when none is dated - unknown, so `isNewToItsOwner` skips the comparison rather than announcing
 * nothing.
 */
export async function ownEnrolledAtOf(
  mls: IMlsService,
  userId: string,
  deviceId: string
): Promise<number | null | 'unanswered'> {
  const facts = await keyFactsOf(mls, userId, deviceId);
  if (facts === 'unanswered') return 'unanswered';
  const dated = facts.dated ?? [];
  return dated.length === 0 ? null : Math.min(...dated.map((k) => k.at));
}

/**
 * PHONES: claims, in the ledger the background engines share, every key of this account's other
 * devices that is NOT new by the app's rule (`isNewToItsOwner`) - so a background engine, which has
 * no key ages, never posts "a new device was added" for an old device a heal brings back. Done at
 * registration; a device registered since is left to the background engine and to the app. Until
 * it has succeeded once on this install, the engines announce nothing for the account (they run a
 * new build before the app's first launch after an update), so an unanswered key age leaves it
 * for the next registration rather than guessing.
 */
async function preclaimOldOwnDevices(mls: IMlsService, userId: string, deviceId: string) {
  try {
    const enrolledAt = await ownEnrolledAtOf(mls, userId, deviceId);
    if (enrolledAt === 'unanswered') return;
    const devices = await mls.listUserDevices(userId);
    const old: string[] = [];
    // False once ANY listed device's key ages go unanswered: its keys may be old, and a marker
    // written now would let an engine post them as new - so Rust withholds it.
    let complete = true;
    for (const d of devices) {
      if (d.deviceId === deviceId) continue;
      const identity = canonicalIdentity(`${userId}:${d.deviceId}`);
      if (identity === null) {
        // No engine can name such a device either (`notice_key` needs a canonical identity).
        console.debug(`[DEVICE_NOTICE] pre-claim skips a malformed device identity: ${d.deviceId}`);
        continue;
      }
      const facts = await keyFactsOf(mls, userId, d.deviceId);
      if (facts === 'unanswered') {
        console.warn(
          `[DEVICE_NOTICE] key ages of device ${d.deviceId} unanswered - the pre-claim marker waits for a complete pass`
        );
        complete = false;
        continue;
      }
      for (const fingerprint of facts.fingerprints) {
        const isNew = isNewToItsOwner(firstSightIn(facts, fingerprint), {
          learnedAt: Date.now(),
          ownEnrolledAt: enrolledAt,
          ownersAlert: true,
        });
        if (!isNew) old.push(`${identity}|${fingerprint}`);
      }
    }
    // Even with nothing to record: the call also writes the account's pre-claim marker, without
    // which the background engines announce nothing for it (`preclaim_device_notices`).
    const marked = await invoke<boolean>('preclaim_device_notices', {
      userId,
      keys: old,
      complete,
    });
    if (marked) {
      console.log(
        `[DEVICE_NOTICE] ${old.length} key(s) of this account's older devices pre-claimed`
      );
    } else if (!complete) {
      console.warn(
        `[DEVICE_NOTICE] ${old.length} older key(s) recorded, a device unanswered - the background engines stay quiet for this account until a complete pass`
      );
    } else {
      console.error(
        `[DEVICE_NOTICE] ${old.length} older key(s) not all recorded - the background engines stay quiet for this account until the next registration`
      );
    }
  } catch (e) {
    console.error('[DEVICE_NOTICE] pre-claim of the older own devices failed:', e);
  }
}

/** Registrations a baseline device may stay unanswered before it is accused (once, at warn). */
export const BASELINE_PENDING_ACCUSE_AFTER = 5;

/** Every fingerprint a device's published keys carry, dated or not, as `deviceEventKey`s. */
function keysOfFacts(identity: string, facts: KeyFacts): string[] {
  const fps = new Set([...facts.fingerprints, ...(facts.dated ?? []).map((d) => d.fingerprint)]);
  return [...fps].map((fp) => `${identity}|${fp}`);
}

/**
 * The devices of this account that this device's own groups name, whatever the device list says, with
 * the fingerprints of the leaf keys those trees HOLD: the list omits a device idle for 30 days, and
 * its return must not read as unknown. The keys come from the local trees, so the server is out of
 * the baseline for these devices.
 */
async function devicesFromOwnTrees(
  mls: IMlsService,
  userId: string,
  deviceId: string
): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  if (!mls.heldGroupsKnown()) return found;
  for (const groupId of mls.getLocalGroups()) {
    try {
      for (const identity of await mls.getGroupMemberIdentities(groupId)) {
        const canon = canonicalIdentity(identity);
        if (canon === null || userIdOfLeaf(canon) !== canonicalUserId(userId)) continue;
        const id = deviceIdOfLeaf(canon);
        if (id === deviceId) continue;
        const fingerprints = found.get(id) ?? new Set<string>();
        found.set(id, fingerprints);
        const key = await mls.memberSignatureKey(groupId, identity);
        if (key !== null) fingerprints.add(await keyFingerprintOf(key));
      }
    } catch (e) {
      console.debug(`[OWN_DEVICE_KEYS] a group tree was unreadable for the baseline: ${String(e)}`);
    }
  }
  return found;
}

/**
 * Takes, ONCE per account on this device, the local record of the account's devices' key
 * fingerprints (`ownDeviceFingerprints.ts`): the devices of the list AND the ones this device's own
 * trees name (the list omits a device idle for 30 days), whose keys are taken from those trees. A
 * listed device in no tree whose keys the server does not answer is marked pending, never blocking the baseline: its keys are taken at the first answer
 * (`retryPendingBaseline`). After the baseline the server's list never re-seeds the record.
 *
 * @param stillBound - whether the account is still the signed-in one; checked after every await so
 *   a sign-out mid-pass writes nothing for the old account.
 */
export async function baselineOwnDeviceFingerprints(
  mls: IMlsService,
  userId: string,
  deviceId: string,
  stillBound: () => boolean = () => true
): Promise<void> {
  if (isOwnDeviceBaselined(userId)) {
    await retryPendingBaseline(mls, userId, stillBound);
    return;
  }
  console.log("[OWN_DEVICE_KEYS] taking the one-time baseline of this account's devices");
  try {
    // Devices compared by their canonical device id, the form a key's `deviceEventKey` carries.
    const canonicalDevice = (id: string): string | null => {
      const identity = canonicalIdentity(`${userId}:${id}`);
      return identity === null ? null : deviceIdOfLeaf(identity);
    };
    const listed = new Set<string>();
    for (const d of await mls.listUserDevices(userId)) {
      const id = canonicalDevice(d.deviceId);
      if (id !== null) listed.add(id);
    }
    const fromTrees = await devicesFromOwnTrees(mls, userId, deviceId);
    const keys: string[] = [];
    const pendingDevices: string[] = [];
    for (const id of new Set([...listed, ...fromTrees.keys()])) {
      if (id === deviceId) continue;
      const identity = canonicalIdentity(`${userId}:${id}`);
      if (identity === null) continue;
      // The keys this device's own trees hold are taken without asking the server.
      const local = fromTrees.get(id);
      if (local && local.size > 0) {
        keys.push(...[...local].map((fp) => `${identity}|${fp}`));
        continue;
      }
      const facts = await keyFactsOf(mls, userId, id);
      if (facts === 'unanswered') {
        // A device only a tree names may be long revoked: its lookup failing is no obligation.
        if (listed.has(id)) pendingDevices.push(id);
        else console.debug(`[OWN_DEVICE_KEYS] tree-only device ${id.slice(0, 8)}... unanswered`);
        continue;
      }
      keys.push(...keysOfFacts(identity, facts));
    }
    if (!stillBound()) {
      console.warn('[OWN_DEVICE_KEYS] the account changed during the baseline - nothing written');
      return;
    }
    recordOwnDeviceKeys(userId, keys, { baseline: true, pendingDevices });
  } catch (e) {
    console.error('[OWN_DEVICE_KEYS] baseline failed, the rule stays off:', e);
  }
}

/**
 * Takes the keys of the devices the baseline could not read, at the first answer. A device still
 * unanswered after {@link BASELINE_PENDING_ACCUSE_AFTER} registrations is accused ONCE, at the
 * warning level the in-app log records: a server that fails one device's keys at every registration
 * is the one way left to keep it out of the record.
 */
async function retryPendingBaseline(
  mls: IMlsService,
  userId: string,
  stillBound: () => boolean
): Promise<void> {
  for (const raw of Object.keys(pendingBaselineDevices(userId))) {
    const identity = canonicalIdentity(`${userId}:${raw}`);
    if (identity === null) continue;
    const id = deviceIdOfLeaf(identity);
    const facts = await keyFactsOf(mls, userId, id);
    if (!stillBound()) return;
    if (facts === 'unanswered') {
      const missed = missPendingDevice(userId, id);
      if (missed === BASELINE_PENDING_ACCUSE_AFTER) {
        Log.w(
          'OWN_DEVICE_KEYS',
          `device ${id.slice(0, 8)}... of this account still unanswered after ${missed} registrations - its key was never kept here`
        );
      }
      continue;
    }
    resolvePendingDevice(userId, id, keysOfFacts(identity, facts));
  }
}

/**
 * Binds the new-device notices to the signed-in account and makes them the consumer of the MLS
 * layer's device events - which also drains whatever the sealed state already holds - and the
 * listener of the refusals this device records (`refusedDevices.ts`), which a refused device of the
 * account's own is logged from (it is shown nowhere).
 */
export function registerDeviceNotices(mls: IMlsService, session: DeviceNoticeSession): void {
  const account0 = session.getUserId();
  loadDeviceNotices(session.getUserId());
  registeredMls = mls;
  registeredSession = session;
  if (dropOwedAtRegistration) {
    dropOwedAtRegistration = false;
    console.log(
      '[DEVICE_NOTICE] running the revoked-device check that was asked before registration'
    );
    void dropAlertsOfRevokedDevices();
  }
  const onPhone = isMobileTauriRuntime();
  const refusedCtx = () => ({ ownUserId: session.getUserId() });
  // The refusals this device already remembers, then each new one as it is recorded - logged only.
  noteRefusedOwnDevices(
    listRefusedDevices({ userId: session.getUserId(), deviceId: session.getMyDeviceId() }),
    refusedCtx()
  );
  setRefusedDeviceListener((identity) => noteRefusedOwnDevices([identity], refusedCtx()));
  void baselineOwnDeviceFingerprints(
    mls,
    session.getUserId(),
    session.getMyDeviceId(),
    () => registeredSession === session && session.getUserId() === account0
  );
  if (onPhone) void preclaimOldOwnDevices(mls, session.getUserId(), session.getMyDeviceId());
  // The account whose state this consumer drains, fixed now: an account switch re-registers, and the
  // events of a delivery it overtakes are still this account's.
  const account = session.getUserId();
  mls.setDeviceEventConsumer((events) =>
    deliverDeviceEvents(events, {
      ownUserId: account,
      ownDeviceId: session.getMyDeviceId(),
      isDistributionGroup: (groupId) => mls.isDistributionGroup(groupId),
      conversations: session.conversations,
      localGroups: () => mls.getLocalGroups(),
      heldGroupsKnown: () => mls.heldGroupsKnown(),
      storedConversation: session.storedConversation,
      memberIdentities: (groupId) => mls.getGroupMemberIdentities(groupId),
      membershipEvidence: (groupId, userId) => mls.membershipEvidence(groupId, userId),
      commitAcceptedAt: (groupId, baseEpoch) => mls.commitAcceptedAt(groupId, baseEpoch),
      addMessageToChat: session.addMessageToChat,
      resolveDisplayNames,
      deviceLabel: (deviceId) => deviceLabelOf(mls, session.getUserId(), deviceId),
      keyAge: (userId, deviceId, fingerprint) => keyAgeOf(mls, userId, deviceId, fingerprint),
      ownEnrolledAt: () => ownEnrolledAtOf(mls, session.getUserId(), session.getMyDeviceId()),
      claimNative: onPhone ? claimNativeDeviceNotices : undefined,
      now: () => Date.now(),
    })
  );
}
