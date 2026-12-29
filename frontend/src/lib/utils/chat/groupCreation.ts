import { Log } from '$lib/utils/Log';
import { ConversationKindUnsupportedError, directKind } from '$lib/mls-client/conversationKind';
import { swallowed } from '$lib/utils/swallowed';
import type { DelegationRefusal } from '$lib/utils/chat/tabCommitDelegation';
import type { IMlsService } from '$lib/mlsService';
import type { IStorage } from '$lib/db';
import type { Conversation } from '$lib/types';
import { clearSelfArriving, noteSelfArriving } from '$lib/utils/chat/selfArriving';
import {
  deliverWelcomes,
  persistMlsStateAfterMutation,
  purgeLocalConversationRecord,
  sendNameStatement,
  warnSkippedKeyPackages,
} from '$lib/utils/chat/groupActions';
import {
  claimNameStatementSend,
  memberAddedNameField,
  ownNameStatementOutcome,
  releaseNameStatementSend,
  withDatedGroupName,
  withNameSync,
  type OwnNameStatement,
} from './groupName';
import { globalMessaging } from '$lib/stores/globalChatSingleton.svelte';
import type { SvelteMap } from 'svelte/reactivity';
import { sendVisibleNotice, type NoticeWriter } from './visibleNotices';
import { requestReAdd } from '$lib/utils/chat/recovery';
import { captureGroupReadyAnnouncer } from './groupReadyAnnouncer';
import { findActiveDirectGroupsForPeer } from '$lib/utils/chat/groupSyncEligibility';
import { directTreeVerdict } from '$lib/utils/chat/directTree';
import {
  buildConversationRow,
  findDirectConversationByPeer,
  findSelfConversation,
  isRawId,
  retaggedAsSelf,
  selfConversationIdentity,
} from '$lib/utils/chat/conversations';
import { isBlockedWith } from '$lib/users/blocks';
import { dropGroupState } from './dropGroupState';
import { logBestEffortGroupDeleteFailure } from './pendingGroupExits';
import { holdsGroupState } from './groupUsability';
import { selfTreeState, type SelfTreeState } from './selfThreadTree';
import { markGroupInCreation } from './groupsInCreation';
import { noteGroupsAudited } from './historyReconcile';
import {
  CommitOutcomeUnknownError,
  FollowerTabCommitError,
  PreviousCommitUnresolvedError,
  type CommitInvitation,
} from '$lib/mls-client/commitSubmission';
import type { OwedInvitation } from '$lib/mls-client/owedInvitations';
import { CommitRefusedError, isCommitRaceRefusal } from '$lib/mls-client/CommitRefusedError';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { AddAbortedError, addDevicesRebuildingOnRace } from './commitRace';
import { holdOwnMembershipCommit } from './ownMembershipCommit';
import {
  DirectConversationExistsError,
  MemberNotAdmittedError,
  SELF_CONVERSATION_VERSION,
  SelfConversationExistsError,
  SelfConversationUnsupportedError,
  type GroupRosterAtGeneration,
} from '$lib/mls-client/mlsDeliveryApi';

/** Dependencies injected into all group-creation and conversation-management helpers. */
interface GroupCreationDeps {
  mlsService: IMlsService;
  storage: IStorage | null;
  userId: string;
  deviceKeyB64: string;
  historyBaseUrl: string;
  /** Reactive map of all loaded conversations, keyed by MLS group ID. */
  conversations: SvelteMap<string, Conversation>;
  /** Callback to select a conversation in the UI. */
  selectConversation: (name: string) => void;
  /** Callback to persist a conversation to the local DB. */
  saveConversation: (contactName: string) => Promise<void>;
  log: (msg: string) => void;
  /** When true, skip UI selection (e.g. background key distribution via DM). */
  silent?: boolean;
}

/** What an invitation needs beyond creation: where the inviter's own `memberAdded` notice goes. */
type InviteDeps = GroupCreationDeps & { addMessageToChat: NoticeWriter };

/**
 * WHY A CONVERSATION WAS NOT CREATED - A TYPE, DECIDED WHERE THE REFUSAL HAPPENS.
 *
 * Both creation paths used to end their failures in a `log()` line and return `void`, so the only
 * caller that could act on them - the creation modal - had nothing to act on: it closed on a
 * conversation that did not exist and left the member to work out why. The fix is not a message but
 * a discriminator: the screen that renders a refusal and the developer line that records it are two
 * different readers, and prose cannot serve both without one call site learning to parse the other's
 * sentences.
 *
 * Each member is a distinct thing the member can DO something about, which is the bar for adding
 * one. Anything the creation threw is `creation-failed` deliberately: the exception is already
 * logged with its detail, and splitting it further here would be inventing distinctions the screen
 * cannot act on.
 */
export type ConversationRefusal =
  /** A group of that name is already open on this device - the existing one is where to go. */
  | 'duplicate-group-name'
  /** A block stands between the two accounts, in one direction or the other. */
  | 'blocked'
  /** core-service could not be asked about blocks, so nothing may be concluded and nothing is. */
  | 'block-check-unavailable'
  /** The peer has never signed in, so there is no KeyPackage to add and no group to build. */
  | 'peer-has-no-device'
  /**
   * A device of the peer runs a build that cannot join a conversation that says what it is (its
   * KeyPackage lacks the conversation-kind capability). Nothing was written; the creation is offered
   * again once they update, and no unmarked conversation is made in its place.
   */
  | 'peer-needs-update'
  /**
   * This tab cannot have the creation done: the tab that runs the device's MLS state is signed in to
   * another account, or this engine cannot hand it over (`tabCommitDelegation.ts`, `not-delegable`),
   * or this tab lost the lead between reading its role and committing (`FollowerTabCommitError`).
   */
  | 'follower-tab'
  /**
   * The creation was handed to the main tab, which closed while running it: whether it was created
   * is not known here, and it is NOT run again (`tabCommitDelegation.ts`, `leader-gone`).
   */
  | 'leader-gone'
  /**
   * The creation was handed to the main tab, which is locked or signed out: it answered at once and
   * ran nothing (`tabCommitDelegation.ts`, `leader-unavailable`).
   */
  | 'leader-unavailable'
  /**
   * "Mes notes" is already live on the server and not yet on this device: another device of the
   * account created it, and its Welcome brings it here. Nothing was written.
   */
  | 'self-conversation-arriving'
  /**
   * The server does not know "Mes notes" yet (older than migration 056): it wrote an ordinary group,
   * which was deleted at once. Nothing is left; the creation is offered again once the server is
   * updated.
   */
  | 'self-conversation-unsupported'
  /** Anything the creation threw. The log carries the detail; the screen cannot use it. */
  | 'creation-failed';

/**
 * The refusal a creation's failure is reported as - read from the error's TYPE, never its text.
 */
function creationRefusal(e: unknown): ConversationRefusal {
  if (e instanceof ConversationKindUnsupportedError) return 'peer-needs-update';
  return e instanceof FollowerTabCommitError ? 'follower-tab' : 'creation-failed';
}

/**
 * The refusal a creation handed to the leader tab is reported as, when the leader did not answer it
 * itself (`tabCommitDelegation.ts`).
 */
export function delegationCreationRefusal(reason: DelegationRefusal): ConversationRefusal {
  switch (reason) {
    case 'leader-gone':
      return 'leader-gone';
    case 'leader-unavailable':
      return 'leader-unavailable';
    case 'not-delegable':
      return 'follower-tab';
    case 'failed':
      return 'creation-failed';
  }
}

/**
 * What a creation path answers.
 *
 * `key` is the conversation to open, and `null` means there was nothing to do at all - an empty
 * name, or the caller's own id. That is a success rather than a refusal: nothing failed and there is
 * nothing to tell anybody. Both are already unreachable from the modal, which refuses empty input
 * and excludes the current user; `null` exists so a programmatic caller cannot be handed a key that
 * is not there.
 */
export type ConversationOutcome =
  | { ok: true; key: string | null }
  | { ok: false; reason: ConversationRefusal };

/**
 * Fetches the list of registered devices for a user, retrying up to `attempts` times
 * before giving up. Returns an empty array if no devices are found after all retries.
 * Targets are always picked from the user autocomplete (they exist and have signed in),
 * so the retry only covers a transient network blip - keep it short: a long retry loop
 * here blocks the whole invite flow.
 */
async function fetchDevicesWithRetry(
  mlsService: IMlsService,
  userId: string,
  log: (msg: string) => void,
  attempts = 2,
  delayMs = 1500
) {
  return (await readDevicesWithRetry(mlsService, userId, log, attempts, delayMs)).devices;
}

/**
 * What {@link readDevicesWithRetry} learned of a user's devices: the list, and - when it is empty -
 * whether the server SAID so. `unread` is the last error when NO attempt was answered: an empty list
 * then means "not known", never "none", and an invitation names that person rather than call them
 * deviceless.
 */
interface DeviceRead {
  devices: any[];
  unread?: unknown;
}

/** {@link fetchDevicesWithRetry}, keeping an unanswered read apart from an answered empty one. */
async function readDevicesWithRetry(
  mlsService: IMlsService,
  userId: string,
  log: (msg: string) => void,
  attempts = 2,
  delayMs = 1500
): Promise<DeviceRead> {
  let answered = false;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const devices = await mlsService.fetchUserDevices(userId);
      answered = true;
      if (devices.length > 0) return { devices };
    } catch (err) {
      lastError = err;
      log(
        `[RETRY] Network error for ${userId} (attempt ${attempt}/${attempts}): ${String(err).slice(0, 80)}`
      );
    }
    if (attempt < attempts) {
      log(
        `[RETRY] No devices found for ${userId} (attempt ${attempt}/${attempts}), retrying in ${delayMs / 1000}s...`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return answered ? { devices: [] } : { devices: [], unread: lastError };
}

/**
 * A GROUP THIS DEVICE CREATED OWES NO HISTORY AUDIT - recorded on SUCCESS only.
 *
 * The audit (`groupsOwingAudit`, run by every connection pass) asks a member whether this device holds
 * the same history as everyone else, once per local group it has never asked about. A group this
 * device created has no past anybody else could hold, so the ask is empty by construction - and it was
 * made: LEAF-REFRESH-1 (2026-11-16) showed the next connection asking about a group created just
 * before it. While the creation runs, the pass leaves the group out by the creation's mark
 * (`initializeConnection`), not by this record.
 *
 * WRITTEN ONLY ONCE THE CREATION SUCCEEDED, after its row is written and before the mark is released.
 * Written earlier, a tab that died mid-creation while the server group survived would come back to a
 * group it rejoins by Welcome under a discovery placeholder - a path that skips the post-Welcome
 * history ask because a row exists - with the audit already discharged: the messages its other
 * devices sent would never be asked for. A failed creation records nothing, so such a group is still
 * owed. Both creation paths run on the leading tab, a follower's included (delegated to these same
 * functions).
 */
function dischargeCreatedGroupAudit(mlsService: IMlsService, userId: string, groupId: string) {
  noteGroupsAudited(userId, mlsService.getDeviceId(), [groupId]);
}

/**
 * Dates a new group's name: sends its silent `groupNamed` statement `minted` (`sendNameStatement`) and
 * writes what it came to onto the row (`ownNameStatementOutcome`) - dated at a statement's rank when
 * answered. The statement is ALREADY recorded on the row, before its first save (`createOwnedGroup`),
 * so a send with no answer, one not made, one the receivers' bound refused, or a crash before the
 * send, is re-sent by the next connection's sweep (`nameStatementDue`: the row's own statement needs
 * no list, which never names a group this build created). NEVER a failed creation: the group exists
 * and works.
 */
async function stateCreatedGroupName(params: {
  mlsService: IMlsService;
  userId: string;
  deviceKeyB64: string;
  conversations: SvelteMap<string, Conversation>;
  conversationKey: string;
  minted: Omit<OwnNameStatement, 'answered'>;
  save: () => Promise<void>;
  log: (msg: string) => void;
}): Promise<void> {
  const { mlsService, userId, deviceKeyB64, conversations, conversationKey, minted, log } = params;
  // The send was claimed by the caller before the row's first save (`claimNameStatementSend`), so a
  // sweep in the gap leaves it; released here once its outcome is on the row, whatever happens.
  let outcome: Awaited<ReturnType<typeof sendNameStatement>>;
  let next: Conversation | null;
  try {
    outcome = await sendNameStatement({
      mlsService,
      groupId: conversationKey,
      userId,
      deviceKeyB64,
      minted,
    });
    // RE-READ AFTER THE AWAIT: a frame read meanwhile may have changed the row.
    const current = conversations.get(conversationKey);
    next = current ? ownNameStatementOutcome(current, minted, outcome) : null;
    if (next) {
      conversations.set(conversationKey, next);
      await params.save().catch((e: unknown) => {
        console.error(
          `[GROUP_NAME] ${conversationKey.slice(0, 8)}… name statement settled but not saved: ${String(e).slice(0, 120)}`
        );
      });
    }
  } finally {
    releaseNameStatementSend(conversationKey);
  }
  log(
    `[GROUP_NAME] creation's name statement for ${conversationKey.slice(0, 8)}…: ${Object.keys(outcome)[0]} - the row ${next?.nameSync?.statement === undefined ? 'settled' : 'still owes it, re-sent by the next connection'}`
  );
}

/**
 * Creates a new MLS multi-user group on the server, initialises the local
 * MLS state, and automatically adds all other devices belonging to the current user
 * in a single bulk commit to avoid epoch fragmentation.
 *
 * A BLANK `name` CREATES AN UNNAMED GROUP (owner, 2026-11-17): no name is sent to the server and the
 * row stores none, and every device draws it by its members' first names
 * (`resolveConversationListPresentation`, `groupTreeMembers.ts`). An unnamed group is never
 * a duplicate of another: two groups of the same people are two groups, as in any messenger.
 *
 * On failure the partially-created group is cleaned up server-side and the
 * conversation is removed from the reactive map, and the caller is told WHICH failure it was so the
 * creation modal can stay open and say so - see `ConversationOutcome`.
 */
export async function createNewGroup(
  name: string,
  deps: GroupCreationDeps
): Promise<ConversationOutcome> {
  const groupDisplayName = name.trim();
  const duplicateGroup =
    groupDisplayName &&
    Array.from(deps.conversations.values()).find(
      (c) =>
        (c.conversationType ?? 'group') === 'group' &&
        c.name.toLowerCase() === groupDisplayName.toLowerCase()
    );
  if (duplicateGroup) {
    deps.log(`Group not created: one with this name already exists.`);
    return { ok: false, reason: 'duplicate-group-name' };
  }
  return createOwnedGroup({ kind: 'group', name: groupDisplayName }, deps);
}

/**
 * Creates "Mes notes", this account's conversation with itself (server `kind: 'self'`, migration
 * 056), and opens it - the same creation as a named group, through the same encrypted path: the
 * server row and this device's enrolment, the local MLS group, and every OTHER device of the
 * account added in one commit with its Welcome. Only the server row and the identity differ: no
 * name, `isGroup: false`, one live per account.
 *
 * A live one on this device is opened, never created twice. When the server already holds one
 * (`SelfConversationExistsError`), its facts decide - never a wait on a clock:
 * - this device holds that group (its row was typed otherwise, or not written): the row is put
 *   right and opened;
 * - another device of the account holds it: `self-conversation-arriving`, and that device's
 *   Welcome brings the row;
 * - no other device holds it: nothing can ever bring it here, and its ciphertexts are readable by
 *   no device that is left - the server is asked once to end it and write a new one
 *   (`replaceUnheld`), and re-checks that under the group's seat lock.
 */
export async function createSelfConversation(
  deps: GroupCreationDeps
): Promise<ConversationOutcome> {
  const held = findSelfConversation(deps.conversations);
  // A ROW THIS DEVICE DOES NOT HOLD YET (the pending one discovery draws for a new device) IS NOT
  // "ARRIVING": whether a Welcome can ever come is the SERVER's fact (`otherHolders` of its 409), so the
  // creation below asks it - the one source of truth. The old group may be dead (its only holder revoked).
  let unheldRowKey: string | null = null;
  if (held) {
    const state = await selfTreeState(deps.mlsService, held[0], deps.userId);
    if (state === 'not_held') {
      unheldRowKey = held[0];
      deps.log(
        `[SELF] ${held[0].slice(0, 8)}... is drawn but not installed here - the server is asked whether a device holds it`
      );
    } else {
      if (state !== 'mine') return selfRefusal(state, held[0], deps);
      deps.log(`[SELF] self conversation ${held[0].slice(0, 8)}... already held - opened`);
      deps.selectConversation(held[0]);
      return { ok: true, key: held[0] };
    }
  }
  deps.log('[SELF] no self conversation on this device - creating one');
  let replaceUnheld = false;
  for (;;) {
    try {
      const created = await createOwnedGroup({ kind: 'self', replaceUnheld }, deps);
      // A group this device just made is the account's alone by construction, but the check is cheap
      // and is the one rule: every key returned for "Mes notes" was confirmed from its tree.
      if (created.ok && created.key) {
        const state = await selfTreeState(deps.mlsService, created.key, deps.userId);
        if (state !== 'mine') return selfRefusal(state, created.key, deps);
        clearSelfArriving(deps.userId);
        // The group the server replaced leaves no row behind: its pending placeholder is dropped.
        if (unheldRowKey !== null && unheldRowKey !== created.key) {
          // THE STORE TOO: discovery persisted this row, so a memory-only removal comes back at the next
          // restore (a POST and a 409 on every open, and a second "Mes notes" tile).
          await purgeLocalConversationRecord({
            conversations: deps.conversations,
            contactKey: unheldRowKey,
            groupId: unheldRowKey,
            userId: deps.userId,
            ...(deps.storage
              ? { deleteConversation: (key: string) => deps.storage!.deleteConversation(key) }
              : {}),
            log: deps.log,
          });
          deps.log(`[SELF] replaced unheld self row ${unheldRowKey.slice(0, 8)}... dropped`);
        }
      }
      return created;
    } catch (e) {
      // `createOwnedGroup` answers every other failure as a refusal; this one it hands back.
      if (!(e instanceof SelfConversationExistsError)) throw e;
      const short = e.groupId.slice(0, 8);
      if (holdsGroupState(deps.mlsService, e.groupId)) {
        // The server's 409 names a group; only its MLS tree says it is the account's own.
        const state = await selfTreeState(deps.mlsService, e.groupId, deps.userId);
        if (state !== 'mine') return selfRefusal(state, e.groupId, deps);
        deps.log(`[SELF] the live self conversation ${short}... is held here - its row put right`);
        clearSelfArriving(deps.userId);
        return openHeldSelfConversation(e.groupId, deps);
      }
      if (e.otherHolders > 0 || replaceUnheld) {
        deps.log(
          `[SELF] the live self conversation ${short}... is held by ${e.otherHolders} other device(s) - its Welcome brings it here`
        );
        // Durable, so a silent open does not ask the same question again (`silentOpenIsArriving`).
        noteSelfArriving(deps.userId, e.groupId);
        return { ok: false, reason: 'self-conversation-arriving' };
      }
      deps.log(
        `[SELF] the live self conversation ${short}... is held by no other device - asking the server to replace it`
      );
      replaceUnheld = true;
    }
  }
}

/** The refusal for a group typed self that its MLS tree does not confirm: arriving, or a failure (logged by the check). */
function selfRefusal(
  state: SelfTreeState,
  groupId: string,
  deps: GroupCreationDeps
): ConversationOutcome {
  if (state === 'not_held') {
    deps.log(`[SELF] ${groupId.slice(0, 8)}... not installed here yet - its Welcome brings it`);
    return { ok: false, reason: 'self-conversation-arriving' };
  }
  deps.log(
    `[SELF] ${groupId.slice(0, 8)}... is not confirmed as this account's own (${state}) - not used`
  );
  return { ok: false, reason: 'creation-failed' };
}

/**
 * Opens the self group `groupId` this device holds, its row written - or re-typed - as "Mes notes":
 * the answer to a 409 naming a group this device already has.
 */
async function openHeldSelfConversation(
  groupId: string,
  deps: GroupCreationDeps
): Promise<ConversationOutcome> {
  const known = [...deps.conversations.entries()].find(([, c]) => c.id === groupId);
  const key = known?.[0] ?? groupId;
  deps.conversations.set(
    key,
    known
      ? retaggedAsSelf(known[1])
      : buildConversationRow({
          id: groupId,
          lifecycle: 'active',
          identity: selfConversationIdentity(),
        })
  );
  await deps.saveConversation(key).catch((err: unknown) => {
    deps.log(`[WARN] Self conversation persistence failed for ${groupId}: ${String(err)}`);
  });
  deps.selectConversation(key);
  return { ok: true, key };
}

/**
 * The devices of `devices` whose build stated the "Mes notes" capability - the only ones a self group
 * is given (an older build reads it as a group it may delete; the server refuses its Add whole).
 */
export function devicesKnowingSelf<T extends { selfConversationVersion: number }>(
  devices: readonly T[]
): T[] {
  return devices.filter((d) => d.selfConversationVersion >= SELF_CONVERSATION_VERSION);
}

/** What {@link createOwnedGroup} creates: a named (or unnamed) group chat, or "Mes notes". */
type OwnedGroupSpec = { kind: 'group'; name: string } | { kind: 'self'; replaceUnheld: boolean };

/**
 * The one creation of a group this device owns from its first epoch - a group chat or "Mes notes":
 * register, create locally, add the account's other devices, persist, present. See
 * {@link createNewGroup} and {@link createSelfConversation}.
 */
async function createOwnedGroup(
  spec: OwnedGroupSpec,
  deps: GroupCreationDeps
): Promise<ConversationOutcome> {
  const {
    mlsService,
    userId,
    deviceKeyB64,
    conversations,
    selectConversation,
    saveConversation,
    log,
  } = deps;

  const groupDisplayName = spec.kind === 'group' ? spec.name : '';

  let groupId: string | undefined;
  let conversationKey: string | undefined;
  let releaseCreationMark: (() => void) | undefined;

  try {
    // `null`, ALWAYS: the server is never told a group's name (sealed names, step 3; principle 1 of
    // docs/principes.md). The members learn it from the silent statement sent right after the row is
    // written (`stateCreatedGroupName`), and a newcomer from the join push.
    groupId =
      spec.kind === 'self'
        ? await mlsService.createRemoteGroup(null, false, 'self', {
            replaceUnheld: spec.replaceUnheld,
          }) // one person: never a group chat
        : await mlsService.createRemoteGroup(null, true); // true = multi-user group
    conversationKey = groupId;
    // MARKED BEFORE THE SERVER CAN LIST IT, released in the `finally` once the row is written or the
    // group deleted: the connection sweeps read this mark rather than take the listed, rowless group
    // for one this device lost (`groupsInCreation.ts`).
    releaseCreationMark = markGroupInCreation(groupId);

    // THE MEMBERSHIP IS REGISTERED BEFORE THE LOCAL GROUP EXISTS, AND THE ORDER IS AN INVARIANT.
    //
    // `registerMember` is what puts this user into `dm_group_members`, and that table is what
    // `GET /api/mls/users/:id/groups` answers from - the one list every sweep uses to decide
    // whether a local group still has anything to belong to. Creating the local MLS group first
    // opened a window in which the group EXISTS locally and CANNOT be named by the server list, so
    // a concurrent sweep saw precisely the shape a dead group has and destroyed it (see the note
    // in `initializeConnection`, and the P1 measured on 2026-08-30).
    //
    // Registering first makes the implication hold in one direction for ever: if a group is in
    // `getLocalGroups()`, the server already names it. There is no interval to get right and no
    // clock involved - the window is gone rather than narrowed.
    //
    // The reverse failure is strictly better and already handled: a membership whose local group
    // never got created leaves a server-side orphan, which the outer catch deletes.
    await mlsService.registerMember(groupId, userId);
    // A group chat says it is one in its signed context; "Mes notes" has one member and is no
    // candidate for confusion with a DM.
    await mlsService.createGroup(groupId, spec.kind === 'group' ? { kind: 'group' } : undefined);

    // Add own other devices to the group - use a single bulk commit to avoid
    // epoch fragmentation (sequential addMember would create one commit per device,
    // causing WrongEpoch errors on already-joined devices).
    // Best-effort: a network error fetching OUR own device list must not abort group creation
    // (other devices recover via their own welcome_request). `[]` => create the group with
    // the current device only.
    const otherDevices = (await mlsService.fetchUserDevices(userId).catch(() => [])).filter(
      (d) => d.deviceId !== mlsService.getDeviceId()
    );
    // "MES NOTES" IS GIVEN ONLY TO A DEVICE WHOSE BUILD KNOWS IT: an older build would read it as a
    // group it may delete, and the server refuses its Add whole. Not a fault - it joins once it
    // updates and re-registers - so said as a plain line.
    const ownDevices = spec.kind === 'self' ? devicesKnowingSelf(otherDevices) : otherDevices;
    if (ownDevices.length < otherDevices.length) {
      log(
        `[SELF] ${otherDevices.length - ownDevices.length} other device(s) not added - their build does not know "Mes notes" yet`
      );
    }
    log(
      `[GROUP] My other devices: ${ownDevices.length} (${ownDevices.map((d) => d.deviceId).join(', ')})`
    );

    if (ownDevices.length > 0) {
      const lockAcquired = await mlsService.acquireAddLock(groupId).catch(() => false);
      try {
        // Staged transaction (C7-A), rebuilt on a lost race (`commitRace.ts`): exclude every
        // candidate device from the commit broadcast (the added subset receives the Welcome
        // instead; skipped devices are not in the group anyway). Own devices that joined by their
        // own external commit meanwhile already hold a leaf, and are not added twice.
        const raced = await addDevicesRebuildingOnRace(
          mlsService,
          groupId,
          userId,
          ownDevices.map((d) => ({ ...d, userId })),
          log
        );
        if (raced.kind === 'added') {
          const bulk = raced;
          log(
            `[GROUP] addMembersBulk result: welcome=${!!bulk.welcome} (${bulk.welcome?.length ?? 0} bytes), added=${bulk.addedDeviceIds.length} (${bulk.addedDeviceIds.join(', ')})`
          );
          warnSkippedKeyPackages(bulk.skipped, groupId, '[GROUP]', log);

          // All added devices belong to the current user; deliveries run in parallel.
          await deliverWelcomes({
            mlsService,
            groupId,
            bulk,
            ownerOf: () => userId,
            tag: '[GROUP]',
            log,
          });
        }

        // Save MLS state after the merged commit (crash-safety).
        await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
      } catch (e) {
        // A follower tab can commit nothing, so the group cannot be completed here at all.
        if (e instanceof FollowerTabCommitError) throw e;
        log(`Error syncing own devices: ${e}`);
        console.error('[GROUP] Sync own devices failed:', e);
      } finally {
        if (lockAcquired)
          await mlsService
            .releaseAddLock(groupId)
            .catch(swallowed('ADD_LOCK', 'releasing the add lock (it expires on its own)'));
      }
    } else {
      // No other devices: still save state after createGroup.
      await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
    }

    // A GROUP WITH NO LOCAL MLS STATE IS NOT A CREATED GROUP, AND MUST NEVER BE ANNOUNCED AS ONE.
    //
    // The member-sync block above catches deliberately: one device's Welcome failing is not a
    // reason to abort a group, and those devices recover through their own `welcome_request`. But
    // the same catch also swallowed the case where the group itself had ceased to exist locally,
    // and execution walked straight on to `[OK] Group created.` - 68 ms after the state was gone,
    // measured 2026-08-30. The user was shown a working conversation whose every member, the
    // creator included, was locked out for ever.
    //
    // THE CHECK IS A FACT, NOT AN ERROR MESSAGE. Classifying by the text of a caught exception
    // would make this the one call site that understands that prose; `getLocalGroups()` answers
    // the only question that matters here - does this device hold the state - and it answers false
    // exactly when something forgot the group. Failing here hands the outer catch a group to clean
    // up server-side, which is the correct outcome: no group at all beats an unusable one.
    if (!holdsGroupState(mlsService, groupId)) {
      throw new Error(
        `Local MLS state for ${groupId} disappeared during creation - refusing to present the group`
      );
    }

    // THE CREATION'S NAME STATEMENT IS MINTED AND RECORDED BEFORE THE ROW'S FIRST SAVE: the server
    // is never told the name (sealed names, step 3), so this record is the only thing that lets a
    // statement lost to no answer, or to a crash before it left, be re-sent by the next sweep.
    const createdStatement: Omit<OwnNameStatement, 'answered'> | null = groupDisplayName
      ? { name: groupDisplayName, messageId: crypto.randomUUID(), sentAt: Date.now() }
      : null;
    const undatedRow = buildConversationRow({
      id: groupId,
      lifecycle: 'active',
      identity:
        spec.kind === 'self'
          ? selfConversationIdentity()
          : {
              conversationType: 'group',
              contactName: groupDisplayName,
              displayName: groupDisplayName, // preserve original casing for display
            },
      // The creation moment seeds the ordering of a conversation that holds only notices; the
      // first real message replaces it (conversationRecency). Not `startedAt`: that is the
      // server's write-once fact and a local clock would pre-empt it.
      lastMessageAt: Date.now(),
    });
    // THE CREATOR'S CHOSEN NAME IS DELIBERATE, SO IT IS DATED FROM THE MOMENT IT IS CHOSEN, at the
    // statement's own minted time: an undated row reads as a stored member's name an older build
    // wrote (`isStaleMemberName`), and a creator who named the group after a member would see the
    // tree label on their own new group until the statement landed (never, if the send fails). The
    // statement stays the source of truth for the others: its server time replaces this date when it
    // lands (`ownNameStatementOutcome`), at the same rank.
    const dated = createdStatement
      ? withDatedGroupName(undatedRow, {
          name: createdStatement.name,
          at: createdStatement.sentAt,
          statement: true,
        })
      : null;
    const createdRow = dated && 'row' in dated ? dated.row : undatedRow;
    // ITS SEND IS CLAIMED BEFORE THE RECORD IS VISIBLE: a connection sweep reading the row in the gap
    // before `stateCreatedGroupName` sends would otherwise send the same `messageId` too. Released
    // by that send once handed to it, or here if anything from the claim to the hand-off throws -
    // the save, but also a synchronous throw in the writes around it (review of #4369).
    let claimHandedOff = false;
    if (createdStatement) claimNameStatementSend(groupId);
    try {
      conversations.set(
        conversationKey,
        createdStatement ? withNameSync(createdRow, { statement: createdStatement }) : createdRow
      );
      selectConversation(conversationKey);
      await saveConversation(conversationKey);
      dischargeCreatedGroupAudit(mlsService, userId, groupId);
      // THE NAME IS DATED AT CREATION, by a silent statement in the group's first epoch
      // (sealed-names.md, step 2). An invitee admitted after it lands is handed the name dated by the
      // join push; one whose Add crossed it reads it live if it went out in the new epoch, and
      // otherwise from the join push of whoever admitted it. The server's list never names it (sealed
      // names, step 3), so no device restates it from there: only this device's recorded statement is
      // re-sent.
      if (createdStatement) {
        // NOT AWAITED: the creation returns at once, and the statement's outcome is written on the
        // row when it comes (`ownNameStatementOutcome`) - one that did not land is re-sent by the next
        // sweep from the record written above. From here, the send owns the claim.
        claimHandedOff = true;
        void stateCreatedGroupName({
          mlsService,
          userId,
          deviceKeyB64,
          conversations,
          conversationKey,
          minted: createdStatement,
          save: () => saveConversation(conversationKey!),
          log,
        }).catch((e: unknown) => {
          // ONE WRITE, AT ERROR LEVEL: `log` is `appendLog` in production, which is `console.log`
          // (utils/sessionLog.ts), so writing the line to both would store it twice in the in-app log.
          console.error(
            `[GROUP_NAME] creation's name statement for ${groupId!.slice(0, 8)}… threw - the next sweep states it: ${String(e).slice(0, 120)}`
          );
        });
      }
    } finally {
      if (createdStatement && !claimHandedOff) releaseNameStatementSend(groupId);
    }
    log(`[OK] Group ${groupId} created.`);
    // MLS commits from group setup can leave the catch-up overlay stuck on mobile if begin/end desync.
    queueMicrotask(() => {
      if (globalMessaging.isMessageCatchupActive) {
        globalMessaging.resetMessageCatchupState();
      }
    });
    return { ok: true, key: conversationKey };
  } catch (e) {
    // THE SERVER ALREADY HOLDS A LIVE "MES NOTES": it wrote nothing for this attempt, so there is no
    // orphan to delete - handed back with its facts, which `createSelfConversation` decides on.
    if (e instanceof SelfConversationExistsError) {
      globalMessaging.resetMessageCatchupState();
      throw e;
    }
    // THE SERVER WROTE AN ORDINARY GROUP FOR "MES NOTES" (it predates the self kind): that group is
    // deleted as the ordinary group it is - no `?kind=self`, which such a server does not read - and
    // the creation is refused, never presented as notes another device would not agree on.
    if (e instanceof SelfConversationUnsupportedError) {
      globalMessaging.resetMessageCatchupState();
      try {
        await mlsService.deleteGroupOnServer(e.groupId);
        log(
          `[SELF] the server does not know "Mes notes" - the ordinary group ${e.groupId.slice(0, 8)}... it wrote was deleted`
        );
      } catch (cleanupError) {
        logBestEffortGroupDeleteFailure(e.groupId, cleanupError, 'self conversation unsupported');
      }
      return { ok: false, reason: 'self-conversation-unsupported' };
    }
    log(`Group creation error: ${String(e)}`);
    console.error('[GROUP] createNewGroup failed:', e);
    globalMessaging.resetMessageCatchupState();
    if (conversationKey) conversations.delete(conversationKey);

    // Best-effort: clean up the orphan remote group
    if (groupId) {
      try {
        // A self group is deleted only by a request that says it knows the kind (the server refuses
        // any other - an older build's delete).
        await (spec.kind === 'self'
          ? mlsService.deleteGroupOnServer(groupId, 'self')
          : mlsService.deleteGroupOnServer(groupId));
      } catch (cleanupError) {
        // Non-blocking
        logBestEffortGroupDeleteFailure(groupId, cleanupError, 'failed group creation');
      }
    }
    return { ok: false, reason: creationRefusal(e) };
  } finally {
    releaseCreationMark?.();
  }
}

/** Why an invitation added nobody - see {@link BulkAdditionOutcome}. */
export type BulkAdditionRefusal =
  /** No user id was named. */
  | 'nobody-named'
  /**
   * A block stands between the inviter and every named user it could check (an unanswered check
   * for every one of them is `unreachable` or `failed` instead, the read's own reasons).
   */
  | 'nobody-reachable'
  /** No named user has a device to add. */
  | 'no-devices'
  /** Another device holds the group's add lock: nothing was staged, the invite can be retried. */
  | 'add-lock-busy'
  /**
   * Another device holds the group's add lock, and this FIRST invitation was recorded as owed
   * (`owedInvitations.ts`): nothing staged YET, and nothing for the member to retry - it is
   * re-planned when that lock ends, by an event (its server-stated end, a commit applied in the
   * group, the next connection), and every ending that does not complete it is told.
   */
  | 'add-lock-owed'
  /** The add-lock request got no answer (transport error, non-2xx): nothing is known of another device. */
  | 'add-lock-unanswered'
  /** The commit added no device - every key package was skipped (logged per device). */
  | 'no-device-added'
  /**
   * The Add commit lost a race (`epoch_mismatch` / `concurrent_commit`) and no progress was proven,
   * so it was not rebuilt: nothing was added, the invite can be retried.
   */
  | 'commit-race-lost'
  /**
   * A person on the roster when the invitation began was taken off it by a concurrent Remove while
   * the Add was being rebuilt: the invitation stopped rather than undo that removal. Nothing added.
   */
  | 'removed-meanwhile'
  /**
   * The tree could not be confirmed at the server's epoch, so which invited devices already hold a
   * leaf is unknown: nothing was staged, the invite can be retried.
   */
  | 'tree-unconfirmed'
  /**
   * The Add commit got NO ANSWER: it is kept, with the invitation in its intent, and settled at the
   * next connection - merged if it landed, re-planned if it did not (`owedInvitations.ts`). Nothing
   * added YET, and nothing for the member to retry.
   */
  | 'outcome-unknown'
  /**
   * An EARLIER commit of the conversation is still unanswered, so this invitation staged nothing
   * (`PreviousCommitUnresolvedError`): nothing kept of it, the member retries once back online.
   */
  | 'previous-commit-unresolved'
  /**
   * A request the invitation needed BEFORE its commit left got no answer (`TransportFailureError`,
   * typed at the throw - never a `CommitOutcomeUnknownError`, which is `outcome-unknown`): nothing
   * was staged and nothing is kept, so the member retries once back online. A no-answer is not a
   * failure of the invitation, and is not said as one.
   */
  | 'unreachable'
  /** Something threw before the commit merged that is neither of the above (logged, with its cause). */
  | 'failed';

/**
 * A person the invitation named and did not invite while it added others - the member is told, by
 * name ({@link BulkAdditionOutcome}). A person a BLOCK stands between is not one: that skip is
 * deliberate, and logged as such.
 *
 * - `unchecked`: a read about them got no usable answer - whether a block stands between you, or
 *   which devices they have. Inviting them again may work.
 * - `no-device`: the server answered that they have no device to add.
 */
export interface InviteeLeftOut {
  userId: string;
  /**
   * `unchecked`: a read about them got no answer. `no-device`: the server answered that they have
   * none. `no-key-package`: every device of theirs was skipped by the Add (an expired, absent or
   * untrusted KeyPackage, logged per device by `warnSkippedKeyPackages`).
   */
  why: 'unchecked' | 'no-device' | 'no-key-package';
}

/**
 * What an invitation did, read by a caller that must not report success it did not have - the
 * answer to a join ask (`approveJoinRequest`) keeps the ask on screen unless its person was added.
 *
 * `added` means the Add COMMIT MERGED with at least one device of each user in `addedUsers`: they
 * are in the tree. A Welcome lost after that is the joiner's own recovery (`welcome_request`, now a
 * member's device), so it does not unmake the Add. `leftOut` names whoever the gesture named and the
 * Add did not reach ({@link InviteeLeftOut}) - present only when someone was: a success that drops
 * a person without a word is a partial loss the member cannot see.
 */
export type BulkAdditionOutcome =
  | { kind: 'added'; addedUsers: string[]; leftOut?: InviteeLeftOut[] }
  | { kind: 'not-added'; reason: BulkAdditionRefusal };

/**
 * The outcome of one pass of the Add, with the error that decided it when one did - kept beside the
 * outcome rather than in it, so the ONE line that narrates the outcome can carry it
 * ({@link narrateBulkAddition}) while callers compare outcomes as values.
 */
interface BulkAdditionAttempt {
  outcome: BulkAdditionOutcome;
  cause?: unknown;
  /** What kept each `unchecked` person out - carried to the same line, never swallowed. */
  leftOutCauses?: ReadonlyMap<string, unknown>;
  /**
   * The refusal is the DESIGNED end of a race the member lost on purpose (a Decline or a departure
   * the gate dated by the seat generation the Add carried): said at info, never as a fault.
   */
  designed?: boolean;
}

/**
 * Whether `e` is an error this code TYPED at its throw - an answer of the server
 * (`ApiRefusalError`, a gate refusal included) or a request that got none (`TransportFailureError`).
 * Such an outcome is expected and named, so its line carries no stack; anything else is the visible
 * end of a defect and is reported as one.
 */
function isTypedFailure(e: unknown): boolean {
  return e instanceof ApiRefusalError || e instanceof CommitRefusedError || isTransportFailure(e);
}

/**
 * THE ONE LINE AN INVITATION'S OUTCOME IS LOGGED AS (TOK-2, 1.4.1 campaign: one failed Add was said
 * three times in 3 ms - an untagged log line, an error with a stack, and the reporter's echo). Said
 * here, once, for every caller - the gesture, a join ask's answer, a lost invitation's re-plan - and
 * at the level the outcome deserves: `info` for the designed end of a lost race, `warn` for a refusal
 * or a typed failure, `error` with its stack only for a cause nothing typed. A success that left someone out is a `warn` naming them. A plain
 * success is narrated where it happens, as before.
 */
function narrateBulkAddition(
  groupId: string,
  { outcome, cause, leftOutCauses, designed }: BulkAdditionAttempt,
  resumed: ResumedInvitation | undefined
): void {
  const where = `${groupId.slice(0, 8)}...${resumed ? ` (the invitation lost at epoch ${resumed.baseEpoch}, re-planned)` : ''}`;
  if (outcome.kind === 'added') {
    if (!outcome.leftOut?.length) return;
    const named = outcome.leftOut.map((l) => {
      const why = leftOutCauses?.get(l.userId);
      return `${l.userId} (${l.why}${why === undefined ? '' : `: ${String(why).slice(0, 120)}`})`;
    });
    console.warn(
      `[GROUP] an invitation in ${where} added ${outcome.addedUsers.length} person(s) and left out ${named.join(', ')}`
    );
    return;
  }
  // OWED IS NOT REFUSED: nothing is wrong, the invitation waits on another device's Add.
  if (outcome.reason === 'add-lock-owed') {
    console.info(
      `[GROUP] an invitation in ${where} waits on another device's add lock - owed, re-planned when that lock ends`
    );
    return;
  }
  const line = `[GROUP] an invitation added nobody (${outcome.reason}) in ${where}${cause === undefined ? '' : `: ${String(cause).slice(0, 240)}`}`;
  if (outcome.reason === 'failed' && !isTypedFailure(cause)) console.error(line, cause);
  else if (designed) console.info(line);
  else console.warn(line);
}

/**
 * The reason an invitation that found nobody to stage gives, when some device reads went UNANSWERED
 * rather than answered empty: a no-answer is `unreachable` (try again once back online), anything
 * else that kept the read from answering is `failed`.
 */
function unreadDevicesReason(unread: readonly unknown[]): BulkAdditionRefusal {
  return unread.every(isTransportFailure) ? 'unreachable' : 'failed';
}

/**
 * Core helper that collects all devices for the given user IDs, adds them to
 * the MLS group in a single bulk commit, delivers Welcome messages per-device,
 * and broadcasts a `memberAdded` system event to all existing members - writing the inviter's own
 * notice under the frame's id, since MLS never hands this device its own frame.
 *
 * A person the Add could not check, or who has no device, is left out while the others are added -
 * and NAMED in the outcome (`leftOut`), so the member learns it.
 *
 * NEVER THROWS, AND SAYS WHAT HAPPENED INSTEAD ({@link BulkAdditionOutcome}): every early return
 * and the catch-all name their reason, so a caller can tell an Add from a refusal - and the outcome
 * is logged ONCE, here ({@link narrateBulkAddition}), whoever the caller is.
 *
 * `resumed` is set only by {@link replanLostInvitation}: the same invitation, made again after its
 * kept commit did not land. `answering` only by a member's answer to a join ask: the ask it answers.
 *
 * A PERSON THE GATE REFUSED TO ADMIT (`admit_refused` - a Decline or a departure recorded after the
 * Add was decided, a block) is never given a leaf: the commit is rebuilt without them
 * (`addDevicesRebuildingOnRace`) and they are absent from `addedUsers`; when nobody is left, the
 * invite is `removed-meanwhile`. A member-add call that answers `MemberNotAdmittedError` after the
 * commit merged means the person departed since the commit: no Welcome, not announced, and the
 * departure's own Remove takes their leaf.
 */
async function processBulkAddition(
  memberIds: string[],
  conversation: Conversation,
  deps: InviteDeps,
  resumed?: ResumedInvitation,
  answering?: AnsweredJoinAsk
): Promise<BulkAdditionOutcome> {
  // RAISED AT THE GESTURE, NOT AT THE COMMIT'S LOCK: the seconds of device reads before the commit
  // are the window a call dialled by this client sealed its invite at the old epoch in
  // (`ownMembershipCommit.ts`). Lowered in a `finally`, whatever the Add ends as.
  const lower = holdOwnMembershipCommit(conversation.id);
  try {
    const attempt = await attemptBulkAddition(
      memberIds,
      conversation,
      deps,
      resumed,
      answering,
      lower
    );
    narrateBulkAddition(conversation.id, attempt, resumed);
    return attempt.outcome;
  } finally {
    lower();
  }
}

/** The body of {@link processBulkAddition}: what it did, and the error that decided it - unlogged. */
async function attemptBulkAddition(
  memberIds: string[],
  conversation: Conversation,
  deps: InviteDeps,
  resumed?: ResumedInvitation,
  answering?: AnsweredJoinAsk,
  /** Lowers the call hold (`ownMembershipCommit.ts`); idempotent, called once the Welcomes are out. */
  releaseCallHold: () => void = () => {}
): Promise<BulkAdditionAttempt> {
  const { mlsService, userId, deviceKeyB64, log } = deps;
  const notAdded = (reason: BulkAdditionRefusal, cause?: unknown): BulkAdditionAttempt => ({
    outcome: { kind: 'not-added', reason },
    ...(cause === undefined ? {} : { cause }),
  });
  if (memberIds.length === 0) return notAdded('nobody-named');

  let targetUsers = memberIds.map((m) => m.trim().toLowerCase()).filter(Boolean);
  if (targetUsers.length === 0) return notAdded('nobody-named');

  log(`Inviting ${targetUsers.length} member(s): ${targetUsers.join(', ')}...`);

  // WHOEVER THE GESTURE NAMED AND THIS ADD DOES NOT REACH, while it adds others: told to the member
  // with the outcome, by name - never a success that silently drops a person.
  const leftOut: InviteeLeftOut[] = [];
  const leftOutCauses = new Map<string, unknown>();

  // Whether this Add went out WITH a seat generation (see `rosterPremise`). Without one the server
  // cannot date the departures it checks, so its refusal is a client-side read failure and not a race.
  let seatGenerationCarried = false;

  // Same reason as the 1-to-1 path: the server's refusal at `addGroupMember` is authoritative, but
  // it lands after the Welcomes have gone out. Anyone a block stands between is dropped from the
  // batch here, and the rest of the invitation proceeds - one blocked person must not cancel an
  // invitation naming four others. A check that got no answer is NOT a block: that person is left
  // out and named (`unchecked`), the block itself being the one deliberate silent skip.
  const reachable: string[] = [];
  for (const target of targetUsers) {
    try {
      if (await isBlockedWith(target)) {
        log(`[INVITE] Skipped ${target}: a block stands between them and you.`);
        continue;
      }
      reachable.push(target);
    } catch (e) {
      leftOut.push({ userId: target, why: 'unchecked' });
      leftOutCauses.set(target, e);
    }
  }
  if (reachable.length === 0) {
    // NO CHECK ANSWERED, NOBODY BLOCKED: that is a read that failed, not a block - said with the
    // reason a device read that got no answer gives (`unreachable` when nothing answered).
    if (leftOutCauses.size === targetUsers.length) {
      const causes = [...leftOutCauses.values()];
      return notAdded(unreadDevicesReason(causes), causes[0]);
    }
    return notAdded('nobody-reachable', leftOutCauses.values().next().value);
  }
  targetUsers = reachable;

  // Set once the Add commit has MERGED: from then on the users are in the tree whatever fails next.
  let addedUsers: Set<string> | null = null;
  // Refused by the gate (left out of the commit), or departed between the merge and the member-add
  // call: not added, whatever else the commit did.
  const notAdmitted = new Set<string>();
  try {
    await mlsService.registerMember(conversation.id, userId);

    // Collect devices for ALL users. Fetches are independent reads (no MLS constraint),
    // so they run in parallel instead of one sequential retry loop per user.
    const allDevices: any[] = [];
    const userMap = new Map<string, string>(); // deviceId -> userId

    const deviceFetches = await Promise.all(
      targetUsers.map(async (targetUser) => ({
        targetUser,
        read: await readDevicesWithRetry(mlsService, targetUser, log),
      }))
    );
    const unread: unknown[] = [];
    for (const { targetUser, read } of deviceFetches) {
      if (read.devices.length === 0) {
        // An answered empty list is "no device"; a read nothing answered is "not known" - both are
        // left out and named, and only the second is a reason to try again.
        leftOut.push({ userId: targetUser, why: 'unread' in read ? 'unchecked' : 'no-device' });
        if ('unread' in read) {
          unread.push(read.unread);
          leftOutCauses.set(targetUser, read.unread);
        }
        continue;
      }
      read.devices.forEach((d: any) => {
        allDevices.push({ ...d, userId: targetUser });
        userMap.set(d.deviceId, targetUser);
      });
    }

    if (allDevices.length === 0) {
      // Nobody to stage. Said as "no device" only when the server SAID so for everyone left.
      if (unread.length === 0) return notAdded('no-devices');
      return notAdded(unreadDevicesReason(unread), unread[0]);
    }

    // A MEMBER'S FIRST INVITATION THAT MEETS ANOTHER DEVICE'S LOCK IS OWED, NOT REFUSED: it takes the
    // path a lost invitation waiting on `add-lock` already takes (`replanLostInvitation`), lifted by
    // the events that end that lock - never a retry on a clock. A creation is the case that made it
    // necessary: any real Add by one of the creator's other devices in that second would otherwise
    // create the group holding its creator alone (1.7.0-alpha.10). Not for a re-plan (it already IS
    // an owed entry) nor for a join ask's answer (the member tapped it, and is told it is busy).
    const oweIfHeld =
      resumed === undefined && answering === undefined
        ? () => owedInvitationOf(mlsService, conversation.id, targetUsers, log)
        : undefined;
    const lock = await mlsService
      .acquireAddLockAnswer(conversation.id, oweIfHeld)
      .catch(() => 'unanswered' as const);
    // ONLY AN ANSWERED REFUSAL IS "ANOTHER DEVICE IS ADDING": a lock request that got no answer says
    // nothing about anyone else, and is a failure the member may retry. Said once, by the outcome's
    // own line (`narrateBulkAddition`).
    if (lock === 'owed') return notAdded('add-lock-owed');
    if (lock !== 'taken')
      return notAdded(lock === 'held' ? 'add-lock-busy' : 'add-lock-unanswered');

    // Users registered server-side AND whose Welcome was accepted: only those are announced.
    const announcedUsers = new Set<string>();

    try {
      // Add all devices in one staged MLS commit (C7-A), REBUILT ON A LOST RACE (`commitRace.ts`):
      // a refusal whose catch-up moved the epoch is staged again on the tree that won, offering only
      // the devices still without a leaf (CC-1, CC-4). Every candidate is excluded from the commit
      // broadcast (the added subset receives the Welcome instead).
      //
      // A REBUILD RE-CONFIRMS THE GESTURE'S PREMISE FIRST (`rosterPremise`): the commit that won may
      // be a Remove of the very person invited, and an invitation must never undo a removal.
      //
      // THE INVITATION RIDES IN THE COMMIT'S INTENT, with its roster baseline: a commit that is KEPT
      // (no answer) and then does not land is re-planned from it, never lost (`owedInvitations.ts`).
      //
      // A RESUMED invitation's premise reads the tree's own departures, so it is checked on the tree
      // CONFIRMED at the server's epoch (`premiseReadsTree`): the Remove that undoes it may be in the
      // very commits this device catches up on.
      const premise = await rosterPremise(
        mlsService,
        conversation.id,
        targetUsers,
        log,
        resumed,
        answering
      );
      seatGenerationCarried = premise.seatGeneration !== undefined;
      const raced = await addDevicesRebuildingOnRace(
        mlsService,
        conversation.id,
        userId,
        allDevices,
        log,
        {
          confirmPremise: premise.check,
          premiseReadsTree: resumed !== undefined,
          ...(premise.beforeStage ? { beforeStage: premise.beforeStage } : {}),
          invitation: {
            users: targetUsers,
            ...(premise.rostered ? { rostered: premise.rostered } : {}),
            ...(premise.seatGeneration !== undefined
              ? { seatGeneration: premise.seatGeneration }
              : {}),
          },
        }
      );
      for (const u of raced.notAdmitted) notAdmitted.add(u);
      if (raced.kind === 'already-in-tree') {
        // The tree, CONFIRMED at the server's epoch, holds every one of them: their Welcome and
        // registration were the winning commit's author's. The Add is done, nothing announced twice.
        addedUsers = new Set(
          allDevices.map((d) => d.userId).filter((u: string) => !notAdmitted.has(u))
        );
        if (addedUsers.size === 0) return notAdded('removed-meanwhile');
        log(`[SYNC] every invited device already holds a leaf - added by another member's commit`);
        return { outcome: addedOutcome(addedUsers, leftOut), leftOutCauses };
      }
      const bulk = raced;
      // MERGED: the users are in the tree from here on, so whatever throws next cannot say "nobody
      // added" - recorded BEFORE the first await that could throw.
      const added = new Set(
        bulk.addedDeviceIds.map((did) => userMap.get(did)).filter((u): u is string => !!u)
      );
      addedUsers = added;
      warnSkippedKeyPackages(bulk.skipped, conversation.id, '[SYNC]', log);
      // A PERSON WHOSE EVERY DEVICE WAS SKIPPED is not in the commit while the others are: left out
      // and named, never dropped in silence (the skip itself is logged per device just above).
      leftOut.push(...everyDeviceSkipped(allDevices, bulk.skipped, added));

      await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);

      // THE SERVER NAMES A JOINER BEFORE ITS WELCOME CAN ARRIVE. The commit is merged, so every
      // added device is already in the ratchet tree whether or not its Welcome is ever delivered;
      // registering only AFTER delivery left a window (an inviter dying between the two) in which a
      // member held key material and the delivery service did not know it, and nothing repaired
      // that. Registration is user-level (one upsert per user, not per device). A user whose
      // registration fails gets no Welcome from here: a Welcome to an unregistered member is the
      // broken state itself, and the joiner recovers through its own welcome_request.
      log(`[SYNC] bulk.addedDeviceIds: ${bulk.addedDeviceIds.join(', ')}`);
      const registeredUsers = new Set<string>();
      await Promise.all(
        [...added].map(async (tUser) => {
          try {
            await mlsService.registerMember(conversation.id, tUser);
            registeredUsers.add(tUser);
          } catch (err) {
            if (err instanceof MemberNotAdmittedError) {
              // The commit admitted them; the server holds no seat for them NOW - a departure since
              // the merge, whose own Remove takes the leaf. Not announced, no Welcome.
              log(
                `[SYNC] [WARN] ${tUser} holds no seat after the accepted Add of ${conversation.id.slice(0, 8)}... (a departure since) - Welcome withheld`
              );
              notAdmitted.add(tUser);
              return;
            }
            log(`[WARN] registerMember failed for ${tUser}: ${String(err)} - Welcome withheld`);
          }
        })
      );

      // Deliver welcomes per-device in parallel; one failure never aborts the others.
      const deliveredUsers = await deliverWelcomes({
        mlsService,
        groupId: conversation.id,
        bulk,
        ownerOf: (did) => {
          const owner = userMap.get(did);
          return owner && registeredUsers.has(owner) ? owner : undefined;
        },
        tag: '[SYNC]',
        log,
      });
      for (const u of deliveredUsers) announcedUsers.add(u);
      // The epoch and the Welcomes are final: a call need not wait for the notice below.
      releaseCallHold();

      log(
        `[OK] Added: ${targetUsers.join(', ')} (${bulk.addedDeviceIds.length} device(s)). (${announcedUsers.size} user(s) delivered)`
      );
      console.log(
        `[SYNC] Members added: ${targetUsers.join(', ')} (${announcedUsers.size}/${targetUsers.length} delivered)`
      );
    } finally {
      await mlsService
        .releaseAddLock(conversation.id)
        .catch(swallowed('ADD_LOCK', 'releasing the add lock (it expires on its own)'));
    }

    // NOT ADMITTED IS NOT ADDED: refused by the gate (no leaf given), or departed since the merge.
    if (notAdmitted.size > 0) {
      for (const u of notAdmitted) addedUsers?.delete(u);
      log(`[SYNC] not added, the server did not admit them: ${[...notAdmitted].join(', ')}`);
      if (addedUsers === null || addedUsers.size === 0) return notAdded('removed-meanwhile');
    }

    // Broadcast member addition notification (one generic or multiple specific?)
    // Let's send one generic message listing all new users
    if (announcedUsers.size > 0) {
      try {
        // Our own notice is written under the frame's id once it is accepted: MLS never hands
        // this device its own frame, and every other device writes the row from it.
        await sendVisibleNotice(
          mlsService,
          conversation.id,
          'memberAdded',
          // The group's name rides along, as a provisional RELAY (never a statement): a newcomer admitted while its app is closed reads it
          // from THIS frame (it is in the epoch the Welcome opens), as nothing else reaches it.
          {
            newUsers: [...announcedUsers],
            // The row AS IT IS NOW: a frame read while this add waited for the lock may have dated it.
            ...memberAddedNameField(
              [...deps.conversations.values()].find((c) => c.id === conversation.id) ?? conversation
            ),
          },
          { contactName: conversation.id, actor: userId, addMessageToChat: deps.addMessageToChat }
        );
        await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
      } catch (e) {
        console.warn('Failed to broadcast member addition:', e);
      }
    } else {
      log(
        '[WARN] No Welcome delivered: no member addition will be announced until delivery succeeds.'
      );
      console.warn('[SYNC] No Welcome delivered - member addition notification skipped');
    }
  } catch (e: any) {
    // The one failure the member can act on, so it reaches them (`inviteMembersToCurrentGroup`).
    if (e instanceof FollowerTabCommitError) throw e;
    // NO ANSWER IS NOT A FAILURE. The commit is KEPT, with this invitation in its intent: accepted at
    // the next settlement it is merged, refused it is re-planned (`owedInvitations.ts`) - so the
    // member is told it will finish, never to try again (OFF-3: "the invitation failed" was false).
    // Unless the commit kept is an EARLIER one and this invitation never staged: then it is theirs.
    // Every branch below is said ONCE, by the outcome's own line (`narrateBulkAddition`), with the
    // error that decided it as its cause.
    if (e instanceof PreviousCommitUnresolvedError)
      return notAdded('previous-commit-unresolved', e);
    if (e instanceof CommitOutcomeUnknownError) return notAdded('outcome-unknown', e);
    // ABANDONED BEFORE ANY STAGE (`AddAbortedError`): nothing was committed or registered. A premise
    // that could not be READ is a rebuild that could not be justified - retried like a lost race.
    if (e instanceof AddAbortedError) {
      // Refused to admit everyone it named: a Decline, a departure or a block came first. With a seat
      // generation carried that is the designed outcome of a race the member lost on purpose, said at
      // info by the outcome's own line. WITHOUT one (the roster read failed, or an old resumed entry)
      // the server's refusal of an undated departure is a client-side read failure, so it still warns.
      const refusedAdmission = e.why === 'removed-meanwhile' || e.why === 'not-admitted';
      const designed =
        refusedAdmission && (seatGenerationCarried || e.seatGenerationKnown === true);
      const reason: BulkAdditionRefusal = refusedAdmission
        ? 'removed-meanwhile'
        : e.why === 'tree-unconfirmed'
          ? 'tree-unconfirmed'
          : 'commit-race-lost';
      return { ...notAdded(reason, e), designed };
    }
    const merged = addedUsers !== null && addedUsers.size > 0;
    // A RACE THAT PROVED NO PROGRESS (`rebuildableRefusal` declined it): another commit held or took
    // the epoch and this device could not see it land, so nothing was added and nothing may be
    // guessed. Its own reason, so the member is told to retry rather than that the Add broke.
    if (isCommitRaceRefusal(e) && !merged) return notAdded('commit-race-lost', e);
    // NO ANSWER BEFORE THE COMMIT LEFT (NET-3): typed at the throw, a `TransportFailureError` that is
    // not a `CommitOutcomeUnknownError` (handled above, as it subclasses it) means no stage was ever
    // sent - so nothing was staged or kept, and the member retries once back online.
    if (!merged && isTransportFailure(e)) return notAdded('unreachable', e);
    if (!merged) return notAdded('failed', e);
    // A throw AFTER the commit merged does not unmake the Add: the users are in the tree. It is the
    // visible end of something upstream, and said so - once.
    console.error(
      `[GROUP] an invitation in ${conversation.id.slice(0, 8)}... merged, then threw:`,
      e
    );
  }
  if (addedUsers === null || addedUsers.size === 0) return notAdded('no-device-added');
  return { outcome: addedOutcome(addedUsers, leftOut), leftOutCauses };
}

/** An `added` outcome, naming whoever was left out only when someone was. */
/**
 * The people of an Add whose EVERY device the commit skipped ({@link InviteeLeftOut} `no-key-package`)
 * and who were not added by another of their devices. A person with no device in `skipped` is not
 * here: whatever kept them out has its own reason.
 *
 * @param devices Every device the Add offered, each with the `userId` it belongs to.
 * @param skipped The devices the commit left out for their KeyPackage.
 * @param added The people the merged commit added.
 */
export function everyDeviceSkipped(
  devices: readonly { deviceId: string; userId: string }[],
  skipped: readonly { deviceId: string }[],
  added: ReadonlySet<string>
): InviteeLeftOut[] {
  if (skipped.length === 0) return [];
  const skippedIds = new Set(skipped.map((s) => s.deviceId));
  const byUser = new Map<string, boolean>();
  for (const d of devices) {
    byUser.set(d.userId, (byUser.get(d.userId) ?? true) && skippedIds.has(d.deviceId));
  }
  return [...byUser]
    .filter(([userId, allSkipped]) => allSkipped && !added.has(userId))
    .map(([userId]) => ({ userId, why: 'no-key-package' as const }));
}

function addedOutcome(
  addedUsers: ReadonlySet<string>,
  leftOut: readonly InviteeLeftOut[]
): BulkAdditionOutcome {
  return {
    kind: 'added',
    addedUsers: [...addedUsers],
    ...(leftOut.length > 0 ? { leftOut: [...leftOut] } : {}),
  };
}

/**
 * The premise of a member's invitation, re-checked before each REBUILD of its Add
 * (`addDevicesRebuildingOnRace`): every invited person who was on the roster when the invitation
 * began is still on it. A rebuild exists because another commit won, and that commit may be a Remove
 * of the very person invited (an approved join ask declined by another member, a member's device
 * re-added while an admin removes them) - re-adding them would undo it. The first pass needs no
 * check: it IS the gesture, made a moment ago.
 *
 * The roster is read once now, as the baseline. A baseline or a later read that fails proves
 * nothing, so a rebuild that needs it is abandoned (`premise-unreadable`) rather than guessed.
 *
 * WHAT IT CANNOT SEE: a person absent from the roster at the start, added AND removed by other
 * commits between two passes - the roster reads the same both times. The rebuild then re-adds them.
 *
 * **A RESUMED INVITATION (`resumed`) CHECKS ITS FIRST PASS TOO, AND SEES THAT CASE** - its gesture
 * was made before an absence, not a moment ago. Its baseline is the one recorded with the lost
 * commit (`CommitInvitation.rostered`), never a read made now, which would already lack the person
 * a Remove or a Decline took off; and a departure merged after the lost commit's base
 * (`removalEpochs`, read from the tree's own record) is a removal the invitation must not undo,
 * roster or not. That record is only complete on a tree caught up to the server, so the resumed
 * check runs AFTER the tree is confirmed (`premiseReadsTree`), never before - and again UNDER THE MLS
 * LOCK right before the stage (`beforeStage`): a Remove applied between the two would otherwise be
 * staged over.
 *
 * **THE BASELINE CARRIES WHEN THE MEMBER DECIDED** (ADM-3, 2026-10-25): the first read is made with
 * the group's seat generation (`getGroupRosterAtGeneration`), written into the intent and sent with
 * the Add, so the gate holds a Decline or a removal recorded after it against this Add and lets one
 * recorded before it pass - a re-invite after a Decline at an unchanged epoch is then a fresh invite.
 * And an ANSWER TO AN ASK (`answering`) is checked against that same read: the ask the member tapped
 * must still be on the roster, awaiting, under its identity - a Decline that settled it first is
 * gone from the read, and the Add is abandoned (`removed-meanwhile`) before anything is staged.
 *
 * @returns the check, and the baseline to write into the commit's intent - the recorded one when
 *   resumed, so a second loss is still judged against the gesture's own start.
 */
async function rosterPremise(
  mlsService: IMlsService,
  groupId: string,
  invited: readonly string[],
  log: (msg: string) => void,
  resumed?: ResumedInvitation,
  answering?: AnsweredJoinAsk
): Promise<{
  check: (attempt: number, refused: ReadonlySet<string>) => Promise<void>;
  beforeStage: ((refused: ReadonlySet<string>) => Promise<void>) | undefined;
  rostered: string[] | undefined;
  seatGeneration: number | undefined;
}> {
  const rosterOf = async (): Promise<Set<string>> =>
    new Set((await mlsService.getGroupUserMembers(groupId)).map((m) => m.userId));
  const firstRead: GroupRosterAtGeneration | null = resumed
    ? null
    : await mlsService.getGroupRosterAtGeneration(groupId).catch((e: unknown) => {
        log(
          `[SYNC] roster of ${groupId.slice(0, 8)}... unreadable at the invite: ${String(e).slice(0, 100)}`
        );
        return null;
      });
  if (answering) {
    if (!firstRead) {
      throw new AddAbortedError(
        groupId,
        'premise-unreadable',
        'the answered ask could not be read'
      );
    }
    // The ask this answer was tapped on, as the read finds it. Declined or expired, its seat is gone;
    // declined and asked again, the seat awaiting is a NEW ask (another identity) - either way the
    // tapped ask was settled, and an Add now would answer something the member never saw. A seat
    // no longer awaiting was admitted by another member's Add: the invite goes on, and finds them in
    // the tree once its own commit loses to that one (`already-in-tree`).
    const row = firstRead.members.find(
      (m) => m.userId.toLowerCase() === answering.userId.toLowerCase()
    );
    if (!row || (row.awaitingAdmission === true && row.askId !== answering.askId)) {
      throw new AddAbortedError(
        groupId,
        'removed-meanwhile',
        `the ask of ${answering.userId} was settled before the Add was built`,
        firstRead.seatGeneration !== null && firstRead.seatGeneration !== undefined
      );
    }
  }
  const atStart: Set<string> | null = resumed
    ? resumed.rostered
      ? new Set(resumed.rostered)
      : null
    : firstRead
      ? new Set(firstRead.members.map((m) => m.userId))
      : null;
  const seatGeneration = resumed
    ? resumed.seatGeneration
    : (firstRead?.seatGeneration ?? undefined);
  // The people the gate refused to admit are out of the commit: their departure is no premise of it.
  const check = async (attempt: number, refused: ReadonlySet<string>) => {
    if (attempt === 0 && !resumed) return;
    if (atStart === null) {
      throw new AddAbortedError(groupId, 'premise-unreadable', 'no roster baseline to rebuild on');
    }
    let now: Set<string>;
    try {
      now = await rosterOf();
    } catch (e) {
      throw new AddAbortedError(groupId, 'premise-unreadable', String(e).slice(0, 100));
    }
    const removed = invited.filter((u) => !refused.has(u) && atStart.has(u) && !now.has(u));
    if (resumed)
      removed.push(...(await departedSince(resumed.baseEpoch, [...removed, ...refused])));
    if (removed.length > 0) {
      throw new AddAbortedError(
        groupId,
        'removed-meanwhile',
        `${removed.join(', ')} left the roster or the tree while the Add ${resumed ? 'was kept' : 'was rebuilt'}`
      );
    }
  };
  /** The invited people the tree records a departure of after `baseEpoch` - its own record, no I/O. */
  const departedSince = async (baseEpoch: number, known: readonly string[] = []) => {
    const departed: string[] = [];
    for (const u of invited) {
      if (known.includes(u)) continue;
      let departures: number[];
      try {
        departures = await mlsService.removalEpochs(groupId, u);
      } catch (e) {
        throw new AddAbortedError(groupId, 'premise-unreadable', String(e).slice(0, 100));
      }
      if (departures.some((epoch) => epoch > baseEpoch)) departed.push(u);
    }
    return departed;
  };
  const beforeStage = resumed
    ? async (refused: ReadonlySet<string>) => {
        const departed = await departedSince(resumed.baseEpoch, [...refused]);
        if (departed.length > 0) {
          throw new AddAbortedError(
            groupId,
            'removed-meanwhile',
            `${departed.join(', ')} left the tree in a commit applied just before the stage`
          );
        }
      }
    : undefined;
  return {
    check,
    beforeStage,
    rostered: atStart ? invited.filter((u) => atStart.has(u)) : undefined,
    seatGeneration,
  };
}

/**
 * The invitation a first gesture refused by another device's add lock is owed as
 * (`acquireAddLockAnswer`'s `oweIfHeld`): the people, and the roster baseline and seat generation
 * {@link rosterPremise} would have read for it - the re-plan's premise is checked against them, so a
 * person removed before it runs is never re-admitted. `null` when that roster cannot be read: an
 * entry without a baseline could never be re-planned (`premise-unreadable`), so nothing is recorded
 * and the refusal is the member's to retry.
 */
async function owedInvitationOf(
  mlsService: IMlsService,
  groupId: string,
  users: readonly string[],
  log: (msg: string) => void
): Promise<CommitInvitation | null> {
  try {
    const read = await mlsService.getGroupRosterAtGeneration(groupId);
    const atGesture = new Set(read.members.map((m) => m.userId));
    return {
      users: [...users],
      rostered: users.filter((u) => atGesture.has(u)),
      ...(read.seatGeneration !== null && read.seatGeneration !== undefined
        ? { seatGeneration: read.seatGeneration }
        : {}),
    };
  } catch (e) {
    log(
      `[SYNC] roster of ${groupId.slice(0, 8)}... unreadable - the invitation the add lock refused is not recorded: ${String(e).slice(0, 100)}`
    );
    return null;
  }
}

/**
 * A member's invitation whose kept commit did not land, re-planned at the epoch that won
 * ({@link replanLostInvitation}): the epoch its commit was staged on, and the roster baseline and
 * seat generation its intent recorded (absent when they could not be read then).
 */
interface ResumedInvitation {
  baseEpoch: number;
  rostered: string[] | undefined;
  seatGeneration: number | undefined;
}

/**
 * The join ask a member's Add answers (`admitJoinRequest`): the person, and the ask's identity - the
 * seat its link wrote - which must still stand when the Add is built ({@link rosterPremise}).
 */
export interface AnsweredJoinAsk {
  userId: string;
  askId: string;
}

/** How a re-planned invitation ended - what the member is told, read by the caller. */
export type LostInvitationOutcome =
  /**
   * Every invited person it could reach now holds a leaf - added by this re-plan, or already by
   * someone else. `leftOut` names those it could not reach ({@link InviteeLeftOut}), told to the
   * member.
   */
  | { kind: 'completed'; leftOut?: InviteeLeftOut[] }
  /** Its commit is kept in turn (no answer again): its own intent carries the invitation on. */
  | { kind: 'kept' }
  /**
   * It cannot run YET - the add lock was refused, the tree could not be confirmed at the server's
   * epoch, or a request it needed got no answer (`connection`). Nothing staged, the entry stays for
   * the next drain - never a word to the member, the invitation is not over.
   */
  | { kind: 'waiting'; on: 'add-lock' | 'tree-unconfirmed' | 'connection' }
  /**
   * The gate refused the lost commit for something other than a race or a state that can change -
   * `reason` is its token (`committer_not_on_roster`, ...). Not re-planned: the same invitation
   * meets the same answer, so the member is told, never asked to invite again.
   */
  | { kind: 'refused'; reason: string | undefined }
  /** The conversation was retired on this device (`lifecycle: 'removed'`): nobody can be added. */
  | { kind: 'conversation-gone' }
  /** Nothing was added, for `reason` - the member is told. */
  | { kind: 'not-completed'; reason: BulkAdditionRefusal };

/**
 * RE-PLANS A MEMBER'S INVITATION WHOSE KEPT COMMIT DID NOT LAND (OFF-3, 1.4.1 campaign) - the same
 * invitation, made again at the epoch that won, under the premises a rebuilt Add answers to
 * ({@link rosterPremise} in its resumed form, then `addDevicesRebuildingOnRace`):
 * - a person removed, declined or departed meanwhile is never brought back (`removed-meanwhile`);
 * - one who already holds a leaf - another member's Add - is not added twice (`already-in-tree`);
 * - a tree that cannot be confirmed, or a roster that cannot be read, adds nobody.
 *
 * A `refused` loss (the gate refused it for a reason about the commit itself, its typed reason
 * recorded; a state that can flip is re-planned as a race) is not re-planned: the same invitation would meet the same refusal, so the member is told. Another
 * device's add lock (`add-lock-busy`) is `waiting`: nothing was staged and the invitation is not
 * over, so the entry stays for the next drain.
 *
 * @returns how it ended; it never throws but for a follower tab's refusal, which the drain never
 *   reaches (only the leader drains).
 */
export async function replanLostInvitation(
  owed: OwedInvitation,
  conversation: Conversation,
  deps: InviteDeps
): Promise<LostInvitationOutcome> {
  const short = owed.groupId.slice(0, 8);
  if (owed.cause === 'refused') {
    deps.log(
      `[INVITE_OWED] ${short}... the invitation lost at epoch ${owed.baseEpoch} was refused by the gate (${owed.reason ?? 'no reason'}) - not re-planned, the member is told`
    );
    return { kind: 'refused', reason: owed.reason };
  }
  // Its outcome is logged once, by `processBulkAddition`, which names it as this re-plan.
  const outcome = await processBulkAddition(owed.invitation.users, conversation, deps, {
    baseEpoch: owed.baseEpoch,
    rostered: owed.invitation.rostered,
    seatGeneration: owed.invitation.seatGeneration,
  });
  if (outcome.kind === 'added') {
    return outcome.leftOut
      ? { kind: 'completed', leftOut: outcome.leftOut }
      : { kind: 'completed' };
  }
  if (outcome.reason === 'outcome-unknown') return { kind: 'kept' };
  // NOTHING STAGED, AND NOTHING THAT ENDS THE INVITATION: the lock was refused, the tree could not
  // be confirmed (a log that could not be read, a replay held behind frames refused for lack of a row
  // whose pull is already asked, a catch-up that stopped short), or a request got no answer. Each
  // lifts on an event - a commit applied in the group, the next connection - so the entry waits.
  if (outcome.reason === 'add-lock-busy') return { kind: 'waiting', on: 'add-lock' };
  if (outcome.reason === 'tree-unconfirmed') return { kind: 'waiting', on: 'tree-unconfirmed' };
  if (outcome.reason === 'unreachable' || outcome.reason === 'add-lock-unanswered') {
    return { kind: 'waiting', on: 'connection' };
  }
  return { kind: 'not-completed', reason: outcome.reason };
}

/**
 * Core direct-conversation setup: acquires the add-lock, calls addMembersBulk,
 * delivers Welcomes and registers memberships per-device, saves state, then sends the commit.
 *
 * `contactDeviceIds` identifies which devices belong to the contact vs. the current user,
 * so that registerMember uses the correct owner for each device.
 */

async function performDirectAdd(
  groupId: string,
  allDevices: any[],
  contactDeviceIds: Set<string>,
  contact: string,
  deps: Pick<GroupCreationDeps, 'mlsService' | 'userId' | 'deviceKeyB64' | 'log'>
): Promise<void> {
  const { mlsService, userId, deviceKeyB64, log } = deps;

  const lockAcquired = await mlsService.acquireAddLock(groupId).catch(() => false);
  try {
    // Staged transaction (C7-A), rebuilt on a lost race (`commitRace.ts`); every candidate device
    // is excluded from the commit broadcast (the added subset receives the Welcome instead).
    const raced = await addDevicesRebuildingOnRace(
      mlsService,
      groupId,
      userId,
      allDevices.map((d) => ({
        ...d,
        userId: contactDeviceIds.has(d.deviceId) ? contact : userId,
      })),
      log,
      // A CONVERSATION WITHOUT ITS PEER IS NOT CREATED. The gate refusing to admit them (a block
      // recorded since the check above) abandons the Add before anything is staged again
      // (`AddAbortedError`), and the caller's catch drops the group on both estates.
      { mustAdmit: contact }
    );
    if (raced.kind === 'already-in-tree') {
      log(`[ADD] every device already holds a leaf in ${groupId} - nothing to add`);
      return;
    }
    const bulk = raced;
    log(`[ADD] ${bulk.addedDeviceIds.length} device(s), welcome=${!!bulk.welcome}`);
    warnSkippedKeyPackages(bulk.skipped, groupId, '[ADD]', log);

    // A MARKED CONVERSATION NEVER LOSES ITS PEER'S DEVICE TO A SKIP, AND NEVER BECOMES UNMARKED TO FIT
    // IT: when a device of the peer was left out for lacking the conversation-kind capability, the
    // creation refuses with a typed error (decision 2 of the marker design) and the caller's catch
    // drops the group on both estates. Only reachable once the gate is open (no group is marked
    // before), and the server's filter normally keeps such a package from being served at all.
    const unsupported = bulk.skipped
      .filter(
        (s) => s.reason === 'conversation-kind-unsupported' && contactDeviceIds.has(s.deviceId)
      )
      .map((s) => s.deviceId);
    if (unsupported.length > 0) {
      log(
        `[ADD] REFUSED: ${unsupported.length} device(s) of ${contact} cannot join a marked conversation (KeyPackage lacks the capability) - not creating an unmarked one in its place`
      );
      console.warn(
        `[ADD][KIND] ${unsupported.length} peer device(s) lack the conversation-kind capability on ${groupId}`
      );
      throw new ConversationKindUnsupportedError(groupId, unsupported);
    }

    // registerMember is user-level (upsert GroupMember): one call per userId is enough.
    // Calling once per device generates N-1 redundant transactions for a multi-device user.
    // The accepted commit already enrolled every person it admitted; a refusal here
    // (`MemberNotAdmittedError`: the peer departed since the merge) rejects the creation, and the
    // caller's catch drops the group on both estates - no conversation is presented without its peer.
    const owners = new Set(
      bulk.addedDeviceIds.map((did) => (contactDeviceIds.has(did) ? contact : userId))
    );
    await Promise.all([...owners].map((owner) => mlsService.registerMember(groupId, owner)));

    await deliverWelcomes({
      mlsService,
      groupId,
      bulk,
      ownerOf: (did) => (contactDeviceIds.has(did) ? contact : userId),
      tag: '[ADD]',
      log,
    });

    // Save MLS state after the merged commit (crash-safety).
    await persistMlsStateAfterMutation(mlsService, userId, deviceKeyB64, log);
  } finally {
    if (lockAcquired)
      await mlsService
        .releaseAddLock(groupId)
        .catch(swallowed('ADD_LOCK', 'releasing the add lock (it expires on its own)'));
  }
}

/**
 * Adds one or more users to an existing MLS group by their Canari user IDs.
 * All devices belonging to each user are added in a single bulk MLS commit.
 *
 * `opts.answering` names the join ask this invitation answers: the Add then proceeds only while that
 * very ask is still open (or already admitted by another member), never over a Decline.
 *
 * @returns what it did ({@link BulkAdditionOutcome}) - it never throws, so a caller that must know
 *   whether a person was added reads this, never the absence of an exception.
 */
export async function inviteMembersToGroup(
  memberIds: string[],
  conversation: Conversation,
  deps: InviteDeps,
  opts: { answering?: AnsweredJoinAsk } = {}
): Promise<BulkAdditionOutcome> {
  return processBulkAddition(memberIds, conversation, deps, undefined, opts.answering);
}

/**
 * Starts a new 1-to-1 encrypted direct conversation with `contactName`.
 *
 * Before creating anything the function checks whether a conversation already
 * exists locally or on the server (handles the case where another device already
 * created it). The contact's devices are also fetched upfront - if none are found
 * the function aborts without creating an orphaned group.
 *
 * All of the contact's devices plus the current user's other devices are added
 * in a single bulk MLS commit to keep epoch numbers contiguous.
 *
 * Every way this can decline is named in the answer rather than left in a log line - see
 * `ConversationOutcome`.
 */
export function startNewConversation(
  contactName: string,
  deps: GroupCreationDeps
): Promise<ConversationOutcome> {
  const contact = contactName.trim().toLowerCase();
  if (!contact || contact === deps.userId) return Promise.resolve({ ok: true, key: null });
  // SINGLE-FLIGHT PER PEER, AT THE ONE PLACE EVERY ENTRY POINT PASSES THROUGH (profile "Message",
  // a people tap, the pending-open landing, a salon's silent DM, a tab's delegated start). The
  // lookup of an existing conversation and the creation are ONE critical section: a second start
  // for the same person arriving while the first runs JOINS its promise instead of looking, finding
  // nothing yet, and creating a second group (2026-12-09: two live 1:1s with one person, the first
  // creation having stalled behind a slow block-status and an app hand-off). The window is not a
  // timer: the entry is removed when the promise settles, whatever it settled to.
  const flightKey = `${deps.userId}|${contact}`;
  const flying = startsInFlight.get(flightKey);
  if (flying) {
    deps.log(`[1v1] A start for ${contact} is already running - joining it, not creating again.`);
    return flying.promise.then((outcome) => {
      // The joiner's own gesture still opens the conversation when the first caller was silent.
      if (flying.silent && !(deps.silent ?? false) && outcome.ok && outcome.key) {
        deps.selectConversation(outcome.key);
      }
      return outcome;
    });
  }
  // A start that never settles (a request that hangs) is joined by every later tap until the page
  // reloads: a request timeout is out of scope here (backlog, one-direct-conversation-per-peer).
  const promise: Promise<ConversationOutcome> = runStartNewConversation(
    contact,
    deps,
    'first'
  ).finally(() => {
    if (startsInFlight.get(flightKey)?.promise === promise) startsInFlight.delete(flightKey);
  });
  startsInFlight.set(flightKey, { promise, silent: deps.silent ?? false });
  return promise;
}

/** The starts running now, by (account, peer) - see {@link startNewConversation}. */
const startsInFlight = new Map<
  string,
  { promise: Promise<ConversationOutcome>; silent: boolean }
>();

/**
 * The body of {@link startNewConversation}. `stage` bounds the 409 handling to TWO more runs, never a
 * loop: `first`; `afterExists`, the re-run after the server answered that a live 1:1 with this peer
 * already stands (`DirectConversationExistsError`), whose server-group lookup then finds it; and
 * `afterRepair`, the one re-run after the group the 409 named was NOT found by that lookup (the
 * server counts only groups the caller is seated in, so this is a stale or racing row) and was ended
 * by its creator's unseated shortcut. A 409 in `afterRepair` is a refusal.
 */
async function runStartNewConversation(
  contactName: string,
  deps: GroupCreationDeps,
  stage: 'first' | 'afterExists' | 'afterRepair'
): Promise<ConversationOutcome> {
  const { mlsService, userId, conversations, selectConversation, saveConversation, log } = deps;
  const silent = deps.silent ?? false;
  const maybeSelect = (id: string) => {
    if (!silent) selectConversation(id);
  };

  const contact = contactName.trim().toLowerCase();
  if (!contact || contact === userId) return { ok: true, key: null };

  // Check local map first. A retired DM with this contact is not one (`findDirectConversationByPeer`):
  // the server check below decides whether a live group stands, and otherwise a new one is created.
  const existingDirect = findDirectConversationByPeer(conversations, contact);

  if (existingDirect) {
    const [existingKey, existingConvo] = existingDirect;
    if (existingConvo.lifecycle === 'active') {
      maybeSelect(existingKey);
      return { ok: true, key: existingKey };
    }
    // Conversation exists locally but MLS state is missing (e.g. backup on another device).
    // Fall through to the server check so we attempt repair below.
  }

  // Check server-side: a direct group might exist but not be loaded locally yet
  // (e.g. after state clear, backup import, or another device created it first).
  // Names can be "alice::bob" or "bob::alice" - check both orderings.
  try {
    const serverGroups = await mlsService.getUserGroups(userId);
    // THE SERVER'S FLAG AND NAME ONLY NAME CANDIDATES. A candidate this device HOLDS must be
    // confirmed by its own MLS tree as a DM with THIS contact, or it is skipped (and a fresh DM is
    // created if none remains): a foreign group named `me::alice` must never be opened as Alice.
    // A candidate not held has no tree and keeps the recovery path below.
    // A HELD, tree-confirmed candidate wins over any unheld one whatever the list order (an unheld
    // one is only the recovery path's fallback, taken when no held candidate is confirmed).
    let key: string | null = null;
    let unheldFallback: string | null = null;
    for (const candidate of findActiveDirectGroupsForPeer(serverGroups, userId, contact)) {
      if (!holdsGroupState(mlsService, candidate)) {
        unheldFallback ??= candidate;
        continue;
      }
      const verdict = await directTreeVerdict(mlsService, candidate, userId);
      if (verdict.state === 'confirmed' && verdict.peer === contact) {
        key = candidate;
        break;
      }
      log(
        `[1v1] Server group ${candidate} is not opened as ${contact}: its own tree does not confirm that peer (${verdict.state})`
      );
    }
    key ??= unheldFallback;
    if (key) {
      log(`[1v1] Existing server group found (${key}) - loading without re-creation.`);

      const ensureDirectConvo = async (convoKey: string, ready: boolean) => {
        const existing = conversations.get(convoKey);
        const base: Conversation = buildConversationRow({
          id: convoKey,
          lifecycle: ready ? 'active' : 'pending',
          identity: {
            conversationType: 'direct',
            contactName: contact,
            displayName: contact,
            directPeerId: contact,
          },
          existing,
        });
        if (existing) {
          const fixName = isRawId(existing.name) || isRawId(existing.contactName ?? '');
          conversations.set(convoKey, {
            ...existing,
            ...base,
            name: fixName ? contact : existing.name,
            contactName: fixName ? contact : existing.contactName,
            directPeerId: contact,
            // Explicitly opening a direct conversation exits the `removed` state if the
            // group is active server-side; otherwise preserve the existing state (pending).
            lifecycle: ready || existing.lifecycle === 'active' ? 'active' : 'pending',
          });
        } else {
          conversations.set(convoKey, base);
        }
        if (saveConversation) await saveConversation(convoKey);
      };

      // If local MLS state exists for this group, just ensure the conversation is ready.
      if (holdsGroupState(mlsService, key)) {
        await ensureDirectConvo(key, true);
        maybeSelect(key);
        return { ok: true, key };
      }

      // MLS state missing locally - recover via the external-join / welcome_request seam.
      log(`[1v1] MLS state missing for ${key} - triggering recovery...`);
      await ensureDirectConvo(key, false);
      try {
        await requestReAdd(key, {
          mlsService,
          storage: deps.storage,
          userId,
          deviceKey: () => deps.deviceKeyB64,
          conversations,
          getSelectedContact: () => key,
          setSelectedContact: (id: string | null) => {
            if (id) maybeSelect(id);
          },
          saveConversation,
          onGroupReady: captureGroupReadyAnnouncer(),
          log,
        });
      } catch {
        if (conversations.has(key)) maybeSelect(key);
      }
      // The row exists either way - recovery having been REQUESTED is the outcome here, and the
      // conversation opens `pending` while it runs. A refusal would close a modal over a
      // conversation the sidebar is about to show.
      return { ok: true, key };
    }
  } catch (e) {
    // Non-blocking: continue with normal creation but log the error.
    console.warn(`[1v1] getUserGroups failed, risk of duplicate group:`, e);
  }

  // A BLOCK IS ASKED ABOUT HERE, NOT DISCOVERED LATER. Every existing-conversation path above has
  // already returned by now, which is what keeps a block off conversations that predate it: only
  // the CREATION of a new one is closed. The authoritative refusal is the server's, at
  // `addGroupMember` - but meeting it here would mean the group had already been minted and the
  // Welcomes already sent, leaving a conversation half built on both sides.
  //
  // A failure to ask is not an answer, so this is not swallowed: if core-service cannot be reached
  // the creation stops and says so, rather than proceeding as though nobody had blocked anybody.
  try {
    if (await isBlockedWith(contact)) {
      log(`[1v1] Refused: a block stands between ${userId} and ${contact}.`);
      return { ok: false, reason: 'blocked' };
    }
  } catch (e) {
    log(`[ERROR] Could not check whether ${contact} can be contacted: ${String(e)}`);
    return { ok: false, reason: 'block-check-unavailable' };
  }

  // IMPORTANT: Check if contact is available BEFORE creating the group
  // This prevents orphaned groups on other devices if the contact isn't online
  log(`Checking availability of ${contact}...`);
  const contactDevices = await fetchDevicesWithRetry(mlsService, contact, log);
  if (contactDevices.length === 0) {
    log(
      `[ERROR] No devices found for ${contact}. The contact must sign in at least once to publish their KeyPackage.`
    );
    return { ok: false, reason: 'peer-has-no-device' };
  }

  const groupName = `${userId}::${contact}`;
  let groupId: string | undefined;
  let releaseCreationMark: (() => void) | undefined;
  try {
    groupId = await mlsService.createRemoteGroup(groupName, false); // false = 1-to-1 direct conversation
    // The same mark as `createNewGroup`, for the same window (`groupsInCreation.ts`).
    releaseCreationMark = markGroupInCreation(groupId);
    console.log(`[DM] createRemoteGroup → groupId=${groupId}`);
    log(`[DM] Remote group created: ${groupId}`);
    const conversationKey = groupId;

    // THE ROW IS NOT PUBLISHED UNTIL THE GROUP IS REACHABLE, AND THAT IS THE WHOLE INVARIANT.
    //
    // The SYNC_WATCHDOG enumerates `conversations` BY KEY and treats every key as a groupId
    // (`sessionWatchdogs.ts`), every 5 s. A direct conversation is keyed by its groupId, so the
    // instant this row exists the group is a recovery candidate - and until `registerMember`
    // lands, `GET /api/mls/groups/:id/*` answers 403 to its own creator, because the roster it
    // checks is still empty. `requestReAdd` reads that refusal as `NotAGroupMemberError`, which
    // is a TERMINATING answer: `stopRecovering` retires the conversation, and the creator is
    // shown "this conversation has been deleted" over a group they created seconds earlier.
    //
    // Reported from production on 2026-09-01 (group `ab47add3`): the banner appeared on the
    // creator's phone while the message he had just typed was delivered normally to the peer -
    // the two writers of `lifecycle` were racing, and the retire simply landed last.
    //
    // Publishing the row only once `getLocalGroups()` holds the group DELETES the overlap rather
    // than narrowing it: the watchdog's first branch (`localGroups.has(id)` -> healthy, skip)
    // then covers every poll there has ever been. This mirrors `createNewGroup`, which presents
    // its conversation once, at the end, for the same reason and after the same check.
    await mlsService.registerMember(groupId, userId);
    log(`[DM] Server membership registered for ${userId}`);
    await mlsService.createGroup(groupId, directKind(userId, contact));
    log(`[DM] Local MLS group created: ${groupId}`);

    // Collect ALL devices (contact + own) for a single bulk add
    // Best-effort: a network error fetching our own device list must not abort conversation
    // creation (other devices recover via their own welcome_request). `[]` => create with
    // the current device only.
    const ownDevices = (await mlsService.fetchUserDevices(userId).catch(() => [])).filter(
      (d) => d.deviceId !== mlsService.getDeviceId()
    );
    const allDevices = [...contactDevices, ...ownDevices];
    const contactDeviceIds = new Set(contactDevices.map((d) => d.deviceId));
    log(
      `[DM] Devices to add: ${allDevices.length} (contact=${contactDevices.length}, own=${ownDevices.length})`
    );
    console.log(
      `[DM] allDevices:`,
      allDevices.map((d) => d.deviceId)
    );

    await performDirectAdd(groupId, allDevices, contactDeviceIds, contact, deps);

    // The same fact the group path checks, for the same reason: `pending` is an honest placeholder,
    // `active` is a claim that this device can decrypt the conversation. Never promote on state
    // that is gone - the outer catch then cleans both estates.
    if (!holdsGroupState(mlsService, groupId)) {
      throw new Error(
        `Local MLS state for ${groupId} disappeared during creation - refusing to activate the conversation`
      );
    }

    // Published `active` in one write, never `pending` first: there is no reader left that could
    // see the intermediate state, and a row that is only ever written once cannot lose a race
    // against a concurrent writer of the same field.
    conversations.set(
      conversationKey,
      buildConversationRow({
        id: groupId,
        lifecycle: 'active',
        identity: {
          conversationType: 'direct',
          contactName: contact,
          displayName: contact,
          directPeerId: contact,
        },
        // The creation moment seeds the ordering of a conversation that holds only notices; the
        // first real message replaces it (conversationRecency). Not `startedAt`: that is the
        // server's write-once fact and a local clock would pre-empt it.
        lastMessageAt: Date.now(),
      })
    );
    maybeSelect(conversationKey);
    saveConversation(conversationKey);
    dischargeCreatedGroupAudit(mlsService, userId, groupId);
    log(`[OK] Secure channel established with ${contact}.`);
    console.log(`[DM] 1v1 conversation with ${contact} ready (groupId=${groupId})`);
    return { ok: true, key: conversationKey };
  } catch (_e: unknown) {
    // The server already holds a live 1:1 of ours with this peer (a creation of another device won
    // the race): nothing was written here (`groupId` is unset), so look the group up and open it.
    if (_e instanceof DirectConversationExistsError && !groupId && stage === 'first') {
      log(
        `[1v1] The server already holds a live 1:1 with ${contact} (${_e.groupId}) - opening it.`
      );
      return runStartNewConversation(contact, deps, 'afterExists');
    }
    if (_e instanceof DirectConversationExistsError && !groupId && stage === 'afterExists') {
      // The lookup of the re-run did not find the group the server named. End it ONLY through the
      // creator's unseated shortcut (`onlyIfUnseated`): the server refuses any group a seat exists
      // in, the peer's included, and that refusal is FINAL - logged, no retry, no loop.
      log(
        `[1v1] The 409 named ${_e.groupId}, which the lookup does not find - asking the server to end it if nobody holds a seat.`
      );
      try {
        await mlsService.deleteGroupOnServer(_e.groupId, undefined, true);
      } catch (deleteError: unknown) {
        log(
          `[1v1] The server kept ${_e.groupId} (${String(deleteError)}) - it is someone's conversation, not an orphan; refusing the creation.`
        );
        return { ok: false, reason: creationRefusal(_e) };
      }
      return runStartNewConversation(contact, deps, 'afterRepair');
    }
    log(`Creation error: ${String(_e)}`);
    if (groupId) conversations.delete(groupId);

    // Clean up local MLS state (epoch may have advanced after addMembersBulk)
    if (groupId) {
      await dropGroupState(mlsService, groupId, {
        reason: 'the conversation could not be created',
        checkpoint: 'awaited',
        log,
      });
    }

    // Best-effort: clean up the orphan remote group to avoid server-side litter
    if (groupId) {
      try {
        await mlsService.deleteGroupOnServer(groupId);
      } catch (error) {
        Log.w(
          'groupCreation',
          `orphan remote group ${groupId} not deleted - the server-side GC takes it`,
          error
        );
      }
    }
    return { ok: false, reason: creationRefusal(_e) };
  } finally {
    releaseCreationMark?.();
  }
}
