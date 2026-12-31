/**
 * THE HANDLERS OF EVERY KIND THE DURABLE OWED-WRITES BASE (`owedWrites.ts`) CARRIES.
 *
 * One place where a kind is bound to the request that delivers it, so the base stays generic and a
 * new SET write (a like, a vote, a follow, a preference) joins by adding one `registerOwedHandler`
 * here and one payload type beside it. Registered once at session start, BEFORE the first flush.
 *
 * Each handler rebuilds its request from the entry alone - nothing it needs lives in a closure a
 * kill would have destroyed - and answers by the base's contract: resolve = delivered, throw
 * {@link OwedWriteNotReadyError} = keep it, throw a transport failure = keep it, throw anything
 * else = the server refused, drop it.
 */
import { currentUserId } from '$lib/stores/userState.svelte';
import { createReport, ModerationApiError } from '$lib/moderation/api';
import { whenSalonSendable, SalonNotLoadableError } from '$lib/utils/graine/salonSendGate';
import { sendChannelEdit, sendChannelPoll, sendChannelReaction } from './channelCrypto';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { liveSalonSendIds } from './messaging';
import { OWED_SALON_POLL, type SalonPollPayload } from './salonPollOwed';
import {
  isTerminalRefusal,
  OwedWriteNotReadyError,
  registerOwedHandler,
  type OwedHandler,
  type OwedWrite,
} from './owedWrites';
import type { ReportReason } from '$lib/moderation/reasons';
import {
  deliverPostReaction,
  deliverPostVote,
  OWED_POST_REACTION,
  OWED_POST_VOTE,
} from '$lib/posts/postSetWritesOwed';
import { deliverPersonFollow, OWED_PERSON_FOLLOW } from '$lib/follows/followWritesOwed';
import {
  deliverAssociationFollow,
  OWED_ASSOCIATION_FOLLOW,
} from '$lib/follows/associationFollowWritesOwed';
import { deliverBellRead, OWED_BELL_READ } from '$lib/notifications/bellReadWritesOwed';
import {
  deliverPreferences,
  OWED_NOTIFICATION_PREFERENCES,
} from '$lib/notifications/preferencesWritesOwed';
import { deliverUserBlock, OWED_USER_BLOCK } from '$lib/users/blockWritesOwed';
import {
  deliverCommentDelete,
  deliverCommentEdit,
  deliverCommentLike,
  OWED_COMMENT_DELETE,
  OWED_COMMENT_EDIT,
  OWED_COMMENT_LIKE,
} from '$lib/posts/commentWritesOwed';

import {
  deletePostOwed,
  editPostOwed,
  OWED_POST_DELETE,
  OWED_POST_EDIT,
} from '$lib/posts/postChangeWritesOwed';
import { deliverReactionNotice, OWED_REACTION_NOTICE } from './reactionNoticeOwed';
import { deliverProfileBio, OWED_PROFILE_BIO } from '$lib/profile/profileBioWritesOwed';
import { deliverEventDelete, OWED_EVENT_DELETE } from '$lib/associations/eventDeleteWritesOwed';
import {
  deliverRoleHistoryDelete,
  OWED_ROLE_HISTORY_DELETE,
} from '$lib/profile/roleHistoryDeleteOwed';
import { deliverEventEdit, OWED_EVENT_EDIT } from '$lib/associations/eventEditWritesOwed';
import { deliverEventCreate, OWED_EVENT_CREATE } from '$lib/associations/eventCreateWritesOwed';

/** Owed kind of a salon edit; target is the edited message id. */
export const OWED_SALON_EDIT = 'salon-edit';
/** Owed kind of a salon reaction; target is `<message id>:<emoji>`. */
export const OWED_SALON_REACTION = 'salon-reaction';
/** Owed kind of a moderation report; target is `<content type>:<content id>`. */
export const OWED_REPORT = 'report';

/** Payload of an owed salon edit. */
export interface SalonEditPayload {
  channelId: string;
  messageId: string;
  text: string;
  editedAt: number;
}

/** Payload of an owed salon reaction. */
export interface SalonReactionPayload {
  channelId: string;
  messageId: string;
  emoji: string;
  at: number;
  removed: boolean;
  targetAuthorId?: string;
}

/** Payload of an owed report on a post or a comment. */
export interface ReportPayload {
  contentType: 'post' | 'comment';
  contentId: string;
  reason: ReportReason;
}

/**
 * Waits for the salon to be sealable on THIS device, as a salon send does, and checks the session
 * is the account that owes the write: a write of one account is never sent under another's session.
 */
async function awaitSalonFor(channelId: string, userId: string): Promise<void> {
  if ((currentUserId() ?? '').toLowerCase() !== userId.toLowerCase()) {
    throw new OwedWriteNotReadyError('the session is not this account');
  }
  const gate = await whenSalonSendable(channelId);
  if (gate.kind === 'ready') {
    if ((currentUserId() ?? '').toLowerCase() !== userId.toLowerCase()) {
      throw new OwedWriteNotReadyError('the session changed while the salon loaded');
    }
    return;
  }
  // A salon that could not be listed or a session that ended may come back; a salon this account
  // left or does not hold never will, so what is owed for it is refused for good.
  if (gate.reason === 'session-ended' || gate.reason === 'listing-failed') {
    throw new OwedWriteNotReadyError(`salon gate ${gate.reason}`);
  }
  throw new SalonNotLoadableError(gate.reason);
}

/**
 * The READINESS of the salon kinds, run by the base BEFORE it takes the per-target lock: the wait for
 * a salon to load is unbounded and must never hold another write back.
 */
const salonReady: OwedHandler = async (entry: OwedWrite, userId: string) => {
  const p = entry.payload as { channelId: string };
  await awaitSalonFor(p.channelId, userId);
};

const salonEdit: OwedHandler = async (entry: OwedWrite, userId: string) => {
  const p = entry.payload as SalonEditPayload;
  assertSessionIs(userId);
  await sendChannelEdit(p.channelId, p.messageId, p.text, p.editedAt, entry.clientId);
};

const salonReaction: OwedHandler = async (entry: OwedWrite, userId: string) => {
  const p = entry.payload as SalonReactionPayload;
  assertSessionIs(userId);
  await sendChannelReaction(
    p.channelId,
    p.messageId,
    p.emoji,
    p.at,
    p.removed,
    entry.clientId,
    p.targetAuthorId
  );
};

/**
 * A report is delivered once per reporter and content: the server answers a repeat with
 * `ALREADY_REPORTED`, and content that is gone with `CONTENT_NOT_FOUND` - both are a settled report.
 */
const report: OwedHandler = async (entry: OwedWrite, userId: string) => {
  if ((currentUserId() ?? '').toLowerCase() !== userId.toLowerCase()) {
    throw new OwedWriteNotReadyError('the session is not this account');
  }
  const p = entry.payload as ReportPayload;
  try {
    await createReport(p.contentType, p.contentId, p.reason);
  } catch (error) {
    if (error instanceof ModerationApiError && error.isAlreadyReported) {
      // The reporter's first report stands: a changed reason is not filed a second time.
      console.info(
        `[OWED] ${entry.key}: already on file (reason ${p.reason} not filed a second time)`
      );
      return;
    }
    if (error instanceof ModerationApiError && error.isContentNotFound) {
      console.log(`[OWED] ${entry.key}: the content is gone, nothing to file`);
      return;
    }
    throw error;
  }
};

/**
 * A community poll created while the link was down (`queueSalonPoll`). While THIS page life still
 * holds the poll as a live salon send, its own retry delivers it and this entry only waits (it is
 * cleared with the send); in a page life that did not draw it - after a kill - this delivers it under
 * the entry's client id, the poll's message id, so a poll that did land is never created twice.
 */
const salonPoll: OwedHandler = async (entry: OwedWrite, userId: string) => {
  if (liveSalonSendIds().has(entry.clientId)) {
    throw new OwedWriteNotReadyError('this page life still holds the poll as a live send');
  }
  const p = entry.payload as SalonPollPayload;
  await awaitSalonFor(p.channelId, userId);
  try {
    await sendChannelPoll(p.channelId, p.draft, entry.clientId, p.sentAt);
  } catch (error) {
    if (isTerminalRefusal(error)) {
      // No row of this page life shows it: the ledger drops the entry, so the author is told here
      // (charter 2, the essential is never lost) with what they need to make it again.
      console.warn(
        `[OWED] poll ${entry.clientId.slice(0, 8)}... refused after a restart: telling the author`
      );
      showToast(
        m.salon_poll_dropped_toast({
          question: p.draft.question,
          salon: p.salonName ?? m.salon_poll_dropped_salon_fallback(),
        }),
        'error'
      );
    }
    throw error;
  }
};

/** The session must be the account that owes the write: one account's write never goes under another's. */
function assertSessionIs(userId: string): void {
  if ((currentUserId() ?? '').toLowerCase() !== userId.toLowerCase()) {
    throw new OwedWriteNotReadyError('the session is not this account');
  }
}

const postReaction: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverPostReaction(entry, userId);
};

const postVote: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverPostVote(entry, userId);
};

const commentLike: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverCommentLike(entry, userId);
};

const commentEdit: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverCommentEdit(entry, userId);
};

const commentDelete: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverCommentDelete(entry, userId);
};

const userBlock: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverUserBlock(entry, userId);
};

const personFollow: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverPersonFollow(entry, userId);
};

const associationFollow: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverAssociationFollow(entry, userId);
};

const bellRead: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverBellRead(entry, userId);
};

const notificationPreferences: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverPreferences(entry, userId);
};

const postDelete: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deletePostOwed(entry, userId);
};

const postEdit: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await editPostOwed(entry, userId);
};

const eventEdit: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverEventEdit(entry, userId);
};

const eventCreate: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverEventCreate(entry, userId);
};

const reactionNotice: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverReactionNotice(entry);
};

const profileBio: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverProfileBio(entry, userId);
};

const eventDelete: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverEventDelete(entry, userId);
};

const roleHistoryDelete: OwedHandler = async (entry: OwedWrite, userId: string) => {
  assertSessionIs(userId);
  await deliverRoleHistoryDelete(entry, userId);
};

/** Binds every kind to its handler. Idempotent. */
export function registerOwedWriteHandlers(): void {
  registerOwedHandler(OWED_SALON_EDIT, salonEdit, salonReady);
  registerOwedHandler(OWED_SALON_REACTION, salonReaction, salonReady);
  registerOwedHandler(OWED_REPORT, report);
  registerOwedHandler(OWED_SALON_POLL, salonPoll);
  registerOwedHandler(OWED_POST_REACTION, postReaction);
  registerOwedHandler(OWED_POST_VOTE, postVote);
  registerOwedHandler(OWED_POST_DELETE, postDelete);
  registerOwedHandler(OWED_POST_EDIT, postEdit);
  registerOwedHandler(OWED_PROFILE_BIO, profileBio);
  registerOwedHandler(OWED_EVENT_DELETE, eventDelete);
  registerOwedHandler(OWED_ROLE_HISTORY_DELETE, roleHistoryDelete);
  registerOwedHandler(OWED_EVENT_EDIT, eventEdit);
  registerOwedHandler(OWED_EVENT_CREATE, eventCreate);
  registerOwedHandler(OWED_REACTION_NOTICE, reactionNotice);
  registerOwedHandler(OWED_COMMENT_LIKE, commentLike);
  registerOwedHandler(OWED_COMMENT_EDIT, commentEdit);
  registerOwedHandler(OWED_COMMENT_DELETE, commentDelete);
  registerOwedHandler(OWED_USER_BLOCK, userBlock);
  registerOwedHandler(OWED_PERSON_FOLLOW, personFollow);
  registerOwedHandler(OWED_ASSOCIATION_FOLLOW, associationFollow);
  registerOwedHandler(OWED_BELL_READ, bellRead);
  registerOwedHandler(OWED_NOTIFICATION_PREFERENCES, notificationPreferences);
}
