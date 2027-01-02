import { untilListedWhole, type IMlsService } from '$lib/mls-client/IMlsService';
import type { Conversation } from '$lib/types';
import {
  buildConversationRow,
  findDirectConversationByPeer,
  isGroupHeldAsDirect,
  resolveDirectPeer,
  retaggedAsSelf,
  retypedAsGroup,
  selfConversationIdentity,
} from './conversations';
import { canonicalUserId } from '$lib/mls-client/leafIdentity';
import { decideDirectCandidate, directTreeVerdict, reconfirmDirectRowFromTree } from './directTree';
import { holdsGroupState } from './groupUsability';
import { readGroupUserRoster } from './groupLifecycle';
import { isGroupInCreation } from './groupsInCreation';
import { Log } from '$lib/utils/Log';
import { selfTreeState } from './selfThreadTree';
import { clearUnresolvedPasses, noteNoPeerAnswer, noteUnresolvedPass } from './unresolvedRetries';
import {
  GROUP_NAME_SKIP_TEXT,
  nameStatementDue,
  owedAnswerDue,
  ownAnswerOutcome,
  claimNameStatementSend,
  ownNameStatementOutcome,
  ownRenameOutcome,
  releaseNameStatementSend,
  pendingRenameVerdict,
  unconfirmedFrom,
  withAnswerSettled,
  withNameSync,
  type AnswerFrame,
  type NameStatementOutcome,
  type NameSync,
  type OwnNameStatement,
  type PendingRename,
} from './groupName';
import { BUNDLE_SERVER_TIME_SKEW_MS } from './messageTime';
import { noteServerTime } from './serverClock';
import type { RenameResendOutcome } from './groupActions';

/**
 * THE CONVERSATION ROW FOR A GROUP THE SERVER LISTS - written in ONE place, by every path that
 * needs one to exist.
 *
 * IT IS AN INVARIANT AND NOT A HELPER, AND THE INVARIANT IS AN ORDER. A device becomes REACHABLE
 * for a group the instant its leaf is in that group's tree; it becomes able to ROUTE what arrives
 * only once a conversation row exists for it. The inbound handler is explicit about the gap between
 * the two - a frame for a group with no row is answered `false`, left in the server queue and noted
 * `absent-conversation` - which is the only honest thing to do with a frame nothing can hold, and
 * is not a state to pass through on purpose.
 *
 * The Welcome path never had the gap: `setupMessageHandler` writes the row inside the same MLS lock
 * that installs the group, so joining and being able to route are one step. The self-service
 * external-commit join had no such step: it took its row from a different sweep entirely
 * (`discoverMissingGroups`, fire-and-forget, on its own cadence). Both read the SAME server list and
 * each did half the job, so the order between them was decided by whichever finished first.
 *
 * MEASURED 2026-09-06 (HEAL-REVOKE-4). A re-admitted device external-joined at 02:00:37; the
 * member's answer to that device's own history solicitation arrived in the same second and was
 * buffered `absent-conversation`; the row appeared at 02:00:42. Five seconds of window, and the one
 * exchange that repairs a rejoining device's whole history fell inside it.
 *
 * SO THE JOIN WAITS FOR THIS, and this is what discovery already did - EXTRACTED rather than
 * re-written. Two functions building a conversation row is two conventions for its key, its display
 * name and its duplicate check, and those three had already diverged once between the Welcome path
 * and this one.
 */

/**
 * The subset of a server group row this seam needs.
 *
 * `isGroup` IS REQUIRED, AND THAT IS THE POINT OF THE TYPE. It decides whether the row is a DM -
 * which decides its display name, its `directPeerId` and the duplicate check - so an absent value
 * is not a default, it is a question nobody answered. `GroupMeta` declares it optional because the
 * parser cannot promise what a response contains, and a caller holding one must therefore say what
 * it does about `undefined` rather than let it fall through as "DM".
 */
export type ServerGroupRow = {
  groupId: string;
  name?: string | null;
  isGroup: boolean;
  /** `self` for "Mes notes" - see {@link UserGroupRow.kind}. Read BEFORE `isGroup`. */
  kind?: string;
  imageMediaId?: string | null;
  /** ISO-8601 instant the group was created server-side - see {@link UserGroupRow.createdAt}. */
  createdAt?: string | null;
  /** The newest visible frame's receive time - see {@link UserGroupRow.lastMessageAt}. */
  lastMessageAt?: string | null;
};

/**
 * Reads a group's creation instant out of a server row, or `undefined` for anything unusable.
 *
 * ONE PLACE, because every caller must reach the same verdict about a missing or malformed value:
 * `undefined` means UNKNOWN, and unknown asks for the past rather than declaring there is none.
 * A server that does not send the field and one that sends nonsense are the same situation here.
 */
export function groupStartInstant(group: Pick<ServerGroupRow, 'createdAt'>): number | undefined {
  if (!group.createdAt) return undefined;
  const at = Date.parse(group.createdAt);
  return Number.isFinite(at) && at > 0 ? at : undefined;
}

/**
 * Reads the server's newest visible frame time out of a server row, or `undefined` when it states
 * none usable - null (nothing inside the retention window), absent (an older server) or malformed.
 * `undefined` moves nothing: the row keeps whatever it already knew.
 */
function groupLastMessageInstant(group: Pick<ServerGroupRow, 'lastMessageAt'>): number | undefined {
  if (!group.lastMessageAt) return undefined;
  const at = Date.parse(group.lastMessageAt);
  return Number.isFinite(at) && at > 0 ? at : undefined;
}

/** What building the row needs, in the shape both callers already hold. */
export type EnsureConversationDeps = {
  mlsService: IMlsService;
  userId: string;
  conversations: Map<string, Conversation>;
  saveConversation?: (key: string) => Promise<void>;
  /**
   * The groups this device owes the server an exit for, READ BY THE CALLER.
   *
   * Passed in rather than read here because discovery asks the question once for a whole sweep and
   * recovery asks it for one group: the guard belongs in one place, the round trip does not.
   */
  owedExits: ReadonlySet<string>;
  log: (msg: string) => void;
  /**
   * What settles a rename this device still owes (`Conversation.nameSync`) - passed by the
   * connection sweep only. ABSENT ON THE RECOVERY PATH, deliberately: a re-join runs before this
   * device has drained what arrived while it was out, so it would compare an owed copy with a list
   * whose later rename it has not read. A row that owes something is then neither settled nor
   * relabelled - the next sweep does both, in order.
   */
  nameSync?: NameSyncSettler;
};

/** How the connection sweep re-sends a pending rename, and the instant it reads its bound against. */
export interface NameSyncSettler {
  /** `resendPendingRename`, bound to this device's key and notice writer. */
  resend: (
    pending: PendingRename,
    groupId: string,
    contactName: string
  ) => Promise<RenameResendOutcome>;
  /** The server's clock as this sweep read it for its name statements ({@link newSweepClock}). */
  clock: SweepClock;
  /** `sendNameStatement`, bound to this device's key: one silent `groupNamed` statement. */
  state: (
    statement: Omit<OwnNameStatement, 'answered'>,
    groupId: string
  ) => Promise<NameStatementOutcome>;
  /** `sendNameStatement` as an ANSWER, bound to this device's key ({@link settleOwedAnswer}). */
  answer: AnswerSender;
}

/** Sends one answer `frame` to the statement `to` in `groupId` (`sendNameStatement`). */
export type AnswerSender = (
  frame: AnswerFrame,
  to: string,
  groupId: string
) => Promise<NameStatementOutcome>;

/**
 * Why no row was created, when none was - each one a DIFFERENT next move for the caller.
 *
 * `existed` and `created` both mean the device may now route for the group. The other four mean it
 * may not, and a caller about to make this device a member has to treat them as such rather than
 * joining anyway: `peer-unresolved` ends when a later pass names the peer, or on the proof that the
 * roster holds none ({@link noteNoPeerAnswer}), `duplicate` clears by itself on a later pass,
 * `exit-owed` clears when the exit is answered, `in-creation` when this device's own creation
 * writes the row (`groupsInCreation.ts`). `not-a-member` is the server's definite 403 on the group's
 * roster: recovery ends on it (`stopRecovering`), as on `isNotAGroupMember`.
 */
export type EnsureConversationOutcome =
  | 'existed'
  | 'created'
  | 'peer-unresolved'
  | 'duplicate'
  | 'exit-owed'
  | 'in-creation'
  | 'not-a-member';

/**
 * Writes the group's creation instant onto a row that does not carry one yet, and moves the row's
 * `serverLastMessageAt` forward to what the server's list says now (2026-11-24, see below).
 *
 * WHY IT IS A REPAIR AND NOT ONLY A FIELD ON CREATION. Every conversation that existed before this
 * shipped was stored without it, and a device does not re-create rows it already has - so writing
 * it only on the `created` path would leave every EXISTING conversation asking peers for a past
 * that cannot exist, for ever. This sweep already visits every active group on every connection
 * ({@link discoverMissingGroups}), which makes it the one pass that reaches them all.
 *
 * It is write-once and never an update: the value is a fixed fact about the group's row, so a row
 * that already carries one is left alone and nothing is logged - a line that fires on every group
 * on every connection is a line its reader learns to skip.
 *
 * IT READS THE ROW OUT OF THE MAP RATHER THAN BEING HANDED ONE. The name settlement runs first and
 * may REPLACE the row; a repair spreading the copy it was given at the top of the pass would put the
 * older row straight back. Two writers over one row is a shape, not an accident - the next one added
 * would meet the same trap - so the row is fetched at the moment it is written.
 */
async function recordGroupStart(
  key: string,
  group: ServerGroupRow,
  conversations: Map<string, Conversation>,
  saveConversation: ((key: string) => Promise<void>) | undefined
): Promise<void> {
  const convo = conversations.get(key);
  if (!convo) return;
  const startedAt = convo.startedAt === undefined ? groupStartInstant(group) : undefined;
  // THE SERVER'S NEWEST VISIBLE FRAME, carried on the same pass for the same reason: it is the one
  // pass that reaches every conversation on every connection. Forward only - a value the server no
  // longer states (past its retention window) was true and stays a floor (`conversationRecency`).
  const last = groupLastMessageInstant(group);
  const serverLastMessageAt =
    last !== undefined && last > (convo.serverLastMessageAt ?? 0) ? last : undefined;
  if (startedAt === undefined && serverLastMessageAt === undefined) return;
  conversations.set(key, {
    ...convo,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(serverLastMessageAt !== undefined ? { serverLastMessageAt } : {}),
  });
  // Every swallowed branch logs: the row is right in memory, and only a reload before the next
  // sweep would read the older one back.
  await saveConversation?.(key).catch((e: unknown) =>
    console.warn(
      `[GROUP_START] ${groupIdShort(group.groupId)} start/last-message instant not persisted - the next sweep writes it again: ${String(e).slice(0, 160)}`
    )
  );
}

/**
 * Settles what this device still owes about a rename it made (`Conversation.nameSync`,
 * `groupName.ts`): the frame whose send got no answer. Run by the sweep every connection makes,
 * which visits every active group - never on a clock.
 *
 * ONLY ONCE THIS LINK HAS DRAINED THE GROUP (`isGroupDrained`: a pull listed the whole mailbox since
 * the socket opened, and the group's frames are all processed). The settlement compares the row
 * with what the members said since the rename; a row read before this device has read what arrived
 * while it was out answers "nothing happened since" for a group where a member renamed it - and a
 * re-send then put the older rename over the newer one, for every member. A connection whose pull failed still runs this sweep, so the group is
 * asked, never assumed: not drained, the settlement waits for the next sweep, and says so.
 *
 * THE PENDING FRAME (its first send got no answer). Read off the row (`pendingRenameVerdict`): a row
 * that no longer holds the statement it was made over - another name, or the same name under another
 * date - keeps the frame `unconfirmed`, since re-sending would put it over that statement; a row that
 * holds the name, dated, saw it land, so nothing is owed. Otherwise the SAME frame is
 * re-sent (`NameSyncSettler.resend`) - only within the receivers' bound, less a margin for the
 * send's own latency (`RENAME_RESEND_MARGIN_MS`), as the server's clock read in this sweep proves it:
 * past it every member would refuse the frame and still draw its notice, so it is kept `unconfirmed`,
 * unsent. No answer to that read, or an answer with no readable clock, keeps it pending; a group the
 * server holds no live row for keeps it `unconfirmed` - this device's clock decides nothing here. A
 * re-send with no answer, or not made, keeps it pending; a re-send ANSWERED with a refusal that ends
 * it keeps it `unconfirmed`. Every frame this device stops re-sending may still have reached the
 * members: a member's relayed copy of its notice settles it (`ownRenameFromRelay`).
 *
 * There is no server copy to write any more (sealed names, step 3): the server never holds the name.
 */
async function settleNameSync(
  key: string,
  group: ServerGroupRow,
  settler: NameSyncSettler,
  mlsService: IMlsService,
  userId: string,
  conversations: Map<string, Conversation>,
  saveConversation: ((key: string) => Promise<void>) | undefined,
  log: (msg: string) => void
): Promise<void> {
  const start = conversations.get(key);
  if (!start?.nameSync) return;
  const short = groupIdShort(group.groupId);
  const pending = start.nameSync.pending;
  if (!pending) return;
  if (!mlsService.isGroupDrained(group.groupId)) {
    log(
      `[GROUP_NAME] ${short} owes a rename's frame - left to the next sweep: this link has not drained the group yet, so the row may not hold what the members said since`
    );
    return;
  }
  const save = async () => {
    await saveConversation?.(key).catch((e) => {
      console.error(
        `[GROUP_NAME] ${short} name sync settled but not saved - it runs again next connection: ${String(e).slice(0, 120)}`
      );
    });
  };
  const replace = async (sync: NameSync, row?: Conversation) => {
    const base = row ?? conversations.get(key);
    if (!base) return;
    conversations.set(key, withNameSync(base, sync));
    await save();
  };
  await settlePendingRename(
    key,
    group,
    pending,
    settler,
    mlsService,
    userId,
    conversations,
    replace,
    log
  );
}

/** The pending half of {@link settleNameSync}: leaves the row's `nameSync` saying what is still owed. */
async function settlePendingRename(
  key: string,
  group: ServerGroupRow,
  pending: PendingRename,
  settler: NameSyncSettler,
  mlsService: IMlsService,
  userId: string,
  conversations: Map<string, Conversation>,
  replace: (sync: NameSync, row?: Conversation) => Promise<void>,
  log: (msg: string) => void
): Promise<void> {
  const id = `${groupIdShort(group.groupId)} rename ${pending.messageId.slice(0, 8)}`;
  const current = conversations.get(key);
  if (!current) return;
  const verdict = pendingRenameVerdict(current, pending);
  if (verdict === 'superseded') {
    await replace(unconfirmedFrom(current.nameSync, pending));
    log(
      `[GROUP_NAME] ${id} not re-sent - another name was stated since; kept unconfirmed, settled by a member's relayed copy if it landed`
    );
    return;
  }
  if (verdict === 'landed') {
    await replace({ ...current.nameSync, pending: undefined });
    log(`[GROUP_NAME] ${id} pending frame came back - nothing owed`);
    return;
  }
  // RE-SENT ONLY WITHIN A BOUND THE SERVER'S OWN CLOCK PROVES. Every receiver measures its bound on
  // the server's stamp, and a re-send past it is refused by every one of them while each still
  // draws the rename's notice - a notice for a name nobody took. So the server's clock is read NOW,
  // in this sweep (`GroupMeta.serverNow`, the `Date` of its answer), never this device's clock nor
  // an older server time it holds. The group row read is answered by TYPE: no answer keeps the frame
  // pending; a group the server holds no live row for keeps it `unconfirmed` (no member is left to
  // re-send to); an answer with no clock it can read is an unknown, not a refusal, so the frame stays
  // pending until one is readable - a phone build reaches the stores before production serves the
  // exposed header, and shelving every rename swept in that window lost them for good.
  const status = await mlsService.getGroupServerStatus(group.groupId);
  if (status === 'error') {
    log(`[GROUP_NAME] ${id} still pending - the group row read got no answer this sweep`);
    return;
  }
  if (status === 'absent' || status.deletedAt) {
    await replace(unconfirmedFrom(current.nameSync, pending));
    log(
      `[GROUP_NAME] ${id} not re-sent - the server holds no live group (${status === 'absent' ? 'no row' : 'deleted'}); kept unconfirmed, settled by a member's relayed copy if its first copy landed`
    );
    return;
  }
  // A server time like any other: noted, it bounds what the next rename's base is dated by.
  noteServerTime(userId, status.serverNow);
  if (status.serverNow === undefined) {
    if (!clocklessFramesSaid.has(pending.messageId)) {
      clocklessFramesSaid.add(pending.messageId);
      console.warn(
        `[GROUP_NAME] ${id} still pending - the server's answer carried no readable clock (an estate older than this build?), so whether the receivers would take a re-send cannot be proven; re-sent once a clock is readable`
      );
    }
    return;
  }
  const lead = status.serverNow - pending.sentAt;
  if (
    lead > BUNDLE_SERVER_TIME_SKEW_MS - RENAME_RESEND_MARGIN_MS ||
    -lead > BUNDLE_SERVER_TIME_SKEW_MS
  ) {
    await replace(unconfirmedFrom(current.nameSync, pending));
    console.error(
      `[GROUP_NAME] ${id} NOT re-sent - the server's clock lies ${lead >= 0 ? 'too close to or past' : 'beyond'} the receivers' bound from its signed sentAt, so the members could refuse it; kept unconfirmed, settled by a member's relayed copy if its first copy landed`
    );
    return;
  }
  const outcome = await settler.resend(pending, group.groupId, key);
  if ('kept' in outcome) {
    log(`[GROUP_NAME] ${id} re-send ${outcome.kept} - still pending`);
    return;
  }
  // Re-read: the re-send wrote this device's own notice row meanwhile.
  const after = conversations.get(key);
  if (!after) return;
  if ('refused' in outcome) {
    await replace(unconfirmedFrom(after.nameSync, pending));
    console.error(
      `[GROUP_NAME] ${id} re-send REFUSED (${outcome.refused}) - not sent again; kept unconfirmed, settled by a member's relayed copy if its first copy landed`
    );
    return;
  }
  const sent = outcome.sent;
  const own = ownRenameOutcome(after, pending.name, sent.receivedAt, userId);
  if ('row' in own) {
    await replace(own.row.nameSync ?? {}, own.row);
    log(`[GROUP_NAME] ${id} re-sent and delivered - nothing owed`);
  } else {
    await replace({ ...after.nameSync, pending: undefined });
    log(`[GROUP_NAME] ${id} re-sent and delivered, row kept: ${GROUP_NAME_SKIP_TEXT[own.skipped]}`);
  }
}

/**
 * How far INSIDE the receivers' late bound a re-send must be, as the server's clock reads it in the
 * sweep. The frame is stamped after that read, by the send's latency - seconds, minutes on a slow
 * link - and the `Date` it is read from is floored to the second; a re-send read at the bound's last
 * second is stamped past it, refused by every member, and each still draws its notice. Ten minutes
 * is a margin, not a proof: a send stamped later than that after the read still crosses the bound,
 * and its answer then comes back typed `clock` (`sendRenameFrame`), which ends the re-sending. The
 * early side needs none: a later stamp only moves the frame inside the bound.
 */
export const RENAME_RESEND_MARGIN_MS = 10 * 60_000;

/**
 * The pending frames whose missing server clock this tab has already said - once per frame, not once
 * per sweep: the state repeats on every connection until the estate serves the header.
 */
const clocklessFramesSaid = new Set<string>();

/**
 * THIS DEVICE'S OWN NAME STATEMENT, SENT UNTIL IT IS ANSWERED (sealed-names.md, steps 2 and 3). A
 * group this device created records its silent `groupNamed` statement on the row before its first
 * save; one that got no answer is re-sent here, as the same frame, or minted afresh once the
 * recorded one is past the receivers' bound. Two that cross are two statements of the same rank,
 * settled by the tie rule; a rename crossing one beats it whatever the dates (`groupNameSupersedes`).
 *
 * The step-2 RESTATEMENT of a group that existed before names were dated read the server's list to
 * tell a name a member chose from a placeholder; the list names no group since slice C, so it is
 * over: one member device per group sufficed, and any device on `1.7.2` or later ran it.
 *
 * ONCE, BY STORED STATE, NEVER BY A CLOCK OR A SESSION (`nameStatementDue`): a row a statement or a
 * rename dated is never stated again - the date on the row is the proof, and it is persisted with the
 * name; a statement answered with no time is recorded as `answered`; one with no answer is recorded,
 * and re-sent as the same frame here at the next connection.
 *
 * Only once this link has DRAINED the group (`isGroupDrained`), so the row holds what the members said
 * while this device was out - a rename among them dates it, and nothing is stated; an undrained group
 * is chained on its first drain (`whenGroupDrained`), never left to the next sweep. Only within the
 * receivers' bound, as the server's clock read in THIS sweep proves it ({@link sweepServerNow}, the
 * rename re-send's rule and margin): a statement every member refuses dates nothing. Never a notice:
 * a group being dated was not renamed.
 */
async function stateGroupNameOnce(
  key: string,
  group: ServerGroupRow,
  settler: NameSyncSettler,
  mlsService: IMlsService,
  userId: string,
  conversations: Map<string, Conversation>,
  saveConversation: ((key: string) => Promise<void>) | undefined,
  log: (msg: string) => void
): Promise<void> {
  if (!group.isGroup) return;
  const start = conversations.get(key);
  if (!start) return;
  const due = nameStatementDue(start);
  // Every `not` is the ordinary state of some row on every sweep - a dated group above all - so none
  // is a line.
  if ('not' in due) return;
  const short = groupIdShort(group.groupId);
  if (!mlsService.isGroupDrained(group.groupId)) {
    // CHAINED ON THE DRAIN, NEVER SKIPPED TO THE NEXT SWEEP: skipping said the same line for every
    // group on every sweep, and a sweep is a connection away. The first-drained waiter is an event
    // (`whenGroupDrained`), and the statement runs then, on the row as it stands, with a clock read
    // then. One chain per group at a time. A pull that ends incomplete DEFERS it to the next complete
    // one (`untilListedWhole`): a row read before the mailbox is listed may lack a rename to date by.
    if (statementsWaitingForDrain.has(group.groupId)) return;
    statementsWaitingForDrain.add(group.groupId);
    log(`[GROUP_NAME] ${short} name statement waits for this link to drain the group`);
    untilListedWhole(
      () => mlsService.whenGroupDrained(group.groupId),
      `the name statement of group ${short}`
    )
      .then(() => {
        // Released BEFORE the re-run, so a group busy again by then chains anew.
        statementsWaitingForDrain.delete(group.groupId);
        return stateGroupNameOnce(
          key,
          group,
          { ...settler, clock: newSweepClock() },
          mlsService,
          userId,
          conversations,
          saveConversation,
          log
        );
      })
      .catch((e: unknown) => {
        statementsWaitingForDrain.delete(group.groupId);
        console.warn(
          `[GROUP_NAME] ${short} name statement abandoned - the group never drained here, or the statement threw; the next sweep states it: ${String(e).slice(0, 120)}`
        );
      });
    return;
  }
  const serverNow = await provenServerNow(settler.clock, group.groupId, mlsService, userId);
  if (serverNow === null) return;
  const inBound = (sentAt: number) => inReceiversBound(serverNow, sentAt);
  // ONE SEND AT A TIME PER GROUP: the creation's own send may still be in flight (its statement is
  // on the row before it goes), and a second send would repeat its `messageId`.
  if (!claimNameStatementSend(group.groupId)) {
    log(`[GROUP_NAME] ${short} name statement already being sent - this sweep leaves it`);
    return;
  }
  let next: Conversation | null = null;
  let outcome: Awaited<ReturnType<NameSyncSettler['state']>>;
  let minted: Omit<OwnNameStatement, 'answered'>;
  let restated: boolean;
  try {
    // RE-READ UNDER THE CLAIM: `due` was read before the clock's round trip and the drain, and the
    // creation's own send may have gone, been answered and released meanwhile (review of #4369).
    // Only the verdict read now, for the same frame, is acted on.
    const held = conversations.get(key);
    if (!held) return;
    const now = nameStatementDue(held);
    if ('not' in now || now.statement.messageId !== due.statement.messageId) {
      log(`[GROUP_NAME] ${short} name statement settled while the clock was read - nothing sent`);
      return;
    }
    if (inBound(now.statement.sentAt)) {
      minted = {
        name: now.statement.name,
        messageId: now.statement.messageId,
        sentAt: now.statement.sentAt,
      };
      restated = true;
    } else {
      // A fresh statement, signed with this device's clock: sent only when the server's clock read
      // in this pass proves the receivers will take it. A recorded one past the bound is replaced.
      const sentAt = Date.now();
      if (!inBound(sentAt)) {
        // ONCE PER SWEEP, not once per group: it is one fact about this device's clock.
        saySkewedClock(settler.clock, sentAt, serverNow);
        return;
      }
      minted = { name: held.name, messageId: crypto.randomUUID(), sentAt };
      restated = false;
    }
    outcome = await settler.state(minted, group.groupId);
    // Re-read: a frame read during the send may have dated the row already.
    const after = conversations.get(key);
    if (!after) return;
    next = ownNameStatementOutcome(after, minted, outcome);
    if (next) {
      conversations.set(key, next);
      await saveConversation?.(key).catch((e) => {
        console.error(
          `[GROUP_NAME] ${short} name statement settled but not saved - it runs again next connection: ${String(e).slice(0, 120)}`
        );
      });
    }
  } finally {
    releaseNameStatementSend(group.groupId);
  }
  log(
    `[GROUP_NAME] ${short} name ${restated ? 're-stated (same frame)' : 'stated'} ${minted.messageId.slice(0, 8)}: ${Object.keys(outcome)[0]} - the row is ${next?.nameAt !== undefined ? 'dated' : 'undated'}`
  );
}

/** The groups whose name statement is chained on their drain right now (one chain per group). */
const statementsWaitingForDrain = new Set<string>();

/**
 * The server's clock as ONE sweep reads it for its name statements: read once, by the first group
 * that needs it, and reused by every other - one fact, one round trip. Each line about it is said
 * once per sweep too. A chained statement (after a drain) reads its own, since the sweep's has aged.
 */
export interface SweepClock {
  serverNow?: number;
  said: Set<'skewed' | 'clockless' | 'unanswered'>;
}

/** A clock no group of the sweep has read yet. */
export function newSweepClock(): SweepClock {
  return { said: new Set() };
}

/**
 * The server's clock for this sweep (`GroupMeta.serverNow`, the `Date` of the group row read, never
 * this device's clock): the sweep's reading when it has one, else read now through `groupId`'s row
 * and kept. A read with no answer or no readable clock is retried by the next group that asks.
 */
async function sweepServerNow(
  clock: SweepClock,
  groupId: string,
  mlsService: IMlsService,
  userId: string
): Promise<number | 'clockless' | 'unanswered' | 'absent'> {
  if (clock.serverNow !== undefined) return clock.serverNow;
  const status = await mlsService.getGroupServerStatus(groupId);
  if (status === 'error') return 'unanswered';
  if (status === 'absent') return 'absent';
  noteServerTime(userId, status.serverNow);
  if (status.serverNow === undefined) return 'clockless';
  clock.serverNow = status.serverNow;
  return clock.serverNow;
}

/**
 * {@link sweepServerNow}, its failure said: `null` when no clock is proven, with the line that says
 * why. A clock fact (no answer, no readable clock) is said ONCE per sweep; a group the server
 * confirms it no longer holds is a fact of that group alone, said for it.
 */
async function provenServerNow(
  clock: SweepClock,
  groupId: string,
  mlsService: IMlsService,
  userId: string
): Promise<number | null> {
  const serverNow = await sweepServerNow(clock, groupId, mlsService, userId);
  if (typeof serverNow === 'number') return serverNow;
  if (serverNow === 'absent') {
    console.warn(
      `[GROUP_NAME] ${groupIdShort(groupId)} name frame not sent - the server confirms it no longer holds the group, so no clock was read through it`
    );
    return null;
  }
  if (!clock.said.has(serverNow)) {
    clock.said.add(serverNow);
    console.warn(
      serverNow === 'clockless'
        ? `[GROUP_NAME] name frames not sent this sweep - the server's answer carried no readable clock, so whether the receivers would take one cannot be proven; sent once a clock is readable`
        : `[GROUP_NAME] name frames not sent this sweep - the server's clock could not be read (${groupIdShort(groupId)} got no answer); the next sweep sends them`
    );
  }
  return null;
}

/**
 * Whether the receivers take a frame signed at `sentAt`, as the server's clock `serverNow` proves it:
 * within {@link BUNDLE_SERVER_TIME_SKEW_MS} either way, less {@link RENAME_RESEND_MARGIN_MS} on the
 * late side for the time the send itself takes.
 */
function inReceiversBound(serverNow: number, sentAt: number): boolean {
  const lead = serverNow - sentAt;
  return (
    lead <= BUNDLE_SERVER_TIME_SKEW_MS - RENAME_RESEND_MARGIN_MS &&
    -lead <= BUNDLE_SERVER_TIME_SKEW_MS
  );
}

/** Says, ONCE per sweep, that this device's clock lies outside the receivers' bound - one fact. */
function saySkewedClock(clock: SweepClock, sentAt: number, serverNow: number): void {
  if (clock.said.has('skewed')) return;
  clock.said.add('skewed');
  console.error(
    `[GROUP_NAME] name frames NOT sent this sweep - this device's clock lies outside the receivers' bound from the server's (${Math.round((sentAt - serverNow) / 60_000)} min), so every member would refuse them; sent once the clock is right`
  );
}

/** What {@link settleOwedAnswer} needs beyond the row: the sender, the clock and the store. */
export interface OwedAnswerDeps {
  send: AnswerSender;
  clock: SweepClock;
  mlsService: IMlsService;
  userId: string;
  conversations: Map<string, Conversation>;
  saveConversation: ((key: string) => Promise<void>) | undefined;
  log: (msg: string) => void;
}

/** The groups whose owed answer is chained on their drain right now (one chain per group). */
const answersWaitingForDrain = new Set<string>();

/**
 * SENDS THE ANSWER THIS DEVICE OWES (`NameSync.answer`, `statementAnswerDue`; #3888 re-review, A1) -
 * from the drain that follows the statement and from every connection sweep, ONE function, so an
 * answer interrupted by a restart, a sign-out or a lost tab is sent by the next sweep, never lost.
 *
 * Read off the row as it stands (`owedAnswerDue`): settled unsent once a later rename reached
 * everyone; the SAME frame when one was minted for the name and rename the row still holds; a fresh
 * one otherwise, RECORDED BEFORE THE SEND, so whatever becomes of the send, what is re-sent is that
 * frame and the members take one answer. Only once the group is drained here (chained on
 * `whenGroupDrained` otherwise), and only within the receivers' bound as the server's clock proves
 * it - the statement's rule ({@link inReceiversBound}). The outcome is written only while the row
 * still owes that answer: a copy read from another device may have settled it during the send.
 */
export async function settleOwedAnswer(
  key: string,
  groupId: string,
  deps: OwedAnswerDeps
): Promise<void> {
  const { conversations, mlsService, userId, log } = deps;
  const start = conversations.get(key);
  if (!start) return;
  const due = owedAnswerDue(start, userId);
  if (due === 'none') return;
  const short = groupIdShort(groupId);
  const save = async (what: string) => {
    await deps.saveConversation?.(key).catch((e: unknown) => {
      console.error(
        `[GROUP_NAME] ${short} answer ${what} but not saved - the next sweep reads the row as it was before: ${String(e).slice(0, 120)}`
      );
    });
  };
  if (due === 'void') {
    conversations.set(key, withAnswerSettled(start));
    await save('settled unsent');
    log(
      `[GROUP_NAME] ${short} owed answer settled unsent - the row no longer holds a rename of this user's, so a later rename reached the members it was for`
    );
    return;
  }
  if (!mlsService.isGroupDrained(groupId)) {
    if (answersWaitingForDrain.has(groupId)) return;
    answersWaitingForDrain.add(groupId);
    log(`[GROUP_NAME] ${short} owed answer waits for this link to drain the group`);
    // Deferred, like the statement, past a pull that ends incomplete (`untilListedWhole`).
    untilListedWhole(
      () => mlsService.whenGroupDrained(groupId),
      `the owed name answer of group ${short}`
    )
      .then(() => {
        // Released BEFORE the re-run, so a group busy again by then chains anew.
        answersWaitingForDrain.delete(groupId);
        return settleOwedAnswer(key, groupId, { ...deps, clock: newSweepClock() });
      })
      .catch((e: unknown) => {
        answersWaitingForDrain.delete(groupId);
        console.warn(
          `[GROUP_NAME] ${short} owed answer not sent now - the group never drained here, or the send threw; it stays owed and the next sweep sends it: ${String(e).slice(0, 120)}`
        );
      });
    return;
  }
  const serverNow = await provenServerNow(deps.clock, groupId, mlsService, userId);
  if (serverNow === null) return;
  let frame: AnswerFrame;
  let to = due.to;
  if (due.due === 'resend' && inReceiversBound(serverNow, due.frame.sentAt)) {
    frame = due.frame;
  } else {
    const sentAt = Date.now();
    if (!inReceiversBound(serverNow, sentAt)) {
      saySkewedClock(deps.clock, sentAt, serverNow);
      return;
    }
    // Re-read after the clock's round trip: what goes out is the name the row holds now.
    const held = conversations.get(key) ?? start;
    const now = owedAnswerDue(held, userId);
    if (typeof now !== 'object') return settleOwedAnswer(key, groupId, deps);
    to = now.to;
    frame = { name: held.name, renameAt: held.nameAt!, messageId: crypto.randomUUID(), sentAt };
    conversations.set(key, withNameSync(held, { ...held.nameSync, answer: { to, frame } }));
    await save('minted');
  }
  const outcome = await deps.send(frame, to, groupId);
  const after = conversations.get(key);
  if (!after) return;
  const owed = after.nameSync?.answer;
  if (owed && owed.to === to && !owed.done) {
    conversations.set(key, ownAnswerOutcome(after, to, frame, outcome));
    await save('settled');
  }
  const detail =
    'refused' in outcome ? ` (${outcome.refused})` : 'kept' in outcome ? ` (${outcome.kept})` : '';
  log(
    `[GROUP_NAME] ${short} answer ${frame.messageId.slice(0, 8)} to statement ${to.slice(0, 8)} ${due.due === 'resend' && frame === due.frame ? 're-sent (same frame)' : 'sent'}: ${Object.keys(outcome)[0]}${detail}`
  );
}

/** The 8-character prefix every line in this file names a group by. */
const groupIdShort = (groupId: string) => `${groupId.slice(0, 8)}...`;

/**
 * Ensure a conversation row exists for `group`, creating the placeholder if it does not.
 *
 * EVERY PASS IS COUNTED WHERE ITS OUTCOME IS KNOWN (R-E9): a `peer-unresolved` answer adds one to the
 * group's durable count ({@link noteUnresolvedPass}) and any other outcome ends it. One wrapper rather
 * than one call per return, so a caller added tomorrow (discovery and the recovery seam both call this)
 * is counted the same way; a THROW is no outcome and counts nothing. The count ends nothing: it is
 * evidence, reported at its rungs. What ends a `peer-unresolved` retry is the two-session proof read
 * inside the pass.
 *
 * @returns Whether the device can now route for this group - see {@link EnsureConversationOutcome}.
 */
export async function ensureConversationForServerGroup(
  group: ServerGroupRow,
  deps: EnsureConversationDeps
): Promise<EnsureConversationOutcome> {
  const signals: PassSignals = { rosterUnanswered: false };
  const outcome = await drawConversationForServerGroup(group, deps, signals);
  if (outcome === 'peer-unresolved' && signals.rosterUnanswered) {
    // THE SERVER DID NOT ANSWER: a transport failure on the roster read says nothing about the group, so
    // the pass is neither counted nor does it end an earlier count - it is no outcome of the retry.
    deps.log(
      `[DISCOVERY] ${groupIdShort(group.groupId)} peer unresolved because the roster read was not answered - not counted`
    );
    return outcome;
  }
  if (outcome === 'peer-unresolved') {
    noteUnresolvedPass(deps.userId, group.groupId, 'peer-unresolved');
  } else {
    clearUnresolvedPasses(deps.userId, group.groupId, 'peer-unresolved');
  }
  return outcome;
}

/** Facts a pass reports beside its outcome (see {@link ensureConversationForServerGroup}). */
interface PassSignals {
  /** The roster read that would have named the peer failed: the pass proves nothing. */
  rosterUnanswered: boolean;
}

/** The pass {@link ensureConversationForServerGroup} counts. */
async function drawConversationForServerGroup(
  group: ServerGroupRow,
  deps: EnsureConversationDeps,
  signals: PassSignals
): Promise<EnsureConversationOutcome> {
  const { mlsService, userId, conversations, saveConversation, owedExits, log } = deps;
  const groupId = group.groupId;

  // BY `id`, NEVER BY THE MAP KEY. A direct conversation learnt from a Welcome is keyed by the
  // PEER'S USER ID, so `conversations.has(groupId)` answers "no" for a group this device already
  // holds a perfectly good row for - and creating a second one is the duplicate-DM defect that
  // `mergeDirectConversationDuplicates` exists to clean up afterwards.
  const known = [...conversations.entries()].find(([, c]) => c.id === groupId);
  // A SELF GROUP HELD UNDER ANOTHER TYPE is put right before anything reads it as a group: its row was
  // built while the server's `kind` could not be read (a Welcome whose group read failed), and every
  // group path below - the label repair, the name statements - would act on "Mes notes" as a group.
  if (known && group.kind === 'self') {
    // THE SERVER'S LABEL IS NOT ENOUGH: a row becomes "Mes notes" only when the group's own MLS members
    // are this account's alone. A group this device does not hold yet, or whose tree says otherwise,
    // is left as it is.
    if (known[1].conversationType !== 'self') {
      const state = await selfTreeState(mlsService, groupId, userId);
      if (state !== 'mine') {
        log(
          `[DISCOVERY] ${groupIdShort(groupId)} is labelled self by the server but its tree does not confirm it (${state}) - not re-typed`
        );
        return 'existed';
      }
      conversations.set(known[0], retaggedAsSelf(known[1]));
      log(
        `[DISCOVERY] ${groupIdShort(groupId)} held as ${known[1].conversationType ?? 'group'} - re-typed as the self conversation`
      );
      if (saveConversation) {
        try {
          await saveConversation(known[0]);
        } catch (e) {
          log(`[WARN] Self conversation persistence failed for ${groupId}: ${String(e)}`);
        }
      }
    } else {
      // A ROW ALREADY TYPED SELF IS RE-CONFIRMED FROM THE TREE once one is installed: a pending row
      // drawn from the label (a new device) is "Mes notes" only until the group this device joined
      // says otherwise. A server-forged label on a foreign group must not stay the account's own.
      const state = await selfTreeState(mlsService, groupId, userId);
      if (state === 'foreign') {
        conversations.set(known[0], retypedAsGroup(known[1]));
        log(
          `[DISCOVERY] ${groupIdShort(groupId)} typed self but its tree is not this account's alone - re-typed as a group`
        );
        if (saveConversation) {
          try {
            await saveConversation(known[0]);
          } catch (e) {
            log(`[WARN] Group re-type persistence failed for ${groupId}: ${String(e)}`);
          }
        }
        return 'existed';
      }
    }
    await recordGroupStart(known[0], group, conversations, saveConversation);
    return 'existed';
  }
  // A GROUP HELD AS A 1:1 is put right from the server's `isGroup` before anything reads it: the label
  // repair below skips a DM-typed row, so without this it kept one member's name for good.
  // FOR A HELD GROUP THE TREE DECIDES, NOT THE SERVER'S FLAG: `reconfirmDirectRowFromTree` below
  // re-types a held row only on a third-party tree, so a held 1:1 the server lists as `isGroup: true`
  // stays a DM. The flag still decides for a group not held here, which has no tree.
  if (known && isGroupHeldAsDirect(known[1], group) && !holdsGroupState(mlsService, groupId)) {
    const retyped = retypedAsGroup(known[1]);
    conversations.set(known[0], retyped);
    known[1] = retyped;
    log(
      `[DISCOVERY] ${groupIdShort(groupId)} held as a 1:1 but listed as a group by the server - re-typed as a group`
    );
    if (saveConversation) {
      try {
        await saveConversation(known[0]);
      } catch (e) {
        log(`[WARN] Group re-type persistence failed for ${groupId}: ${String(e)}`);
      }
    }
  }
  // THE DIRECT-ROW INVARIANT, for a known row (mirrors the self branch above): a DM row of a group
  // this device holds takes its type and peer from the tree, never from the server's name.
  if (known) {
    await reconfirmDirectRowFromTree(
      mlsService,
      conversations,
      known[0],
      userId,
      log,
      saveConversation
    );
    known[1] = conversations.get(known[0]) ?? known[1];
  }
  if (known) {
    // What a rename still owes first: a pending frame is settled by the connection sweep only, and
    // its row is not relabelled before it is.
    if (!deps.nameSync && known[1].nameSync?.pending) {
      Log.d(
        'Discovery',
        `${groupIdShort(groupId)} owes a rename's frame - left to the connection sweep, label not repaired here`
      );
      await recordGroupStart(known[0], group, conversations, saveConversation);
      return 'existed';
    }
    if (deps.nameSync) {
      await settleNameSync(
        known[0],
        group,
        deps.nameSync,
        mlsService,
        userId,
        conversations,
        saveConversation,
        log
      );
    }
    // NO LABEL IS TAKEN FROM THE LIST (sealed names, slice C): the server names no group, so a
    // group's name reaches this device only in its members' frames, the join push or the register
    // answer. A placeholder row is drawn by its members until one of them names it.
    if (deps.nameSync) {
      await stateGroupNameOnce(
        known[0],
        group,
        deps.nameSync,
        mlsService,
        userId,
        conversations,
        saveConversation,
        log
      );
      // An answer this device owes - interrupted by a restart, or never sent - goes out here.
      await settleOwedAnswer(known[0], groupId, {
        send: deps.nameSync.answer,
        clock: deps.nameSync.clock,
        mlsService,
        userId,
        conversations,
        saveConversation,
        log,
      });
    }
    await recordGroupStart(known[0], group, conversations, saveConversation);
    return 'existed';
  }

  // A GROUP THIS DEVICE IS CREATING IS NOT "MISSING LOCALLY", IT IS ON ITS WAY IN. The server lists
  // it from `registerMember` on, and the creation writes its row only once the group is reachable,
  // at the end - so a sweep in between saw a listed group with no row and wrote a placeholder for
  // it (LEAF-REFRESH-1, 2026-11-16). The creation's own mark answers, never a delay: it is set
  // before the server can list the group and released after the row exists (`groupsInCreation.ts`).
  if (isGroupInCreation(groupId)) {
    Log.d(
      'Discovery',
      `${groupIdShort(groupId)} is being created by this device - its row is the creation's to write`
    );
    return 'in-creation';
  }

  // A GROUP THIS DEVICE HAS ALREADY DECIDED TO LEAVE IS NOT "MISSING LOCALLY", IT IS ON ITS WAY OUT.
  // Without this, DEL-10's group came back: the delete met no server, the local state was purged,
  // and the very next sweep saw a server group with no local row and helpfully re-created it as a
  // placeholder - so the user's deletion was undone by the reconciler that is supposed to serve it.
  // The owed-exit row is the only thing that can tell the two apart, because on the wire they are
  // identical: a server group this client does not have.
  if (owedExits.has(groupId)) {
    // Never silent: this is the branch that makes a server group invisible, and the reader who
    // wonders where a group went must find the reason rather than deduce it.
    log(
      `[DISCOVERY] ${groupIdShort(groupId)} not re-created - this device owes the server an exit for it`
    );
    return 'exit-owed';
  }

  // "MES NOTES" HAS NO PEER BY DESIGN, and the server's `kind` is the one fact that says so: it is
  // `isGroup: false` with only this account on the roster, which the peer resolution below would
  // read as a 1:1 still waiting for its peer and skip on every sweep.
  if (group.kind === 'self') {
    // No typed-self row from a label alone. A group this device holds is confirmed by its own tree. A
    // group it does NOT hold yet has no tree to read, and refusing it a row here was a cycle (HEAL-REVOKE-5,
    // 2026-12-24): the join of `recovery.ts` waits for this answer to be `created`, so a new device
    // never asked its account's other device for its own "Mes notes". The fact it holds instead is the
    // server's roster of the group: the label AND a roster of this account alone. A pending row is drawn;
    // the join and its Welcome still make the tree check before anything is sent on it.
    const state = await selfTreeState(mlsService, groupId, userId);
    if (state === 'not_held') {
      const roster = await readGroupUserRoster(mlsService, groupId, log);
      if (roster.kind === 'not-a-member') return 'not-a-member';
      if (roster.kind === 'unreadable') signals.rosterUnanswered = true;
      const mine = canonicalUserId(userId);
      if (
        roster.kind !== 'members' ||
        roster.members.length === 0 ||
        roster.members.some((m) => canonicalUserId(m.userId) !== mine)
      ) {
        log(
          `[DISCOVERY] ${groupIdShort(groupId)} is labelled self by the server and not confirmed here (not_held, roster ${roster.kind === 'unreadable' ? 'unread' : roster.kind === 'refused' ? 'refused' : 'empty or not this account alone'}) - no row yet`
        );
        return 'peer-unresolved';
      }
      log(
        `[DISCOVERY] ${groupIdShort(groupId)} is labelled self and its roster is this account alone - a pending row, its tree is read once joined`
      );
    } else if (state !== 'mine') {
      log(
        `[DISCOVERY] ${groupIdShort(groupId)} is labelled self by the server and not confirmed here (${state}) - no row yet`
      );
      return 'peer-unresolved';
    }
    const joined = holdsGroupState(mlsService, groupId);
    conversations.set(
      groupId,
      buildConversationRow({
        id: groupId,
        lifecycle: joined ? 'active' : 'pending',
        identity: selfConversationIdentity(),
        imageMediaId: null,
        startedAt: groupStartInstant(group),
        serverLastMessageAt: groupLastMessageInstant(group),
      })
    );
    if (saveConversation) {
      try {
        await saveConversation(groupId);
      } catch (e) {
        log(`[WARN] Self conversation persistence failed for ${groupId}: ${String(e)}`);
      }
    }
    log(
      `[DISCOVERY] Self conversation ${groupIdShort(groupId)} placeholder created (joined=${joined}).`
    );
    mlsService.notifyConversationAvailable(groupId);
    return 'created';
  }

  // Resolve the DM peer authoritatively: the group name is only a hint and may be malformed
  // (legacy groups can carry a self-only name -> a bogus "conversation with yourself").
  // When it is unusable, fall back to the server roster. A DM whose peer cannot be resolved yet
  // (transport error, or roster transiently self-only mid re-add) is skipped, not shown as self.
  let drawnAsGroup = group.isGroup;
  let directPeer: string | null = null;
  let rosterRefusal: 'not-a-member' | number | undefined;
  if (!group.isGroup) {
    const resolution = await resolveDirectPeer(mlsService, groupId, group.name || '', userId, log);
    directPeer = resolution.peer;
    if (!resolution.answered) signals.rosterUnanswered = true;
    rosterRefusal = resolution.refusal;
  }
  // A GROUP THIS DEVICE HOLDS IS DRAWN FROM ITS OWN TREE, NOT FROM THE SERVER'S NAME (review of
  // #5363): a foreign group named `me::alice` joined in the background must not be drawn as the DM
  // with Alice, or a later real Welcome would re-key that row. `foreign` draws a group; `confirmed`
  // takes the tree's peer; an `unreadable` tree keeps the name's reading (the verdict logs both).
  if (directPeer && holdsGroupState(mlsService, groupId)) {
    const verdict = await directTreeVerdict(mlsService, groupId, userId);
    // THE SAME DECISION AS THE WELCOME (`decideDirectCandidate`), so the two paths cannot diverge.
    const decision = decideDirectCandidate(verdict, directPeer);
    if (decision.direct) {
      if (verdict.state === 'confirmed' && decision.peer !== directPeer) {
        log(
          `[DISCOVERY] ${groupIdShort(groupId)} is named for ${directPeer.slice(0, 8)}... but its tree holds ${decision.peer.slice(0, 8)}...: the tree's peer is used`
        );
      }
      directPeer = decision.peer;
    } else {
      // `directTreeVerdict` already said so: one line per event.
      drawnAsGroup = true;
      directPeer = null;
    }
  }
  let drawnOnNoPeerProof = false;
  if (!drawnAsGroup && !directPeer) {
    // No seat at all is its own definite answer: nothing to draw, and recovery ends on it.
    if (rosterRefusal === 'not-a-member') return 'not-a-member';
    // THE EXIT OF R-E9. A roster ANSWERED in two sessions with no peer but this account is what the
    // group is: it is drawn as a group, like a held group whose tree says so, and can be joined and
    // deleted instead of being retried for ever. A transport failure or a 5xx never reaches the
    // proof, and neither does a 429: a throttle terminates nothing.
    const answered = !signals.rosterUnanswered && rosterRefusal !== 429;
    if (!answered || !noteNoPeerAnswer(userId, groupId)) {
      log(`[DISCOVERY] DM "${groupIdShort(groupId)}" peer unresolved - skip (retry next sync)`);
      return 'peer-unresolved';
    }
    log(
      `[DISCOVERY] ${groupIdShort(groupId)} roster answered with no peer in two separate sessions - drawn as a group`
    );
    drawnAsGroup = true;
    drawnOnNoPeerProof = true;
  }
  // A GROUP IS LABELLED BY ITS ID, never by the list (sealed names, slice C: the server names no
  // group): the id is the placeholder the list draws by the members' first names, until a frame,
  // the join push or the register answer names it.
  const displayName = directPeer || groupId;

  // Local dedup: if a direct conv with this same peer already exists under a different groupId
  // (server-side duplicate), do not create a second placeholder.
  //
  // A TOMBSTONE IS NOT A CANDIDATE - `canRepresentThePeer`, applied by the finder, and this is the
  // user's own report of 2026-08-23: a 1v1 pending local deletion blocked the arrival of the NEW
  // conversation with that same peer. A record that exists only to be removed must not refuse its
  // own replacement.
  if (directPeer) {
    const alreadyLoaded = findDirectConversationByPeer(conversations, directPeer)?.[1];
    if (alreadyLoaded) {
      log(`[DISCOVERY] Duplicate ignored for "${directPeer}" (existing: ${alreadyLoaded.id})`);
      return 'duplicate';
    }
  }

  const key = groupId; // map key = groupId
  // A group already present in the local WASM (joined via an external commit before this ran) is
  // live: mark it active so the UI leaves the "syncing" placeholder state without a reload.
  // Otherwise it stays pending until the Welcome is processed.
  const joinedLocally = holdsGroupState(mlsService, groupId);
  // The server's own `isGroup` is the identity here: this row is built FROM the roster entry, so
  // there is nothing to parse out of a name.
  conversations.set(
    key,
    buildConversationRow({
      id: groupId,
      lifecycle: joinedLocally ? 'active' : 'pending',
      identity: {
        conversationType: drawnAsGroup ? 'group' : 'direct',
        contactName: displayName,
        displayName,
        ...(directPeer ? { directPeerId: directPeer } : {}),
      },
      imageMediaId: group.imageMediaId ?? null,
      // The row drawn on the proof stays promotable (`lacksEvidenceOfGroup`): a tree that later
      // holds the peer still makes it their direct conversation.
      ...(drawnOnNoPeerProof ? { neutralPlaceholder: true } : {}),
      startedAt: groupStartInstant(group),
      serverLastMessageAt: groupLastMessageInstant(group),
    })
  );
  if (saveConversation) {
    try {
      await saveConversation(key);
    } catch (e) {
      log(`[WARN] Placeholder persistence failed for ${groupId}: ${String(e)}`);
    }
  }
  log(`[DISCOVERY] Placeholder ${groupId} created.`);
  // A FRAME MAY ALREADY BE WAITING ON THIS EXACT CONVERSATION EXISTING. The inbound handler returns
  // `false` for a group whose conversation row is missing, leaving the frame in the server queue -
  // and the only global trigger that collects those is the boot restore, which cannot produce a
  // conversation the local store has never held. This is that conversation appearing, which is
  // precisely when the frame became readable.
  //
  // IT IS THE NET AND NO LONGER THE MECHANISM. Every path that makes this device a member now
  // writes the row first, so nothing should be waiting here; a line from this call is a window
  // somebody re-opened, not a routine catch-up.
  mlsService.notifyConversationAvailable(groupId);
  return 'created';
}
