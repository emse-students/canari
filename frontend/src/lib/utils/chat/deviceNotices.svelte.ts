import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { m } from '$lib/paraglide/messages';
import { noticeContent } from './visibleNotices';
import type { AddMessageToChatOptions, ConversationLifecycle } from '$lib/types';
import {
  entersAsUnvouchedDevice,
  entersUninvited,
  CONTACT_NEW_DEVICE_WINDOW_MS,
  deviceEventAudience,
  deviceEventKey,
  isNewToItsOwner,
  type DeviceEvent,
  type KeyFirstSight,
  type MembershipEvidence,
} from '$lib/mls-client/deviceTrust';
import { reportUninvitedEntry, type UninvitedEntryKind } from '$lib/mls-client/uninvitedEntry';
import type { ServerInstant } from '$lib/mls-client/serverInstant';
import {
  canonicalIdentity,
  canonicalUserId,
  deviceIdOfLeaf,
  sameDeviceIdentity,
  userIdOfLeaf,
} from '$lib/mls-client/leafIdentity';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { ownKeyStatus, recordOwnDeviceKeys } from './ownDeviceFingerprints';
import {
  bindHistoryWithheld,
  historyWithheldEntries,
  isWithheldDevice,
  adoptHistoryRecords,
  adoptHistorySeals,
  historySealedGroups,
  historyWithheldWritten,
  inheritsWithholding,
  sealHistoryIn,
  noteDeviceAddedByAMember,
  withholdHistoryFrom,
  type LeafStillIn,
  type WithheldDevice,
} from './historyWithheld';
import { deviceAddedLineId } from './listPreview';

/**
 * THE NEW-DEVICE NOTICES (user decision 2026-10-22), built from the device events the MLS layer
 * recorded from signed commits it merged - never from a server message.
 *
 * - **The owner's alert.** A device joining THIS account is "a new device was added to your
 *   account", wherever the commit came from: an in-app notice ({@link pendingDeviceNotices},
 *   rendered by `NewDeviceNotice.svelte`) that survives a reload until it is seen, and - on a phone,
 *   when the app was not running - a local notification raised by the native background engine.
 *   The two share one ledger (`claim_device_notices`), so a push replaying a commit the app has
 *   already shown raises nothing.
 * - **The contact line.** A member's new device is a discreet system line, "X added a device", in
 *   every 1:1 or group conversation they share with us - wherever the device was first seen - and
 *   never in a community or its key groups, where it would be noise (the user: "ca ferait beaucoup
 *   de bruit"). The account's own new device gets the same line in its own conversations, beside
 *   the alert (owner, 2026-10-31). It is never the list's preview (`listPreview.ts`).
 * - **The refused device of my own.** A device of this account that this device refused for a
 *   changed key (`refusedDevices.ts`) is never re-added until it is reset: the owner is told so,
 *   with that remedy, until they dismiss it.
 *
 * Who is told is `deviceEventAudience` (the one rule, held to the table Rust shares); a `pinned`
 * re-add - a resync, a heal, a kick and re-add under the same key - and every `none` event produce
 * nothing. Each is announced once: the alert per device and key (a durable set here), the line per
 * conversation (its message id).
 */

/** One "new device on your account" alert, until the user has seen it. */
export interface OwnDeviceNotice {
  /** `deviceEventKey`: the device and its key. */
  key: string;
  deviceId: string;
  /** When this device learned of it (ms). */
  at: number;
  /** The name the account gave the device, when the device list knows it. */
  label?: string;
  /** The owner opened the notifications list: no badge, no dot - the row stays until acted on. */
  read?: boolean;
}

/**
 * The server's first sight of one key: `dated`, `undated` (the key predates the server's history,
 * or is not among the device's published keys at all - old either way), or `unanswered` (the server
 * could not be asked, which establishes nothing).
 */
export type KeyAge = KeyFirstSight | { kind: 'unanswered' };

/** What delivering the notices needs from the session, handed in so nothing here pins one. */
export interface DeviceNoticeContext {
  /** The account whose MLS state handed the events over - fixed when the consumer was registered. */
  ownUserId: string;
  ownDeviceId: string;
  /** Whether the group is a community or salon key group (`IMlsService.isDistributionGroup`). */
  isDistributionGroup: (groupId: string) => boolean;
  /** The conversation rows by MLS group id - where a contact line may be written. */
  conversations: ReadonlyMap<
    string,
    {
      conversationType?: string;
      /** The other person of a 1:1 conversation - whose own rejoin is not an uninvited entry. */
      directPeerId?: string;
      messages: ReadonlyArray<{ id: string }>;
    }
  >;
  /**
   * What THIS DEVICE can prove, alone, about `userId` having been a member of `groupId`
   * (`IMlsService.membershipEvidence`): the first epoch it saw the user hold a leaf of a tree it
   * accepted, unless another member's commit removed every leaf of theirs since (retired is not
   * proven) - a self-admitted entry after such a sighting is a member coming back. Never the
   * server's word.
   */
  membershipEvidence: (groupId: string, userId: string) => Promise<MembershipEvidence>;
  /**
   * When the server accepted the commit of `groupId` built on `baseEpoch` (`IMlsService.
   * commitAcceptedAt`, the commit log's `createdAt`), as a {@link ServerInstant}; throws when the
   * server gave no answer. A line is dated by the commit that admitted the device, never by when
   * this device merged it.
   */
  commitAcceptedAt: (groupId: string, baseEpoch: number) => Promise<ServerInstant>;
  /**
   * The groups this device holds MLS state for (`IMlsService.getLocalGroups`) - the authority on
   * where a contact line is owed, whether or not its conversation row is loaded yet.
   */
  localGroups: () => string[];
  /**
   * Whether {@link localGroups} describes the loaded state (`IMlsService.heldGroupsKnown`): a group's
   * absence from an unfilled list proves nothing, so no record is dropped on it.
   */
  heldGroupsKnown: () => boolean;
  /**
   * The group's conversation row in the DURABLE store (`IStorage.getConversation`), `null` when
   * there is none. It decides whether a held group with no row loaded yet is a conversation the
   * line is owed to: a key group never has one, a deleted conversation has lost it, and a removed
   * one is read-only - none of them may keep a line owed.
   */
  storedConversation: (groupId: string) => Promise<{ lifecycle: ConversationLifecycle } | null>;
  /**
   * Every leaf identity of a group's tree, read locally (`IMlsService.getGroupMemberIdentities`);
   * throws when this device does not hold the group.
   */
  memberIdentities: (groupId: string) => Promise<string[]>;
  addMessageToChat: (
    senderId: string,
    content: string,
    contactName: string,
    options?: AddMessageToChatOptions
  ) => Promise<void>;
  resolveDisplayNames: (ids: string[]) => Promise<(id: string) => string>;
  /** The account's own name for one of its devices, best effort. */
  deviceLabel: (deviceId: string) => Promise<string | undefined>;
  /** When the server first saw the device's key with this fingerprint (`fetchDeviceSignatureKeys`). */
  keyAge: (userId: string, deviceId: string, fingerprint: string) => Promise<KeyAge>;
  /** When the server first saw THIS device's own key - its enrolment; `null` if never dated. */
  ownEnrolledAt: () => Promise<number | null | 'unanswered'>;
  /** Claims alert keys in the native ledger the background engines share (phones only). */
  claimNative?: (keys: string[]) => Promise<void>;
  now: () => number;
}

/** How many announced keys an account remembers; past it the oldest go (a device long known). */
export const MAX_ANNOUNCED_DEVICE_KEYS = 256;

/** How many events whose evidence could not be read are kept for the next delivery. */
export const MAX_UNDECIDED_DEVICE_EVENTS = 64;

/** How many uninvited entries whose conversation row is not loaded yet are kept for the next delivery. */
export const MAX_OWED_UNINVITED_LINES = 64;

interface Stored {
  pending: OwnDeviceNotice[];
  announced: string[];
  /** Contact devices (`deviceEventKey`) whose lines were written - never written again. */
  lined: string[];
  /** Events whose key age the server did not answer, decided at the next delivery. */
  undecided: DeviceEvent[];
  /** Contact devices decided NEW whose lines could not all be written yet (`writeContactLines`). */
  owedLines: OwedLine[];
  /**
   * Entries no member made ({@link entersUninvited}) into a conversation whose row was not loaded
   * when the event came: the line is written at the next delivery that finds the row.
   */
  owedUninvited: DeviceEvent[];
  /** The devices no history is answered to (`historyWithheld.ts`). */
  historyWithheld: WithheldDevice[];
  /** The conversations where no history is answered at all (`historyWithheld.ts`). */
  historySealed: string[];
}

/** A contact line decided owed but not yet written everywhere, retried at each delivery. */
interface OwedLine {
  event: DeviceEvent;
  key: string;
  /** When the device was decided new (ms) - past the contact window the line is dropped. */
  since: number;
}

const EMPTY: Stored = {
  pending: [],
  announced: [],
  lined: [],
  undecided: [],
  owedLines: [],
  owedUninvited: [],
  historyWithheld: [],
  historySealed: [],
};

function isOwedLine(v: unknown): v is OwedLine {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return isEvent(o.event) && typeof o.key === 'string' && typeof o.since === 'number';
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : [];

function isEvent(v: unknown): v is DeviceEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.groupId === 'string' &&
    typeof e.epoch === 'number' &&
    typeof e.identity === 'string' &&
    typeof e.keyFingerprint === 'string' &&
    typeof e.trust === 'string' &&
    (e.addedBy === null || typeof e.addedBy === 'string')
  );
}

const pending = new SvelteMap<string, OwnDeviceNotice>();
let announced: string[] = [];
let lined: string[] = [];
let undecided: DeviceEvent[] = [];
let owedLines: OwedLine[] = [];
/** Refused own devices already logged this session: one accusing line per device, not per drain. */
const refusedLogged = new SvelteSet<string>();
let owedUninvited: DeviceEvent[] = [];
let boundAccount: string | null = null;
function isNotice(v: unknown): v is OwnDeviceNotice {
  if (!v || typeof v !== 'object') return false;
  const n = v as Record<string, unknown>;
  return (
    typeof n.key === 'string' &&
    typeof n.deviceId === 'string' &&
    typeof n.at === 'number' &&
    (n.label === undefined || typeof n.label === 'string') &&
    (n.read === undefined || typeof n.read === 'boolean')
  );
}

function readStored(userId: string): Stored {
  let raw: string | null;
  try {
    raw = localStorage.getItem(ACCOUNT_KEY.deviceNotices(userId));
  } catch (e) {
    console.error(`[DEVICE_NOTICE] stored notices unreadable, none restored: ${String(e)}`);
    return EMPTY;
  }
  if (!raw) return EMPTY;
  try {
    const parsed = JSON.parse(raw) as Partial<Stored>;
    return {
      pending: Array.isArray(parsed.pending) ? parsed.pending.filter(isNotice) : [],
      announced: strings(parsed.announced),
      lined: strings(parsed.lined),
      undecided: Array.isArray(parsed.undecided) ? parsed.undecided.filter(isEvent) : [],
      owedLines: Array.isArray(parsed.owedLines) ? parsed.owedLines.filter(isOwedLine) : [],
      owedUninvited: Array.isArray(parsed.owedUninvited)
        ? parsed.owedUninvited.filter(isEvent)
        : [],
      historyWithheld: Array.isArray(parsed.historyWithheld)
        ? parsed.historyWithheld.filter(isWithheldDevice)
        : [],
      historySealed: strings(parsed.historySealed),
    };
  } catch (e) {
    console.error(`[DEVICE_NOTICE] stored notices corrupt, dropped: ${String(e)}`);
    return EMPTY;
  }
}

function writeStored(userId: string): void {
  // SEALS AND RECORDS ARE MERGED, NEVER OVERWRITTEN: another tab (or `sealInAccount` for an account
  // this tab does not hold) may have sealed a conversation or withheld a device in the stored copy
  // since it was read. A seal is never lifted, so the union is the truth; a record is withdrawn only
  // by what this tab decided (`adoptHistoryRecords`). This tab adopts both.
  const elsewhere = readStoredHistory(userId);
  const sealedHere = new Set(historySealedGroups());
  const sealedElsewhere = elsewhere.sealed.filter((g) => !sealedHere.has(g));
  if (sealedElsewhere.length > 0) adoptHistorySeals(sealedElsewhere);
  adoptHistoryRecords(elsewhere.withheld);
  const stored: Stored = {
    pending: [...pending.values()],
    announced,
    lined,
    undecided,
    owedLines,
    owedUninvited,
    historyWithheld: historyWithheldEntries(),
    historySealed: historySealedGroups(),
  };
  try {
    localStorage.setItem(ACCOUNT_KEY.deviceNotices(userId), JSON.stringify(stored));
    historyWithheldWritten();
  } catch (e) {
    // Shown for this session; only its survival across a reload is lost.
    console.error(`[DEVICE_NOTICE] notices not persisted, a reload will forget them: ${String(e)}`);
  }
}

/** The seals and withheld records in `userId`'s stored copy as it is now ({@link writeStored}). */
function readStoredHistory(userId: string): { sealed: string[]; withheld: WithheldDevice[] } {
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.deviceNotices(userId));
    if (!raw) return { sealed: [], withheld: [] };
    const parsed = JSON.parse(raw) as Partial<Stored>;
    return {
      sealed: strings(parsed.historySealed),
      withheld: Array.isArray(parsed.historyWithheld)
        ? parsed.historyWithheld.filter(isWithheldDevice)
        : [],
    };
  } catch (e) {
    console.error(
      `[HISTORY_WITHHELD] stored history record unreadable, nothing merged: ${String(e)}`
    );
    return { sealed: [], withheld: [] };
  }
}

/** Binds the store to the signed-in account, restoring the alerts it has not seen yet. */
export function loadDeviceNotices(userId: string): void {
  if (!userId || boundAccount === userId) return;
  pending.clear();
  refusedLogged.clear();
  boundAccount = userId;
  const stored = readStored(userId);
  announced = stored.announced;
  lined = stored.lined;
  undecided = stored.undecided;
  owedLines = stored.owedLines;
  owedUninvited = stored.owedUninvited;
  bindHistoryWithheld(
    stored.historyWithheld,
    () => {
      if (boundAccount === userId) writeStored(userId);
    },
    stored.historySealed
  );
  for (const n of stored.pending) pending.set(n.key, n);
  if (stored.pending.length > 0) {
    console.log(`[DEVICE_NOTICE] ${stored.pending.length} unseen new-device alert(s) restored`);
  }
}

/** Unbinds the account (sign-out, switch); its persisted notices stay for its next session. */
export function forgetDeviceNotices(): void {
  pending.clear();
  refusedLogged.clear();
  announced = [];
  lined = [];
  undecided = [];
  owedLines = [];
  owedUninvited = [];
  bindHistoryWithheld([], null);
  boundAccount = null;
}

/** The alerts not yet seen, oldest first. Reactive. */
export function pendingDeviceNotices(): OwnDeviceNotice[] {
  return [...pending.values()];
}

/** How many alerts are still unread - what the bell's badge adds. Reactive. */
export function unreadDeviceNoticeCount(): number {
  return [...pending.values()].filter((n) => !n.read).length;
}

/**
 * Opening the notifications list reads every alert, as it does the server's: they leave the badge
 * and lose their dot, and stay in the list until dismissed. Persisted next to the notice.
 */
export function markDeviceNoticesRead(): void {
  if (!boundAccount) return;
  let changed = false;
  for (const n of pending.values()) {
    if (n.read) continue;
    pending.set(n.key, { ...n, read: true });
    changed = true;
  }
  if (!changed) return;
  console.log('[DEVICE_NOTICE] new-device alert(s) read');
  writeStored(boundAccount);
}

/** The user has seen the alert: it goes, and its device stays announced. */
export function dismissDeviceNotice(key: string): void {
  if (!boundAccount || !pending.delete(key)) return;
  console.log('[DEVICE_NOTICE] new-device alert seen');
  writeStored(boundAccount);
}

/**
 * Drops every pending alert whose device the server says is REVOKED: a device that has left the
 * account through a revocation - "Ce n'est pas moi" or the device list, on any device of the account
 * - leaves no alert behind to act on (Mi 9T, 2026-10-28: a reinstall listed devices long gone).
 *
 * THE FACT IS THE REVOCATION ROW, never the device list: that list is read from published key
 * packages, so a device that is still enrolled but has none usable right now is absent from it, and
 * reading its absence as a departure would hide the one alert that can still revoke it. `isRevoked`
 * answers `true` only on the server's answer; a failure is `false` (`IMlsService.isDeviceRevoked`),
 * so an unreachable server drops nothing.
 *
 * @param account the account `isRevoked` asks for; nothing is dropped when it is not the bound one
 * @returns how many alerts were dropped
 */
export async function dropNoticesOfRevokedDevices(
  account: string,
  isRevoked: (deviceId: string) => Promise<boolean>
): Promise<number> {
  if (!account || boundAccount !== account) {
    console.warn(
      `[DEVICE_NOTICE] revoked-device check skipped: the asked account is ${account ? 'not the bound one' : 'empty'} (${boundAccount ? 'an account is bound' : 'none bound'})`
    );
    return 0;
  }
  const deviceIds: string[] = [];
  for (const n of pending.values()) if (!deviceIds.includes(n.deviceId)) deviceIds.push(n.deviceId);
  if (deviceIds.length === 0) return 0;
  const revoked: string[] = [];
  for (const deviceId of deviceIds) {
    try {
      if (await isRevoked(deviceId)) revoked.push(deviceId);
    } catch (e) {
      console.warn(
        `[DEVICE_NOTICE] whether ${deviceId.slice(0, 8)}... is revoked could not be read - its alert stays: ${String(e).slice(0, 120)}`
      );
    }
  }
  // Re-read after the awaits: the account may have changed, or the alert been dismissed, meanwhile.
  if (boundAccount !== account) {
    console.warn(
      '[DEVICE_NOTICE] revoked-device check abandoned: the account changed while it was asked'
    );
    return 0;
  }
  if (revoked.length === 0) {
    console.log(
      `[DEVICE_NOTICE] revoked-device check: ${deviceIds.length} alerted device(s), none revoked`
    );
    return 0;
  }
  let dropped = 0;
  // Deleting the entry being visited is safe while iterating a Map.
  for (const n of pending.values()) {
    if (!revoked.includes(n.deviceId)) continue;
    pending.delete(n.key);
    dropped += 1;
    console.log(
      `[DEVICE_NOTICE] alert dropped: ${n.deviceId.slice(0, 8)}... is revoked, it is no longer on the account`
    );
  }
  if (dropped > 0) writeStored(account);
  return dropped;
}

/** Records an alert for the bound account unless that device and key were announced before. */
function recordOwnDeviceNotice(notice: OwnDeviceNotice): boolean {
  if (!boundAccount) {
    console.error('[DEVICE_NOTICE] no account bound - new-device alert not recorded');
    return false;
  }
  if (announced.includes(notice.key)) return false;
  announced = [...announced, notice.key].slice(-MAX_ANNOUNCED_DEVICE_KEYS);
  pending.set(notice.key, notice);
  writeStored(boundAccount);
  return true;
}

/**
 * Keeps an event whose evidence the server did not answer for the next delivery - a notice is
 * neither raised without the evidence nor lost for want of it. Bounded; past it the oldest go.
 */
function keepUndecided(event: DeviceEvent): void {
  undecided = [...undecided, event].slice(-MAX_UNDECIDED_DEVICE_EVENTS);
  console.warn('[DEVICE_NOTICE] key age unanswered - the event waits for the next delivery');
}

/**
 * Turns device events into the notices above, one event at a time - a failure costs that event
 * alone and is logged. Owner alerts are claimed in the native ledger (phones) once recorded.
 *
 * @returns whether who is withheld was decided for every event (`settleDeviceEvents`): `false` when
 * the account the events belong to is not the one bound - a history answer then refuses, and their
 * conversations are sealed in that account's record ({@link sealInAccount}).
 */
export async function deliverDeviceEvents(
  handed: DeviceEvent[],
  ctx: DeviceNoticeContext
): Promise<boolean> {
  if (boundAccount !== ctx.ownUserId) {
    sealInAccount(ctx.ownUserId, handed, 'its device events reached no bound account', ctx);
    return false;
  }
  // A GROUP WHOSE EVENTS THE QUEUE DROPPED (`eventsDropped`) has an incomplete record: an entry may
  // be there without what it then added. No history is answered in it - fail closed.
  const delivered: DeviceEvent[] = [];
  for (const event of handed) {
    if (event.eventsDropped !== true) delivered.push(event);
    else sealUnlessKeyGroup(event.groupId, 'device events were dropped', ctx);
  }
  // An empty hand-over with nothing parked is every drain's: nothing to do, nothing to say.
  if (
    delivered.length === 0 &&
    undecided.length === 0 &&
    owedLines.length === 0 &&
    owedUninvited.length === 0
  ) {
    return true;
  }
  // One tree read per conversation per delivery, whatever the number of events (not reactive).
  const trees: Record<string, Promise<string[]>> = {};
  // Read before the retry: a retry that settles or expires every owed line leaves nothing parked,
  // and the stored copy must still lose them.
  const hadOwedLines = owedLines.length > 0;
  await retryOwedLines(ctx, trees);
  // WHO IS WITHHELD IS DECIDED FIRST, ONE EVENT AT A TIME, IN COMMIT ORDER (`historyWithheld.ts`).
  // A drain hands over every commit it merged at once, so an unvouched entry and an Add made by that
  // very device can arrive together: each event is marked against the record as the events before it
  // left it. And it is decided here whether or not the conversation row is loaded - the line waits
  // for the row (`noteUninvitedEntries`), the withholding does not.
  const events: DeviceEvent[] = [];
  const ordered = inCommitOrder(delivered);
  for (const raw of ordered) {
    // AN ACCOUNT SWITCH MID-DELIVERY ends it: these events are the other account's, already taken
    // from its state - what is left of them seals their conversations in that account's record.
    if (boundAccount !== ctx.ownUserId) {
      sealInAccount(
        ctx.ownUserId,
        ordered.slice(events.length),
        'the account changed before its device events were decided',
        ctx
      );
      return false;
    }
    // WHAT AN UNVOUCHED DEVICE ADDS IS UNVOUCHED TOO: marked before anything decides on the event,
    // so the line, the report and the withholding all follow.
    const event = inheritsWithholding(raw) ? { ...raw, addedByUnvouched: true } : raw;
    events.push(event);
    // One event that throws costs itself alone, never the rest of the batch.
    try {
      // A member's Add of a device vouches for it: history withheld from it is answered again.
      noteDeviceAddedByAMember(event.groupId, event.identity, event.addedBy);
      if (withheldOnSight(event, ctx)) {
        await withholdHistoryFrom(
          event.groupId,
          event.identity,
          event.keyFingerprint,
          leafStillIn(ctx, trees)
        );
      }
    } catch (e) {
      // FAIL CLOSED: an event whose withholding was not decided may be an entry - its group answers
      // no history from now on.
      console.error(
        `[HISTORY_WITHHELD] withholding not decided for one device event in ${event.groupId.slice(0, 8)}...:`,
        e
      );
      sealUnlessKeyGroup(event.groupId, 'a device event could not be decided', ctx);
    }
    // A switch DURING this event: what it wrote went to the account now bound, so it is sealed too.
    if (boundAccount !== ctx.ownUserId) {
      sealInAccount(
        ctx.ownUserId,
        ordered.slice(events.length - 1),
        'the account changed while its device events were decided',
        ctx
      );
      return false;
    }
  }
  await noteUninvitedEntries(events, ctx);
  // The events a previous delivery could not decide come first, oldest first.
  const retried = undecided;
  undecided = [];
  const all = [...retried, ...events];
  console.debug(
    `[DEVICE_NOTICE] ${events.length} device event(s) to sort (+${retried.length} undecided)`
  );
  const claimed: string[] = [];
  let ownEnrolled: Promise<number | null | 'unanswered'> | null = null;
  let silent = 0;
  let old = 0;
  for (const event of all) {
    try {
      // WHO is told, before WHERE: the group that admitted the device is not where a line goes
      // (`writeContactLines` asks the rule once per conversation), so it is not asked here.
      const audience = deviceEventAudience(event, {
        ownUserId: ctx.ownUserId,
        ownDeviceId: ctx.ownDeviceId,
        isKeyDistributionGroup: false,
      });
      const key = deviceEventKey(event);
      if (audience === 'none' || key === null) {
        silent++;
        continue;
      }
      if ((audience === 'owner-alert' ? announced : lined).includes(key)) continue;
      if (audience === 'contact-line' && owedLines.some((o) => o.key === key)) continue;
      // THE SERVER'S WORD MAY ONLY SUPPRESS what this device already knows. Once baselined, a key of
      // the account's devices absent from the local record alerts BEFORE and WITHOUT any age lookup
      // (`ownDeviceFingerprints.ts`): a server that lies about the age, or answers 503, cannot
      // silence it or park it as undecided.
      const unknownLocally =
        audience === 'owner-alert' && ownKeyStatus(ctx.ownUserId, key) === 'unknown';
      let alerted = false;
      const raiseOwnerAlert = async (): Promise<void> => {
        alerted = true;
        const deviceId = deviceIdOfLeaf(event.identity);
        const label = await ctx.deviceLabel(deviceId);
        if (recordOwnDeviceNotice({ key, deviceId, at: ctx.now(), label })) {
          console.log(`[DEVICE_NOTICE] a new device was added to this account (${event.trust})`);
          claimed.push(key);
        }
        if (boundAccount === ctx.ownUserId) recordOwnDeviceKeys(ctx.ownUserId, [key]);
      };
      if (unknownLocally) {
        console.warn(
          `[DEVICE_NOTICE] a key of this account this device never kept - alerted without asking the server its age (${event.trust})`
        );
        await raiseOwnerAlert();
      }
      // THE EVIDENCE THAT THE DEVICE IS NEW TO ITS OWNER, not merely new to this device.
      ownEnrolled ??= ctx.ownEnrolledAt();
      const [age, enrolledAt] = await Promise.all([
        ctx.keyAge(
          userIdOfLeaf(event.identity),
          deviceIdOfLeaf(event.identity),
          event.keyFingerprint
        ),
        ownEnrolled,
      ]);
      if (age.kind === 'unanswered' || enrolledAt === 'unanswered') {
        if (alerted) {
          // The alert is raised; only the own-conversations line needs the age, and it is not owed
          // again (the key is announced now), so it is skipped rather than parked.
          console.warn(
            '[DEVICE_NOTICE] key age unanswered - the alert stands, its line is skipped'
          );
        } else {
          keepUndecided(event);
        }
        continue;
      }
      const evidence = { learnedAt: ctx.now(), ownEnrolledAt: enrolledAt };
      // The line is bounded by the window, the owner's alert is not - an own device's line is not
      // written weeks late either (2026-10-31 review).
      const lineIsNew = isNewToItsOwner(age, { ...evidence, ownersAlert: false });
      const alertByAge =
        audience === 'owner-alert' && isNewToItsOwner(age, { ...evidence, ownersAlert: true });
      if (alertByAge && !alerted) await raiseOwnerAlert();
      if (!lineIsNew && !alerted) {
        old++;
        continue;
      }
      if (audience === 'owner-alert') {
        // AND THE SAME LINE AS EVERY MEMBER SEES, in this account's own conversations (owner,
        // 2026-10-31): the account's other devices read "X added a device" where the contacts do.
        if (lineIsNew && !lined.includes(key) && !owedLines.some((o) => o.key === key)) {
          settleContactLine(
            { event, key, since: ctx.now() },
            await writeContactLines(event, key, ctx, trees)
          );
          writeStored(boundAccount);
        }
      } else {
        settleContactLine(
          { event, key, since: ctx.now() },
          await writeContactLines(event, key, ctx, trees)
        );
        writeStored(boundAccount);
      }
    } catch (e) {
      console.error('[DEVICE_NOTICE] one device event not delivered:', e);
    }
  }
  if (silent > 0) console.debug(`[DEVICE_NOTICE] ${silent} event(s) announce nothing`);
  if (old > 0) {
    console.log(`[DEVICE_NOTICE] ${old} device(s) seen for the first time here are not new`);
  }
  if (retried.length > 0 || undecided.length > 0 || hadOwedLines || owedLines.length > 0) {
    writeStored(boundAccount);
  }
  if (claimed.length > 0 && ctx.claimNative) {
    try {
      await ctx.claimNative(claimed);
    } catch (e) {
      // The in-app alert is shown; a push replaying the commit may notify once more.
      console.error('[DEVICE_NOTICE] native ledger claim failed:', e);
    }
  }
  return true;
}

/** The events, stably ordered by epoch - the order their commits were merged in. */
function inCommitOrder(events: readonly DeviceEvent[]): DeviceEvent[] {
  return events
    .map((event, i) => ({ event, i }))
    .sort((a, b) => a.event.epoch - b.event.epoch || a.i - b.i)
    .map(({ event }) => event);
}

/**
 * Whether no history is answered to this event's device from now on: an entry no member made by a
 * device of a member ({@link entersAsUnvouchedDevice}, a mark inherited from its committer included),
 * or a device that changed its own key by its own commit (an id still in the tree, under a key nothing
 * proves - its notice is the key-change one, not a line). Never this device itself, never in a key
 * group this session knows as one.
 */
function withheldOnSight(event: DeviceEvent, ctx: DeviceNoticeContext): boolean {
  if (ctx.isDistributionGroup(event.groupId)) return false;
  if (sameDeviceIdentity(event.identity, `${ctx.ownUserId}:${ctx.ownDeviceId}`)) return false;
  if (entersAsUnvouchedDevice(event)) return true;
  return (
    event.trust === 'key-changed' &&
    event.addedBy !== null &&
    sameDeviceIdentity(event.addedBy, event.identity)
  );
}

/**
 * Seals `groupId` (`sealHistoryIn`) unless it is a community or salon key group, which answers no
 * history to anyone and whose record would only grow.
 */
function sealUnlessKeyGroup(groupId: string, why: string, ctx: DeviceNoticeContext): void {
  if (ctx.isDistributionGroup(groupId)) {
    console.debug(`[HISTORY_WITHHELD] key group ${groupId.slice(0, 8)}... not sealed (${why})`);
    return;
  }
  sealHistoryIn(groupId, why);
}

/**
 * Seals, in `userId`'s record, every conversation `events` name - events taken from that account's
 * state that were not decided, and that no later take will hand over again. Bound or not, the
 * account's next answer there refuses: written through the bound record, or into its stored copy.
 * Key groups are skipped ({@link sealUnlessKeyGroup}).
 */
function sealInAccount(
  userId: string,
  events: DeviceEvent[],
  why: string,
  ctx: DeviceNoticeContext
): void {
  const groups = [
    ...new Set(events.map((e) => e.groupId).filter((g) => !ctx.isDistributionGroup(g))),
  ];
  console.error(
    `[DEVICE_NOTICE] ${events.length} device event(s) of another account not decided (${why}) - ${groups.length} conversation(s) sealed in its record`
  );
  if (groups.length === 0) return;
  if (boundAccount === userId) {
    for (const groupId of groups) sealHistoryIn(groupId, why);
    return;
  }
  const stored = readStored(userId);
  const historySealed = [...new Set([...stored.historySealed, ...groups])];
  try {
    localStorage.setItem(
      ACCOUNT_KEY.deviceNotices(userId),
      JSON.stringify({ ...stored, historySealed })
    );
  } catch (e) {
    console.error(`[HISTORY_WITHHELD] seals of an unbound account not persisted: ${String(e)}`);
  }
}

/**
 * Reads, from the conversation's own tree, whether a device still holds a leaf there - one read per
 * conversation per delivery (`trees`), whatever the number of records checked.
 */
function leafStillIn(
  ctx: DeviceNoticeContext,
  trees: Record<string, Promise<string[]>>
): LeafStillIn {
  return async (groupId, identity) => {
    // A conversation this device no longer holds: its records name nobody it could answer. Only a
    // listing known to describe the state says so - an unfilled one proves nothing, and the tree is
    // read as for any conversation.
    if (!ctx.localGroups().includes(groupId) && ctx.heldGroupsKnown()) return 'group-not-held';
    if (!Object.hasOwn(trees, groupId)) trees[groupId] = ctx.memberIdentities(groupId);
    try {
      return (await trees[groupId]).some((leaf) => sameDeviceIdentity(leaf, identity));
    } catch (e) {
      console.warn(
        `[HISTORY_WITHHELD] tree of ${groupId.slice(0, 8)}... unreadable, its record is kept: ${String(e)}`
      );
      return 'unreadable';
    }
  };
}

/** The dating of a line from its commit, or why it has none (see {@link eventCommitTime}). */
type CommitDating = { timestamp: Date; serverTimestamp: number } | 'settled' | 'parked';

/**
 * WHEN THE EVENT'S COMMIT HAPPENED: the dating options of a line derived from it - or `'settled'`
 * when the server ANSWERED that no date will come (no log row: logged at ERROR; a refusal: this
 * device is no longer a member, or the commit predates its arrival), or `'parked'` when this server
 * does not serve the route (said once by the MLS service; the line stays owed). Throws when the
 * server gave no answer at all, and the caller keeps the line owed: an outage is no answer.
 *
 * THE COMMIT, NEVER THE MERGE. A device learns of an admission when it merges the commit, which may
 * be days later (a phone opened after a week), and a line dated by that merge sat below everything
 * said since. `event.epoch` is the epoch the commit CREATED (or the joined tree's, which the Add commit
 * that a Welcome carries created), so the commit is the log's row at `event.epoch - 1`. That row is the
 * one authority: written once by the commit gate, the same answer on every device, kept across
 * restarts - where the commit frame's own delivery time exists only for a device that drained it live.
 */
async function eventCommitTime(
  event: DeviceEvent,
  ctx: DeviceNoticeContext
): Promise<CommitDating> {
  const short = event.groupId.slice(0, 8);
  const baseEpoch = event.epoch - 1;
  if (!Number.isInteger(baseEpoch) || baseEpoch < 0) {
    console.error(
      `[DEVICE_NOTICE] line REFUSED in ${short}...: epoch ${event.epoch} names no commit - no durable instant dates it, and this device's clock is not one`
    );
    return 'settled';
  }
  const answer = await ctx.commitAcceptedAt(event.groupId, baseEpoch);
  switch (answer.kind) {
    case 'at':
      return { timestamp: new Date(answer.at), serverTimestamp: answer.at };
    case 'none': {
      // The server's reason picks the level: a pruned row is the retention working, a commit not
      // made yet is this device ahead of the server's view, and only a HOLE (or no reason - an older
      // server) is a fault.
      const line = `[DEVICE_NOTICE] line settled UNDATED in ${short}...: the commit log holds no commit at base epoch ${baseEpoch} (${answer.reason ?? 'no reason given'}) - no durable instant dates it, and this device's clock is not one`;
      if (answer.reason === 'pruned') console.log(line);
      else if (answer.reason === 'not-yet') console.warn(line);
      else console.error(line);
      return 'settled';
    }
    case 'refused':
      console.log(
        `[DEVICE_NOTICE] line settled in ${short}...: the server refuses the time of the commit at base epoch ${baseEpoch} (this device left the group, or the commit predates its arrival)`
      );
      return 'settled';
    case 'unserved':
      return 'parked';
  }
}

/** The message id of an uninvited-entry line: one per conversation, device and key. */
function uninvitedLineId(groupId: string, key: string): string {
  return `uninvited-entry:${groupId}:${key}`;
}

/**
 * Whether an event is an entry no member made: a new person's ({@link entersUninvited}), or a
 * never-seen device of a member that admitted itself ({@link entersAsUnvouchedDevice}).
 */
function isSelfAdmittedEntry(event: DeviceEvent): boolean {
  return entersUninvited(event) || entersAsUnvouchedDevice(event);
}

/**
 * Writes, in the conversation itself, every entry no member made among `events` - a NEW PERSON's
 * ({@link entersUninvited}) or a never-seen DEVICE of a member that admitted itself
 * ({@link entersAsUnvouchedDevice}) - and retries the ones owed from an earlier delivery. Every decided
 * entry is reported to the server with its kind (`reportUninvitedEntry`, once per session) - that
 * report is the measurement.
 *
 * Decided on the conversation ROW, loaded or durable, never on `isDistributionGroup`: that set is
 * session-local and may not name a key group yet at start-up, and a key group - where an external
 * commit is how every member enters - never has a row. A row not loaded yet keeps the entry owed,
 * durably, and it is decided and reported when the row is found; a group with no live row is not a
 * conversation and nothing is said.
 */
async function noteUninvitedEntries(
  events: DeviceEvent[],
  ctx: DeviceNoticeContext
): Promise<void> {
  const retried = owedUninvited;
  const fresh = events.filter(isSelfAdmittedEntry);
  if (retried.length === 0 && fresh.length === 0) return;
  owedUninvited = [];
  for (const event of [...retried, ...fresh]) {
    try {
      const decided = await decideUninvitedEntry(event, ctx);
      if (decided === 'not-self-admitted') {
        // AN ENTRY OWED BY AN EARLIER BUILD that this one no longer reads as nobody's: a further
        // device's own-commit entry under a known key, owed as `unvouched-device` before D2/D3
        // (owner, 2026-10-31). It is an added device now, announced by its own notice, so it is
        // dropped here - never re-decided down to a `new-person` accusation of a member.
        console.info(
          `[DEVICE_NOTICE] owed entry of ${event.identity} in ${event.groupId.slice(0, 8)}... (epoch ${event.epoch}) is no longer an entry no member made - dropped`
        );
        continue;
      }
      if (decided === 'not-a-conversation') {
        console.debug(
          `[DEVICE_NOTICE] self-admitted entry in ${event.groupId.slice(0, 8)}... - not a conversation, nothing to say`
        );
        continue;
      }
      if (decided === 'owed') {
        owedUninvited = [...owedUninvited, event].slice(-MAX_OWED_UNINVITED_LINES);
        continue;
      }
      if (decided.kind !== 'new-person' && decided.kind !== 'unvouched-device') {
        reportUninvitedEntry(event, decided.kind, decided.evidence);
        continue;
      }
      // THE TIME FIRST, THEN THE ACCUSATION. The report logs at ERROR, and an entry that stays owed
      // because its commit's time could not be asked (a throw, or a route this server does not
      // serve) is decided again at every drain: asked after the report, it accused once per drain.
      const messageId = uninvitedLineId(event.groupId, deviceEventKey(event) ?? event.identity);
      const present = decided.convo.messages.some((msg) => msg.id === messageId);
      const dating = present ? 'settled' : await eventCommitTime(event, ctx);
      if (dating === 'parked') {
        owedUninvited = [...owedUninvited, event].slice(-MAX_OWED_UNINVITED_LINES);
        continue;
      }
      reportUninvitedEntry(event, decided.kind, decided.evidence);
      if (dating !== 'settled') {
        await writeUninvitedLine(event, decided.kind, messageId, dating, ctx);
      }
    } catch (e) {
      // Nothing is lost - the entry is kept, durably, and decided at the next delivery - so this is
      // a warning: what accuses is the entry itself, once decided (`reportUninvitedEntry`).
      console.warn('[DEVICE_NOTICE] uninvited entry not decided, owed to the next delivery:', e);
      owedUninvited = [...owedUninvited, event].slice(-MAX_OWED_UNINVITED_LINES);
    }
  }
  if (boundAccount) writeStored(boundAccount);
}

type NoticeConversation =
  DeviceNoticeContext['conversations'] extends ReadonlyMap<string, infer C> ? C : never;

/**
 * Whether an entry no member made is said, and as what ({@link UninvitedEntryKind}).
 *
 * A LEGITIMATE REJOIN IS NOT WRITTEN: the other person of a 1:1 conversation (`direct-peer`), or a
 * member coming back whom THIS DEVICE PROVES was a member (`returning`). Both are reported with their
 * kind, so the count still says how often they happen. Anything else is a `new-person` and is
 * written.
 *
 * `returning` IS PROVEN ON THIS DEVICE, NEVER TAKEN FROM THE SERVER (owner, 2026-11-14: the proof is
 * on the device). The proof is `membershipEvidence`: the first epoch at which this device saw the
 * entrant's USER hold a leaf of a tree of this group that it accepted itself - a Welcome or GroupInfo
 * it joined by (signed by a member's leaf), a commit it merged (signed by a member), a tree it held
 * at a load - and that no other member's commit RETIRED since (every leaf of theirs removed by
 * another user: owner, 2026-11-14, "retired is not proven"). Kept per user in the sealed MLS
 * state, so any device of the member, a reinstall
 * included, is the member, and SCOPED TO THE LINEAGE this device holds: a forget or a fresh join of
 * the group starts an empty record, so a sighting from another copy of the group (one the server
 * may have fabricated) never carries over. A sighting BEFORE the entering epoch is `returning`.
 *
 * NO SIGHTING BEFORE THE ENTRY IS `new-person`: NOT PROVEN, and said so - written in the
 * conversation, logged at ERROR, reported with `watchedFromEpoch` (where this device's record of the
 * group starts), so the count separates "this device was not there yet when the person left" from
 * "it watched and never saw them". There is NO FALLBACK to the delivery service's roster: a server
 * that let an outsider in can seat them on the roster it serves, and a verdict it could flip is the
 * one this line exists to keep from it. The failure direction is an accusation of a member the
 * device could not vouch for (noise, measured), never a silent pass.
 *
 * A read of the evidence that fails throws: the entry stays owed to the next delivery rather than
 * being guessed either way.
 *
 * `not-self-admitted`: the event is no longer an entry no member made ({@link isSelfAdmittedEntry}).
 * The predicate is enforced HERE, where the decision is acted on, because an entry retried from the
 * durable owed list was selected by an EARLIER build's predicate - under `1.6.6` a further device's
 * own-commit entry, which D2/D3 make an ordinary added device and which would otherwise fall through
 * to `new-person`.
 */
async function decideUninvitedEntry(
  event: DeviceEvent,
  ctx: DeviceNoticeContext
): Promise<
  | 'owed'
  | 'not-a-conversation'
  | 'not-self-admitted'
  | { kind: UninvitedEntryKind; convo: NoticeConversation; evidence?: MembershipEvidence }
> {
  if (!isSelfAdmittedEntry(event)) return 'not-self-admitted';
  // A key group, when this session already knows it as one: every member enters it this way.
  if (ctx.isDistributionGroup(event.groupId)) return 'not-a-conversation';
  const convo = ctx.conversations.get(event.groupId);
  if (!convo) {
    return (await isLiveStoredConversation(event.groupId, ctx)) ? 'owed' : 'not-a-conversation';
  }
  const type = convo.conversationType ?? 'group';
  if (type === 'channel') return 'not-a-conversation';
  // A member's never-seen device that let itself in: in a 1:1 too - the peer's further device is a
  // member's Add as much as anyone's (`automaticAdmission`).
  // This very device entering is its own join, never an accusation of itself.
  if (entersAsUnvouchedDevice(event)) {
    const self = canonicalIdentity(`${ctx.ownUserId}:${ctx.ownDeviceId}`);
    if (canonicalIdentity(event.identity) === self) return 'not-a-conversation';
    return { kind: 'unvouched-device', convo };
  }
  const userId = canonicalUserId(userIdOfLeaf(event.identity));
  if (type === 'direct' && convo.directPeerId && canonicalUserId(convo.directPeerId) === userId) {
    return { kind: 'direct-peer', convo };
  }
  const evidence = await ctx.membershipEvidence(event.groupId, userId);
  if (evidence.firstSeenEpoch !== null && evidence.firstSeenEpoch < event.epoch) {
    console.info(
      `[DEVICE_NOTICE] self-admitted entry of ${userId.slice(0, 8)}... in ${event.groupId.slice(0, 8)}... (epoch ${event.epoch}): a member - this device saw them at epoch ${evidence.firstSeenEpoch}`
    );
    return { kind: 'returning', convo, evidence };
  }
  // NOT PROVEN, and no fallback. What accuses is the report (`reportUninvitedEntry`, ERROR), which
  // carries where this device's record starts; this line says why the device could not vouch.
  console.warn(
    `[DEVICE_NOTICE] self-admitted entry of ${userId.slice(0, 8)}... in ${event.groupId.slice(0, 8)}... (epoch ${event.epoch}): NOT PROVEN a member on this device - first seen ${evidence.firstSeenEpoch ?? 'never'}, record from epoch ${evidence.watchedFromEpoch ?? 'none'}`
  );
  return { kind: 'new-person', convo, evidence };
}

/** Writes the uninvited-entry line, dated by the commit that let the entrant in. */
async function writeUninvitedLine(
  event: DeviceEvent,
  kind: 'new-person' | 'unvouched-device',
  messageId: string,
  at: { timestamp: Date; serverTimestamp: number },
  ctx: DeviceNoticeContext
): Promise<void> {
  const userId = userIdOfLeaf(event.identity);
  const getName = await ctx.resolveDisplayNames([userId]);
  // The row carries the id and the reader draws the name, so a newcomer unknown NOW is not frozen
  // into it as "Utilisateur inconnu" (`noticeText.ts`).
  await ctx.addMessageToChat(
    'system',
    noticeContent(
      {
        event: kind === 'unvouched-device' ? 'unvouchedDeviceEntry' : 'uninvitedEntry',
        actor: userId,
      },
      getName
    ),
    event.groupId,
    // Device-local: every member's device derives this line from the commit IT observed.
    { isSystem: true, deviceLocal: true, messageId, ...at }
  );
  console.warn(
    `[DEVICE_NOTICE] uninvited-entry line (${kind}) written in ${event.groupId.slice(0, 8)}...`
  );
}

/**
 * Writes the contact line in EVERY 1:1 and group conversation this device shares with the device's
 * owner - wherever the device was first seen, a community key group included, since that is often
 * where a contact's new device shows up first. The audience is asked once per conversation, so a
 * community key group or a salon never gets the line; membership is read from the conversation's
 * own tree (`getGroupMemberIdentities`, the authority on who reads it).
 */
async function writeContactLines(
  event: DeviceEvent,
  key: string,
  ctx: DeviceNoticeContext,
  trees: Record<string, Promise<string[]>>
): Promise<boolean> {
  const userId = userIdOfLeaf(event.identity);
  const held = new Set(ctx.localGroups());
  let getName: ((id: string) => string) | null = null;
  // Asked once, at the first conversation that takes the line: `undefined` not asked yet,
  // `'settled'` answered with no date (nothing written anywhere, nothing owed), `'parked'` the route
  // is not served or `'unasked'` the server gave no answer (every line stays owed).
  let at: CommitDating | 'unasked' | undefined;
  let written = 0;
  let owed = false;
  const holdsContact = async (groupId: string): Promise<boolean | 'unreadable'> => {
    if (!Object.hasOwn(trees, groupId)) trees[groupId] = ctx.memberIdentities(groupId);
    try {
      return (await trees[groupId]).some((leaf) => userIdOfLeaf(leaf) === userId);
    } catch (e) {
      console.warn(
        `[DEVICE_NOTICE] tree of ${groupId.slice(0, 8)}... unreadable, its line stays owed: ${String(e)}`
      );
      return 'unreadable';
    }
  };
  for (const [groupId, convo] of ctx.conversations.entries()) {
    // A channel row is a salon, never a place for the line.
    if ((convo.conversationType ?? 'group') === 'channel') continue;
    const audience = deviceEventAudience(event, {
      ownUserId: ctx.ownUserId,
      ownDeviceId: ctx.ownDeviceId,
      isKeyDistributionGroup: ctx.isDistributionGroup(groupId),
    });
    // The account's own new device gets the line too, in its own private conversations; a key group
    // never does, whoever's device it is.
    if (audience === 'none' || ctx.isDistributionGroup(groupId)) continue;
    const messageId = deviceAddedLineId(groupId, key);
    if (convo.messages.some((msg) => msg.id === messageId)) continue;
    // A row whose group this device does not hold has no tree to say who is in it, and no line.
    if (!held.has(groupId)) continue;
    const holds = await holdsContact(groupId);
    if (holds === 'unreadable') {
      owed = true;
      continue;
    }
    if (!holds) continue;
    if (at === undefined) {
      try {
        at = await eventCommitTime(event, ctx);
      } catch (e) {
        console.warn(
          `[DEVICE_NOTICE] the commit's time could not be asked, the line stays owed: ${String(e)}`
        );
        at = 'unasked';
      }
    }
    if (at === 'unasked' || at === 'parked') {
      owed = true;
      continue;
    }
    // Answered with no date (logged in `eventCommitTime`): asking again could only answer the same,
    // so the line is settled rather than owed.
    if (at === 'settled') return false;
    getName ??= await ctx.resolveDisplayNames([userId]);
    await ctx.addMessageToChat(
      'system',
      m.chat_system_device_added({ user: getName(userId) }),
      groupId,
      { isSystem: true, deviceLocal: true, messageId, ...at }
    );
    written++;
    console.log(`[DEVICE_NOTICE] contact line written in ${groupId.slice(0, 8)}...`);
  }
  // A HELD group with no row loaded yet (the start-up drain may run before the rows load) is a line
  // still owed if its DURABLE row says it is a live conversation and the contact sits in its tree.
  // The durable row, not `isDistributionGroup`: that set is session-local and may not name a key
  // group yet at start-up, and a deleted conversation's lingering state is in no set at all.
  for (const groupId of held) {
    if (ctx.conversations.has(groupId)) continue;
    if (!(await isLiveStoredConversation(groupId, ctx))) continue;
    if ((await holdsContact(groupId)) === false) continue;
    owed = true;
    console.debug(`[DEVICE_NOTICE] ${groupId.slice(0, 8)}... has no row yet - its line stays owed`);
  }
  if (written === 0 && !owed) {
    console.debug('[DEVICE_NOTICE] no 1:1 or group conversation shared with that contact');
  }
  return owed;
}

/**
 * Whether the durable store holds a live (not removed) conversation row for `groupId`. A store that
 * cannot be read establishes nothing, so the group counts as live and its line stays owed - bounded
 * by the contact window like every owed line.
 */
async function isLiveStoredConversation(
  groupId: string,
  ctx: DeviceNoticeContext
): Promise<boolean> {
  try {
    const row = await ctx.storedConversation(groupId);
    if (row === null) {
      console.debug(`[DEVICE_NOTICE] ${groupId.slice(0, 8)}... has no stored row - no line owed`);
      return false;
    }
    return row.lifecycle !== 'removed';
  } catch (e) {
    console.warn(
      `[DEVICE_NOTICE] stored row of ${groupId.slice(0, 8)}... unreadable, its line stays owed: ${String(e)}`
    );
    return true;
  }
}

/**
 * Settles one contact device after a pass of {@link writeContactLines}: LINED for good when no line
 * is owed any more, otherwise kept (durably, bounded) for the next delivery - which every hand-over
 * of the MLS layer is, an empty one included. A line is never marked written before it was.
 */
function settleContactLine(line: OwedLine, owed: boolean): void {
  owedLines = owedLines.filter((o) => o.key !== line.key);
  if (owed) {
    const kept = [...owedLines, line];
    const dropped = kept.length - MAX_UNDECIDED_DEVICE_EVENTS;
    if (dropped > 0) {
      console.warn(
        `[DEVICE_NOTICE] ${dropped} owed contact line(s) dropped unwritten - more than ${MAX_UNDECIDED_DEVICE_EVENTS} are owed`
      );
    }
    owedLines = kept.slice(-MAX_UNDECIDED_DEVICE_EVENTS);
    return;
  }
  lined = [...lined, line.key].slice(-MAX_ANNOUNCED_DEVICE_KEYS);
}

/**
 * Retries the contact lines still owed - no new evidence is asked, the device was decided new
 * already. One owed past the contact window ({@link CONTACT_NEW_DEVICE_WINDOW_MS}) is dropped: the
 * device is no longer new to anyone reading the conversation.
 */
async function retryOwedLines(
  ctx: DeviceNoticeContext,
  trees: Record<string, Promise<string[]>>
): Promise<void> {
  if (owedLines.length === 0) return;
  for (const line of owedLines) {
    try {
      if (ctx.now() - line.since > CONTACT_NEW_DEVICE_WINDOW_MS) {
        owedLines = owedLines.filter((o) => o.key !== line.key);
        console.log(
          '[DEVICE_NOTICE] an owed contact line expired unwritten - the device is not new now'
        );
        continue;
      }
      settleContactLine(line, await writeContactLines(line.event, line.key, ctx, trees));
    } catch (e) {
      console.error('[DEVICE_NOTICE] one owed contact line not retried:', e);
    }
  }
}

/**
 * Records, in the log and nowhere on screen (owner decision 2026-10-30: no banner), every device of
 * THIS account among `identities` that this device refused for a changed key (`refusedDevices.ts`):
 * such a device is never re-added to anything until its owner resets it. It is an anomaly - a key
 * that changed under a device the account owns - so the line is an error, once per device per
 * session. A contact's refused device is skipped: it is not this account's to reset.
 */
export function noteRefusedOwnDevices(
  identities: string[],
  ctx: Pick<DeviceNoticeContext, 'ownUserId'>
): void {
  const own = canonicalUserId(ctx.ownUserId);
  for (const raw of identities) {
    const identity = canonicalIdentity(raw);
    if (identity === null) continue;
    if (userIdOfLeaf(identity) !== own || refusedLogged.has(identity)) continue;
    refusedLogged.add(identity);
    console.error(
      `[DEVICE_NOTICE] one of this account's devices is refused until it is reset (device ${deviceIdOfLeaf(raw)}): its key changed`
    );
  }
}
