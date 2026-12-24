import type { ChannelMessageRow, ChannelPollInput } from '$lib/services/ChannelService';
import { encodeAppMessage, decodeAppMessage, mkEdit, mkPoll, mkReaction } from '$lib/proto/codec';
import type { DecodedChannelEdit } from '$lib/utils/chat/channelEdit';
import { appMsgToEnvelope } from '$lib/utils/chat/messageUtils';
import { channelSystemEnvelope } from './channelNotice';
import { CHANNEL_CONVERSATION_PREFIX, isChannelConversationId } from './rawId';
import { parseServerTimestampMs } from '$lib/mls-client/incomingDelivery';
import {
  GraineAuthorMismatchError,
  GraineBelowFirstIndexError,
  GraineChannelMismatchError,
  GraineReplayError,
  GraineSessionUnavailableError,
  GraineV1SessionNotHeldError,
  openChannelMessage,
  openChannelMessagePage,
  sealChannelMessage,
} from '$lib/utils/graine/channelSeal';
import { GraineSignatureError } from '$lib/crypto/graineV2';
import { rawChannelId } from '$lib/utils/graine/runtime';
import { noteMissingSeed } from '$lib/utils/graine/repair';
import { SvelteDate } from 'svelte/reactivity';
import { channelReactionOf } from './messageReactions';
import { postSealedChannelMessage, type SalonPost } from './channelPost';

/** A channel message row decrypted and decoded into the fields the chat UI renders. */
interface DecodedChannelMessage {
  id: string;
  senderId: string;
  content: string;
  timestamp: Date;
  /**
   * The row's own `createdAt` (Unix ms) - the SERVER's clock, which `timestamp` is too (see
   * `decodeChannelMessageRow`). The read receipt names it so the server can compare a mark with the
   * rows on one clock.
   */
  serverTimestamp?: number;
  /**
   * The client UUID sealed INSIDE the ciphertext (`AppMessage.messageId`): what the author's own
   * local echo is keyed by until the server's row id is known (WP-OFF-2).
   */
  clientMessageId?: string;
  isOwn: boolean;
  /** True for a membership notice: rendered centred and neutral, attributed to nobody. */
  isSystem: boolean;
  /** The server vouched for this row's `@tous` (`ChannelMessageRow.mentionsEveryone`). Absent is not vouched. */
  everyoneVouched?: boolean;
}

/**
 * What a channel row turned out to be.
 *
 * A row is not always a bubble: since WP-40 a reaction travels as an encrypted channel message, so
 * the same page carries frames that change an existing message rather than adding one. The caller
 * is TOLD which it got rather than left to infer it from a null, because "nothing to render" and
 * "something that belongs elsewhere" need different handling and only one of them is a loss.
 */
export type DecodedChannelRow =
  | { kind: 'message'; message: DecodedChannelMessage }
  | { kind: 'reaction'; reaction: DecodedChannelReaction }
  | { kind: 'edit'; edit: DecodedChannelEdit };

/** A reaction frame read off a channel row: who, on what, which emoji, and when. */
export interface DecodedChannelReaction {
  /** The message reacted to - a SERVER row id, the same key the reaction store uses. */
  targetMessageId: string;
  senderId: string;
  emoji: string;
  /** The sender's clock for this `(user, emoji)` pair. The larger one wins the merge. */
  at: number;
  removed: boolean;
  /**
   * The reacted-to message's author as the REACTOR stated it (`ReactionMsg.target_author_id`), or
   * null when the frame names none. A claim, read only where nothing better answers (the
   * live-decision path, `owedLiveFrames.ts`).
   */
  targetAuthorId: string | null;
}

/**
 * Says why a channel message could not be read, and asks for its seed when asking can help.
 *
 * SHARED BY THE HISTORY PATH AND THE LIVE PATH, because they had drifted and only one of them was
 * right. The live route (`channelEventHandler`) caught every failure into a single
 * `console.error('Failed to parse channel message')` and asked for NOTHING - so a message arriving
 * before its seed, which is the ordinary race between a salon message and the key that opens it,
 * was dropped anonymously and recovered only if a history reload happened to run the other path
 * later. Measured on A1, 2026-08-19: six seconds, one ERROR line, and a repair triggered by the
 * wrong code path.
 *
 * The row is dropped from the render with nothing else to show for it, so the reason is all the
 * loss leaves behind - and the three reasons need three different responses. A MISSING SEED is
 * repairable and is the only one worth asking a peer about; a message below the handover floor is
 * the protocol working, and asking would loop for ever since the answer is the same seed; an
 * unsigned row under a session not held needs a v1 seed this device now refuses, so it does not ask
 * either; anything else is a real fault. Decided from the CLASS, never from the sentence.
 *
 * @param sentAt Server timestamp of the row, passed straight to the repair: under a community that
 *   closes its past it is what says whether this device may ask for the seed at all, and both sides
 *   of that comparison have to come from the server clock. Undefined for an undated row, which then
 *   asks and lets the answerer decide.
 * @param tally A page being read: the row is counted into it instead of logged, and the page says
 *   it once. Absent for a live frame, which is one row and says so itself.
 * @returns Whether the row is REPAIRABLE - a missing seed, asked for here - so a reader that will
 *   open it once the seed lands is coming. Classified from the error's type, here and only here.
 */
export function reportUnreadableChannelMessage(
  channelId: string,
  rowId: string,
  senderId: string,
  sentAt: number | undefined,
  err: unknown,
  tally?: UnreadableRowTally
): boolean {
  const channel = rawChannelId(channelId);
  const cause =
    err instanceof GraineSessionUnavailableError
      ? `no seed for session ${err.sessionId} (repairable)`
      : err instanceof GraineV1SessionNotHeldError
        ? `unsigned row under v1 session ${err.sessionId}, not held here - a v1 seed is no longer accepted, so nothing is asked`
        : err instanceof GraineBelowFirstIndexError
          ? `sent before this device was given the seed (index ${err.index} < ${err.firstIndex})`
          : String(err);
  if (tally) {
    tally.note(rowId, unreadableCauseClass(err), cause, isGraineFault(err));
  } else if (isGraineFault(err) || err instanceof GraineV1SessionNotHeldError) {
    // A LIVE unsigned row under a session not held ACCUSES, where the same row in a history page
    // does not: a page replays rows honest clients wrote before the floor moved, but every client
    // admitted since `minClientVersion` 1.0.3 signs what it sends now. So a fresh one is a modified
    // client minting v1, or a server stripping a signature (section 21.7).
    console.error(
      `[CHANNEL] Message ${rowId} of ${channel.slice(0, 8)} is REFUSED and not rendered - ${cause}`
    );
  } else {
    console.warn(
      `[CHANNEL] Message ${rowId} of ${channel.slice(0, 8)} is unreadable and is not rendered - ${cause}`
    );
  }
  // A missing seed is the ONE unreadability a peer can fix, so it is the one that asks. The
  // request is deduplicated per session, so a page of fifty rows naming three sessions asks
  // three times and not fifty - and a live frame asking costs nothing when history already did.
  if (err instanceof GraineSessionUnavailableError) {
    noteMissingSeed(channel, err.sessionId, senderId, sentAt);
    return true;
  }
  return false;
}

/**
 * A row this device REFUSED rather than could not read: it names an author or a salon the session
 * denies, carries a bad signature, or replays a key already shown. A repair would change nothing
 * (the seed is right), and each one accuses the server or a member - so it is said at ERROR, and
 * never asks a peer for anything.
 */
function isGraineFault(err: unknown): boolean {
  return (
    err instanceof GraineAuthorMismatchError ||
    err instanceof GraineChannelMismatchError ||
    err instanceof GraineReplayError ||
    err instanceof GraineSignatureError
  );
}

/**
 * The class of an unsigned row under a v1 session this device does not hold (section 21.7). Named
 * once because the history load reads its ROWS to show the older-messages notice.
 */
export const V1_SESSION_NOT_HELD = 'v1 session not held';

/** The class a row's unreadability is counted under - the three responses it needs, never its prose. */
function unreadableCauseClass(err: unknown): string {
  if (err instanceof GraineSessionUnavailableError) return 'missing seed';
  if (err instanceof GraineV1SessionNotHeldError) return V1_SESSION_NOT_HELD;
  if (err instanceof GraineBelowFirstIndexError) return 'below the handover floor';
  if (err instanceof GraineAuthorMismatchError) return 'author mismatch';
  if (err instanceof GraineChannelMismatchError) return 'channel mismatch';
  if (err instanceof GraineReplayError) return 'replay';
  if (err instanceof GraineSignatureError) return 'bad signature';
  return err instanceof Error ? err.name : 'unknown';
}

/**
 * EVERY (salon, class, sorted row ids) fact a page has already said about unreadable rows. Every open
 * of a salon re-reads the rows it can never read (a Graine v1 session this device does not hold, a
 * missing seed) and used to warn again for ever; the history pages, the post-drain re-read and the
 * search each feed different id sets, so the memory is of EVERY set said, not only the last one: page
 * 1, page 2, then a reopen of page 1 says nothing the second time. A set never seen is a new fact and
 * is said. Durable state, not a clock; bounded by the sets one session meets; memory only, so a reload
 * says it once more.
 */
const unreadableSaid = new Set<string>();

/** Forgets what pages said (an account switch, sign-out, tests). */
export function resetUnreadableRowLatch(): void {
  unreadableSaid.clear();
}

/**
 * One page of a salon's history, said as ONE line per unreadable class instead of one per row.
 *
 * A page is 200 rows, and a salon whose past predates this device's seeds used to print 200 warns
 * that differed only by the row id - on every load. The line a reader needs is how many, of which
 * class, from how many sessions, and a few row ids to look up: exactly what this keeps. The seed
 * request is unaffected - it is still noted per row and deduplicated per session downstream.
 */
export class UnreadableRowTally {
  private readonly byClass = new Map<
    string,
    { rows: string[]; causes: Set<string>; fault: boolean }
  >();

  constructor(private readonly channelId: string) {}

  /**
   * Counts one row under its class; `cause` is the per-row sentence, kept as a distinct sample.
   * `fault` marks a class that ACCUSES someone (see {@link isGraineFault}) and is said at ERROR.
   */
  note(rowId: string, causeClass: string, cause: string, fault = false): void {
    const entry = this.byClass.get(causeClass) ?? { rows: [], causes: new Set<string>(), fault };
    entry.rows.push(rowId);
    entry.causes.add(cause);
    this.byClass.set(causeClass, entry);
  }

  /** The ids of the rows of this page counted under `causeClass` - empty when none were. */
  rowsOf(causeClass: string): readonly string[] {
    return this.byClass.get(causeClass)?.rows ?? [];
  }

  /**
   * Logs the page's unreadable rows, one line per class, and nothing for a page that read whole: a
   * warn for a row this device cannot read yet, an ERROR for a row it REFUSED, and an info ONCE PER
   * SALON for its v1 rows not held, which nothing will ever open.
   */
  report(): void {
    const channel = rawChannelId(this.channelId).slice(0, 8);
    for (const [causeClass, { rows, causes, fault }] of this.byClass) {
      // A V1 ROW NOT HELD IS A DECIDED, PERMANENT STATE (channel-encryption section 21.7, 2026-09-28):
      // an arriving v1 seed is refused since the floor 1.0.3, so nothing will ever open it here and
      // nothing is asked. It is said ONCE PER SALON, at info, naming the decision - every new page of
      // the same salon used to warn again, for a fact nobody can act on.
      if (causeClass === V1_SESSION_NOT_HELD) {
        const fact = `${this.channelId}|${causeClass}`;
        if (unreadableSaid.has(fact)) continue;
        unreadableSaid.add(fact);
        console.info(
          `[CHANNEL] ${rows.length} message(s) of ${channel} predate the v2 writer and stay unreadable on this ` +
            `device - their v1 session is not held, and a v1 seed is no longer accepted (decided 2026-09-28); ` +
            `said once per salon (rows ${rows.slice(0, 3).join(', ')}${rows.length > 3 ? ', ...' : ''})`
        );
        continue;
      }
      // A refusal ACCUSES and is never latched; an honest unreadable class is said once per id set.
      if (!fault) {
        const fact = `${this.channelId}|${causeClass}|${[...rows].sort().join(',')}`;
        if (unreadableSaid.has(fact)) continue;
        unreadableSaid.add(fact);
      }
      const samples = [...causes].slice(0, 3).join('; ');
      (fault ? console.error : console.warn)(
        `[CHANNEL] ${rows.length} message(s) of ${channel} are ${fault ? 'REFUSED' : 'unreadable'} and not rendered - ` +
          `${causeClass}, ${causes.size} distinct cause(s): ${samples} ` +
          `(rows ${rows.slice(0, 3).join(', ')}${rows.length > 3 ? ', ...' : ''})`
      );
    }
  }
}

/**
 * Decrypts and decodes a single channel message row, or returns null when the payload is unreadable
 * or carries no displayable content. Shared by channel history loading and full-text search so both
 * decode rows identically.
 *
 * @param tally The page this row belongs to, which says its unreadable rows once - see
 *   {@link UnreadableRowTally}.
 */
export async function decodeChannelMessageRow(
  channelId: string,
  row: ChannelMessageRow,
  userIdLower: string,
  tally?: UnreadableRowTally
): Promise<DecodedChannelRow | null> {
  const channel = rawChannelId(channelId);
  return decodeOpenedRow(channel, row, userIdLower, () => openChannelMessage(channel, row), tally);
}

/**
 * Decodes a whole PAGE of rows, the answer for each at its own position: exactly what
 * {@link decodeChannelMessageRow} answers row by row - the same decode, the same unreadable-row
 * report, in page order - but the page's signatures cost ONE engine call
 * (`openChannelMessagePage`, F7) instead of one per row. What the history load and the
 * whole-history search call.
 *
 * @param deferMissingSeed Given while the salon's key group is still DRAINING (`salonKeysNow`): a row
 *   whose seed is missing is put here, by its index in `rows`, answered `null`, and neither reported
 *   nor asked for - its seed may be a frame of that queue, so "missing" is not known yet. The caller
 *   decodes those rows again once the drain is proven. Every other outcome is reported as usual.
 */
export async function decodeChannelMessagePage(
  channelId: string,
  rows: readonly ChannelMessageRow[],
  userIdLower: string,
  tally?: UnreadableRowTally,
  deferMissingSeed?: Set<number>
): Promise<(DecodedChannelRow | null)[]> {
  const channel = rawChannelId(channelId);
  const openings = await openChannelMessagePage(channel, rows);
  const out: (DecodedChannelRow | null)[] = [];
  for (const [i, row] of rows.entries()) {
    const opening = openings[i];
    if (deferMissingSeed && !opening.ok && opening.error instanceof GraineSessionUnavailableError) {
      deferMissingSeed.add(i);
      out.push(null);
      continue;
    }
    out.push(
      await decodeOpenedRow(
        channel,
        row,
        userIdLower,
        async () => {
          if (!opening.ok) throw opening.error;
          return opening.bytes;
        },
        tally
      )
    );
  }
  return out;
}

/** The decode both entries share: `open` answers the row's plaintext or throws why it has none. */
async function decodeOpenedRow(
  channel: string,
  row: ChannelMessageRow,
  userIdLower: string,
  open: () => Promise<Uint8Array>,
  tally: UnreadableRowTally | undefined
): Promise<DecodedChannelRow | null> {
  const serverMs = parseServerTimestampMs(row.createdAt);
  let content: string | undefined;
  let timestamp: Date | undefined;
  let isSystem = false;
  let clientMessageId: string | undefined;
  try {
    const bytes = await open();
    const decoded = decodeAppMessage(bytes);
    clientMessageId = decoded?.messageId ? String(decoded.messageId) : undefined;
    if (decoded?.reaction) {
      // Not a bubble: it changes one. Returned rather than applied here, so this stays a pure
      // decode and the store it feeds has exactly one writer per call site.
      return {
        kind: 'reaction',
        reaction: channelReactionOf(decoded.reaction, String(row.senderId || '')),
      };
    }
    if (decoded?.edit) {
      // Like a reaction, an edit changes a bubble instead of being one. The sender is the ROW's -
      // what Graine v2 proves - and the caller checks it against the target's author.
      return {
        kind: 'edit',
        edit: {
          targetMessageId: String(decoded.edit.messageId ?? ''),
          senderId: String(row.senderId || '').toLowerCase(),
          newContent: String(decoded.edit.newContent ?? ''),
          editedAt: Number(decoded.edit.editedAt ?? 0),
        },
      };
    }
    if (decoded) {
      const envelope =
        appMsgToEnvelope(decoded, serverMs) ??
        (await channelSystemEnvelope(decoded, serverMs, String(row.senderId || '').toLowerCase()));
      if (envelope) {
        content = envelope.content;
        timestamp = envelope.options.timestamp;
        isSystem = !!decoded.system;
      }
    }
  } catch (err) {
    reportUnreadableChannelMessage(
      channel,
      String(row.id),
      String(row.senderId || ''),
      serverMs,
      err,
      tally
    );
    return null;
  }
  if (content === undefined) return null;

  // A membership notice belongs to the conversation, not to whoever triggered it: attributing it
  // to the sender would give it an avatar, a name header and a left-aligned bubble.
  const senderId = isSystem ? 'system' : String(row.senderId || 'unknown').toLowerCase();
  // A SALON ROW IS DATED BY THE SERVER, ON EVERY PATH. The live path (`channel.message.created`)
  // already dates it by `createdAt`, and every read mark of a salon is on that clock (the server
  // bounds a mark by its newest row's `createdAt`). Dating the same row by the author's `sentAt` here
  // made its key flip with whichever path wrote it last: an author whose clock leads the server's
  // put the row past the marks of everyone who read it, so their "seen by" heads under it vanished at
  // every history load and came back with the next live write (2026-10-12). The envelope's time is
  // used only for a row that carries no `createdAt`, which the server never sends.
  if (serverMs === undefined) {
    console.warn(
      `[CHANNEL] row ${String(row.id).slice(0, 8)} of ${channel.slice(0, 8)} has no createdAt -` +
        ' dated by its author clock, which no read mark of the salon is on'
    );
  }
  return {
    kind: 'message',
    message: {
      id: String(row.id),
      senderId,
      content,
      timestamp:
        serverMs !== undefined ? new SvelteDate(serverMs) : (timestamp ?? new SvelteDate()),
      ...(serverMs !== undefined ? { serverTimestamp: serverMs } : {}),
      ...(clientMessageId ? { clientMessageId } : {}),
      isOwn: !isSystem && senderId === userIdLower,
      isSystem,
      ...(row.mentionsEveryone === true ? { everyoneVouched: true } : {}),
    },
  };
}

/** Author-supplied poll definition (labels stay client-side, encrypted in the message). */
export interface ChannelPollDraft {
  question: string;
  options: { id: string; label: string }[];
  multipleChoice: boolean;
  /** ISO date or null for no deadline. */
  endsAt: string | null;
}

/** Re-exported: the salon id's shape lives low in the graph (`rawId.ts`), callers read it here. */
export { CHANNEL_CONVERSATION_PREFIX, isChannelConversationId };

/**
 * Seals `payloadBytes` under this device's Graine session for the channel and POSTs it.
 *
 * **There is no retry, and there is nothing left to retry.** The single retry this function used to
 * carry existed because the SERVER derived the channel key and could rotate its epoch out from
 * under a connected tab. Nothing rotates under a sender any more: a session is this device's own,
 * and the only thing that invalidates it - the community's roster moving - is checked before the
 * seal, not discovered by a refusal afterwards. *Never learn by failing what a fact could have
 * told you.*
 *
 * Resolves with the row the server created: its id and its `createdAt`, the clock every salon row is
 * dated by. `null` is a TYPED outcome, not a failure: the server took the message but its reply
 * carried no id, so the sender's echo stays addressable only by its client id until the broadcast
 * frame or the next history load brings the other half. It is logged as an error, because the server
 * always sends one - a reply without it is a contract break.
 */
/** The server's own row for a salon message it accepted (WP-OFF-2). */
export interface ChannelRowAck {
  /** The id the server minted - what react, edit, delete and pin address. */
  id: string;
  /** Its `createdAt` in ms, or undefined when the reply did not carry a readable one. */
  serverMs?: number;
  /** The server's answer says it vouched for this row's `@tous` (`ChannelMessageRow.mentionsEveryone`). */
  everyoneVouched?: boolean;
}

export async function sendEncryptedChannelMessage(
  channelId: string,
  payloadBytes: Uint8Array,
  messageId?: string,
  poll?: ChannelPollInput,
  mentionedUserIds?: string[],
  options?: {
    silent?: boolean;
    /**
     * The caller keeps a DURABLE QUEUE that sends this again after a reload, under the same client
     * id (the salon text queue, `messaging.ts`). Every other caller - a reaction, an edit, a poll, a
     * forward, a notice - has none, so a seal it hands to the leader carries its post, and a leader
     * that adopts it from a reloaded page posts it itself (`tabCommitDelegation.onAdoption`).
     */
    resentByQueue?: boolean;
    /** The text calls every member (`@tous`) - see `SalonPost.mentionsEveryone`. */
    mentionsEveryone?: boolean;
    /** The CanaReel the message carries - see `SalonPost.reelMediaId`. */
    reelMediaId?: string;
  }
): Promise<ChannelRowAck | null> {
  const channel = rawChannelId(channelId);
  const post: SalonPost = {
    ...(messageId ? { messageId } : {}),
    ...(poll ? { poll } : {}),
    ...(mentionedUserIds && mentionedUserIds.length ? { mentionedUserIds } : {}),
    ...(options?.silent ? { silent: true } : {}),
    ...(options?.mentionsEveryone ? { mentionsEveryone: true } : {}),
    ...(options?.reelMediaId ? { reelMediaId: options.reelMediaId } : {}),
  };
  const sealed = await sealChannelMessage(
    channel,
    payloadBytes,
    options?.resentByQueue ? {} : { postIfAdopted: post }
  );
  const row = (await postSealedChannelMessage(channel, sealed, post)) as
    | ChannelMessageRow
    | null
    | undefined;
  // EVERY SERVER SINCE MIGRATION 090 (`v1.3.0`) ECHOES THE CLIENT ID, and the salon queue repeats a
  // send on that fact (`messaging.ts`): an answer without it means a server that would post a
  // repeat twice, which no estate should run any more - said where it is seen.
  if (messageId && !echoesClientId(messageId, row)) {
    console.error(
      `[CHANNEL] send ${messageId.slice(0, 8)}... was answered WITHOUT its client id: this server predates migration 090 and would post a repeat of it twice`
    );
  }
  // The id the SERVER gave its row, which the sender's own echo is re-keyed to (WP-OFF-2).
  if (typeof row?.id === 'string' && row.id) {
    return {
      id: row.id,
      serverMs: parseServerTimestampMs(row.createdAt),
      ...(row.mentionsEveryone === true ? { everyoneVouched: true } : {}),
    };
  }
  console.error(
    `[CHANNEL] send of ${channel.slice(0, 8)} was accepted but the reply carries no row id (got ${typeof row?.id})`
  );
  return null;
}

/** Whether a send's answer carries back the client id it was posted under (migration 090). */
function echoesClientId(messageId: string, row: unknown): boolean {
  const echoed = (row as { clientMessageId?: unknown } | null)?.clientMessageId;
  return typeof echoed === 'string' && echoed.toLowerCase() === messageId.toLowerCase();
}

/**
 * Places or takes back an emoji reaction, as an encrypted channel message (WP-40).
 *
 * A reaction is a message like any other here: sealed under the sender's Graine session, stored by
 * the server as an opaque blob. It is sent SILENT - a heart must not become a push, and a channel
 * where every reaction rang would be a channel people mute.
 *
 * `at` is the sender's clock for this `(user, emoji)` pair, and both legs carry it: the merge on
 * every device keeps the larger one, which is what makes a removal reach a device still holding the
 * placement.
 */
export async function sendChannelReaction(
  channelId: string,
  targetMessageId: string,
  emoji: string,
  at: number,
  removed: boolean,
  rowId: string = crypto.randomUUID(),
  /** The reacted-to message's author as this device holds it (`mkReaction`), or undefined. */
  targetAuthorId?: string
): Promise<void> {
  const protoBytes = encodeAppMessage({
    ...mkReaction(targetMessageId, emoji, at, removed, removed ? undefined : targetAuthorId),
    // Its OWN id, never the reacted-to message's: this is a row in the channel like any other, and
    // giving it the target's id would make two rows answer to one address.
    messageId: rowId,
    sentAt: at,
  });
  // The row id travels beside the ciphertext too: a repeat of this reaction (owed to a reconnect,
  // WP-OFF-4) passes the same one, and the server answers it with the row it already holds.
  await sendEncryptedChannelMessage(channelId, protoBytes, rowId, undefined, undefined, {
    silent: true,
  });
}

/**
 * Sends the author's edit of one of their own salon messages, as an encrypted SILENT channel row.
 *
 * Same transport as a reaction: sealed under the sender's Graine session, stored as an opaque blob,
 * and silent so an edit never rings a phone (no push for a correction). The server cannot tell it
 * from any other row, so it cannot validate anything about it - the readers do, see
 * `applyChannelEdit`. `editedAt` is the caller's, for the same reason `editMessage` takes it: the
 * optimistic local apply and the frame must carry ONE instant.
 */
export async function sendChannelEdit(
  channelId: string,
  targetMessageId: string,
  newContent: string,
  editedAt: number,
  rowId: string = crypto.randomUUID()
): Promise<void> {
  const protoBytes = encodeAppMessage({
    ...mkEdit(targetMessageId, newContent, editedAt),
    // Its OWN id, like a reaction: two rows answering to one address would make delete and pin
    // ambiguous. Beside the ciphertext as well, so a repeat is answered with the stored row.
    messageId: rowId,
    sentAt: editedAt,
  });
  await sendEncryptedChannelMessage(channelId, protoBytes, rowId, undefined, undefined, {
    silent: true,
  });
}

/**
 * The sealed-to-be bytes of a poll, rebuilt identically from `draft`, `messageId` and `sentAt`: the
 * same client id and author clock inside, so a repeat (the owed-write queue, a retry) is the same
 * poll for every reader. Pure; shared by the live send and the queued one.
 */
export function pollPayload(
  draft: ChannelPollDraft,
  messageId: string,
  sentAt: number
): Uint8Array {
  const endsAtMs = draft.endsAt ? new Date(draft.endsAt).getTime() : 0;
  return encodeAppMessage({
    ...mkPoll({
      question: draft.question,
      options: draft.options,
      multipleChoice: draft.multipleChoice,
      endsAt: Number.isFinite(endsAtMs) ? endsAtMs : 0,
    }),
    messageId,
    sentAt,
  });
}

/** The label-free descriptor (option ids + deadline) the server needs to tally a poll. */
export function pollDescriptor(draft: ChannelPollDraft): ChannelPollInput {
  return {
    optionIds: draft.options.map((o) => o.id),
    multipleChoice: draft.multipleChoice,
    endsAt: draft.endsAt,
  };
}

/**
 * Encrypts a poll definition into a PollMsg and sends it to a channel, attaching
 * the label-free descriptor (option ids + deadline) the server needs to tally.
 * The server auto-pins a moderator's poll messages (not a plain member's) so they stay reachable in the pin list.
 * `messageId` is the client id the server answers a repeat with (idempotence key); `sentAt` is the
 * author's clock, passed by a queue that sends the poll again so both attempts seal the same one.
 */
export async function sendChannelPoll(
  channelId: string,
  draft: ChannelPollDraft,
  messageId: string = crypto.randomUUID(),
  sentAt: number = Date.now()
): Promise<void> {
  await sendEncryptedChannelMessage(
    channelId,
    pollPayload(draft, messageId, sentAt),
    messageId,
    pollDescriptor(draft)
  );
}
