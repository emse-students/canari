import type { ConversationKindReading, ConversationKindSpec } from './conversationKind';
import type { DeliveryRefusalReason } from './mlsDeliveryHttp';
import type { SocketTicket } from '$lib/mls-client/socketTicket';
import type { GraineSignatureEngine } from '$lib/crypto/graineV2';
import type { BaseStoreRefusal } from './baseStoreAnswer';
import type { HistorySealEngine } from '$lib/crypto/historySeal';
import type { AuthorVerdict } from '$lib/crypto/messageAuthorship';
import type { DatedKeyPackage } from './keyPackages';
import type { SkippedDevice } from './skippedKeyPackage';
import type { DeviceEvent, DevicePin, KeyPackageVerdict, MembershipEvidence } from './deviceTrust';
import type {
  DeviceKeyPackageAnswer,
  DeviceSignatureKeys,
  UserDeviceEntry,
} from './deviceKeyPackage';
import type { FrameDelivery } from './frameDelivery';
import type { RowOwed } from './rowsOwed';
import type { IncomingDeliveryMeta } from './incomingDelivery';
import type { MlsDecryptSession } from './mlsDecryptSession';
import type { ServerInstant } from './serverInstant';
import type { DistributionScope } from './distributionScope';
import type { EnvelopeSender } from './verifiedSender';
import type { IStorage } from '$lib/db/types';
import type { OwedWelcomeReading } from '$lib/utils/chat/welcomeOwed';
import type {
  AdmitRefusalReason,
  GroupExclusions,
  GroupRosterBatch,
  GroupUserMemberRow,
  GroupRosterAtGeneration,
  JoinDeclineOutcome,
  PendingInvitationRow,
  RefusedAdmit,
  SentFrame,
  WelcomeAddressability,
  RevocationVerdict,
  RevokedLeavesListingWire,
} from './mlsDeliveryApi';

/**
 * What an accepted one-device Add ({@link IMlsService.addMember}, {@link IMlsService.replaceMember})
 * leaves its caller to do.
 *
 * `notAdmitted` is set when the commit gate accepted the commit but did NOT record the device, for a
 * reason that makes its Welcome undeliverable (`whyWelcomeUndeliverable`) - its owner revoked it
 * while the Add was in flight, its identity is an unresolved placeholder (`unresolved_identity`), or
 * a key group refused the person. `welcome` is then ABSENT: the commit merged, the Welcome
 * the merge owed is already discharged, and nothing is to be sent to that device (DEV-3, 2026-10-25).
 */
/**
 * A group call ringing in a group this device was just admitted to, as the server tells it
 * ({@link IMlsService.onCallRing}): ids and flags only, never MLS content or a key.
 */
export type ServerCallRing = {
  groupId: string;
  callId: string;
  callerId: string;
  hasVideo: boolean;
  /** How long the ring still lasts, in ms (the server's answer window left to run). */
  ringTimeoutMs: number;
};
/**
 * The server saying that the ring of a group call is OVER for this device (`call_ring_end`): the
 * relay's own statement that the room is empty, which no participant's hangup could make when the
 * last two left together. Delivered through {@link IMlsService.onCallRing} beside the ring itself;
 * `ended` is the discriminator. Ids and a reason only.
 */
export type ServerCallRingEnd = {
  ended: true;
  callId: string;
  reason: 'room-empty';
};
/** One Welcome the server stored for one device ({@link IMlsService.onWelcomeDelivered}). */
export type DeliveredWelcome = {
  groupId: string;
  userId: string;
  deviceId: string;
  /** The Welcome's bytes - what tells this delivery from a later Welcome to the same device. */
  welcome: Uint8Array;
  /**
   * Whether the server can address the device a history answer, read when it answered the Welcome;
   * `null` when its answer did not say (an older delivery service). The join push reads it.
   */
  addressability: WelcomeAddressability | null;
};

export interface OneDeviceAddResult {
  welcome?: Uint8Array;
  ratchetTree?: Uint8Array;
  notAdmitted?: AdmitRefusalReason;
}
import type { ForkFinding } from './integrityFindings';
import type { CommitInvitation } from './commitSubmission';
import {
  KeystoreKeyUnavailableError,
  KeystorePromptDismissedError,
  KeystoreReadFailedError,
} from './mlsStateLoadError';
import type { OwedInvitationReplanner, UnrecordedInvitationTeller } from './owedInvitations';

export type { FrameDelivery };
export type { DistributionScope };

export type { IncomingDeliveryMeta };

/**
 * What the server did with a `welcome_request` (`POST mls/welcome-request`).
 *
 * - `forwarded`: relayed to ONE online member (`target`), on that member's screen only - nothing
 *   keeps it once that member closes the app, so the requester keeps asking on its cadence.
 * - `stored`: no member was online (`no_peer_online`), so the server kept it for every member's next
 *   connection (`pending_welcome`, `pending_welcome_notify`, 24 h) and woke them by push - drained
 *   to a member's screen at its next connection, and no more durable than a forwarded ask once
 *   there, so the requester keeps asking on its cadence too.
 * - `null`: no answer - a transport failure, a non-2xx, or a body naming neither. Nothing is known
 *   to have been put.
 */
export type WelcomeRequestAnswer =
  | { status: 'forwarded'; target: string }
  | {
      status: 'stored';
      facts?: NoHolderFacts;
      /**
       * Whether the server lets a further device join by itself (D1) - `true` only when it says so.
       * Absent (an older server) or `false` (the door is held shut until every member client reads
       * such an entry as D2/D3 say): the device waits for a member's Add and tries no join.
       */
      selfJoin?: boolean;
    }
  /** The server REFUSED the ask on membership (`DeliveryRefusal`): no seat, so nothing was put. */
  | { status: 'refused'; reason: DeliveryRefusalReason }
  /**
   * The server ANSWERED the ask itself: this device's seat already holds what a member's Add would
   * give it, so no member was asked (the commit gate would refuse that Add, `admit_redundant`).
   * `welcome_queued`: the admission's Welcome is in this device's own mailbox - the drain delivers
   * it. `active`: the seat says this device joined; a device asking anyway has lost the group, so it
   * demotes its own seat AT `seatStamp` - the seat's last write as the server read it - and asks again
   * (`askAMemberToReAddUs`). A seat written since that stamp is not demoted (`SEAT_CHANGED`).
   */
  | { status: 'answered'; cause: 'active' | 'welcome_queued'; seatStamp?: string }
  | null;

/**
 * What became of a device's report of its own seat (`POST mls/invitations/status`), as a value the
 * caller DECIDES on - the report itself never throws.
 *
 * - `reported`: the server wrote the seat.
 * - `refused`: the server ANSWERED no - a 4xx carrying the server's typed refusal `code`
 *   (`NOT_A_MEMBER` with `no_seat`, `kicked`, `not_on_roster`...; `SEAT_CHANGED`). A refusal is an
 *   answer; repeating the same report cannot change it.
 * - `unanswered`: nobody said what became of the seat - a transport failure, a 5xx (the report may or
 *   may not have been written), or a 4xx WITHOUT the server's code: a proxy's 404, a firewall's 403,
 *   a 408 or an unrenewed 401 is somebody else speaking, never the seat's answer. The one outcome a caller holding a Welcome's ACK must NOT
 *   acknowledge on: the commit gate reads an admitted `pending` seat whose Welcome is gone as a lost
 *   Welcome and lets a member re-Add it, so the Welcome stays queued until the report is answered.
 */
export type InvitationReportOutcome =
  | { kind: 'reported' }
  | { kind: 'refused'; status: number; code: string | null; reason: string | null }
  | { kind: 'unanswered'; status: number | null };

/**
 * What a `no_peer_online` answer says about the requester's group, read by the server IN THAT SAME
 * ANSWER (`noHolderFacts`): the stored base's two epochs - `null` when no base was ever published -
 * the requester's own seat, read after the base, and whether a member could still answer
 * (`holders`). Absent when the server could not read them, or told a caller with no admitted seat
 * nothing. The one input of the no-holder banner (`readNoHolder`, D5 of
 * `docs/wiki/protocols/mls-availability-no-holder.md`).
 */
export type NoHolderFacts = {
  base: { baseEpoch: number; activeEpoch: number } | null;
  seat: DistributionSeat;
  /**
   * `liveHolderDevices`: every device but the asking one - the user's own other devices included -
   * with an active row in the group and a KeyPackage published within the server's retention
   * window: a holder who merely did not open the app tonight. `wakeSent`: this very answer woke member phones in the background.
   */
  holders: { liveHolderDevices: number; wakeSent: boolean };
};

/**
 * One device's seat in a key group, served by chat-delivery WITH the group's base and read AFTER it
 * (`GET internal/mls/distribution-groups/:scope/:scopeId?deviceId=`). The order is the guarantee: an
 * Add stores the base for its epoch and its newcomers' `pending` seats in one transaction and holds
 * the add lock until its Welcomes are queued, so a base that carries an Add always comes with that
 * Add's seat (channel-encryption section 20, one door at a time). `addInFlight` is ABSENT when the
 * lock could not be read - unknown, never `false`. A key group has no invitation-link seat, so there
 * is no `awaitingAdmission` here.
 */
export type DistributionSeat =
  | { status: 'none' | 'active' }
  | { status: 'pending'; welcomeQueued: boolean; addInFlight?: boolean };

/**
 * Where a distribution-group GroupInfo is fetched from and published to.
 *
 * INJECTED RATHER THAN IMPORTED, for one reason: this transport is social-service, and the MLS
 * layer must not learn to speak to the communities API. Everything it needs is the pair of calls,
 * keyed by the scope whose roster the group carries - a community, or ONE private salon.
 */
export interface DistributionGroupInfoTransport {
  /**
   * The published base, or null when no client has initialised the MLS group yet.
   *
   * `activeEpoch` travels with it because the two can disagree PERMANENTLY, and only the server
   * knows both: a base behind the group's epoch is refused by the commit gate every time, so a
   * joiner handed one must be able to tell that apart from a fresh base before it builds anything.
   *
   * `seat` is `deviceId`'s own seat, read by the server AFTER the base in the same request - see
   * {@link DistributionSeat}. Absent when the server served none.
   */
  fetch(
    scope: DistributionScope,
    deviceId: string
  ): Promise<{
    groupInfo: string;
    baseEpoch: number;
    activeEpoch: number;
    seat?: DistributionSeat;
  } | null>;
  /**
   * Publishes a committed base. Monotonic on the far side: `stored: false` is a base that was not
   * newer, or a first publish lost to a concurrent one - legitimate outcomes, not errors - unless
   * `refused` names a cause (a base ahead of the group), which the reader must not take for either.
   */
  publish(
    scope: DistributionScope,
    groupInfoBase64: string,
    baseEpoch: number,
    /**
     * The device doing the publishing, which is ALSO how it gets into the group's delivery roster.
     *
     * A distribution group's roster is written by the commit fan-out, where the activating device
     * is the commit SENDER - so the device that CREATES the MLS group, which sends no commit, was
     * never written into it and therefore received nothing on the group it had just made: not the
     * next member's external-join commit, so its epoch never moved and every seed it sealed was
     * unreadable to them, and not their request for the missing seed either, so the repair could
     * not answer. A private salon with two members did not work. Found on prod 2026-08-20.
     */
    deviceId: string
  ): Promise<{ stored: boolean; refused?: BaseStoreRefusal }>;
}

/**
 * Why an external-commit join did not happen - or that it did.
 *
 * A TYPE BECAUSE THE CALLERS DIFFER, and while this was a bare `false` they could not. "Nothing is
 * published yet" is a state to act on (create the group, or ask a peer to Welcome us); "the
 * published base is behind the group's epoch" is a state no caller can act on by retrying, because
 * only a device holding the tree can mint a fresh base; "the server was never reached" says nothing
 * at all and must not retire anything. Flattened together, the loop written for one was taken for
 * all of them - which is how the same doomed commit was resubmitted for twenty minutes on
 * production (2026-08-25).
 */
export type ExternalJoinOutcome =
  /**
   * The group is held. `alreadyHeld` says nothing was built because the group was ALREADY here when
   * the MLS lock was taken - a Welcome installed it while the caller's recovery was on its way - so
   * the caller stands down: the path that installed it owns everything after (review of #2466).
   */
  | {
      joined: true;
      alreadyHeld?: true;
      /**
       * Set only when THIS call's commit was accepted and the tree it was built on held no leaf of
       * this account (`no-leaf-of-user`, on a conversation join that did not pass
       * `asANewPerson: 'ask'` - a 1:1): the epoch that
       * commit created - the entry every member reports as `[UNINVITED_ENTRY]`, which the caller
       * reports too, as the entrant (`reportOwnUninvitedEntry`).
       */
      enteredWithNoLeafAtEpoch?: number;
    }
  /** No base has been published on the group yet - nobody has initialised its MLS group. */
  | { joined: false; reason: 'no_base_published' }
  /**
   * The published base is BEHIND the group's real epoch, so the commit gate refuses anything built
   * on it. Terminal for a joiner: the repair is a republish, which only a holder can perform.
   */
  | { joined: false; reason: 'stale_base'; baseEpoch: number; serverEpoch: number }
  /**
   * The external commit could not be built locally. NEVER because the group is already held: that
   * is `{ joined: true, alreadyHeld: true }`, read under the lock before anything is built.
   */
  | { joined: false; reason: 'build_failed' }
  /**
   * The served base carries ANOTHER conversation kind than the one this device holds for the group
   * (`CONVERSATION_KIND_REWRITE`, mls-core `check_held_kind`): nothing was built or stored. TERMINAL
   * for the heal - no Welcome request, no retry (`kindRewriteRefused.svelte.ts`).
   */
  | { joined: false; reason: 'kind_rewrite' }
  /**
   * The join was NOT attempted: this device's own key package round was running and failed, so the
   * commit gate would refuse the activation (`no_key_package`). The round reported its own cause.
   */
  | { joined: false; reason: 'key_package_round_failed' }
  /**
   * The join was NOT attempted: the server's statement about this device's KeyPackage could not be
   * established (unreadable, or still absent after a round of ours) and no round can change it.
   * Nothing is claimed about membership; the caller's cadence retries.
   */
  | { joined: false; reason: 'own_key_package_unverified' }
  /** The commit gate was never reached. Nothing is claimed about membership. */
  | { joined: false; reason: 'unreachable' }
  /**
   * NOT ATTEMPTED (`asAFurtherDevice: 'ask'`): the served tree holds a leaf of this device's user
   * and none of its own, so the commit would bring in a FURTHER DEVICE OF A MEMBER - an entry every
   * member says as one nobody made. Its door is a member's Add; the caller asks for it.
   */
  | { joined: false; reason: 'further_device' }
  /**
   * NOT ATTEMPTED (`asANewPerson: 'ask'`, a GROUP conversation): the served tree holds no leaf of
   * this device's user, so the commit would be an entry no member made - the one a group's admission
   * rule names `Uninvited`. A new person's door is a member's Add; the caller asks for it and never
   * joins by itself (slice 3 of the admission fix-forward).
   */
  | { joined: false; reason: 'no_leaf_of_user' }
  /**
   * NOT ATTEMPTED (`onlyThisUser: 'ask'`, a group the server labelled "Mes notes"): the served tree
   * holds a leaf that is not this account's, so it is NOT the account's own group whatever its label
   * says. Nothing was built; the caller re-types its row as a group and never retries on the label.
   */
  | { joined: false; reason: 'not_own_tree' }
  /**
   * NOT ATTEMPTED (`welcomeOwed: 'ask'`): the seat served WITH the base this attempt would build on
   * says somebody else's Welcome is this device's door - `welcome-queued` or `add-in-flight`.
   * Building on that base would write this device's leaf a second time over the Add that base
   * carries (channel-encryption section 20).
   */
  | { joined: false; reason: 'welcome_owed'; reading: OwedWelcomeReading }
  /**
   * NOT ATTEMPTED (`welcomeOwed: 'ask'`): the base came WITHOUT a seat this device can read - the
   * server did not serve one, or the add lock could not be read. Not a statement that a Welcome is
   * owed: nothing is known, so no door opens this pass, and the caller's cadence asks again.
   */
  | { joined: false; reason: 'seat_unreadable' }
  /**
   * The server's per-user commit limit refused it (`429`), or still holds from an earlier refusal.
   * Nothing is claimed about membership; nothing else this account commits is accepted for
   * `retryAfterMs`, so a sweep stops there rather than ask group after group.
   */
  | { joined: false; reason: 'rate_limited'; retryAfterMs: number }
  /** The gate refused every bounded attempt; `serverReason` is its own classification. */
  | { joined: false; reason: 'refused'; serverReason: string; serverEpoch?: number };

/** A decrypted frame that arrived on a key-distribution group. */
export interface DistributionFrame {
  /** The roster the group carries - a community, or one private salon of it. */
  scope: DistributionScope;
  /**
   * The community the group belongs to. Carried beside the scope because seeds are stored and
   * mirrored per community whichever group they arrived on, so every consumer needs it and none
   * should have to unpack the union to get it.
   */
  workspaceId: string;
  /** The MLS group it arrived on. */
  groupId: string;
  /** Lower-cased sender user id. */
  sender: string;
  /**
   * The sending DEVICE the delivery envelope names, when it names one - what a seed answer is
   * addressed to (channel-encryption section 23). Self-asserted by the sender, and that is enough
   * for an address: the server delivers only to a `userId:deviceId` that is a live member of the
   * group, so a lie about it reaches nobody else.
   */
  senderDeviceId?: string;
  /** The decrypted payload - a Graine control message, never a chat message. */
  plaintext: Uint8Array;
}

/**
 * What a decrypted distribution-group frame is handed to.
 *
 * A SEAM, deliberately: WP-22 gets these frames out of the conversation pipeline and delivers them
 * somewhere; what a seed offer, a seed request or a history bundle MEANS is WP-30..33. A frame
 * arriving with no handler wired is logged rather than dropped in silence, because that is the one
 * symptom the omission would otherwise have.
 */
export type DistributionFrameHandler = (frame: DistributionFrame) => Promise<void>;

/**
 * Where the key-distribution registry survives a reload - the three `IStorage` calls it needs.
 *
 * Injected rather than imported for the reason {@link DistributionGroupInfoTransport} is: the MLS
 * layer must not learn which store a platform uses, and the store must not learn what a group is.
 */
export type DistributionGroupStore = Pick<
  IStorage,
  'saveDistributionGroup' | 'getDistributionGroups' | 'deleteDistributionGroup'
>;

/**
 * What a key group's catch-up concluded, once it was found BEHIND the server's epoch.
 *
 * - `caught-up`: the missing commits were replayed from the commit log - nothing was lost.
 * - `replay-exhausted`: the log CANNOT supply them (below its floor, or holed) - a PROOF that only a
 *   re-join brings this device back, so it is owed at once rather than after a clock.
 * - `replay-failed`: the attempt failed for a reason that says nothing about the next one; the group
 *   stays in the epoch-gap registry and the sync watchdog owns it.
 */
/**
 * A key group's clean run at its current epoch (`mls-core/src/graine_run.rs`).
 *
 * `epochFingerprint` is a domain-separated hash of the epoch authenticator, never the authenticator
 * itself: it identifies the epoch of THIS group instance, so two instances at the same epoch number
 * never compare equal.
 */
export interface GraineRunReading {
  runId: string;
  epoch: number;
  epochFingerprint: string;
}

export type DistributionGapVerdict = 'caught-up' | 'replay-exhausted' | 'replay-failed' | 'evicted';

/** Told every {@link DistributionGapVerdict}, for the key group it concerns. */
export type DistributionGapListener = (groupId: string, verdict: DistributionGapVerdict) => void;

/** Per-message outcome from a {@link MlsDecryptSession} page decrypt. */
export type MlsBatchProcessResult =
  | {
      ok: true;
      plaintext: Uint8Array | null;
      /**
       * The sender OpenMLS verified (`userId:deviceId`): `null` when unreadable, absent when the
       * path carries none (a stub) or the frame had no plaintext.
       */
      sender?: string | null;
      /**
       * mls-core's verdict on the frame's author proof, beside a plaintext and only with it: absent
       * when the path carries none (a stub) or the frame had no plaintext. Only `verified` lets a
       * proof be recorded (`recordAuthorship`).
       */
      author?: AuthorVerdict;
    }
  | { ok: false; error: string };

/**
 * One decrypted application frame: the plaintext, and mls-core's verdict on the author proof it
 * may end with. The verdict is the ONLY thing that says a proof was checked - see `recordAuthorship`.
 */
export interface DecryptedApplication {
  plaintext: Uint8Array;
  author: AuthorVerdict;
}

/** Options for {@link IMlsService.init}. */
export interface MlsInitOptions {
  /**
   * When true, a saved state that may be a PIN rotated elsewhere (`rotated`, `undecryptable`) is
   * NOT rotated away; {@link SavedStateUnopenedError} is thrown so the caller can offer cross-device
   * PIN recovery (decrypt with the old PIN) before any local history is dropped. It decides ONLY
   * that: a state no PIN can open (`mismatch`, `altered`) is rotated regardless, and a cause that
   * proves nothing (`unknown`, `unreadable_now`, an empty keystore) is never rotated, with or
   * without it ({@link recoveryOfStateLoadFailure}).
   */
  noFreshStart?: boolean;
  /**
   * The PIN just verified server-side, supplied ONLY so a snapshot left behind by a pre-v0.11.0
   * install can be re-sealed under the current device key (Argon2id + salt-prefix envelope ->
   * ChaCha20-Poly1305 + device key). Absent on the biometric and vault paths, where no PIN was
   * typed and therefore no legacy snapshot can be opened.
   *
   * Never used as a key: it is passed straight to the one-shot legacy decrypt and dropped.
   */
  legacyPin?: string;
  /**
   * The saved state exists but was deliberately NOT loaded into the frontend: the native side is
   * to read `mls.bin` itself. **Tauri only**, and meaningless on the web, where the bytes and the
   * MLS client live in the same process.
   *
   * IT EXISTS BECAUSE AN ABSENT `state` ALREADY MEANT SOMETHING, and what it meant was FIRST
   * INSTALL - which fresh-starts, rotating this device's identity and dropping its history. "There
   * is no state" and "the state is on disk, not in this argument" are two different facts, and one
   * missing array cannot carry both; whoever omits the bytes says which one they mean.
   *
   * What it saves is measured: `mls.bin` was 7,8 MB on a real account and crossed the IPC bridge
   * TWICE as a JSON array of per-byte numbers, 29 074 883 characters each way, for bytes that had
   * been read natively three lines earlier and were going straight back.
   */
  stateOnDisk?: boolean;
  /**
   * Biometric mode only, **Tauri only**: read the keystore key WITHOUT a biometric sheet, because
   * the user's unlock cadence is "every 12h" and a prompted unlock happened inside that window.
   * The decision belongs to `biometricCadence.ts`; this flag only carries it to the native side.
   */
  unattendedKeyRead?: boolean;
  /**
   * The device key came from the UNLABELLED vault an older build wrote, so nothing yet says it
   * belongs to the account signing in (`deviceKeyVault.loadDeviceKey`). Such a key is accepted only
   * if it OPENS a saved state whose credential names this account; any other outcome - the state
   * will not open, it opens and names someone else (`mismatch`), or the load fails otherwise -
   * throws {@link VaultOwnerUnprovenError} and changes NOTHING: no rotation, no fresh start, no
   * write. On a phone `mls.bin` is one file per install, so a rotation here is another account's
   * local state overwritten.
   */
  vaultOwnerUnproven?: boolean;
}

/**
 * What refused a vaulted key of unproven owner: `no_state` (nothing on this device to prove the
 * account with - the login checks this before init), `mismatch` (the key OPENED the state and its
 * credential names another account or device: on a phone, the state of the account that signed in
 * before), or `unopenable` (the state did not open under it, or the load failed otherwise).
 */
export type VaultRefusal = 'no_state' | 'mismatch' | 'unopenable';

/**
 * A vaulted device key whose owner was not proven was refused, and nothing local was changed
 * ({@link MlsInitOptions.vaultOwnerUnproven}). The login turns it into the PIN gate.
 */
export class VaultOwnerUnprovenError extends Error {
  readonly refusal: VaultRefusal;

  constructor(refusal: VaultRefusal) {
    super(`vaulted device key refused: its owner is not proven (${refusal})`);
    this.name = 'VaultOwnerUnprovenError';
    this.refusal = refusal;
  }
}

/**
 * A state opened outside `init` (the PIN recovery's `openLocalStateWithKey`) could not be made
 * ready: the groups it holds could not be listed, or the send ratchets could not be reconciled.
 * Nothing was written. A login run on top would read an empty group cache and act on it (a false
 * "partial restore", re-joins of groups held, key-group rows deleted), so the open is REFUSED and
 * the recovery reports a failure the same two PINs retry.
 */
export class LocalStateNotReadyError extends Error {
  constructor(readonly reason: unknown) {
    super(`the opened local state could not be made ready: ${String(reason)}`);
    this.name = 'LocalStateNotReadyError';
  }
}

/** Where a commit of this device stands for a group ({@link IMlsService.ownCommitState}). */
export type OwnCommitState = 'none' | 'in-flight' | 'unresolved';

/** What a commit-log catch-up did ({@link IMlsService.catchUpFromCommitLog}). */
export type CommitLogCatchUp = 'healed' | 'held' | 'still-behind' | 'unreachable';

/**
 * Where the listing of this device's mailbox stands on the current link
 * ({@link IMlsService.mailboxListing}).
 */
export type MailboxListing = 'listed' | 'pending' | 'unlisted';

/**
 * What a pending {@link IMlsService.whenGroupDrained} rejects with when its service is destroyed
 * (sign-out): the group will never be drained by THIS client, and a waiter left pending would hold
 * the account that left in memory until a reload.
 */
export class GroupDrainAbandonedError extends Error {
  constructor(readonly groupId: string) {
    super(`the MLS service ended before key group ${groupId.slice(0, 8)} drained`);
    this.name = 'GroupDrainAbandonedError';
  }
}

/**
 * What a pending drain wait - {@link IMlsService.whenGroupDrained}, {@link IMlsService.whenInitialDrainSettled},
 * and so {@link IMlsService.whenDistributionEpochSettled} - rejects with when a pull ENDED without
 * emptying the mailbox, whatever ended it: a refused page (`PendingPullIncompleteError`), a page of
 * one row that never arrived (`PendingPageNeverArrivedError`), a deadline, a transport failure, any
 * other throw. Only a revoked device's pull settles nothing (its service is wiped next).
 *
 * THE FAILED PULL IS THE PROOF that settles the wait, the way a destroy is
 * ({@link GroupDrainAbandonedError}): the mailbox state is UNKNOWN, and a waiter left pending would
 * wait for whatever next pull happens to come - on a quiet account whose history service answers
 * 502 while the gateway stays up, none may come for hours. Each caller decides what an unknown
 * mailbox means for it, explicitly: decode now, or defer to the next COMPLETE pull by waiting again
 * ({@link untilListedWhole}). A wait registered after the rejection is settled by the NEXT pull's
 * end, whichever way it ends - an event, never a clock.
 *
 * `groupId` is null for the initial drain, which is about the whole mailbox.
 */
export class MailboxListingIncompleteError extends Error {
  constructor(
    readonly groupId: string | null,
    /** What ended the pull, as it said it. For a log line only - never branched on. */
    readonly endedBy: Error
  ) {
    super(
      `the mailbox was not listed whole${groupId ? ` for key group ${groupId.slice(0, 8)}` : ''}: ${endedBy.message}`
    );
    this.name = 'MailboxListingIncompleteError';
  }
}

/**
 * Waits on a drain proof (`wait`), and DEFERS to the next complete pull for as long as pulls end
 * incomplete: each {@link MailboxListingIncompleteError} is said, once, and the wait registered
 * again - for the caller that must not act on a mailbox state it does not know (an epoch verdict,
 * a commit rebuilt on the epoch the queue reached, a request sealed at the group's epoch).
 *
 * Terminates on events only: each round consumes one pull that ended, and a complete one resolves
 * it. Every other rejection ({@link GroupDrainAbandonedError} above all) is the caller's, thrown as
 * itself.
 *
 * @param what Who waits, for the deferral line.
 */
export async function untilListedWhole<T>(wait: () => Promise<T>, what: string): Promise<T> {
  for (;;) {
    try {
      return await wait();
    } catch (e) {
      if (!(e instanceof MailboxListingIncompleteError)) throw e;
      console.info(`[QUEUE] ${what} deferred to the next complete pull - ${e.message}`);
    }
  }
}

/**
 * Thrown by {@link IMlsService.init} when the saved local state did not open under the key in hand
 * and nothing proves it broken: a reason an OLD PIN may still cure (`rotated`, `undecryptable`)
 * under `noFreshStart`, and - WHATEVER the caller passed - a cause that proves nothing about the
 * bytes (`unknown`, `unreadable_now`; {@link recoveryOfStateLoadFailure}). Nothing was written.
 *
 * **IT CARRIES ITS CAUSE AS A TYPE, AND THAT IS WHY IT REPLACED A MESSAGE.** It used to be
 * `new Error('MLS_LOCAL_STATE_UNDECRYPTABLE')`, read back by comparing `reason.message`, and the one
 * marker collapsed every cause into the same screen. Since step 2 framed every save (2026-10-17),
 * `rotated` is a FACT - the header names another key, so the old PIN opens it - while `undecryptable`
 * (a legacy blob, whose bytes say nothing) and `unknown` stay observations, and the login says which.
 * `mismatch` and `altered` never reach it: no PIN opens either, so `init` rotates the device identity
 * instead ({@link StateLoadFailure}).
 */
export class SavedStateUnopenedError extends Error {
  readonly reason: Extract<
    StateLoadFailure,
    'rotated' | 'undecryptable' | 'unreadable_now' | 'unknown'
  >;

  constructor(
    reason: Extract<StateLoadFailure, 'rotated' | 'undecryptable' | 'unreadable_now' | 'unknown'>,
    cause: unknown
  ) {
    super(`the saved MLS state did not open under this key (${reason}) - nothing written`, {
      cause,
    });
    this.name = 'SavedStateUnopenedError';
    this.reason = reason;
  }
}

/**
 * Thrown by {@link IMlsService.init} on a phone whose ONE `mls.bin` is recorded as another
 * account's (`mls.owner`, written by `initialiser_mls` each time a state OPENS for an account), when
 * this account's key did not open it. Nothing was rotated, written or offered for deletion: the
 * gate says another account's messages are here and withholds the reset, which would erase them.
 *
 * Only a RECORD naming someone else proves it. No record (an install older than the record, or a
 * first install) is absence of proof, and the load failure is reported as itself.
 */
export class SavedStateOfAnotherAccountError extends Error {
  constructor(cause: unknown) {
    super("the saved MLS state is recorded as another account's - nothing written", { cause });
    this.name = 'SavedStateOfAnotherAccountError';
  }
}

/**
 * True when an MLS init failed because biometric mode found no key in the platform keystore - a
 * cancelled or refused sheet, or an entry that was never written or was wiped.
 *
 * Reads the TYPE {@link KeystoreKeyUnavailableError}, built at the Tauri boundary from `mls-core`'s
 * `KEYSTORE_KEY_UNAVAILABLE` code field (`mlsStateLoadErrorOf`), so the service and the login flow
 * cannot disagree about it. Both used to match a sentence, then the code inside the message; a text
 * that merely names the code is no longer one.
 */
export function isKeystoreKeyUnavailable(error: unknown): boolean {
  return error instanceof KeystoreKeyUnavailableError;
}

/**
 * True when an MLS init failed because the user dismissed the biometric sheet: the key is in the
 * keystore, it was not read. Read from the TYPE {@link KeystorePromptDismissedError} (the
 * `KEYSTORE_PROMPT_DISMISSED` code field), like {@link isKeystoreKeyUnavailable}.
 */
export function isKeystorePromptDismissed(error: unknown): boolean {
  return error instanceof KeystorePromptDismissedError;
}

/**
 * True when an MLS init failed because the keystore read itself failed (a lockout, a hardware error,
 * a decrypt failure): the key may be there. Read from the TYPE {@link KeystoreReadFailedError}; it is
 * NEVER {@link isKeystoreKeyUnavailable}, which alone may be called an empty keystore.
 */
export function isKeystoreReadFailed(error: unknown): boolean {
  return error instanceof KeystoreReadFailedError;
}

/**
 * True when a native MLS command refused because no manager is installed in this process - never
 * initialised, or ended by `endNativeMlsSession` (a sign-out, an account switch, a failed install, a
 * state reset). Reads the `MLS_MANAGER_ABSENT` code of `state.rs`, the contract that crosses the Tauri
 * boundary, never the sentence after it.
 *
 * **WHY A CODE IN A STRING AND NOT A TYPED ERROR FROM THE BOUNDARY.** Tauri can carry a serialised
 * error object. The `STATE_*` load codes and `KEYSTORE_KEY_UNAVAILABLE` already cross that way (step 1,
 * #2596); this code, `EVICTED:`, `ALREADY_MEMBER:`, `GAP_QUEUED:`, `GAP_DB_INSERT_FAILED:` and
 * `UNRECOVERABLE:` still cross as the leading token of a `Result<_, String>` and move together in a
 * separately reviewed step 2 (81 call sites for this one). Until step 2 is merged the boundary has TWO
 * conventions, on purpose ([backlog](../../../../docs/wiki/backlog.md)); the token is read here and
 * nowhere else, and each caller turns it into a type AT ITS THROW ({@link MlsSessionVacantError}).
 */
export function isMlsManagerAbsent(error: unknown): boolean {
  return isNativeRefusalWithCode(error, 'MLS_MANAGER_ABSENT');
}

/**
 * Whether `error` is a native refusal carrying `code` as its leading token. Tauri rejects an `invoke`
 * with the command's error STRING, the only shape these codes cross in, so anything else is not one:
 * an `Error`'s message is prose and is never read for a code (`serverProse.test.ts`).
 */
function isNativeRefusalWithCode(error: unknown, code: string): boolean {
  return typeof error === 'string' && error.startsWith(`${code}:`);
}

/**
 * True when a native key-package mint or forget failed at its CHECKPOINT - the export, the seal or
 * the write (`MLS_STATE_NOT_WRITTEN` of `state.rs`, read as a code like {@link isMlsManagerAbsent},
 * never the sentence after it). The change was taken back natively. Every other refusal of those
 * commands (no manager, no key, a mint that failed) does not carry it and keeps its own meaning.
 */
export function isMlsStateNotWritten(error: unknown): boolean {
  return isNativeRefusalWithCode(error, 'MLS_STATE_NOT_WRITTEN');
}

/**
 * True when a native checkpoint was REFUSED by the write's compare-and-swap: `mls.bin` was replaced by
 * another writer since the live manager last read or wrote it, so nothing was written and a mint's
 * bundles were taken back (`MLS_STATE_STALE` of `state.rs`, read as a code like
 * {@link isMlsManagerAbsent}, never the sentence after it). The answer is to re-read the file
 * ({@link IMlsService.reloadStateFromDisk}), never to send the same write again.
 */
export function isMlsStateStale(error: unknown): boolean {
  return isNativeRefusalWithCode(error, 'MLS_STATE_STALE');
}

/**
 * Thrown by {@link IMlsService.reloadStateFromDisk} when a resume finds no native MLS session under a
 * signed-in session. The loss is already reported (`reportMlsSessionLost`, which ends the session on
 * this device and reopens it at the PIN gate); the type tells the resume sequence to stop rather than
 * run its later steps on a session that is ending.
 */
/**
 * True when the native resume reload could not OPEN the saved state with this session's key - the
 * key does not decode, or `mls.bin` does not decrypt or parse under it (`MLS_RELOAD_UNREADABLE` of
 * `state.rs`, read as a code like {@link isMlsManagerAbsent}, never the sentence after it). Retrying
 * cannot change that: the session reopens at the PIN gate, which opens the state as the disk holds it.
 */
export function isMlsReloadUnreadable(error: unknown): boolean {
  return /\bMLS_RELOAD_UNREADABLE:/.test(String(error));
}

/**
 * Thrown by {@link IMlsService.reloadStateFromDisk} when the resume reload failed for a reason that
 * may pass (a lock, a read, the bridge). The state was NOT reloaded: the hand-off stays held, so the
 * return stops there with its socket paused and is owed again (a touch, the network back) - never
 * carried on over a warm state the background engines may have overtaken.
 */
export class MlsReloadFailedError extends Error {
  constructor(cause: unknown) {
    super(`the resume reload failed and may pass: ${String(cause).slice(0, 200)}`, { cause });
    this.name = 'MlsReloadFailedError';
  }
}

export class MlsSessionVacantError extends Error {
  constructor(cause: unknown) {
    super('no native MLS session is installed under the signed-in session', { cause });
    this.name = 'MlsSessionVacantError';
  }
}

/**
 * Why a stored MLS state did not load, typed at the one place that reads `mls-core`'s codes:
 * `mismatch` (another device's identity), `rotated` (a framed state whose header names another
 * key: the old PIN opens it), `altered` (a framed state whose header names THE KEY IN HAND and whose
 * tag fails: no PIN opens it), `undecryptable` (a legacy state that did not open - either of the two,
 * and nothing says which), `keystore_unavailable` (biometric mode found no key), `unreadable_now`
 * (the web's WebCrypto refused a v2 state and the deterministic reader did not prove it altered:
 * nothing is known about the bytes, so the state is re-read and never replaced -
 * `MlsStateUnreadableNowError`) and `unknown` (an untyped failure).
 */
export type StateLoadFailure =
  | 'mismatch'
  | 'undecryptable'
  | 'rotated'
  | 'altered'
  | 'keystore_unavailable'
  | 'unreadable_now'
  | 'unknown';

/**
 * True when NO PIN can ever open the state that failed: it opened and names another device
 * (`mismatch`), or its header names the key in hand and its tag fails (`altered`). Both platforms'
 * `init` rotate the device identity for these even under `noFreshStart`, and ONLY for these - every
 * other cause may be a PIN rotated elsewhere, whose history a rotation would destroy (DE7, CORRUPT-2).
 */
export function noPinOpensState(cause: StateLoadFailure): boolean {
  return cause === 'mismatch' || cause === 'altered';
}

/**
 * What `init` does with a saved state that did not load - decided HERE, once, for both platforms:
 * `rotate` the device identity (a write that loses whatever the blob still holds), `pause` at the
 * gate with nothing written ({@link SavedStateUnopenedError}), or `rethrow` the failure as it is.
 *
 * **A DESTRUCTIVE REPAIR IS GATED ON KNOWING THE STATE IS BROKEN, WHATEVER THE CALLER PASSES.**
 * `unknown` (a failure nothing typed), `unreadable_now` (nothing proved about the bytes) and
 * `keystore_unavailable` (no key, so no bytes were even read) never rotate: before 2026-11-01 an
 * `unknown` cause still rotated whenever the caller had not set `noFreshStart`, so the boundary's
 * "nothing will be destroyed" held for one caller's options only. `noFreshStart` now chooses only
 * between rotating and pausing for the two causes that may be a PIN rotated elsewhere (`rotated`,
 * `undecryptable`); the two that no PIN opens ({@link noPinOpensState}) rotate in every case.
 */
export function recoveryOfStateLoadFailure(
  cause: StateLoadFailure,
  savedStateExists: boolean,
  noFreshStart: boolean
): 'rotate' | 'pause' | 'rethrow' {
  // `mismatch` / `altered` with NO saved state cannot happen: both are verdicts on bytes that were
  // read, so a missing state never produces them. The row is kept (behaviour unchanged) and is
  // unreachable by construction.
  if (noPinOpensState(cause)) return 'rotate';
  // No state, no recovery: the failure is not the state's, and it propagates as itself.
  if (!savedStateExists) return 'rethrow';
  // Not a verdict on the state: the login hands the user to the PIN modal.
  if (cause === 'keystore_unavailable') return 'rethrow';
  if (cause === 'unknown' || cause === 'unreadable_now') return 'pause';
  return noFreshStart ? 'pause' : 'rotate';
}

/** The answer of {@link IMlsService.openLocalStateWithKey}: opened, or refused with its cause. */
export type LocalStateOpenResult = { opened: true } | { opened: false; cause: StateLoadFailure };

/**
 * Describes a bulk-ingest window: a span during which many MLS messages are processed at once
 * (a queue drain after reconnect, or a history restore). The same immutable object is replayed
 * at open and close, which guarantees the two ends agree on what to do.
 */
export interface BulkIngestPhase {
  /**
   * Buffer decrypted messages for a single grouped UI flush at close. `true` for a live drain
   * (avoids N reactive updates that cause jank); `false` for a history restore that already
   * appends its messages in one batch.
   */
  readonly bufferUi: boolean;
  /** Show the blocking sync overlay for the duration of the window. */
  readonly showOverlay: boolean;
}

/**
 * Names one open bulk-ingest window: returned by `beginBulkIngest`, handed back to `endBulkIngest`
 * so the close ends THAT window even when another opened after it is still open.
 */
export type BulkIngestHandle = number;

/**
 * Observer of the bulk-ingest window lifecycle. Each `onBulkIngestStart` is paired with exactly
 * one `onBulkIngestEnd` receiving the same {@link BulkIngestPhase}, even when windows nest or
 * overlap.
 */
export interface BulkIngestObserver {
  onBulkIngestStart(phase: BulkIngestPhase): void;
  onBulkIngestEnd(phase: BulkIngestPhase): void | Promise<void>;
  /**
   * ROWS BEFORE RATCHET: stores every row this observer holds in memory for a frame already
   * applied, and keeps the frames applied from now on out of that memory until the returned release
   * is called. Called by `persistCheckpoint` BEFORE it exports the state, which holds those frames'
   * ratchet advance and seen marks: exported first, a kill before the rows were stored lost them for
   * good. Optional - only an observer that holds rows implements it.
   */
  holdRowsForCheckpoint?(): Promise<() => void>;
  /**
   * ROWS BEFORE RATCHET, THE ACK: the queued ids of the frames whose rows this observer has NOT
   * stored - shown and not stored (a write kept after a transient failure, a batch that threw),
   * held in memory and shown nowhere (a decrypted orphan, whose conversation is not in the map), or
   * taken by a store whose write has not landed yet - read once a drain's window closed. An application frame is acknowledged - deleted from the server - only while its
   * id is NOT in this set, so the server keeps the frame of a row that exists only in memory, and
   * only that frame (review of #3851: a page-wide count withheld every ack for one bad row). A row
   * the store refuses for what it is (a poison row) is dropped, never in it. Optional, like the
   * hold above.
   */
  framesLeftUnstored?(): ReadonlySet<string>;
  /**
   * THE CONVERSATION THE READER LEADS HAS NOTHING LEFT IN THE DRAIN ({@link IMlsService.leadGroup}):
   * the scheduler proved its queue empty and no frame of it is in flight, while the window - the
   * whole mailbox's - stays open. An observer holding rows of that group in memory stores and shows
   * them now, instead of at the window's close. Never closes the window; a later frame of the group
   * is held again and stored by the next call or the close. Optional - only a row-holding observer
   * implements it.
   */
  onGroupDrained?(groupId: string): void | Promise<void>;
}

/** Row from `GET /api/mls/users/:id/groups`. */
export type UserGroupRow = {
  groupId: string;
  name: string;
  isGroup: boolean;
  /**
   * `self` for "Mes notes" (server migration 056) - the one fact that tells it from a 1:1 whose
   * peer is unresolved, since both are `isGroup: false` with no peer on the roster. Absent from a
   * server that predates it.
   */
  kind?: string;
  /** Media-service id of the group avatar; null when the group has no custom photo. */
  imageMediaId?: string | null;
  /**
   * When (server time, ms) the picture statement the group row names was made; null for a picture
   * never dated, absent from a server that predates it. A device holding a picture a group frame
   * dated replaces it by the list's public picture only when this is NEWER than its own date.
   */
  imageAt?: number | null;
  /**
   * The id the dated picture statement names, sealed or public (the member-only list, for a device
   * to check a restatement against the server's own statement); null when none or removed.
   */
  imageStatementId?: string | null;
  deletedAt?: string | null;
  /**
   * The instant the group was created, server-side, ISO-8601.
   *
   * IT ANSWERS "IS THERE ANYTHING OLDER TO ASK FOR", which nothing else here can. The scrollback
   * reaches BELOW this device's retention window by asking a member who kept more; a group created
   * INSIDE that window has nothing below it, and everything inside belongs to the reconciliation on
   * connect. The messages alone cannot separate the two, because the oldest message a device holds
   * is always strictly after the group was created - so a first contact looked exactly like a
   * device missing the past, asked, and was told nobody was online to answer.
   *
   * Optional because a client may be talking to a server that predates it, and absence must read as
   * "unknown" - which asks, the safe direction - rather than as "nothing exists".
   */
  createdAt?: string | null;
  /**
   * The server's receive time of the group's newest VISIBLE frame (a message or a group event the
   * members see), ISO-8601 - `null` when none is inside the retention window or this account's seat
   * still awaits admission, absent from a server that predates it (migration 057). It orders the conversation list of a device whose history is
   * behind it (`Conversation.serverLastMessageAt`). No content, no author.
   */
  lastMessageAt?: string | null;
  /**
   * The epoch the group is at, server-side.
   *
   * Carried so a device that HOLDS the tree can see, on the one read it already makes on every
   * connection, that the published external-join base is behind - see {@link baseEpoch}. Optional
   * because a client may be talking to a server that predates it, and a missing pair must read as
   * "nothing known to be stale" rather than as "everything is stale".
   */
  activeEpoch?: number;
  /**
   * The epoch the published external-join base describes, `null` when none has ever been published.
   *
   * `null` IS NOT STALENESS and the two must not be collapsed: no base published means a joiner asks
   * a member for a Welcome and a holder has nothing to repair, while a base BEHIND `activeEpoch` is
   * a group no stateless device can enter until some member republishes. Only a member's commit
   * mints a base, and that publish is a follow-up that can be lost - so the gap is permanent until
   * somebody acts on it, which is what `republishBaseIfStale` is for.
   */
  baseEpoch?: number | null;
  /**
   * THIS device's own seat in the group, as the server holds it - `null` from a server that predates
   * the field (and for a group the device has no row for), which reads as "the server did not say",
   * never as "nothing is owed".
   *
   * It exists for the device that HOLDS the group's tree and never sends: `recoverRosterDisagreement`
   * is entered by a refused send, and a silent reader is refused nothing while every frame the group
   * produces is sealed to a tree its leaf is absent from. The partition is the one
   * {@link DeviceMembershipRow} carries (`welcomeQueued`, `addInFlight`), plus `admitted`: a commit
   * admitted this device and its Welcome is owed, so it is not a seat nothing follows.
   */
  deviceMembership?: {
    status: 'pending' | 'active';
    welcomeQueued: boolean;
    addInFlight: boolean;
    admitted: boolean;
    /** The seat waits for a member's admission (see {@link DeviceMembershipRow}); absent from an older server. */
    awaitingAdmission?: boolean;
  } | null;
  /**
   * The ACCOUNT's seat awaits a member's admission (an invitation link's ask no member has answered),
   * said whether or not this device holds a device row in the group, and never while any device of
   * the person is `active` there (the commit gate's predicate). The ask is the person's, not the device's: a joiner's second device,
   * which holds no row yet, waits for the same member's Add as the first. Absent from an older
   * server, which reads as "the server did not say".
   */
  awaitingAdmission?: boolean;
};

/** Metadata from `GET /api/mls/groups/:id` for recovery checks (`deletedAt` = tombstone). */
export type GroupMeta = {
  groupId: string;
  name?: string;
  isGroup?: boolean;
  deletedAt?: string | null;
  /**
   * The server's clock when it answered (ms), read from the HTTP `Date` header of the delivery
   * service's own answer - a fact the server states, to the second, never this device's clock.
   * Undefined when the answer was not the API's or carried no readable `Date` (a phone app reads it
   * only once the service exposes the header, `main.ts`). What the rename sweep bounds a re-send by
   * (`settleNameSync`): the receivers measure their bound on the server's clock, so only it proves a
   * re-send would still be taken.
   */
  serverNow?: number;
  /**
   * The community whose Graine key-distribution group this is, null on a conversation.
   *
   * THE DISCRIMINATOR A DESTRUCTIVE SWEEP NEEDS, carried from where it is already known. A
   * distribution group holds no `dm_group_members` row by construction, so it can never appear in
   * {@link UserGroupRow} - and a reconciler that reads that list as "every group this device may
   * legitimately hold" destroys it. The `dm_groups` row is the only thing that can tell the two
   * kinds apart, and it says so here rather than leaving every reconciler to infer it.
   */
  distributionWorkspaceId?: string | null;
  /**
   * Set when the group carries a PRIVATE SALON's seeds. The sibling of the field above, and exactly
   * one of the two is ever set - a database CHECK says so.
   *
   * Both are carried because the sweep's question is "is this a conversation", and a salon's group
   * is no more a conversation than a community's. Reading only the first would destroy every
   * private salon's seed carrier on the first sweep that ran before the Graine layer registered it.
   */
  distributionChannelId?: string | null;
  /**
   * `self` when the group is "Mes notes", the account's conversation with itself (server migration
   * 056): no peer to resolve, no one else to admit. Absent from a server that predates it, and
   * `conversation` for every other group.
   */
  kind?: string;
  /**
   * The epoch the group's ratchet tree is really at, server-side.
   *
   * Undefined from a server too old to send it, which is not zero: reading a missing epoch as 0
   * calls every base stale. See `classifyBase` in `$lib/utils/chat/staleBase`, where the same three
   * numbers are turned into a verdict for the OTHER half of this problem - the holder's repair.
   */
  activeEpoch?: number;
  /**
   * The epoch of the published external-join base, `null` when none has ever been published.
   *
   * **THE PAIR IS WHAT SAYS WHETHER A LOCKED-OUT DEVICE HAS ANY REASON TO TRY AGAIN**, and it
   * travels on this read because this read is the first call of every recovery pass. `baseEpoch <
   * activeEpoch` is the stale base: the commit gate accepts equality and nothing else, so until
   * these two numbers converge the join is refused, every time, whoever asks. `null` is NOT
   * staleness - nothing has been lost, and the answer to it is a Welcome.
   */
  baseEpoch?: number | null;
};

/**
 * What the server said about a history solicitation.
 *
 * `noPeerOnline` is the server's own verdict, not an inference: it elects the responder, so it is
 * the only party that knows whether one existed. False therefore covers both "a peer was picked"
 * and "we could not find out", which is why the field names the negative - the caller may act on a
 * definite NO and must never read silence as one.
 */
export type HistoryRequestOutcome = {
  noPeerOnline: boolean;
  /** The member key (`userId:deviceId`) the server elected, when it elected one. */
  target?: string;
  /**
   * How many members were online and skipped ONLY because we had already heard from them.
   *
   * Read together with `noPeerOnline`, and never on its own: `noPeerOnline` with a positive count
   * means *every reachable member has answered you*, which is what ends a coverage chase. The same
   * status with zero means *nobody was there*, which a different edge answers. One status, two
   * facts, separated by evidence rather than by prose. Zero when the server said nothing.
   */
  excludedOnline: number;
  /**
   * Set when the server REFUSED the request on membership - an answer, and NOT an election: nobody
   * was elected and nobody was found absent, so neither `noPeerOnline` nor `target` says anything.
   */
  refused?: DeliveryRefusalReason;
};

/**
 * What the server did with a base-refresh request, as the server itself answers it.
 *
 * **THE ELECTION IS THE SERVER'S, SO THE ANSWER IS TOO** - the same shape as
 * {@link HistoryRequestOutcome} next door, for the same reason. A requester cannot see who is
 * online; the server picks one member and publishes to it, or finds none. Until this type existed
 * that verdict was thrown away at the call site, and a device refused `stale_base` re-asked once a
 * minute for as long as the session lasted. Measured on production
 * 2026-09-12: group `4f87267a` answered `NO_PEER_ONLINE members=1` once a minute for at least
 * twenty-seven consecutive minutes, to a group whose only other member had not connected since
 * 2026-08-03.
 *
 * `noPeerOnline` is true ONLY on an explicit `no_peer_online`. A request that failed to reach the
 * server, or answered something unparseable, proves NOTHING about who is reachable - reading
 * silence as "nobody" would stop a repair on a dropped packet.
 */
export type BaseRefreshOutcome = {
  /** The server looked at the roster and found no member it could publish to, right now. */
  noPeerOnline: boolean;
  /** The member key (`userId:deviceId`) the server elected, when it elected one. */
  target?: string;
  /** With `noPeerOnline` only: the facts read in the same answer ({@link NoHolderFacts}). */
  facts?: NoHolderFacts;
  /**
   * Set when the server REFUSED the request on membership: nobody was elected, so a caller must
   * never read it as "a member is reachable" - see {@link HistoryRequestOutcome.refused}.
   */
  refused?: DeliveryRefusalReason;
};

/**
 * ONE device's membership of ONE group, as the server answers it.
 *
 * NAMED, BECAUSE THREE FILES DECLARED IT INLINE AND A FOURTH HAD TO AGREE WITH ALL OF THEM. The
 * shape was written out in `IMlsService`, `MlsDeliveryApi` and `BaseMlsService`, so adding a field
 * meant editing three copies and the compiler could not say which one a caller was reading.
 *
 * `welcomeQueued` and `addInFlight` ARE THE POINT OF THE TYPE. `status` alone cannot say which kind
 * of `pending` a row is - see `getDeviceMemberships` in
 * `apps/chat-delivery-service/src/controllers/invitations.controller.ts` for the two situations it
 * collapses and what reading it as one cost on production. They are optional so that a row which
 * does not carry them is never read as `false`: every deployed server writes both on a pending row,
 * so `undefined` is an anomaly `readWelcomeOwedFromRow` answers `null` (unanswered, the pass is
 * skipped and accused) - never a licence to serve itself.
 */
export type DeviceMembershipRow = {
  id: string;
  userId: string;
  deviceId: string;
  groupId: string;
  status: string;
  /** A `queued_message` carrying a Welcome exists for this device AND this group. */
  welcomeQueued?: boolean;
  /** Some member holds this group's add lock right now, so an Add really is in flight. */
  addInFlight?: boolean;
  /**
   * The seat came from an invitation link and no member has admitted the person yet: the server
   * refuses them the external-join base and every commit, so the device WAITS for a member's Add
   * (`readWelcomeOwedFromRow` -> `awaiting-admission`). Absent from a server older than the field.
   */
  awaitingAdmission?: boolean;
  /**
   * The epoch at which an accepted commit ADMITTED this device (`DeviceGroupMembership`), so its
   * leaf is in the tree while the row is still `pending`; `null` for a seat no commit has admitted.
   * Read by `requestReAdd` to name an admitted seat it serves itself over - the external commit
   * replaces that leaf (`mls-core/tests/external_join.rs`).
   */
  admittedAtEpoch?: number | null;
};

/**
 * The dismissed-groups read, CLASSIFIED WHERE IT IS MADE (`MlsDeliveryApi.getDismissedGroups`).
 *
 * WHY A TYPE AND NOT `[]` PLUS A WARNING. Discovery starts this read alongside the group list
 * (weak-network audit, 2026-11-10) and consults it only when that list may be believed. A read that
 * warned on its own failure would warn on every dead-link boot about a list nothing was going to
 * read. The read now says WHAT happened, and the one consumer logs it on the branch that uses it: a
 * refusal or an unexpected failure at warn, a transport failure at debug (the link is down, and the
 * group list's own line already says so). Every failure is read as "nothing dismissed" - never purge
 * on a doubt.
 */
export type DismissedGroupsRead =
  | { kind: 'listed'; groupIds: string[] }
  | { kind: 'refused'; status: number }
  | { kind: 'failed'; transport: boolean; error: unknown };

/**
 * The endings feed read (`GET mls/users/:id/ended-groups`), CLASSIFIED WHERE IT IS MADE like
 * {@link DismissedGroupsRead}: never rejects, never logs - the one consumer
 * (`consumeEndedGroupsFeed`) says the failure. `through` is what to acknowledge once the entries
 * are consumed; `pending` is how many server rows the answer covers (0 owes no acknowledgement).
 */
export type EndedGroupsRead =
  | {
      kind: 'listed';
      entries: { groupId: string; reason: 'deleted' | 'excluded' }[];
      through: string;
      more: boolean;
      pending: number;
    }
  | { kind: 'refused'; status: number }
  | { kind: 'failed'; transport: boolean; error: unknown };

/**
 * What publishing this device's external-join base came to ({@link IMlsService.refreshGroupInfo}):
 * whether the server took it, the epoch it was offered under, and - when the server refused it with
 * a cause - that cause, typed. `base-ahead-of-group`: the epoch is above the group's, and the stored
 * base never runs ahead of the group.
 */
export type PublishedBase = {
  stored: boolean;
  baseEpoch: number;
  refused?: BaseStoreRefusal;
};

export interface IMlsService {
  /** Initialises the MLS identity for the given user, decrypting stored state with the device key. */
  init(
    userId: string,
    deviceKeyB64: string,
    state?: Uint8Array,
    opts?: MlsInitOptions
  ): Promise<void>;
  /**
   * Creates a new local MLS group with the given ID. Refused on a follower tab
   * (`FollowerTabCommitError`), whose state is a copy the leader never holds. A CONVERSATION passes
   * its `kind` (signed into the group context once the marker gate is open, ignored while shut); a
   * key group passes none.
   */
  createGroup(groupId: string, kind?: ConversationKindSpec): Promise<void>;
  /**
   * What the SIGNED context of `groupId` says the conversation is (the marker its creator set,
   * `conversationKind.ts`). Throws when this device does not hold the group, like
   * {@link getGroupMemberIdentities}: an absent marker and an absent group are opposite facts.
   */
  getConversationKind(groupId: string): Promise<ConversationKindReading>;
  /**
   * Forgets the conversation kind this device holds for `groupId`: for the EXPLICIT end of a
   * conversation (deleted here, left by us, removed by an announced `memberRemoved`, deleted by a
   * member) and a throwaway group, never for the forget a heal uses nor the eviction path that can
   * be a heal's first half (the held kind is what judges the heal's base). See `dropGroupState`.
   */
  releaseHeldKind(groupId: string): Promise<void>;
  /**
   * Creates the server's group row and enrols this device; `null` = unnamed. `kind: 'self'` creates
   * "Mes notes" (one live per account, else a typed `SelfConversationExistsError`); `replaceUnheld`
   * asks the server to end a live one no other device of the account holds, and write a new one.
   */
  createRemoteGroup(
    name: string | null,
    isGroup?: boolean,
    kind?: 'conversation' | 'self',
    opts?: { replaceUnheld?: boolean }
  ): Promise<string>;
  /**
   * Writes the current MLS state to THIS platform's durable store - the whole checkpoint, and the
   * only call a checkpoint needs.
   *
   * It exists because saving does not mean the same thing on the two platforms. On web
   * `WebMlsService.saveState` RETURNS bytes that still have to be handed to IndexedDB; on native
   * `TauriMlsService.persistState` has already written `mls.bin` before it returns, so handing
   * those bytes back through `save_mls_state` writes the same file, with the same bytes, a second
   * time - and pays a `number[]` IPC marshalling of the whole snapshot to do it, which is the very
   * cost `sauvegarder_mls_et_persister` was written to avoid. Measured on the phone 2026-08-14:
   * 3.7 s per checkpoint, of which 1.7 s was the real save and 2.0 s the duplicate.
   *
   * AND THE SAVE ITSELF IS NO LONGER ON THIS INTERFACE, which is the other half of the same fact.
   * Declaring it here gave the two platforms one return type - web's - so native kept marshalling
   * the whole snapshot back across the bridge for four call sites that all discarded it, long after
   * the duplicate write above had been removed for naming that very cost. This seam is the one
   * every caller wants; the per-platform save is the platform's own business.
   *
   * A caller that has to know which platform it is on in order to persist correctly is a caller
   * that will get it wrong; this is the seam that removes the question.
   *
   * CONCRETE IN `BaseMlsService`, and platforms supply only the write itself (`writeCheckpoint`),
   * because a checkpoint is not just a write: it is also the moment this device may declare how much
   * of its send ratchet is now durable. That count is read before the export and staged INTO the
   * state the write exports (KILL-2), so a restored snapshot always carries the count true of it -
   * see `sendRatchetLedger` and `stateLedgers`.
   */
  persistCheckpoint(): Promise<void>;
  /**
   * ROWS BEFORE RATCHET, THE DECRYPT HALF: marks the row of the application frame about to be
   * decrypted as OWED, waiting first while a checkpoint is taking its export
   * (`RowsOwedLedger.owe`). Call it immediately before the decrypt and settle the returned mark
   * once the row is stored or buffered, or known not to exist - always before awaiting anything that
   * may await a checkpoint, which waits for every mark taken before it.
   */
  oweRow(): Promise<RowOwed>;
  /**
   * ROWS BEFORE RATCHET, THE WALK: registers rows held in memory for frames whose ratchet advance
   * the LIVE state already holds - the archive walk of a session that decrypts in place, which
   * writes its rows once, at its end. Every checkpoint calls `store` after the owed rows settled
   * and before it exports (`holdRowsForExport`), as it asks the bulk-ingest observers for theirs; a
   * `store` that throws refuses the checkpoint at `rows`, and the next one retries it. `store` must
   * be idempotent and await the store only - never a checkpoint, never the network. Returns the
   * unregister, called once the rows are written.
   */
  addRowBuffer(store: () => Promise<void>): () => void;
  /**
   * Reloads the persisted MLS state from disk into the in-memory engine (C2). Android-only:
   * while the app is backgrounded, a native JNI engine (Welcome/send/worker) may advance
   * `mls.bin`; without reloading on resume the warm in-memory state is stale and its next save
   * would clobber that advance (lost-update -> SecretReuse). No-op where there is no background
   * engine (web/desktop). Rejects with {@link MlsSessionVacantError} - and only with it - when no
   * native session is installed any more, or the saved state cannot be opened with this session's
   * key (both reported to `reportMlsSessionLost` first: the session reopens at the PIN gate), and
   * with {@link MlsReloadFailedError} when the reload failed for a reason that may pass. On success it
   * ends the hand-off ({@link releaseHandOff}): the state the background engines left is current.
   */
  reloadStateFromDisk(): Promise<void>;
  /**
   * Hands the MLS state to the background engines (a mobile app leaving the screen): every MLS
   * operation in flight settles - a send's encrypt, a frame's decrypt, a commit, a join - and every
   * later one is PARKED until {@link releaseHandOff}. Idempotent. Taken by the leave BEFORE its
   * checkpoint, so the export holds every advance this client made and none follows it.
   */
  holdForHandOff(): Promise<void>;
  /**
   * The leave CLOSES the export it took under the hold, whether its checkpoint wrote, had nothing to
   * write or failed, BEFORE it releases the native guard: from then until the reload no page write
   * reaches the state (a checkpoint asked meanwhile is refused as not written and owed). A no-op when
   * no hand-off is held.
   */
  closeHandOffExport(): Promise<void>;
  /**
   * Ends {@link holdForHandOff}; a no-op when nothing is held. The resume reload ends it once the
   * state is reloaded, and a destroyed client ends it too. `why` goes to the log line.
   */
  releaseHandOff(why: string): void;
  /**
   * Returns the at-rest key this session actually initialised with, base64-encoded, or `null`
   * where the caller already holds it. Only the Tauri biometric path answers: it calls
   * {@link init} with an empty key and lets the native side resolve it from the platform
   * keystore, so the frontend - which encrypts every locally stored message with that same key -
   * ends up without it unless it asks.
   */
  resolveSessionDeviceKey(): Promise<string | null>;
  /**
   * Re-encrypts the in-memory MLS state with a new device key and persists it.
   * Must be called after the user successfully changes their PIN on the server,
   * so the stored state remains decryptable on the next login.
   */
  changeDeviceKey(newDeviceKeyB64: string): Promise<void>;
  /**
   * Forgot-PIN-elsewhere recovery: opens this device's local state with the OLD key
   * (non-destructively, nothing written) and marks the client initialised so a following login
   * reuses it. A refusal carries its typed cause: only `undecryptable` / `rotated` prove the old PIN
   * wrong; the others would refuse every PIN, so a caller must not word them as one.
   * The re-seal is a later {@link changeDeviceKey}.
   */
  openLocalStateWithKey(
    userId: string,
    deviceKeyB64: string,
    state: Uint8Array
  ): Promise<LocalStateOpenResult>;
  /**
   * Points the unattended unlock (platform keystore: biometrics, background push) at a new device
   * key, awaited. A no-op on web. Rejects when the keystore refused the write; resolves `true` when
   * an entry was written, `false` when there is no keystore (nothing moved).
   */
  pointUnattendedUnlockAt(newDeviceKeyB64: string): Promise<boolean>;
  /**
   * Generates a fresh MLS KeyPackage for this device, signed with the device-key-encrypted identity
   * key, and publishes it. A call made while a round is in flight JOINS that round (one round at a
   * time); `fresh` queues a new round behind it instead, for a caller that needs a round starting
   * after something it already did.
   */
  generateKeyPackage(deviceKeyB64: string, opts?: { fresh?: boolean }): Promise<DatedKeyPackage>;
  /**
   * Purges the published KeyPackages (static fallback + one-time pool) and republishes
   * fresh ones from the current local keystore.
   *
   * Call this when we detect that our server-side KeyPackages no longer match our local
   * private keys (`NoMatchingKeyPackage` error while processing a Welcome): without it, the
   * inviter keeps re-adding in a loop with the same orphaned KeyPackage.
   */
  republishKeyMaterial(deviceKeyB64: string): Promise<boolean>;
  /**
   * Proactive reconciliation: lists the one-time prekeys published on the server, validates
   * locally which ones we still hold a private key for, and purges the orphaned ones from the
   * server (private key lost after a state reset/restore).
   *
   * Prevents a peer from consuming a KeyPackage we cannot honour - the cause of the
   * `NoMatchingKeyPackage` loop - instead of waiting for the failure. Best-effort, designed
   * to run in the background on connect.
   */
  reconcilePublishedKeyPackages(): Promise<void>;
  /**
   * Adds one device to a group via a STAGED MLS Add commit (C7-A unified regime): stages the
   * commit under the MLS lock, validates it server-side, merges on accept / rolls back on reject
   * (throws), broadcasts the commit, and returns the Welcome + post-merge ratchet tree for the
   * caller to deliver to the new device. `excludeDeviceIds` are skipped in the commit broadcast
   * (typically the inviter self and the invitee).
   *
   * The package is checked against `userId:deviceId`, the device it was fetched for, and against
   * the signature key pinned for that device on first sight; either refusal throws a
   * `DeviceTrustRefusedError` before anything is staged (`deviceTrust.ts`).
   */
  addMember(
    groupId: string,
    device: { keyPackage: Uint8Array; userId: string; deviceId: string },
    excludeDeviceIds?: string[]
  ): Promise<OneDeviceAddResult>;
  /**
   * {@link addMember} for a device whose leaf is STILL in the tree: removes that leaf and adds the
   * device back in ONE commit, so no epoch has the user out of the tree (no departure, see
   * {@link removalEpochs}). Same vetting, same typed refusal, same transaction.
   */
  replaceMember(
    groupId: string,
    device: { keyPackage: Uint8Array; userId: string; deviceId: string },
    excludeDeviceIds?: string[]
  ): Promise<OneDeviceAddResult>;
  /**
   * Whether a package may be added as `userId:deviceId`, staging nothing - the same check the Add
   * runs in Rust, taken BEFORE a destructive step (the removal of a stale leaf it would replace).
   */
  vetKeyPackage(
    keyPackage: Uint8Array,
    userId: string,
    deviceId: string
  ): Promise<KeyPackageVerdict>;
  /**
   * The identity (`userId:deviceId`) of the leaf of `groupId` carrying `keyPackage`'s signature
   * key, or `null` when no leaf does. Asked after an Add refused as a DUPLICATE SIGNATURE KEY: the
   * refusal says the key is in the tree, not whose leaf holds it, and assuming it is the identity
   * the package was fetched for would vouch for, or replace, a device on another device's key.
   * Throws for a group this device does not hold or a package it cannot read.
   */
  leafHoldingKeyOf(groupId: string, keyPackage: Uint8Array): Promise<string | null>;
  /**
   * The new devices (first sight or a changed key) recorded from merged signed commits since the
   * last call, oldest first; taking them forgets them. The new-device notices take them through
   * `setDeviceEventConsumer`.
   */
  takeDeviceEvents(): Promise<DeviceEvent[]>;
  /**
   * Registers who device events are handed to - after each drain, after this device's own Adds,
   * and once at registration for what the state already holds - or removes it with `null`. The
   * new-device notices (`deviceNotices.svelte.ts`) are the one consumer.
   */
  setDeviceEventConsumer(consumer: ((events: DeviceEvent[]) => Promise<boolean>) | null): void;
  /**
   * Hands every device event already merged to the consumer and resolves once it has decided them,
   * after any hand-over still running. A history answer awaits it before reading who is withheld
   * (`historyWithheld.ts`): the drain's own hand-over is not awaited by anything, so an answer
   * scheduled in the same drain as an entry would otherwise read the record before it exists.
   *
   * @returns whether the events were decided: `false` when no consumer is registered, the take
   * failed, or the consumer failed or could not decide them - and an answer then refuses.
   */
  settleDeviceEvents(why: string): Promise<boolean>;
  /**
   * The pin of `userId:deviceId` - the signature keys this device has seen for it in a signed tree
   * it merged or joined (`DevicePin`) - or `null` for a device it never saw: THE SINGLE SOURCE OF
   * TRUST for "a key this device has seen", for any verifier of a device-key signature, since a key
   * the server published alone proves nothing against the server. `null`, and a contradiction with
   * an `anchored: false` pin, mean UNVERIFIED, never FORGED. See `BaseMlsService.pinnedSignatureKeys`.
   */
  pinnedSignatureKeys(userId: string, deviceId: string): Promise<DevicePin | null>;
  /**
   * The epochs at which this device saw `userId` leave `groupId`'s tree (its last leaf removed by a
   * merged commit, live or caught up), oldest first. Per USER, and only commits this device merged.
   * Empty means NOT SEEN, never "never happened". Never user-visible. See
   * `BaseMlsService.removalEpochs`.
   */
  removalEpochs(groupId: string, userId: string): Promise<number[]>;
  /**
   * What this device can prove, ALONE, about `userId` having been a member of `groupId`: the first
   * epoch it saw the user hold a leaf of a tree it accepted, and the first epoch its record covers
   * (`MembershipEvidence`). Per USER, kept in the sealed state, never asked of the server. See
   * `BaseMlsService.membershipEvidence`.
   */
  membershipEvidence(groupId: string, userId: string): Promise<MembershipEvidence>;
  /**
   * Adds multiple devices to a group in a single STAGED MLS commit (C7-A unified regime): stages
   * the commit, validates server-side, merges on accept / rolls back on reject (throws), broadcasts
   * the commit (skipping `excludeDeviceIds`), and returns the Welcome + post-merge ratchet tree.
   * Devices already present in the group (e.g. a "ghost" member from a prior add whose
   * Welcome/commit failed to deliver) are silently skipped: `addedDeviceIds` may be a strict
   * subset of the input. If *every* device in the batch is already a member, the call rejects
   * with an error whose message contains `ALREADY_MEMBER` - callers should detect this and
   * recover (e.g. remove then re-add the affected user) instead of surfacing a raw crypto error.
   * Devices dropped because their KeyPackage was **invalid/undeserializable** (expired, wrong
   * ciphersuite, lost private key, corrupted bytes) are reported in `skipped` WITH a typed reason
   * (`SkippedKeyPackageReason`, classified in Rust) so the caller can surface a non-silent member
   * loss and say why instead of letting them disappear. [[C5]] A package whose credential does
   * not name `userId:deviceId`, or carries a key other than the one pinned for that device, is one
   * of those skips (`identity-mismatch`, `signature-key-changed`).
   *
   * `notAdmitted` names the devices the commit added to the tree that the commit gate did NOT record,
   * for a reason that makes their Welcome undeliverable (a device revoked while the Add was in
   * flight): they are NOT in `addedDeviceIds`, so a caller welcoming `addedDeviceIds` sends them none.
   */
  addMembersBulk(
    groupId: string,
    devices: Array<{ keyPackage: Uint8Array; deviceId: string; userId: string }>,
    excludeDeviceIds?: string[],
    /**
     * Set by a MEMBER'S INVITATION only: written into the commit's intent, so a kept commit that
     * does not land is re-planned rather than lost (`CommitIntent.invitation`).
     */
    invitation?: CommitInvitation,
    /**
     * Runs UNDER THE MLS LOCK, right before the stage, on the tree the commit is built on: a premise
     * a commit applied after the caller's own check could break is checked here, where nothing can
     * apply one in between. Throwing stages nothing.
     */
    beforeStage?: () => Promise<void>
  ): Promise<{
    welcome?: Uint8Array;
    ratchetTree?: Uint8Array;
    addedDeviceIds: string[];
    skipped: SkippedDevice[];
    notAdmitted: RefusedAdmit[];
  }>;
  /** Processes an incoming MLS Welcome message and returns the resulting group ID. */
  processWelcome(welcomeBytes: Uint8Array, ratchetTreeBytes?: Uint8Array): Promise<string>;
  /**
   * Encrypts an application message for the group and delivers it via the delivery service.
   *
   * `delivery` declares both whether the frame notifies and whether it is appended to the group's
   * shared log; the server sees only ciphertext and cannot work either out. Defaults to
   * {@link DELIVERY.visible}.
   */
  sendMessage(
    groupId: string,
    messageBytes: Uint8Array,
    messageId?: string,
    delivery?: FrameDelivery
  ): Promise<SentFrame>;
  /**
   * Decrypts and processes an incoming MLS message for the group, returning the plaintext with
   * mls-core's author-proof verdict, or null for a commit or a proposal.
   *
   * `envelope` is the sender the delivery server named for this frame. When given, it is checked
   * against the sender OpenMLS verified, and a disagreement throws a `SenderMismatchError`: the
   * frame is decrypted and consumed, and nothing of it is shown (channel-encryption section 21.1,
   * WP-G2-1b).
   *
   * `keepAs` (a `kept-frame:` ledger key, `keptKeyGroupFrames.ts`) keeps an application message's
   * plaintext in the MLS state IN THE SAME MUTATION that spends its generation, and mirrors it into
   * the document's ledger view - the key-group route's crash guarantee (mls-desync-prevention
   * section 11). A sender mismatch throws after the plaintext was kept; the caller forgets it.
   */
  processIncomingMessage(
    groupId: string,
    messageBytes: Uint8Array,
    envelope?: EnvelopeSender,
    keepAs?: string
  ): Promise<DecryptedApplication | null>;
  /**
   * Decrypts a page of ciphertexts in ratchet order with a single WASM crossing when available.
   * Per-message failures are returned in the result vector instead of aborting the batch.
   */
  processIncomingMessagesBatch?(
    groupId: string,
    messages: Uint8Array[]
  ): Promise<MlsBatchProcessResult[]>;
  /**
   * Opens a paged decrypt session for one group's history catch-up (ratchet order preserved).
   * Web runs it off-thread via a persistent worker; Tauri / disabled-worker decrypt sequentially
   * on the live client. The caller feeds pages then calls {@link MlsDecryptSession.finish}.
   */
  createDecryptSession(groupId: string): Promise<MlsDecryptSession>;
  /**
   * Runs `fn` while holding the global MLS client mutex, so callers that interleave network
   * I/O with WASM operations (e.g. the Welcome handler) can keep their WASM critical section
   * exclusive without holding the lock across their network preamble.
   */
  runUnderMlsLock<T>(fn: () => Promise<T>): Promise<T>;

  /**
   * Gives back a commit's loan the inbound frame being applied holds, before applying it
   * (`MlsPerGroupScheduler.returnBorrowedMlsLock`). Only the live inbound handler calls it.
   */
  returnBorrowedMlsLock(why: string): void;
  /**
   * Holds the global MLS mutex for `groupId` through `fn`, request included: a READ of the group's
   * local state and a server request decided by it run as ONE hold, so nothing exclusive of the
   * mutex - a Welcome install above all - lands between the read and the request's answer.
   *
   * The hold is the commit's (`runCommitUnderMlsLock`): `groupId`'s frames are held back, and the
   * request runs through `lend`, which lends the mutex to frames of OTHER groups while it is on the
   * network (`lendMlsLockWhile`), so no other conversation waits for it. The request passed to
   * `lend` MUST be bounded by a deadline, and must await nothing that needs the mutex.
   */
  runUnderGroupHold<T>(
    groupId: string,
    fn: (lend: <R>(request: () => Promise<R>) => Promise<R>) => Promise<T>
  ): Promise<T>;
  /** Exports a derived secret from a group's epoch key material using the given label and context. */
  exportSecret(
    groupId: string,
    label: string,
    context: Uint8Array,
    keyLen: number
  ): Promise<Uint8Array>;
  /**
   * {@link exportSecret} plus the epoch the secret was exported AT, read from the same group state
   * in the same step (WASM: one call; native: one command under one lock). A group call key's id is
   * derived from this epoch: `getEpoch` is a different question, a cache on native that a commit can
   * overtake between two reads.
   */
  exportSecretAtEpoch(
    groupId: string,
    label: string,
    context: Uint8Array,
    keyLen: number
  ): Promise<{ secret: Uint8Array; epoch: number }>;

  // Networking
  /**
   * Opens a WebSocket connection to the chat gateway under this device's current id, queued behind
   * any open in flight. The caller fetches the token, so a refused refresh is the caller's
   * `SessionExpiredError` and never an unauthenticated open (Tauri, proxies and ITP need it in the URL).
   * `fence` is {@link socketFence}, read BEFORE that token fetch: a pause landing during the fetch
   * makes the open settle as `GatewayOpenAbandonedError`, opening nothing. `ticket`, when the caller
   * minted one ({@link SocketTicket}), is sent in the URL instead of the token if it still fits the
   * device the open runs under; the token stays the primary path until the version floor covers tickets.
   */
  connect(token: string, fence: number, ticket?: SocketTicket): Promise<void>;
  /** The socket fence a caller of {@link connect} reads before its token fetch; moved by every pause. */
  socketFence(): number;
  /**
   * Resolves once every socket open queued so far has run - including the reopen a device identity
   * rotation queues - and rejects with the last one's own failure. The post-connect half of a
   * connection waits here so it runs on the socket that carries this device's CURRENT id.
   */
  gatewaySocketSettled(): Promise<void>;
  /**
   * Declares this client able to interpret an inbound frame, and replays everything the socket
   * collected before it was.
   *
   * THE SOCKET IS ALLOWED TO OPEN BEFORE THE MLS STATE IS LOADED - the handshake needs a device id
   * and a token and nothing else - so every frame that arrives in that window is HELD in arrival
   * order rather than routed into a client that cannot decrypt it. This call is what ends the
   * window, and the login is the only caller that can honestly make it: it is the only place that
   * knows both the MLS client and the inbound pipeline exist. Awaiting it matters, because a
   * Welcome and the Commit behind it may only be processed in the order they arrived.
   *
   * Idempotent, and silent when nothing was held.
   *
   * While {@link holdInboundUntilRowsSeeded} is armed it only records that the client is ready: the
   * held frames are replayed when the restore seeds the conversation rows, not here.
   */
  markInboundReady(): Promise<void>;
  /**
   * Arms the cold start's third precondition: no inbound frame is handled, and no pull is issued,
   * before the restore has seeded the conversation rows ({@link notifyConversationRowsSeeded}).
   * Every {@link fetchPendingMessages} asked meanwhile, by any caller, joins the ONE boot pull the
   * seeding issues - so none of them may be awaited ahead of the restore.
   *
   * A frame of a group this device holds, handled while its row does not exist yet, is refused
   * `absent-conversation` and fetched again once the row exists - a race that heals at every cold
   * start, which is still a defect. The login arms this before the gateway handshake starts and
   * ends it with {@link endRowSeedingHold} once its restore has returned.
   */
  holdInboundUntilRowsSeeded(): void;
  /**
   * The login's own end of {@link holdInboundUntilRowsSeeded}, called once its restore returned or
   * threw. Silent when the seeding already released the hold - every ordinary boot. Otherwise the
   * restore ended without seeding a row (it threw before, or ran against another client) and this
   * releases what was held, at a level that accuses: the rows the frames wait for are not coming.
   */
  endRowSeedingHold(): void;
  /** True when the live gateway WebSocket is open (used for reconnect watchdog). */
  isWsOpen(): boolean;
  /**
   * The roster of the given user's active devices, CLAIMING NOTHING: for a caller that needs the
   * ids, a count or the names. Throws on transport/HTTP failure; `[]` only when the user genuinely
   * has no active device. Simultaneous askers share one request.
   */
  listUserDevices(userId: string): Promise<UserDeviceEntry[]>;
  /**
   * CLAIMS one KeyPackage from every active device of the given user, for an adder about to add
   * every one of them - a caller that only reads the roster asks {@link listUserDevices}. Never
   * shared between callers: two adders on one package would build two Welcomes on it. Throws on
   * transport/HTTP failure; `[]` only when the user genuinely has no active device.
   */
  fetchUserDevices(userId: string): Promise<
    Array<{
      keyPackage: Uint8Array;
      deviceId: string;
      /** The `userId` asked for, carried so an Add can check each package names this device. */
      userId: string;
      deviceName?: string;
      deviceOs?: string;
      deviceAppVersion?: string;
      /** The "Mes notes" capability its build stated (`SELF_CONVERSATION_VERSION`), 0 if none. */
      selfConversationVersion: number;
    }>
  >;
  /**
   * Fetches one device's KeyPackage when it is missing from {@link fetchUserDevices} (e.g. 30-day
   * list filter).
   *
   * NEVER `null`: a 404 and an unreachable server are different facts and exactly one of them says
   * anything about the device. See {@link DeviceKeyPackageAnswer}.
   */
  fetchDeviceKeyPackage(userId: string, deviceId: string): Promise<DeviceKeyPackageAnswer>;
  /** Every signature key the device published (`GET ./signature-keys`), for a v2 endorsement. */
  fetchDeviceSignatureKeys(userId: string, deviceId: string): Promise<DeviceSignatureKeys>;
  /** Uploads a single KeyPackage to the server so other devices can invite this one. */
  publishKeyPackage(keyPackage: DatedKeyPackage): Promise<void>;
  /** Bulk-upload multiple one-time prekeys to the server pool. */
  publishKeyPackages(packages: DatedKeyPackage[]): Promise<void>;
  /** Delivers a Welcome message to ONE device of the target user via the delivery service. */
  sendWelcome(
    welcomeBytes: Uint8Array,
    targetUserId: string,
    groupId: string,
    targetDeviceId: string,
    ratchetTreeBytes?: Uint8Array
  ): Promise<void>;
  /** Returns the current MLS epoch number for a group (needed for epoch-gating). */
  getEpoch(groupId: string): number;
  /** Registers a user as a member of a group on the delivery service (server-side membership tracking). */
  registerMember(groupId: string, userId: string): Promise<void>;
  /** Acquires a distributed Redis lock to prevent concurrent MLS commits on the same group.
   *  Returns true if acquired, false if another device already holds the lock. */
  acquireAddLock(groupId: string): Promise<boolean>;
  /**
   * {@link acquireAddLock} naming WHY a refusal happened: `held` - the server answered that another
   * device holds the lock; `unanswered` - a transport error or a non-2xx answer, which says nothing
   * about anyone else.
   *
   * `oweIfHeld`: a member's first invitation, asked for only when the server answered `held`. The
   * invitation it returns is RECORDED as owed (`owedInvitations.ts`, at this group's current epoch)
   * before the refusal arms its wake, and the answer is `owed`: it is re-planned by the events that
   * end another device's lock - the server-stated end of the lock, a commit applied in the group, the
   * next connection - exactly as a lost invitation waiting on `add-lock` is. `null` (its roster
   * baseline unreadable) records nothing, and the answer stays `held`.
   */
  acquireAddLockAnswer(
    groupId: string,
    oweIfHeld?: () => Promise<CommitInvitation | null>
  ): Promise<'taken' | 'held' | 'owed' | 'unanswered'>;
  /** Releases the lock acquired via acquireAddLock. */
  releaseAddLock(groupId: string): Promise<void>;
  /**
   * Renews the add lock this device holds on `groupId` to a full lifetime - sent at each rebuild of
   * a lost commit race, so a long chain of rebuilds never outlives the lock a single Add was sized
   * for. `not-held`: this device holds none (nothing sent); `lost`: the server answered that the
   * acquisition expired or was retaken (the commit path's epoch check is still the fence);
   * `unanswered`: no answer, which says nothing about the lock.
   */
  renewAddLock(groupId: string): Promise<'renewed' | 'not-held' | 'lost' | 'unanswered'>;
  /**
   * Fetches one Redis Stream history page for a group, optionally starting after a given stream
   * entry ID. Pass the first page's `head` back as `until` to keep the walk bounded to the rows
   * that existed when it started - see {@link import('./historyTypes').HistoryPage}.
   */
  fetchHistory(
    groupId: string,
    afterStreamId?: string,
    /** Optional page size override (server clamps). */
    limit?: number,
    /** Inclusive upper bound: the `head` returned by the first page of this walk. */
    until?: string
  ): Promise<import('./historyTypes').HistoryPage>;
  /**
   * Fetches the first page of history for multiple groups in one HTTP round-trip.
   * Groups the caller cannot read return an empty page; a chunk the server refuses is left out.
   *
   * @throws a transport failure (`isTransportFailure`) when a chunk got no answer: the server is
   *   unreachable, so the caller stops its catch-up rather than asking each group on its own
   */
  fetchHistoryBatch?(
    groups: Array<{ groupId: string; afterStreamId?: string }>
  ): Promise<Map<string, import('./historyTypes').HistoryPage>>;
  /**
   * When the server ACCEPTED the commit of `groupId` built on `baseEpoch` - the commit log row's
   * `createdAt`, the one durable and shared statement of when a commit happened - as a
   * {@link ServerInstant}. A line derived from a merged commit (a device notice) is dated by it, never
   * by when this device merged the commit. Cached for the session: a log row never changes once
   * written, and a route this server does not serve is not asked again. Throws when the server gave
   * no answer (transport, 5xx).
   */
  commitAcceptedAt(groupId: string, baseEpoch: number): Promise<ServerInstant>;
  /**
   * When THIS device's own seat in `groupId` was removed, as a {@link ServerInstant} - the date of
   * the "you were removed" line when the evidence of the removal carries none. Throws when the
   * server gave no answer.
   */
  ownRemovalAt(groupId: string): Promise<ServerInstant>;
  /**
   * Rung-1 replay: fetches the ordered, CONTIGUOUS commits this device missed
   * (`baseEpoch >= sinceEpoch`) so a gap can be healed by re-applying them instead of dropping local
   * state. `activeEpoch` is the epoch to reach after replay.
   *
   * Two terminating answers, and the caller owes rung-2 (re-Welcome) on either: `belowFloor` when
   * the intermediate commits were pruned, `gapAt` when an epoch inside the range was never recorded
   * at all - `commits` then carries only the applicable prefix.
   */
  fetchCommitsSince(
    groupId: string,
    sinceEpoch: number
  ): Promise<{
    commits: Array<{ baseEpoch: number; proto: string }>;
    activeEpoch: number;
    belowFloor: boolean;
    gapAt?: number;
  }>;
  /**
   * Resubmits every commit of this device whose outcome is unknown (`commitSubmission.ts`) - or
   * only those of `groupIds` - and merges or clears each on the gate's answer. One with no answer
   * yet stays kept and pending in the MLS state. Takes the MLS lock itself, so it must never be called holding it.
   * Called after the gateway connects and before the pending messages are drained.
   */
  settleUnresolvedCommits(groupIds?: string[]): Promise<void>;
  /**
   * Settles this device's unresolved commit of `groupId` from the server's commit log, as a replay
   * reads it: `commitAtBase` is the log's row at the commit's base epoch (`null` when it has none,
   * which decides nothing). Our bytes there -> merged (and an Add's Welcome delivered); another
   * device's -> cleared; a staged commit that was never submitted -> cleared. No lock: the caller
   * holds the client, as it does for the replay itself.
   */
  settleUnresolvedCommitFromLog(
    groupId: string,
    commitAtBase: string | null
  ): Promise<'none' | 'merged' | 'cleared' | 'undecided'>;
  /**
   * Registers who re-plans a member's invitation whose KEPT commit did not land, or removes it
   * (`null`, sign-out). The settlement records such an invitation before clearing its stage
   * (`owedInvitations.ts`) and hands it over - at once in session, and at the next connection's
   * settlement for an entry a previous session left. Without a re-planner the entries wait.
   *
   * @param tellUnrecorded - tells the member, by the conversation's name, of an invitation that
   *   could not even be RECORDED; one met before it is registered is told when it is.
   */
  setOwedInvitationReplanner(
    replanner: OwedInvitationReplanner | null,
    tellUnrecorded?: UnrecordedInvitationTeller | null
  ): void;
  /**
   * Commits were APPLIED to `groupId` - by a replay of the commit log (`attemptCommitReplay`), the
   * one path that applies commits outside the frame queue. A lost invitation waiting on the group
   * (its tree unconfirmed, another device's Add holding the lock) is re-planned, and the page hears the
   * group's TREE moved (`environment.groupTreeChanged`).
   */
  notifyCommitsApplied(groupId: string): void;
  /**
   * Refreshes the server-stored GroupInfo (external-join base) at the current epoch. Best-effort:
   * called after every commit (a new group's first member-add is itself a commit) so a member lacking
   * state can self-join. [[Phase 4]]
   */
  refreshGroupInfo(groupId: string): Promise<PublishedBase | null>;
  /**
   * Attempts to (re)join `groupId` via an external commit built from the stored GroupInfo, without a
   * peer Welcome (self-service recovery). The outcome is a TYPE, not a boolean: see
   * {@link ExternalJoinOutcome} for why each refusal has to reach its caller distinguishable.
   */
  externalJoin(
    groupId: string,
    opts?: {
      /**
       * `ask` for a CONVERSATION: a join that would bring this device in as a further device of a
       * member is not built ({@link ExternalJoinOutcome} `further_device`), decided on the tree of
       * the very GroupInfo each attempt fetches. A key group, which every member enters this way,
       * leaves it unset.
       */
      asAFurtherDevice?: 'ask';
      /**
       * `ask` for a GROUP conversation: a join whose served tree holds no leaf of this device's
       * user is not built ({@link ExternalJoinOutcome} `no_leaf_of_user`) - a new person enters by a
       * member's Add. Never asked in a 1:1, whose peer IS the conversation, nor for a key group.
       */
      asANewPerson?: 'ask';
      /**
       * `ask` for a group the server labelled "Mes notes" (`kind: 'self'`): a join whose served tree
       * holds any leaf that is not this account's is not built ({@link ExternalJoinOutcome}
       * `not_own_tree`) - the account's own group is decided from the tree, never from the label.
       */
      onlyThisUser?: 'ask';
      /**
       * `ask` for a KEY GROUP, which an admitter may Welcome this device into: each attempt reads
       * this device's seat from the SAME answer as its base ({@link DistributionSeat}), and an owed
       * Welcome stands the join down ({@link ExternalJoinOutcome} `welcome_owed`; no readable seat
       * is `seat_unreadable`). A seat read before the base can predate the Add the base carries.
       */
      welcomeOwed?: 'ask';
    }
  ): Promise<ExternalJoinOutcome>;
  /**
   * Declares `groupId` to be the Graine key-distribution group of `scope`, so every later decision
   * that differs for it is taken from a registered fact rather than rediscovered.
   */
  registerDistributionGroup(scope: DistributionScope, groupId: string): void;
  /** True when `groupId` carries channel seeds and must never reach the conversation pipeline. */
  isDistributionGroup(groupId: string): boolean;
  /**
   * Whether `groupId`'s external-join base is arbitrated, which "held locally" does not answer.
   *
   * False only while this device is creating the group and the server has not yet said whether its
   * base won the first-publish race. A group in that state is in `getLocalGroups()` and may still
   * be discarded, so anything minted against it dies with it - see `distributionEpochFor`.
   */
  isDistributionBaseSettled(groupId: string): boolean;
  /**
   * Records that a group IS a distribution group when the server says so but its scope cannot yet
   * be named - a private salon's group whose community this session has not loaded.
   *
   * Separate from {@link registerDistributionGroup} because the two answer different questions, and
   * conflating them made the answerable one wait on the unanswerable one.
   */
  noteDistributionGroup(groupId: string): void;
  /**
   * Leaves a scope's key-distribution group - the MLS tree and the registration together - and
   * returns the group left, or null when this device held none. The counterpart of
   * {@link ensureDistributionGroup}: without it, a community or salon that leaves this device keeps
   * delivering seeds to it.
   */
  forgetDistributionGroup(scope: DistributionScope): Promise<string | null>;
  /**
   * The same, named by the GROUP rather than by the scope. Returns whether anything was held.
   *
   * Two entry points because they answer two different questions, and one of them cannot be asked
   * through the other: {@link forgetDistributionGroup} resolves the group through the scope
   * registration, so it can only forget what that registration already names - and the state worth
   * forgetting is precisely one where the two have drifted apart. The server names the group; this
   * takes that name. `reason` is printed by the drop's log line and is the CALLER's to state.
   *
   * The group's key-group frames kept unhandled (mls-desync-prevention section 11) go with it -
   * unless `rejoining`: a drop to re-join the same group keeps them for the re-joined registration,
   * since their seeds are still the community's.
   */
  forgetDistributionGroupById(
    groupId: string,
    reason: string,
    options?: { rejoining?: boolean }
  ): Promise<boolean>;
  /** The distribution group registered for `scope`, or null when none is. */
  distributionGroupFor(scope: DistributionScope): string | null;
  /** Every scope this device currently holds a distribution group for. */
  distributionScopes(): DistributionScope[];
  /**
   * Wires where distribution-group GroupInfo is fetched from and published to (social-service).
   * Injected rather than imported so the MLS layer never learns to speak to the communities API.
   */
  setDistributionGroupInfoTransport(transport: DistributionGroupInfoTransport | null): void;
  /** Wires what decrypted key-distribution frames are handed to. Set once, at startup. */
  onDistributionFrame(handler: DistributionFrameHandler | null): void;
  /**
   * Wires the durable half of the key-distribution registry: every registration is written to it
   * and every forget deletes from it. Set once per session, before {@link hydrateDistributionGroups};
   * `null` at logout.
   */
  setDistributionGroupStore(store: DistributionGroupStore | null): void;
  /**
   * Restores the key-distribution registry from the wired store, BEFORE the first drain.
   *
   * THE DRAIN ROUTES THE BACKLOG, AND ROUTING NEEDS THIS FACT: without it every frame on a key group
   * takes the conversation path, finds no conversation and is refused - on every load. Each row is
   * ALLOWLISTED by the local MLS state: a row for a group this device no longer holds is deleted,
   * never registered, so a stale row can only cost a start-up read and never mis-route a frame.
   */
  hydrateDistributionGroups(): Promise<void>;
  /**
   * Resolves once the FIRST pull of this session has emptied the mailbox and the scheduler has
   * applied it - never on a pull that failed half-way, whose rows are still on the server.
   *
   * Never resolved by a clock: an offline start-up's failed pull rejects it (below), and a wait made
   * after that is settled by the reconnect's pull. It is the fact a verdict about a group's epoch needs - before it, "behind" may only mean
   * "its commits are still queued".
   *
   * @throws {MailboxListingIncompleteError} (as a rejection) when a pull ended without listing the
   *   whole mailbox before any had: the promise asked for is settled by that event, and a call made
   *   after it returns the next one, settled by the next pull's end.
   */
  whenInitialDrainSettled(): Promise<void>;
  /**
   * Compares a HELD key group's local epoch with the server's `activeEpoch` once the initial drain
   * has settled, and replays the commits it is missing when it is behind.
   *
   * Scheduled, never awaited by the loader: the answer needs the drain, and the community loop must
   * not wait on it. A behind group is marked in the epoch-gap registry for the whole of the catch-up,
   * which is what keeps a seed or a request from being sealed at the stale epoch
   * (`distributionEpochFor`). The outcome reaches {@link onDistributionGapVerdict}.
   *
   * @returns `current` when the group was not behind, `deferred` when it holds frames back behind a
   *   kept key-group frame (its gap is armed and the check runs again once they are released), else
   *   the verdict.
   */
  verifyDistributionEpoch(
    groupId: string,
    activeEpoch: number
  ): Promise<'current' | 'deferred' | DistributionGapVerdict>;
  /**
   * Whether key group `groupId` holds its frames back behind a kept frame - its own, unhandled, or
   * room to keep one (mls-desync-prevention section 11). Its epoch is not to be judged, nor its gap
   * escalated, meanwhile: the frames it holds back are still queued on the server.
   */
  keyGroupWaitsOnKeptFrame(groupId: string): boolean;
  /**
   * Resolves once nothing about `groupId`'s epoch is still being established: the initial drain has
   * settled and any {@link verifyDistributionEpoch} in flight for it has answered. What a request
   * about to be sealed on that group waits for, so it is never sealed at an epoch the group leaves.
   *
   * @throws {MailboxListingIncompleteError} (as a rejection) when the initial drain's pull ended
   *   incomplete ({@link whenInitialDrainSettled}); an epoch check in flight defers by itself.
   */
  whenDistributionEpochSettled(groupId: string): Promise<void>;
  /** Wires who is told each {@link DistributionGapVerdict}. Set once, at startup; `null` at logout. */
  onDistributionGapVerdict(listener: DistributionGapListener | null): void;
  /**
   * Joins the scope's key-distribution group whatever state it is in - held already, published and
   * joinable, or not yet initialised (this device then creates it).
   *
   * `activeEpoch` is required, not optional: a published base behind it cannot be joined from at all
   * and the caller has to be able to tell that apart from a lost race. The answer is the same
   * {@link ExternalJoinOutcome} for the same reason.
   */
  ensureDistributionGroup(
    scope: DistributionScope,
    ref: {
      groupId: string;
      groupInfo: string | null;
      baseEpoch: number | null;
      activeEpoch: number;
    }
  ): Promise<ExternalJoinOutcome>;
  /**
   * Decrypts a frame that arrived on a key-distribution group and hands it to the Graine handler.
   * Returns whether the frame may be acknowledged. `aheadOfMailbox` is the arrival stamp
   * (`IncomingDeliveryMeta.aheadOfMailbox`): such a frame, ahead of the group's epoch, steps no
   * commit - it is left queued and pulled again behind the commits and seeds queued before it.
   */
  routeDistributionFrame(
    groupId: string,
    sender: string,
    ciphertext: Uint8Array,
    senderDeviceId?: string,
    aheadOfMailbox?: boolean
  ): Promise<boolean>;
  /** Returns the unique device ID assigned to this MLS instance. */
  getDeviceId(): string;
  /** The user this MLS instance signs for: the user half of this device's leaf identity. */
  getUserId(): string;
  /**
   * Resolves (or generates and persists) this device's stable per-user id WITHOUT
   * decrypting MLS state. Safe to call before {@link init}, so the PIN can be verified
   * against the real deviceId before any state decryption / fresh-start runs.
   */
  resolveDeviceId(userId: string): Promise<string>;
  /** Fetches messages queued on the delivery service that were not yet delivered
   * (e.g. during a disconnect). Should be called after every connect/reconnect. Single-flight: an
   * ask made while a pull is fetching, the queue is draining or a pulled row is still queued is
   * owed and run once all have ended, and resolves then. While {@link holdInboundUntilRowsSeeded}
   * is armed, every ask joins the whole-mailbox boot pull the restore's seeding issues.
   * @param forGroups the groups the ask is for, if any - a group barrier on one of them waits for
   *   the owed pull's listing; none means the whole mailbox, and every group's barrier waits. */
  fetchPendingMessages(forGroups?: readonly string[]): Promise<void>;
  /**
   * Resolves when this device's mailbox is empty - nothing left to fetch, nothing left to apply.
   *
   * `caller` NAMES THE CALL SITE, and it is required because the two states this barrier refuses are
   * both defects in the CALLER, not in the barrier: taken from inside a catch-up it can never
   * resolve, and taken before the inbound pipeline exists it fills a queue nothing can drain. Both
   * are reported as errors, and an error that cannot say who earned it sends its reader through
   * every call site by hand - which is exactly what one `SKIPPED` line on W1 cost on 2026-08-15.
   *
   * `catchUpGroupId` IS THE ONE FACT THAT SEPARATES A DEADLOCK FROM A WAIT, and it is required for
   * the same reason: it is known at the call site and nowhere else. It is NOT "which group this call
   * is about" - it is "the group whose catch-up session this stack could be running INSIDE". Only
   * that session can fail to release, because the stack that would close it is the one waiting here;
   * anybody else's closes on its own and this barrier merely waits longer, which is all the caller
   * ever asked for.
   *
   * Pass `null` when the call site cannot be inside a session at all - a connection edge, a
   * visibility change, a click, or a leg deferred past the drain - and a group id when it can.
   */
  waitForMessageQueueIdle(caller: string, catchUpGroupId: string | null): Promise<void>;
  /**
   * The same barrier scoped to ONE conversation: its frames are applied and none of its is parked.
   *
   * **It answers a different question and it is the right one for anything that describes a single
   * group.** The whole-mailbox barrier means "I have applied everything", which is proportional to
   * the size of the account - measured at 189 s on a device rejoining twenty-nine conversations,
   * which is how long a peer waited for a digest of ONE of them. Frames for the other twenty-eight
   * cannot change that group's manifest.
   *
   * The untagged bucket is waited for too, because nothing here can say which group an untagged
   * frame belongs to. Use the whole-mailbox barrier where the answer depends on the WHOLE store -
   * an outbox flush, a re-encrypted bundle whose epoch depends on every commit applied.
   */
  waitForGroupQueueIdle(caller: string, groupId: string): Promise<void>;
  /**
   * The barrier an ARCHIVE REPLAY of ONE conversation takes before it decrypts, scoped to that group
   * (backlog entry `boot-render-and-load-performance`, the restore replay; the list of what can
   * change a group is in docs/wiki/frontend/restore-replay-group-barrier.md).
   *
   * It is {@link waitForMessageQueueIdle} minus the other conversations' frames, and nothing else
   * taken away: it waits for the group's OWN open catch-up sessions (`decryptPage` bypasses the
   * scheduler), lists the mailbox on this link if nothing has (a reopened socket has listed nothing,
   * and a bucket wait alone resolves on an empty scheduler), then waits for the group's bucket, the
   * untagged bucket and every Welcome (its effective group is known only once it is applied). It
   * keeps the two refusals - a nested session on `groupId`, and no inbound pipeline registered - and
   * takes the whole-mailbox barrier for a key group or a salon, whose frames change other
   * conversations.
   *
   * @param catchUpGroupId the group whose catch-up session the caller is INSIDE, or `null` - as for
   *   {@link waitForMessageQueueIdle}.
   */
  waitForGroupReplayBarrier(
    caller: string,
    groupId: string,
    catchUpGroupId: string | null
  ): Promise<void>;
  /**
   * Whether this device has merged everything the server holds for `groupId`, as a FACT read now,
   * never waited for: the last pull listed the whole mailbox, no pull is running, the socket that
   * pull was trusted with is still open, and the scheduler holds nothing of the group (nothing
   * queued, parked or being applied). `false` is "not known to be drained", never "behind".
   *
   * For a decision that must not be taken on a group state the server may still be holding commits
   * for - the admission gate's first observation of a voucher (channel-encryption section 25). It
   * reads the evidence {@link waitForGroupQueueIdle} and {@link waitForMessageQueueIdle} stand on.
   */
  isGroupDrained(groupId: string): boolean;
  /**
   * {@link isGroupDrained} read SILENTLY - the same evidence without its debug line, for a waiter
   * that re-reads it on every event (a call's group wait).
   */
  groupDrainedNow(groupId: string): boolean;
  /**
   * Where the listing of the mailbox stands on the CURRENT link, as a fact read now: `listed` - a
   * pull listed it whole since the socket opened, and none is running or owed; `pending` - a pull
   * is running or owed, and its end will say; `unlisted` - nothing listed it on this link and
   * nothing will (the socket down, or a pull that failed - a refused page, a 502 - with none after
   * it). For a waiter that must tell "something is coming" from "nothing will".
   */
  mailboxListing(): MailboxListing;
  /**
   * Resolves the first time {@link isGroupDrained} holds for `groupId` - at once when it holds now.
   *
   * AN EVENT, NEVER A POLL: it is re-checked only where a piece of that evidence can change - the
   * scheduler finishing a frame of the group, and a pull ending. Never await it inside a frame of
   * the group itself: that frame is the group's current work, so the group cannot be drained until
   * it returns. A caller chains on it instead (the admission gate's parked asks, section 25).
   *
   * @throws {GroupDrainAbandonedError} (as a rejection) when the service is destroyed first, or
   *   already was when asked.
   * @throws {MailboxListingIncompleteError} (as a rejection) when a pull ends without listing the
   *   whole mailbox while it waits: the state is unknown, and the caller says what that means for it.
   * @param signal aborting it REMOVES the waiter and rejects with the signal's reason.
   */
  whenGroupDrained(groupId: string, signal?: AbortSignal): Promise<void>;
  /**
   * Applies `groupId`'s queued frames ahead of every other group's until the returned release is
   * called (idempotent). Order within the group is unchanged. For a decision that needs ONE group
   * current while a catch-up applies everybody's - a call answered on the native ring, whose media
   * keys are that group's `exportSecret` (calls-answer-group-current.md, "The answer joins on its own group").
   */
  leadGroup(groupId: string): () => void;
  /**
   * Pulls the mailbox for `groupId` and resolves when that pull's LISTING has landed - NOT when the
   * drain of every other conversation's frames has ended ({@link fetchPendingMessages} does that);
   * the group's own idleness is {@link whenGroupDrained}'s. Says whether the pull LISTED
   * it whole on this link: `incomplete` when it could not (the socket down, a page refused, a pull
   * still owed). For a caller that must tell "nothing more is coming" from "nothing was asked".
   */
  pullForGroup(groupId: string): Promise<'listed' | 'incomplete'>;
  /**
   * Where a commit of THIS device for `groupId` stands: `in-flight` while it holds the MLS mutex
   * (staged, sent, being merged - it settles by itself and wakes {@link whenGroupFrameApplied}) or
   * while an external join of the group is in flight (held at `base + 1` before the gate answers),
   * `unresolved` when the state keeps one whose outcome is unknown (settled by
   * {@link settleUnresolvedCommits}, which nothing runs before the next send or reconnect), `none`
   * otherwise.
   */
  ownCommitState(groupId: string): Promise<OwnCommitState>;
  /**
   * Rung 1 for a group KNOWN behind the server with its mailbox listed: the commits it lacks are
   * read from the server's commit log and applied (`replayAndRecord`, held behind a refused
   * backlog), under the MLS lock - the same first, non-destructive step a refused commit takes.
   * Its own books mark the epoch gap and un-mark it on a heal; the caller marks nothing. Never
   * forgets or rejoins anything.
   *
   * `healed`: the group is no longer behind what the log holds; `held`: frames refused for lack of
   * a row are still queued and bring the epochs - their pull is asked, nothing replayed;
   * `still-behind`: the log ANSWERED and could not close the gap (holed, pruned below its floor, a
   * commit that will not apply), which is left to the sync watchdog (rung 2) - the one outcome that
   * keeps the mark; `unreachable`: the log could not be read (a transport failure) - nothing is
   * known about the gap, so the mark this call set is taken back.
   */
  catchUpFromCommitLog(groupId: string): Promise<CommitLogCatchUp>;
  /**
   * Resolves once the NEXT frame of `groupId` has been applied, or the next commit of it settled
   * (merged or cleared: our own accepted commit is merged outside the queue) - the event at which a
   * fact only that group's frames and commits can change (its epoch) is worth reading again. AN EVENT, NEVER A POLL, and it
   * never resolves while nothing of the group arrives, so it is always raced with a wait that does.
   *
   * @throws {GroupDrainAbandonedError} (as a rejection) once the service is destroyed.
   * @param signal aborting it REMOVES the waiter and rejects with the signal's reason.
   */
  whenGroupFrameApplied(groupId: string, signal?: AbortSignal): Promise<void>;
  /**
   * Tells the service the local conversation store is now authoritative.
   *
   * A frame that arrived before the restore finished was left in the server queue with nothing to
   * render it into. This is the event that discharges it - the answer changed, so the ask is worth
   * repeating. Free and silent when nothing was left behind.
   */
  notifyConversationsRestored(): void;

  /**
   * Tells the service every stored conversation now has a ROW, though none has its history yet.
   *
   * THE EARLY HALF OF {@link notifyConversationsRestored}. A frame refused as absent-conversation
   * only lacked the row to land in, and the restore's first phase creates every row it will ever
   * create - synchronously, before any history is read. Waiting for the end of the second phase
   * (seconds of history replay on a cold start) delayed the very message a notification opened the
   * app for by that much, measured at ~1.2 s on the bench phone. What makes asking this early safe
   * is the order the second phase keeps with a live delivery: the pull is announced in the same
   * tick, so each archive replay waits for it at its barrier and skips what it decrypted, and every
   * later write of a row MERGES into it rather than replacing it.
   *
   * AND IT RELEASES THE COLD START'S HOLD ({@link holdInboundUntilRowsSeeded}): the held socket
   * frames are replayed and the boot pull is issued here, so at a cold start nothing was refused
   * for lack of a row in the first place. That whole-mailbox pull is then the only re-fetch: a
   * per-group one for what was left behind is asked only by a restore that released no hold (a
   * mid-session one), and a refusal made INSIDE the hold is accused at `error`.
   */
  notifyConversationRowsSeeded(): void;

  /**
   * One conversation now EXISTS locally, so any frame buffered for it can be asked for again.
   *
   * THE PER-GROUP HALF OF {@link notifyConversationsRestored}, and the half a device joining a group
   * it has never had needs. The boot restore reads the LOCAL store, so it can only produce
   * conversations this device already knew about; one created while the device was away appears
   * later, from discovery, when that one-shot trigger is long past. A frame that arrived in between
   * is left in the server queue with nothing scheduled to collect it.
   *
   * Every path that creates a row calls it: discovery, the redelivered Welcome of a group held with
   * no row, the push-cache merge on resume - and the gap healer, which leaves a live frame
   * `behind-refused-backlog` and asks for the backlog it waits behind.
   */
  notifyConversationAvailable(groupId: string): void;

  // Group management
  /** Returns the list of group IDs for which this device holds local MLS state. */
  getLocalGroups(): string[];

  /**
   * Whether {@link getLocalGroups} is known to describe the loaded state: an unfilled cache (a
   * listing that failed or was skipped, a client not created yet) says nothing about what is held,
   * so nothing may be decided from a group's absence while this is false.
   */
  heldGroupsKnown(): boolean;
  /**
   * Whether this device is still a member of the group.
   *
   * False exactly when a Remove commit naming its own leaf has been applied. Distinct from
   * `holdsGroupState` ([groupUsability](../utils/chat/groupUsability.ts)), which stays TRUE after an
   * eviction: the state is still held, it is simply no longer usable - and reading the second as the
   * first is what let the outbox retry an evicted group until its entries expired.
   *
   * THROWS when the group is not held at all: never-joined and removed-from are opposite facts,
   * and the caller that retires a conversation on `false` must not retire one it never had.
   */
  isGroupActive(groupId: string): Promise<boolean>;
  /** Drops the local MLS state for a group, forcing re-synchronisation via a new Welcome.
   *  `minEpoch`: minimum epoch the new Welcome must reach (0 = no restriction). */
  forgetGroup(groupId: string, minEpoch?: number): void;
  /** Notifies the server that this device is leaving a group unrecoverably.
   *  Deletes the DeviceGroupMembership and removes the device from Redis routing. */
  forceLeaveGroup(groupId: string): Promise<void>;
  /**
   * Sets (or clears, with mediaId=null) the group's avatar on the delivery service. `sealed` says
   * `mediaId` is an ENCRYPTED attachment of the caller (the key travels only in the MLS frame), not a
   * public image: the server then serves its id to nobody. `frame` is the `messageId` of the group
   * frame that already carries this statement: the server dates the statement by ITS receipt of that
   * frame and takes it only if newer than the one the row holds (the rule devices order by).
   */
  setGroupImage(
    groupId: string,
    mediaId: string | null,
    options?: { sealed?: boolean; frame?: string }
  ): Promise<void>;
  /**
   * Deletes a group and all its messages from the delivery service. Resolves only on the delivery
   * service's own JSON 2xx; every other answer throws, a 404 included (the route never sends one).
   * `kind: 'self'` says this client knows it deletes "Mes notes": the server refuses that delete
   * from any request that does not say so (an older build). `onlyIfUnseated` narrows the delete to
   * the creator's shortcut for a group NOBODY holds a seat in: the server refuses it (403) for any
   * group a seat exists in, so it can never end someone's conversation.
   */
  deleteGroupOnServer(groupId: string, kind?: 'self', onlyIfUnseated?: boolean): Promise<void>;
  /** Removes a user from the server-side membership list of a group (no MLS commit). */
  removeMemberFromServer(groupId: string, userId: string, leftNotice?: string): Promise<void>;
  /**
   * A member's Decline of a person who holds no leaf: withdraws an invitation-link ask only while it
   * still awaits a member, never the seat of someone another member's Add admitted; removes a seat
   * that is not an ask only while the group is still at `treeEpoch`, the epoch of the tree the member
   * read the person absent from (`JoinDeclineOutcome`).
   */
  declineJoinRequest(
    groupId: string,
    userId: string,
    treeEpoch?: number
  ): Promise<JoinDeclineOutcome>;
  /** Performs a real MLS remove commit for all devices of the given user(s) and broadcasts it. */
  removeMember(groupId: string, userIds: string[]): Promise<void>;
  /**
   * Performs a real MLS remove commit for specific devices by identity ("userId:deviceId") and
   * broadcasts it. The revoked-leaf collector's commit: staged only when this device's context is
   * the base the server publishes, else it throws `UnpublishedBranchError` having staged nothing.
   */
  removeMemberDevice(groupId: string, deviceIdentities: string[]): Promise<void>;
  /**
   * Removes every leaf of the given users in one commit that a roster DIFF decided rather than a
   * person (the stray sweep, the key-group roster pass): staged only when this device's context is
   * the base the server publishes, else it throws `UnpublishedBranchError` having staged nothing.
   */
  removeDepartedMembers(groupId: string, userIds: string[]): Promise<void>;
  /**
   * Every leaf identity (`userId:deviceId`) in the group's MLS ratchet tree, read locally.
   *
   * THE TREE IS THE ONLY AUTHORITY ON WHO CAN READ A GROUP. {@link getGroupMembers} answers who
   * the delivery service will ROUTE to, which is a different question: it can be empty for a group
   * whose tree is full (a device fresh-start clears its rows), and a community's key-distribution
   * group has no user-level rows at all by construction. A decision to remove a leaf reads THIS.
   *
   * Throws when this device does not hold the group - an empty tree and an absent group are
   * opposite facts, and conflating them would read "nobody is left" off a group never joined.
   */
  getGroupMemberIdentities(groupId: string): Promise<string[]>;
  /**
   * The signature key the TREE of `groupId` holds for the leaf `identity` (`userId:deviceId`), or
   * `null` when no leaf carries it. What a Graine v2 endorsement is checked against
   * (channel-encryption section 21): the key every member of the key group already agreed on.
   *
   * Throws when this device does not hold the group, for the reason
   * {@link getGroupMemberIdentities} does: an absent leaf and an absent group are opposite facts.
   */
  memberSignatureKey(groupId: string, identity: string): Promise<Uint8Array | null>;
  /**
   * Classifies `groupId` for the admission rule (`mls-core` `admission.rs`): `closed` for a
   * conversation, whose rule names an external commit that brings a user in on their own, and
   * `open` for a community or salon key group, whose members enter by external commit by design.
   *
   * Keyed by group id, so it may be set before the group is held and it survives a forget. THE RULE
   * IS DISARMED (owner, 2026-10-31): it refuses nothing, and the app closes no conversation until
   * the fix-forward (`docs/wiki/protocols/mls-protocol.md`); key groups are still opened.
   */
  setAdmissionPolicy(groupId: string, policy: 'closed' | 'open'): Promise<void>;
  /**
   * The clean run covering `groupId`'s CURRENT epoch (`mls-core/src/graine_run.rs`): what Graine's
   * outbound rotation reads to decide whether a session may outlive an epoch move. The run ends on
   * any removal and on a new user, and is kept in the MLS state beside the tree it describes.
   *
   * Throws when this device does not hold the group.
   */
  graineRun(groupId: string): Promise<GraineRunReading>;
  /** Graine v2's Ed25519 operations, from this platform's engine (`mls-core`, never WebCrypto). */
  graineSignatureEngine(): GraineSignatureEngine;
  /**
   * The sealed history answer's HPKE operations (`mls-core/src/history_seal.rs`), from this
   * platform's engine - docs/wiki/protocols/history-answer-addressing.md, "Sealing the answer".
   */
  historySealEngine(): HistorySealEngine;
  /**
   * Signs `message` with THIS device's MLS credential key - the key its leaf in every group
   * carries. What a Graine v2 endorsement is (channel-encryption section 21): a member checks it
   * against that leaf, so no new key has to be distributed or trusted.
   */
  signWithDeviceCredential(message: Uint8Array): Promise<Uint8Array>;
  /**
   * Hands over the fork findings mls-core recorded since the last call, and forgets them
   * (`mls-core/src/fork_check.rs`): frames whose signed epoch fingerprint was not this device's at
   * the same epoch. Asked after a same-epoch refusal, where a fork is seen.
   */
  takeForkFindings(): Promise<ForkFinding[]>;
  /** Returns the (userId, deviceId) pairs currently in a group. Throws on transport/HTTP failure; `[]` only for a genuinely empty group. */
  getGroupMembers(groupId: string): Promise<{ userId: string; deviceId: string }[]>;
  /** Returns user-level membership (dm_group_members) for `groupId`. Throws on transport/HTTP failure; `[]` only for a genuinely empty group. */
  getGroupUserMembers(groupId: string, opts?: { fresh?: boolean }): Promise<GroupUserMemberRow[]>;
  /**
   * The roster of `groupId` with the seat generation the server read before it - a member's
   * invitation's baseline, the number its Add carries so a Decline or a removal made after the member
   * decided holds against it. `seatGeneration: null` from a server older than it. Throws like
   * {@link getGroupUserMembers}.
   */
  getGroupRosterAtGeneration(groupId: string): Promise<GroupRosterAtGeneration>;
  /**
   * The windows during which each current member of `groupId` was out of it, from
   * `GET /api/mls/groups/:groupId/exclusions`. Throws on any failure: a history answer that cannot
   * read them sends nothing (see `historyEntitlement.ts`). `forUserId` only shares the request with
   * {@link getGroupWithheld} asked for the same person.
   */
  getGroupExclusions(groupId: string, forUserId?: string): Promise<GroupExclusions>;
  /**
   * What this device's user, and `forUserId` when given, may never be handed in `groupId`: their gaps
   * and, in a group conversation, everything before their first arrival. Nobody else is named. A
   * person the server counts always has an entry, an empty one included - so a missing key means
   * "not counted", never "nothing withheld". Same failures as {@link getGroupExclusions}.
   */
  getGroupWithheld(groupId: string, forUserId?: string): Promise<GroupExclusions>;
  /**
   * The user-level rosters of many groups in one read (`POST /api/mls/group-rosters`). Never throws:
   * a group it did not answer is absent from both sets, and nothing is decided for it.
   */
  getGroupRosters(groupIds: string[]): Promise<GroupRosterBatch>;
  /**
   * Reads the rows of many groups in ONE request and hands each to the next
   * {@link getGroupServerStatus} / {@link getGroupMeta} of that id, which then sends nothing. For a
   * pass about to read one row per group: N distinct addresses become one. Never throws. The pass
   * calls {@link releasePrimedGroupRows} when it ends. Absent on a service with no server behind it.
   */
  primeGroupRows?(groupIds: string[]): Promise<void>;
  /** Drops the rows {@link primeGroupRows} read that no reader took. */
  releasePrimedGroupRows?(groupIds: string[]): Promise<void>;
  /**
   * Which of `identities` (leaves of `groupId`'s tree, `userId:deviceId`) belong to a revoked device
   * - the revocation read a KEY group has. Asked by `GET /api/mls/groups/:groupId/revoked-leaves`
   * (the group's device keys and the revoked ones among them, no tree sent), and by the chunked
   * `POST` of the same path for the leaves the `GET` does not cover only - or for the whole tree when
   * the `GET` is absent (`404`) or refuses the group as too large (`413`). Throws when the server did
   * not answer; only an identity sent can come back. `prefetched` is the `GET`'s own answer for this
   * group, already read by the bulk key-group read: used in its place, so no `GET` is sent.
   */
  getRevokedLeaves(
    groupId: string,
    identities: string[],
    prefetched?: RevokedLeavesListingWire
  ): Promise<string[]>;
  /** Returns all groups the given user belongs to according to the delivery service. */
  getUserGroups(userId: string): Promise<UserGroupRow[]>;
  /**
   * Fetches server metadata for one group (name, soft-delete tombstone). `null` only when the server
   * answered that the group does not exist; a failed read (transport, non-2xx, not the API) THROWS.
   */
  getGroupMeta(groupId: string): Promise<GroupMeta | null>;
  /**
   * Statut serveur d'un groupe en distinguant l'absence CONFIRMEE (`'absent'` : ligne `dm_groups`
   * gone) from network uncertainty (`'error'`) and from existence (`GroupMeta`: live group,
   * deleted tombstone, or exclusion). Used by discovery so it only auto-deletes a conversation
   * on a confirmed absence.
   */
  getGroupServerStatus(groupId: string): Promise<'absent' | 'error' | GroupMeta>;
  /**
   * Lists the groups this user dismissed (manual deletion/leave, propagated to all their devices),
   * as a {@link DismissedGroupsRead}: never rejects, and never logs - the caller says the failure
   * only where the list is actually used.
   */
  getDismissedGroups(): Promise<DismissedGroupsRead>;
  /**
   * The conversations that ENDED for this person (deleted, or their seat removed) since this device
   * last acknowledged the feed: a positive server signal, read at the catch-up
   * (`consumeEndedGroupsFeed`).
   */
  getEndedGroups(): Promise<EndedGroupsRead>;
  /** Moves this device's endings cursor to `through`; THROWS on a refusal (the caller logs it). */
  acknowledgeEndedGroups(through: string): Promise<void>;
  /** Marks a group as dismissed (manual deletion/leave) - propagates the purge to the other devices. */
  dismissGroup(groupId: string): Promise<void>;
  /** Lifts a group's dismiss (re-add via Welcome). */
  undismissGroup(groupId: string): Promise<void>;

  // DeviceGroupMembership tracking
  /** Get all pending device-group invitations in groups where this device is a full member */
  getPendingInvitations(userId: string, deviceId: string): Promise<PendingInvitationRow[]>;
  /**
   * Get all device-group memberships for the current device, each with its status.
   *
   * REJECTS when the server could not be asked - `[]` means "no row", never "I could not tell".
   * See the implementation for why one caller cannot live with the two collapsed.
   */
  getDeviceMemberships(userId: string, deviceId: string): Promise<DeviceMembershipRow[]>;
  /**
   * Update the status of a device-group membership on the server. Never rejects on the network: what
   * became of the report is the returned {@link InvitationReportOutcome}.
   */
  updateInvitationStatus(
    deviceId: string,
    userId: string,
    groupId: string,
    status: 'pending' | 'active',
    opts?: { seatStamp?: string }
  ): Promise<InvitationReportOutcome>;

  /** Reset a specific device in a group to pending (after MLS remove commit for that device). */
  kickStaleDevice(deviceId: string, userId: string, groupId: string): Promise<void>;

  /** Delete a specific device-group membership */
  deleteDeviceMembership(
    userId: string,
    deviceId: string,
    groupId: string
  ): Promise<{ status: string; affected: number }>;

  /** Delete ALL device-group memberships for a device */
  deleteAllDeviceMemberships(
    userId: string,
    deviceId: string
  ): Promise<{ status: string; affected: number }>;

  /**
   * Completely delete a device from the user's account (groups + KeyPackages + push token) and ban
   * its id. Without `reason` the ban is the OWNER's revocation; `'retired'` is said only for an id
   * this install's own rotation abandoned.
   */
  deleteDevice(
    userId: string,
    deviceId: string,
    reason?: 'retired'
  ): Promise<{
    status: string;
    groupsCleaned: number;
    keyPackagesDeleted: number;
    oneTimeKeyPackagesDeleted: number;
  }>;

  /** Update a device metadata (label and/or OS) */
  updateDeviceMetadata(
    userId: string,
    deviceId: string,
    metadata: { deviceName?: string; deviceOs?: string; deviceAppVersion?: string }
  ): Promise<{
    status: string;
    deviceName: string | null;
    deviceOs: string | null;
    deviceAppVersion: string | null;
  }>;

  // Callbacks
  /** Optional hook called when the gateway delivers a channel-level event (member join/kick, rename, delete). */
  onChannelEvent?: (event: { type: string; data: unknown }) => void;
  /** Registers a callback invoked for every incoming MLS message received over the WebSocket. */
  onMessage(
    callback: (
      senderId: string,
      content: Uint8Array,
      groupId?: string,
      isWelcome?: boolean,
      ratchetTreeBytes?: Uint8Array,
      isCommit?: boolean,
      deliveryMeta?: IncomingDeliveryMeta
    ) => Promise<boolean>
  ): void;
  /** Registers a callback invoked when the WebSocket connection is lost. */
  onDisconnect(callback: () => void): void;
  /**
   * Registers a callback invoked after a Welcome message has been processed. `installed` says
   * whether the handler INSTALLED the group from it ({@link noteWelcomeInstalled}) - false for a
   * redelivered Welcome of a group already held, which joins nothing.
   */
  onWelcomeProcessed(callback: (groupId?: string, installed?: boolean) => void): void;
  /**
   * Records, from the Welcome handler, that the Welcome it is processing for `groupId` (the
   * envelope's id, the one the drain announces) INSTALLED the group - read once by the announcement
   * ({@link onWelcomeProcessed}), so a fresh join is told from a redelivery by a fact, not by a row.
   */
  noteWelcomeInstalled(groupId: string): void;

  /**
   * Installs THE listener of every Welcome this device delivers: called once per send the server
   * stored, whichever path sent it (an Add, a pending invitation, a welcome_request answer, the
   * owed-Welcome drain). Called synchronously and never awaited; one listener, installed by the
   * session when it builds this service, so no delivery can precede it.
   */
  onWelcomeDelivered(listener: (delivered: DeliveredWelcome) => void): void;

  /**
   * Registers an observer of the bulk-ingest window lifecycle. Observers are notified in
   * registration order on both open ({@link beginBulkIngest}) and close ({@link endBulkIngest}).
   * Each subscriber reacts in its own way (deferred MLS state persistence, UI render buffering);
   * none multiplexes the others' parameters.
   */
  addBulkIngestObserver(observer: BulkIngestObserver): void;

  /**
   * Resolves once every bulk-ingest window open or closing AT THE CALL has closed - each one's
   * observers have returned, so the rows a drain buffered are stored. At once when none is; a
   * window opened after the call does not hold it. A document leaving the lead
   * reloads behind it (`useChatSession`): a checkpoint that landed before the lead left may already
   * hold the ratchet advance and the seen mark of a frame whose row is still buffered, and a reload
   * there would lose the message for good.
   */
  whenBulkIngestsClosed(): Promise<void>;

  /**
   * Opens a bulk-ingest window with the given {@link BulkIngestPhase} and returns the handle that
   * closes it. Pair with {@link endBulkIngest}; prefer the {@link withMlsBulkIngest} helper which is
   * exception-safe. The encrypted checkpoint coalesces to one flush when the last open window
   * closes. Omitting `phase` opens a persistence-only window (no UI buffering, no overlay) - the
   * default for {@link withMlsBulkIngest}.
   */
  beginBulkIngest(phase?: BulkIngestPhase): BulkIngestHandle;
  /**
   * Closes the window `handle` names, replaying the exact {@link BulkIngestPhase} it was opened
   * with. Resolves only after every observer has been told.
   *
   * BY HANDLE, NOT "THE INNERMOST": windows OVERLAP, they do not only nest. The restore, a drain
   * and a selected conversation's history load each open one, and a history load that opened
   * during a drain and outlived it used to be the window the drain's close ended - the persist-only
   * phase was replayed instead of the drain's UI one, so the drained message stayed in the UI
   * buffer until the history load closed, ~0.6 s later on the bench phone (2026-10-12).
   */
  endBulkIngest(handle: BulkIngestHandle): Promise<void>;

  /**
   * Asks a member of `groupId` to Welcome this device, and says what the server did with the ask
   * ({@link WelcomeRequestAnswer}), which the requester logs - no answer makes the ask durable.
   *
   * `selfJoinIfNobody`: the ask of a FURTHER device that joins by itself when no member device is
   * online (D1) - the server then stores, queues and wakes nothing, so a member's background Add
   * never races the device's own commit. One door per answer.
   *
   * `asANewPerson`: the ask of a device whose served tree holds no leaf of its account (slice 3 of
   * the admission fix-forward) - only a member's gesture admits it, so the server wakes no phone to
   * answer it in the background (which would only refuse it `newcomer`) and says it at its 1st, 10th,
   * 100th repeat, as for an invitation link's ask. Every ask, of any kind, keeps ONE queued copy per
   * member (the previous copy is removed in the same transaction).
   *
   * `spentWelcomeId`: the queued id of a Welcome this device has just HANDLED for the group and could
   * not join from (`NoMatchingKeyPackage`, `GroupAlreadyExists`). The server acknowledges that row
   * before any member can see the ask, so the commit gate - which refuses an Add of a device whose
   * admission's Welcome is still queued (`admit_redundant`) - judges the re-Add this ask leads to on
   * the Welcome being spent, not on whether the drain's own acknowledgement got there first.
   */
  sendWelcomeRequest(
    groupId: string,
    opts?: { selfJoinIfNobody?: boolean; asANewPerson?: boolean; spentWelcomeId?: string }
  ): Promise<WelcomeRequestAnswer>;

  /**
   * Ask one online member to republish `groupId`'s external-join base.
   *
   * THE FAVOUR THAT MATCHES THE REFUSAL, and NOT a variant of the Welcome above. `externalJoin`
   * answers `stale_base` when the published GroupInfo names an epoch the group has left - a refusal
   * no retry can satisfy, because only a member holding the tree can mint a new base. A Welcome
   * mutates the tree, takes the add lock and replays the duplicate-leaf race; a refresh is a
   * read-only publish that takes no lock and changes no epoch. Asking for the second is what lets a
   * device go back to serving itself.
   *
   * THE ANSWER IS RETURNED, AND ASKING AGAIN WHILE NOTHING HAS CHANGED IS NOT A RETRY, IT IS THE
   * SAME QUESTION. `no_peer_online` means the server read the roster and found nobody to publish
   * to; re-asking a minute later can only produce that same answer until some member's state
   * moves. See {@link BaseRefreshOutcome}.
   */
  sendBaseRefreshRequest(groupId: string): Promise<BaseRefreshOutcome>;

  /**
   * Register a callback invoked when this device is the member elected to republish a group's
   * external-join base. Read-only for the tree.
   */
  onBaseRefreshRequest(
    callback: (requesterUserId: string, requesterDeviceId: string, groupId: string) => void
  ): void;

  /**
   * Register a callback invoked when another device broadcasts a welcome_request
   * for a group this device is a member of.
   */
  onWelcomeRequest(
    callback: (requesterUserId: string, requesterDeviceId: string, groupId: string) => void
  ): void;

  /**
   * Register a callback invoked when the server tells this device, while it is connected, that its
   * owner has revoked it. Distinct from the revocation discovered when enrolling: there is no fresh
   * identity to continue under here, so the session ends and the device is wiped.
   */
  onDeviceRevoked(callback: () => void): void;

  /**
   * Register a callback invoked when the server tells this device, while it is connected, that the
   * account's PIN was RESET from another device (`pin_reset_elsewhere`): a session still unlocked on
   * a PIN-derived key re-seals its history under the new PIN while it holds the old key in memory.
   */
  onPinResetElsewhere(callback: () => void): void;

  /**
   * Register a callback invoked when the server tells this device that a GROUP call rings in a
   * group it was just admitted to (`call_ring`): the call's MLS invite predates this device's leaf
   * and cannot be read, so the ring comes from server-held call state - ids and flags, never a key.
   */
  onCallRing(callback: (ring: ServerCallRing | ServerCallRingEnd) => void): void;

  /**
   * Register a callback invoked when the server tells this device, while it is connected, that a
   * claim left its one-time KeyPackage pool low (`key_packages_low`, with the usable count or `null`
   * when the frame carried none): the session runs the key package round now rather than at the next
   * connection (`topUpKeyPackagesOnLowSignal`).
   */
  onKeyPackagesLow(callback: (usable: number | null) => void): void;

  /**
   * Asks the server whether the named device is denylisted. `false` when the question cannot be
   * reached. Ids are explicit because the answer gates a wipe and must not depend on init order.
   */
  isDeviceRevoked(userId: string, deviceId: string): Promise<boolean>;

  /**
   * {@link isDeviceRevoked} with the answer "nothing was asked" told apart from "the server said
   * no": `not-asked` is an ended session (no request left). For a caller that logs a disagreement.
   */
  revocationVerdict(userId: string, deviceId: string): Promise<RevocationVerdict>;

  /**
   * Ask the server to elect ONE online member to reconcile a conversation's history with us. The
   * ask itself travels inside MLS (a state key, a digest or a range); this only decides who answers.
   * Best-effort, online-only.
   *
   * `exclude` lists member keys already heard from, so a coverage chase walks its members instead of
   * re-drawing the one that just said it cannot cover the range - see `historyReconcile.ts`.
   */
  sendHistoryRequest(
    groupId: string,
    opts?: { exclude?: string[] }
  ): Promise<HistoryRequestOutcome>;

  /**
   * Register a callback invoked when this device is the member elected to answer a history_request.
   * What is actually being asked arrives separately, over MLS - see `handleHistoryRequest`.
   */
  onHistoryRequest(
    callback: (requesterUserId: string, requesterDeviceId: string, groupId: string) => void
  ): void;

  /**
   * Send a `disconnect` control frame over the WebSocket so the gateway
   * removes the presence key immediately (instead of waiting for TTL / heartbeat
   * miss). Call this in `beforeunload` or when the app is intentionally closed.
   * No-op if the socket is not open. A backgrounded app calls {@link pauseSocket} instead, which
   * sends the same frame and also lets go of the socket.
   *
   * IT DOES NOT NEED A COMPANION THAT CLOSES AT UNLOAD. One was added on 2026-08-15 (`closeForUnload`,
   * spending `1001 - going away` so a dying document would stop reporting `1006`) and removed the
   * same day, measured inert on both sides at once: the gateway then matched `disconnect` with
   * `handle_disconnect(...); break`, leaving its read loop before any close frame could be read - 0
   * `Client closed connection` lines against 12 explicit disconnects over 25 minutes of production
   * traffic (since 2026-11-14 it reads on until the Close and answers it, but a close code still
   * tells it nothing the frame has not) - and the page's own `CloseEvent` reports `1006` either way, because a closing handshake
   * needs a reply from the server and the document is gone before one can arrive. The `1006` a
   * browser console shows at a navigation is a property of unloading, not a defect to be fixed.
   */
  sendDisconnect(): void;

  /**
   * Sends the `disconnect` frame, then lets go of the socket WITHOUT reporting a disconnection -
   * what `pauseConnectionImpl` asks of a backgrounded app.
   *
   * THE GATEWAY HAS ALREADY LET GO OF IT. It answers `disconnect` by taking the socket out of
   * routing (until 2026-11-14 it also stopped reading; it now reads on only to answer the Close,
   * and ends the socket on any other frame). Keeping the client half
   * alive after that, which is what a bare `sendDisconnect` used to do here, kept its heartbeat too:
   * every ping went unanswered, and 32 s later the zombie watchdog closed it and reported a
   * disconnection - which the reconnect ladder answered by reconnecting a BACKGROUNDED app. Measured
   * on a Mi 9T, 2026-10-01: that reconnection pulled the incoming row a reply had just answered from
   * the shade, and its banner came back 2.5 s after the reply. A paused socket has no watchdog because
   * a paused socket does not exist; the next foreground transition opens a new one.
   *
   * IT ALSO FENCES THE SOCKET QUEUE: an open still in flight is settled at once as abandoned
   * (`GatewayOpenAbandonedError`), and no step queued before the pause - the reopen a device identity
   * rotation asks for included - assigns a socket after it. Only the next `connect` opens one.
   */
  pauseSocket(): void;

  /**
   * Send an ephemeral `typing` signal over the WebSocket for a DM/group conversation.
   * The gateway relays it to other online group members. No-op if the socket is closed.
   * Community channels route typing via `ChannelService` HTTP instead.
   */
  sendTyping(groupId: string, isTyping: boolean): void;

  /**
   * Logs what the `KeyPackage` label in the load-time composition line is made of, once per session.
   *
   * ON THE INTERFACE BECAUSE BOTH PLATFORMS OWE IT, which is the fix rather than a tidy-up: it was
   * an optional method reached through a cast and guarded by `!isTauriRuntime()`, and native's
   * "equivalent" was a log line INSIDE the awaited load - half the cost of a cold start at a large
   * pool. A capability every implementation has is a method on the interface; an optional one is a
   * capability nothing makes anybody provide.
   *
   * Never awaited and never throws: the caller has nothing to decide on the result.
   */
  logKeyPackageCensus(): void;

  /**
   * Removes network event listeners (`visibilitychange`, `online`) and clears
   * all internal timers. Must be called before the instance is discarded (e.g.
   * on logout + device wipe) to prevent orphaned handlers keeping a stale
   * reference to this object and blocking GC.
   */
  destroy(): void;
  /**
   * Whether {@link destroy} ran: set once, never cleared. What a continuation that outlived its
   * client (a catch-up released by the destroy) reads before it reports anything for the session.
   */
  isDestroyed(): boolean;
}
