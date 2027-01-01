import type { IMlsService } from '$lib/mlsService';
import type { ChatMessage, Conversation } from '$lib/types';
import type { OutboxEntry } from '$lib/db';
import { sealedPreviewForSend } from '$lib/linkPreview/senderLinkPreview';
import {
  cancelOutboxMessage,
  enqueueOutboxMessage,
  getOutbox,
  onOutboxRegistered,
  OutboxEnqueueError,
  type LatestWins,
} from './outbox';
import {
  decodeAppMessage,
  encodeAppMessage,
  mkText,
  mkReply,
  mkReaction,
  mkSystem,
} from '$lib/proto/codec';
import {
  serializeEnvelope,
  mkTextEnvelope,
  mkPollEnvelope,
  parseEnvelope,
  previewForMedia,
} from '$lib/envelope';
import {
  sendEncryptedChannelMessage,
  isChannelConversationId,
} from '$lib/utils/chat/channelCrypto';
import { extractMentionUserIds, mentionsEveryone } from '$lib/utils/mentions';
import { forgetPushToAuthor, owePushToAuthor } from '$lib/utils/chat/reactionNoticeOwed';
import { m } from '$lib/paraglide/messages';
import { cutReplyPreview, gifPreviewUrl } from '$lib/utils/chat/messageDisplay';
import {
  ApiRefusalError,
  describeApiRefusal,
  refusalCode,
  refusalStatus,
} from '$lib/utils/apiRefusal';
import { isUnavailableAnswer } from '$lib/utils/unavailableAnswer';
import { MAX_UNAVAILABLE_ANSWERS, unavailableHoldMs } from './retryLadder';
import { clearTextWait, setTextWait, textWaitOf } from './uploadProgress.svelte';
import { Log } from '$lib/utils/Log';
import {
  DISCUSSIONS_CLEARED_EVENT,
  type ClearedMark,
} from '$lib/utils/chat/discussionsClearedFrame';
import { CALENDAR_PERSONAL_EVENT } from '$lib/timetable/personalLayerFrame';
import { appendLog } from '$lib/utils/sessionLog';
import { GraineSealUnavailableError } from '$lib/utils/graine/sealUnavailable';
import {
  salonGateRefusalMessage,
  sealUnavailableMessage,
} from '$lib/utils/graine/sealUnavailableMessage';
import {
  currentSalonSession,
  isCurrentSalonSession,
  readSalonSendGate,
  SalonNotLoadableError,
  whenSalonSendable,
} from '$lib/utils/graine/salonSendGate';
import type { SalonEchoChange } from './salonEcho';
import {
  clearUnsentSalonText,
  giveUpUnsentSalonMessage,
  countUnavailableAnswer,
  recordUnsentSalonText,
  resetUnavailableAnswers,
  takeOrphanedSalonTexts,
  type UnsentSalonText,
} from './salonUnsent';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { forgetOwedSalonWrite, isSalonWriteOwed, oweSalonWrite } from './salonOwed';
import { forgetOwedWrite, oweWrite } from './owedWrites';
import { OWED_SALON_POLL, type SalonPollPayload } from './salonPollOwed';
import { pollDescriptor, pollPayload, type ChannelPollDraft } from './channelCrypto';
import type { ChannelPollInput } from '$lib/services/ChannelService';
import { livingSalonAttachmentIds } from './salonAttachmentSend';
import {
  clearSalonLanes,
  joinSalonLane,
  leaveSalonLane,
  reserveSalonLaneTurns,
  salonLaneMembers,
  salonLanePosition,
  salonLaneTurnAhead,
  takeSalonLaneTurn,
} from './salonSendLane';
import {
  CHANNEL_MESSAGE_DELETED,
  writePolicyOfRefusal,
  type ChannelWritePolicy,
} from '$lib/services/ChannelService';
import { writePolicyLine } from './channelWritePolicy';
import { flushDmReadMarks } from './salonReadMarkQueue';
import {
  ConversationGoneError,
  MessagePairWriteError,
  MessageWrittenError,
} from './messageWrittenError';
import { readWatermarkFrameData, readWatermarkFrameMark } from './readState';

/**
 * Dependencies required by message-sending helpers.
 * Passed as a single object to avoid long argument lists and make unit testing easier.
 */
export interface SendMessageDeps {
  userId: string;
  conversation: Conversation;
  /**
   * Shows (and, unless told otherwise, stores) a message. Calls `onPairWritten` when the message
   * and its `outboxEntry` reached disk in one write; a failed pair write THROWS
   * `MessagePairWriteError`; with no storage, neither.
   */
  addMessageToChat: (
    senderId: string,
    content: string,
    contactName: string,
    options: {
      replyTo?: ChatMessage['replyTo'];
      isSystem?: boolean;
      messageId?: string;
      timestamp?: Date;
      status?: ChatMessage['status'];
      skipDbSave?: boolean;
      /** Written in the same transaction as the message - see `AddMessageToChatOptions`. */
      outboxEntry?: OutboxEntry;
      /** The pair reached disk - see `AddMessageToChatOptions`. */
      onPairWritten?: () => void;
      /** A salon echo, shown before the server has a row - see `AddMessageToChatOptions`. */
      salonEcho?: boolean;
    }
  ) => Promise<void>;
  /** Moves a salon echo along (in flight, failed, settled) - see `salonEcho.ts`. */
  patchSalonEcho: (conversationKey: string, messageId: string, change: SalonEchoChange) => void;
  log: (msg: string) => void;
  /**
   * Confirms a row typed "Mes notes" from its MLS tree before the first write into it (a row typed by a
   * stored or listed label alone must never take the member's private notes). Absent for a row that is
   * not typed self; false refuses the send.
   */
  confirmSelf?: () => Promise<boolean>;
  /**
   * The server refused a salon post by the salon's write policy: the composer this device offered
   * was stale. Takes it away (`handleChannelWriteRefused`). Optional - a caller without a channel
   * store still gets the precise sentence.
   */
  onChannelWriteRefused?: (
    conversationKey: string,
    policy: Exclude<ChannelWritePolicy, 'everyone'>
  ) => void;
}

/**
 * A salon message that has been shown but not (yet) accepted by the server, kept so the failed row's
 * "retry" re-sends EXACTLY what the first attempt carried: same payload, same client id, same
 * mentions. Memory only; its durable half is the unsent ledger (`salonUnsent.ts`), from which the
 * next page life rebuilds it (`resumeUnsentSalonSends`).
 */
interface SalonSend {
  /** The text as typed: what the unsent ledger keeps for a kill or reload (`salonUnsent.ts`). */
  text: string;
  conversationKey: string;
  channelId: string;
  payload: Uint8Array;
  mentionedUserIds: string[];
  /**
   * The text calls every member (`@tous`). Declared in clear so the server can vouch for it - only
   * a sender with the moderation grant is vouched for (`ChannelService.sendMessage`).
   */
  mentionsEveryone: boolean;
  /** The echo writer and logger of the last attempt: what a re-send on the reconnect reuses. */
  deps: SendMessageDeps;
  /**
   * An uploaded ATTACHMENT (`salonAttachmentSend.ts`): never given back to the composer, which could
   * take its caption but not its file.
   */
  attachment?: true;
  /**
   * The CanaReel this attachment carries (reels-in-chat 15.4): its media id, declared in clear beside
   * the ciphertext on EVERY post of this send (the first and each retry), so a salon moderator's
   * delete can purge the file.
   */
  reelMediaId?: string;
  /**
   * A COMMUNITY POLL (`queueSalonPoll`): the label-free descriptor the server needs to tally it, sent
   * beside the sealed definition. Never given back to the composer, like an attachment: a poll is a
   * form, not a line of text.
   */
  poll?: ChannelPollInput;
}
const salonSends = new Map<string, SalonSend>();

/** The key a send is owed to the reconnect under (`salonOwed.ts`). */
const sendKey = (messageId: string) => `send:${messageId}`;

/**
 * Sends a held salon message again under its client id, unless it was settled or given up meanwhile,
 * or a retry of it is already on the wire. `why` names the event that asked, for the log.
 */
async function redeliverSalonSend(
  messageId: string,
  why: string,
  opts: SalonTurnOptions = {}
): Promise<void> {
  const send = salonSends.get(messageId);
  if (!send) {
    // Settled meanwhile: its own answer, the frame this tab or another composed it in
    // (`forgetDeliveredSalonSend`), or given up by its author.
    console.debug(`[SEND] ${why}: salon send ${messageId.slice(0, 8)}... no longer registered`);
    return;
  }
  if (retrying.has(messageId)) {
    send.deps.log(`[SEND] ${why}: salon send ${messageId.slice(0, 8)}... already being retried`);
    return;
  }
  retrying.add(messageId);
  try {
    await deliverSalonSend(messageId, send, opts);
  } finally {
    retrying.delete(messageId);
  }
}

/**
 * Owes a send that met NO ANSWER while this device was offline, or was held because it was, to the
 * next reconnect (`salonOwed.ts`), where it goes again under the same client id.
 */
function oweOnReconnect(messageId: string): void {
  oweSalonWrite(sendKey(messageId), () => redeliverSalonSend(messageId, 'owed to the reconnect'));
}

/**
 * Salon sends the server answered "NOT NOW" (502, 503, 504 - `unavailableAnswer.ts`; a deploy
 * rotating a container), each with the ladder step that asks again. Memory only: the run of answers
 * is counted in the unsent ledger entry ({@link countSalonUnavailable}), which the next page life
 * resumes with it.
 */
const serverHolds = new Map<
  string,
  { attempts: number; text: boolean; step: ReturnType<typeof setTimeout> | null }
>();

/**
 * Counts one more "not now" on a salon send and returns the run, DURABLE for a text: its unsent
 * ledger entry carries it, so a reload resumes the same run. An attachment's run stays this page
 * life's hold (`serverHolds`): its entry (in the file ledger) does not carry the count. So is a
 * text whose ledger write failed, which that write already reported.
 */
function countSalonUnavailable(messageId: string, send: SalonSend): number {
  const inMemory = (serverHolds.get(messageId)?.attempts ?? 0) + 1;
  if (send.attachment) return inMemory;
  return countUnavailableAnswer(send.deps.userId, messageId) ?? inMemory;
}

/**
 * HOLDS A SEND THE SERVER ANSWERED "NOT NOW" FOR THE SERVER, instead of drawing it `unconfirmed`
 * (R05, 2026-11-09). The server answers a repeat with the row it holds (migration 090), so a 502
 * or 504 that came after the row was written costs no second row. The row stays `pending` and says it waits for the server; the send goes again at the
 * next reconnect, or at its ladder step (`retryLadder.ts`, the outbox's own) when no event comes -
 * a deploy that rotates one service drops no connection, so no reconnect would ever come. What ends
 * it is an ANSWER: the row, or a refusal, which turns it `error` as any refusal does.
 */
function holdForServer(messageId: string, send: SalonSend, error: unknown, attempts: number): void {
  const previous = serverHolds.get(messageId);
  if (previous?.step) clearTimeout(previous.step);
  const retryAfterMs = error instanceof ApiRefusalError ? error.retryAfterMs : null;
  const delayMs = unavailableHoldMs(attempts, retryAfterMs);
  const step = setTimeout(() => {
    const hold = serverHolds.get(messageId);
    if (hold) hold.step = null;
    void redeliverSalonSend(messageId, 'held for the server, its ladder step');
  }, delayMs);
  serverHolds.set(messageId, { attempts, text: !send.attachment, step });
  // A salon ATTACHMENT's view is its upload's, owned by `salonAttachmentSend.ts`: only a text says
  // here what it waits for, the one sign the bubble reads to say "waiting for the server".
  if (!send.attachment) setTextWait(messageId, 'server');
  oweOnReconnect(messageId);
  send.deps.log(
    `[SEND] channel send ${messageId.slice(0, 8)}... HELD: the server is not serving (status=${refusalStatus(error)}) - not a refusal, sent again under its client id at the reconnect or in ${delayMs} ms ("not now" ${attempts}/${MAX_UNAVAILABLE_ANSWERS})`
  );
}

/** The next attempt of a held send is starting: its ladder step must not ask a second time. */
function takeServerHoldStep(messageId: string): void {
  const hold = serverHolds.get(messageId);
  if (!hold?.step) return;
  clearTimeout(hold.step);
  hold.step = null;
}

/** Ends a send's hold for the server: answered otherwise, settled, retried by hand or given up. */
function endServerHold(messageId: string): void {
  const hold = serverHolds.get(messageId);
  if (!hold) return;
  if (hold.step) clearTimeout(hold.step);
  if (hold.text) clearTextWait(messageId);
  serverHolds.delete(messageId);
}

/**
 * Forgets what a salon send kept on the device: a text's unsent ledger entry and a poll's owed
 * write (`salonPollOwed.ts`). One call at every place a send ends, so neither can outlive its answer.
 */
function clearSalonSendRecord(userId: string, messageId: string): void {
  clearUnsentSalonText(userId, messageId);
  forgetOwedWrite(userId, OWED_SALON_POLL, messageId);
}

/** Ledger entries this page life took back and is waiting to send again (`resumeUnsentSalonSends`). */
const resumingSalonSends = new Set<string>();

/** The message ids this page life is still sending or can retry - what is NOT an orphan of a past life. */
export function liveSalonSendIds(): ReadonlySet<string> {
  return new Set([...salonSends.keys(), ...resumingSalonSends, ...livingSalonAttachmentIds()]);
}

/**
 * POSTs one salon send and moves its echo: `pending` while the salon is not loaded yet or the device
 * is offline, `sending` while in flight, `settled` on the server's answer, `error` on a refusal (the
 * entry stays registered so the row can be retried).
 *
 * A SALON NOT YET LOADED HOLDS THE SEND, IT DOES NOT REFUSE IT (2026-10-13). A salon is drawn from
 * the local store before the community listing has taught this session its scope, and the seal
 * used to throw `GraineUnknownChannelError` for a message typed in that window - nothing lost but
 * the order. The gate (`salonSendGate.ts`) is asked FIRST, so that fact is read where it is known
 * instead of learnt from the seal's refusal: the row stays `pending` until the salon is entered,
 * then goes through the ordinary seal - sealed and signed THEN, never queued unsealed. A listing
 * that ends without the salon, a community that leaves, a sign-out: each refuses the hold, and the
 * row turns `error` with its Retry. The wait is bounded by those events, never by a clock.
 *
 * AN OFFLINE DEVICE HOLDS THE SEND TOO (WP-OFF-3): nothing it POSTs can arrive, and a seal made now
 * spends a key index for nothing. The row stays `pending` and the send is owed to the next
 * reconnect, where it is sealed and posted.
 *
 * THE OUTCOME IS CLASSIFIED AT THE THROW. A status code below 500 is an ANSWER: the server saw the
 * request and said no, so the row is `error`. Anything else is an UNKNOWN outcome - the server may
 * hold the message - and since the server answers a repeat of the same client id with the row it
 * already holds (migration 090), sending it again is safe:
 * - a transport failure that left the device offline is OWED to the reconnect (`pending`), which
 *   re-delivers it with no gesture;
 * - a repeat of a message deleted since it landed is refused (410 `CHANNEL_MESSAGE_DELETED`): the
 *   send is forgotten and its row removed;
 * - a "not now" (502, 503, 504: a deploy, `unavailableAnswer.ts`) is HELD FOR THE SERVER (`pending`,
 *   "waiting for the server"), and sent again at the reconnect or its ladder step
 *   ({@link holdForServer});
 * - anything else (another 5xx, no answer while the link still works, a throw with no status) is
 *   `unconfirmed`: nothing known will change the answer, so it waits for the author's Retry.
 * The broadcast frame or the next history page still settle the row first whenever the first POST
 * did land. No clock decides any of it: the one ladder step a hold for the server arms only ASKS
 * again, and the answer decides.
 *
 * EVERY DELIVERY TAKES ITS TURN IN ITS SALON'S LANE (`salonSendLane.ts`, 2026-11-22): a message
 * written after one that is still unsent waits behind it - `pending`, no POST - and goes when that one
 * is settled or handed to its author ({@link releaseSalonTurn}). The order of the salon is therefore
 * the order it was written in, whatever the outage did to each message's retry.
 *
 * @returns `null` when nothing needs saying (sent, held for the reconnect, or waiting its turn),
 *   else the member-facing sentence.
 */
async function deliverSalonSend(
  messageId: string,
  send: SalonSend,
  opts: SalonTurnOptions = {}
): Promise<string | null> {
  const { deps } = send;
  // A first delivery is given its place; a repeat keeps the one it has, and one that had left (its
  // author's Retry) goes to the end: it was handed back, and what waits in the lane now was not.
  joinSalonLane(send.conversationKey, messageId);
  const reading = readSalonSendGate(send.channelId);
  if (reading.kind === 'wait') {
    deps.log(
      `[SEND] channel send ${messageId.slice(0, 8)}... HELD: salon ${send.channelId.slice(0, 8)} is not loaded on this device yet`
    );
    deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'pending' });
  }
  const gate = reading.kind === 'wait' ? await whenSalonSendable(send.channelId) : reading;
  if (gate.kind === 'refused') {
    // NOTHING WAS SEALED: an answer, so the row is `error` and its Retry is safe.
    endServerHold(messageId);
    deps.log(
      `[SEND] channel send ${messageId.slice(0, 8)}... NOT sent: salon ${send.channelId.slice(0, 8)} cannot be loaded (reason=${gate.reason})`
    );
    deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'error' });
    releaseSalonTurn(messageId, deps, 'its salon cannot be loaded');
    return salonGateRefusalMessage(gate.reason);
  }
  if (reading.kind === 'wait') {
    deps.log(`[SEND] channel send ${messageId.slice(0, 8)}... released: its salon is loaded`);
  }
  const ahead = salonLaneTurnAhead(messageId);
  if (ahead !== null) {
    deps.log(
      `[SEND] channel send ${messageId.slice(0, 8)}... WAITS ITS TURN: ${ahead.slice(0, 8)}... was written before it in salon ${send.channelId.slice(0, 8)} and is not sent yet (${salonLanePosition(messageId)} ahead) - it goes when that one is settled or handed to its author`
    );
    deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'pending' });
    // The sign the bubble reads: "waiting for the previous message". An attachment's view is its
    // upload's (`salonAttachmentSend.ts`), so only a text says it.
    if (!send.attachment) setTextWait(messageId, 'turn');
    askHeldTurnAgain(ahead, messageId);
    return null;
  }
  takeSalonLaneTurn(messageId);
  if (textWaitOf(messageId) === 'turn') clearTextWait(messageId);
  let turn: SalonTurn;
  try {
    turn = await takeSalonTurn(messageId, send, opts);
  } catch (error: unknown) {
    // Not a classified outcome: nothing will send it again by itself, so it must not hold the salon.
    releaseSalonTurn(messageId, deps, `its attempt threw: ${String(error)}`);
    throw error;
  }
  if (!turn.holds) releaseSalonTurn(messageId, deps, turn.why);
  else refuseWaitingPosts(send.conversationKey, messageId);
  return turn.refusal;
}

/** How a turn was asked for. */
interface SalonTurnOptions {
  /**
   * The turn was asked by a message written BEHIND this one ({@link askHeldTurnAgain}), not by this
   * message's own ladder step or a reconnect: a "not now" it meets is not counted toward
   * `MAX_UNAVAILABLE_ANSWERS`, or the speed of typing would decide when the head is handed back.
   */
  askedFromBehind?: true;
}

/**
 * What one turn of a salon send ended in: the member-facing sentence (`null`: nothing to say), and
 * whether the message HOLDS its place in the lane - the machine sends it again by itself (held for
 * the server, owed to the reconnect) - or leaves it (`why`: settled, gone, or waiting for its author).
 * Classified where each outcome is decided, never inferred afterwards from the registries.
 */
type SalonTurn =
  | { holds: true; refusal: null }
  | { holds: false; refusal: string | null; why: string };

const holdsTurn: SalonTurn = { holds: true, refusal: null };
const leavesTurn = (why: string, refusal: string | null = null): SalonTurn => ({
  holds: false,
  refusal,
  why,
});

/**
 * Takes `messageId` out of its salon's lane - it is settled, given up, or waiting for its author -
 * and nothing is owed to the reconnect for it any more. When it was the turn, the message written
 * next is delivered now: the one event that lets it go, never a clock.
 */
function releaseSalonTurn(
  messageId: string,
  deps: Pick<SendMessageDeps, 'log'>,
  why: string
): void {
  forgetOwedSalonWrite(sendKey(messageId));
  if (textWaitOf(messageId) === 'turn') clearTextWait(messageId);
  const next = leaveSalonLane(messageId);
  if (next === null) return;
  deps.log(
    `[SEND] salon lane: ${messageId.slice(0, 8)}... leaves its turn (${why}) - ${next.slice(0, 8)}..., written next, goes now`
  );
  const task = laneTasks.get(next);
  if (task) {
    laneTasks.delete(next);
    task.resolve();
    return;
  }
  void redeliverSalonSend(next, 'its turn in the salon lane');
}

/**
 * Salon posts that are not a text or an attachment of this module - a poll, a forwarded file - each
 * waiting for its turn in its salon's lane ({@link runInSalonTurn}).
 */
const laneTasks = new Map<string, { resolve: () => void; reject: (e: unknown) => void }>();

/** The session ended while a salon post waited for its turn: it is not sent, and nothing is said. */
export class SalonTurnAbandonedError extends Error {
  constructor() {
    super('the session ended while this salon post waited for its turn');
    this.name = 'SalonTurnAbandonedError';
  }
}

/**
 * A salon post with no row of its own (a poll, a forwarded file) was not queued: a message written
 * before it in the salon is HELD (for the server, or for the link). Such a post has no echo and no
 * ledger entry, so queued behind a held message it would wait unseen and a reload would lose it -
 * it is refused instead, and its author, who still holds it, sends it once the salon has drained.
 */
export class SalonLaneHeldError extends Error {
  constructor(readonly head: string) {
    super(`a message written before this post is held (${head.slice(0, 8)}...): not queued`);
    this.name = 'SalonLaneHeldError';
  }
}

/**
 * Whether `head` waits for the server or the link rather than for an answer in flight: its ladder
 * step is armed, or it is owed to the reconnect with no retry on the wire.
 */
function isHeldTurn(head: string): boolean {
  if ((serverHolds.get(head)?.step ?? null) !== null) return true;
  return isSalonWriteOwed(sendKey(head)) && !retrying.has(head);
}

/**
 * `head` has just been HELD: every post with no row waiting behind it in its salon is refused
 * ({@link SalonLaneHeldError}) rather than left to wait unseen for the server.
 */
function refuseWaitingPosts(conversationKey: string, head: string): void {
  for (const id of salonLaneMembers(conversationKey)) {
    const task = laneTasks.get(id);
    if (!task) continue;
    laneTasks.delete(id);
    leaveSalonLane(id);
    appendLog(
      `[SEND] salon post ${id.slice(0, 12)}... refused: ${head.slice(0, 8)}..., written before it, is held - its author still holds it`
    );
    task.reject(new SalonLaneHeldError(head));
  }
}

/**
 * Runs ONE salon post (`post`: a poll, a forwarded file) in its salon's lane, so it is received
 * after every message written before it, like a text. It waits for its turn, posts once, and leaves
 * the lane whatever the answer: nothing sends it again by itself, so it holds its place only while
 * in flight. It has no echo and no ledger entry, so it never waits on a HELD message: it is refused
 * with {@link SalonLaneHeldError} when one is ahead of it, or becomes held while it waits. Rejects
 * with {@link SalonTurnAbandonedError} when the session ends during the wait.
 */
export async function runInSalonTurn<T>(
  conversationKey: string,
  label: string,
  post: () => Promise<T>
): Promise<T> {
  const id = `${label}:${crypto.randomUUID()}`;
  joinSalonLane(conversationKey, id);
  const ahead = salonLaneTurnAhead(id);
  if (ahead !== null && isHeldTurn(ahead)) {
    leaveSalonLane(id);
    appendLog(
      `[SEND] salon ${label} refused: ${ahead.slice(0, 8)}..., written before it, is held - its author still holds it`
    );
    throw new SalonLaneHeldError(ahead);
  }
  if (ahead !== null) {
    appendLog(
      `[SEND] salon ${label} WAITS ITS TURN: ${ahead.slice(0, 8)}... was written before it (${salonLanePosition(id)} ahead)`
    );
    const turn = new Promise<void>((resolve, reject) => laneTasks.set(id, { resolve, reject }));
    askHeldTurnAgain(ahead, id);
    await turn;
  }
  takeSalonLaneTurn(id);
  try {
    return await post();
  } finally {
    releaseSalonTurn(id, { log: appendLog }, `the ${label} was posted or refused`);
  }
}

/**
 * A message was written behind `head`, which is held for the server: the head is asked again NOW
 * instead of at its ladder step. That message would have POSTed once itself before the lane; the
 * head's request takes its place, so the outage costs the server no more requests than it did, and
 * the first one answered after the return drains the lane in order. Its "not now" is NOT counted
 * toward the head's bound (`askedFromBehind`): only the head's own ladder steps and reconnects are,
 * so twelve texts typed in a few seconds cannot hand the head back and let them overtake it.
 * Nothing is asked while the head is in flight or waits for anything but the server.
 */
function askHeldTurnAgain(head: string, behind: string): void {
  const hold = serverHolds.get(head);
  if (!hold?.step) return;
  const send = salonSends.get(head);
  send?.deps.log(
    `[SEND] channel send ${head.slice(0, 8)}... held for the server is asked again now: ${behind.slice(0, 8)}... was written behind it`
  );
  takeServerHoldStep(head);
  void redeliverSalonSend(head, `asked again for ${behind.slice(0, 8)}... written behind it`, {
    askedFromBehind: true,
  });
}

/**
 * One turn of a salon send: the offline hold, the POST, and the classification of its answer
 * ({@link deliverSalonSend} has already given it its turn).
 */
async function takeSalonTurn(
  messageId: string,
  send: SalonSend,
  opts: SalonTurnOptions
): Promise<SalonTurn> {
  const { deps } = send;
  if (connectivity.isOffline) {
    deps.log(
      `[SEND] channel send ${messageId.slice(0, 8)}... HELD: this device is offline - sent on the reconnect`
    );
    deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'pending' });
    oweOnReconnect(messageId);
    return holdsTurn;
  }
  takeServerHoldStep(messageId);
  deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'sending' });
  try {
    const row = await sendEncryptedChannelMessage(
      send.channelId,
      send.payload,
      messageId,
      send.poll,
      send.mentionedUserIds,
      // This queue sends it again after a reload, under the same id: an adopting leader must not.
      {
        resentByQueue: true,
        ...(send.mentionsEveryone ? { mentionsEveryone: true } : {}),
        ...(send.reelMediaId ? { reelMediaId: send.reelMediaId } : {}),
      }
    );
    salonSends.delete(messageId);
    endServerHold(messageId);
    clearSalonSendRecord(deps.userId, messageId);
    deps.patchSalonEcho(send.conversationKey, messageId, {
      kind: 'settled',
      serverId: row?.id ?? null,
      serverMs: row?.serverMs,
      ...(row?.everyoneVouched ? { everyoneVouched: true } : {}),
    });
    return leavesTurn('sent');
  } catch (error: unknown) {
    // THE ONLY ONE OF THE PARKED SEND SITES THAT CARRIES AN HTTP STATUS, which is why it is the
    // only one this helper can close. `ChannelService.handleError` throws `ChannelApiError(status,
    // code, text)` where `text` is the SERVER'S OWN BODY - dev-facing English, correctly so for a
    // log - and this catch used to interpolate it straight into a French sentence. The other six
    // sites wrap work that performs no HTTP request at the point of the throw (the outbox, the
    // MLS layer, a forward whose inner call already caught its own refusal), so they need a code
    // at the throw rather than this.
    //
    // `describeApiRefusal` answers `null` for a status it has nothing better to say about, and
    // that is not a fallback path: it is the designed answer, and what replaces it here is a
    // generic line of OUR OWN rather than the prose that crossed the network.
    //
    // `String(error)` rather than the usual `instanceof Error ? error.message` ternary, because
    // that ternary is the exact shape `serverProse.test.ts` reads as a site rendering the
    // server's words and a regex cannot see that this one only reaches a log. It does NOT make
    // this tree joinable: over twenty files under `src/lib/utils` use the ternary for logs, so
    // that guard cannot own this directory until it can tell a log from a render - measured
    // 2026-09-15, see docs/wiki/backlog.md.
    // A SEAL THIS DEVICE COULD NOT MAKE IS NAMED BY ITS TYPED REASON: nothing left the device,
    // there is no status, and the generic line below hid which of six facts was missing.
    // THE LEADER TAB'S OWN GATE REFUSED a follower's seal (`channelSeal.ts`): the same answer as
    // this tab's gate refusing above - nothing was sealed, the row is `error`, its Retry is safe.
    if (error instanceof SalonNotLoadableError) {
      endServerHold(messageId);
      deps.log(
        `[SEND] channel send ${messageId.slice(0, 8)}... NOT sent: salon ${send.channelId.slice(0, 8)} cannot be loaded in the leader tab (reason=${error.reason})`
      );
      deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'error' });
      return leavesTurn(
        'its salon cannot be loaded in the leader tab',
        salonGateRefusalMessage(error.reason)
      );
    }
    if (error instanceof GraineSealUnavailableError) {
      endServerHold(messageId);
      deps.log(
        `[SEND] channel send ${messageId.slice(0, 8)}… not sealed (reason=${error.reason}): ${String(error)}`
      );
      deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'error' });
      return leavesTurn('not sealed', sealUnavailableMessage(error.reason));
    }
    const status = refusalStatus(error);
    // "NOT NOW" (502, 503, 504, read from the status the throw carried): the service is not serving -
    // a deploy - and nothing about the message is refused. Held for the server.
    //
    // BOUNDED BY ANSWERS, NOT BY A CLOCK (review of #3189): the MAX_UNAVAILABLE_ANSWERS-th in a row
    // with no 2xx between leaves the wait for `unconfirmed` (Retry, Discard, Restore) - the route is
    // not coming back by itself, and the member takes it from there.
    if (isUnavailableAnswer(error)) {
      const held = serverHolds.get(messageId);
      const uncounted = opts.askedFromBehind === true && held !== undefined;
      const answers = uncounted ? held.attempts : countSalonUnavailable(messageId, send);
      if (uncounted) {
        deps.log(
          `[SEND] channel send ${messageId.slice(0, 8)}... "not now" (status=${status}) to a turn asked from behind it: not counted (${answers}/${MAX_UNAVAILABLE_ANSWERS})`
        );
      }
      if (answers >= MAX_UNAVAILABLE_ANSWERS) {
        endServerHold(messageId);
        forgetOwedSalonWrite(sendKey(messageId));
        const line = `[SEND] channel send ${messageId.slice(0, 8)}... answered "not now" (status=${status}) ${answers} times with no success between - unconfirmed, its Retry offered`;
        console.error(line);
        deps.log(line);
        deps.patchSalonEcho(send.conversationKey, messageId, {
          kind: 'state',
          status: 'unconfirmed',
        });
        return leavesTurn('unconfirmed after the last "not now"', m.chat_send_unconfirmed());
      }
      deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'pending' });
      holdForServer(messageId, send, error, answers);
      return holdsTurn;
    }
    // Any other outcome ends a hold for the server: an answer, or a link that went down.
    endServerHold(messageId);
    // NO ANSWER, AND THE LINK IS DOWN: the reconnect is the event that changes the answer, so the
    // send is owed to it. `isOffline` was set by this very failure (`trackedFetch` reports every
    // transport failure to the store before it rethrows), so it is a fact, not a guess.
    if (status === null && isTransportFailure(error) && connectivity.isOffline) {
      deps.log(
        `[SEND] channel send ${messageId.slice(0, 8)}… got no answer and the device is offline - sent again, same client id, on the reconnect: ${String(error)}`
      );
      deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'pending' });
      oweOnReconnect(messageId);
      return holdsTurn;
    }
    // NO ANSWER WITH THE LINK UP, OR A GATEWAY'S 5xx, IS NOT A REFUSAL. The request may have reached
    // the server (a 502/504 may come from a proxy AFTER the social service stored the row), and no
    // event is known to change the answer, so the row is `unconfirmed` and its Retry - the author's
    // gesture - repeats it under the same client id, which the server answers with its stored row
    // (migration 090).
    if (status === null || status >= 500) {
      deps.log(
        `[SEND] channel send ${messageId.slice(0, 8)}… OUTCOME UNKNOWN (status=${status ?? 'none'}): unconfirmed, its Retry repeats it under the same client id: ${String(error)}`
      );
      deps.patchSalonEcho(send.conversationKey, messageId, {
        kind: 'state',
        status: 'unconfirmed',
      });
      return leavesTurn('unconfirmed, its Retry offered', m.chat_send_unconfirmed());
    }
    // A REPEAT OF A MESSAGE DELETED SINCE ITS FIRST SEND LANDED (migration 090's tombstone): it was
    // posted, then removed by its author or a moderator. Nothing is left to send or to offer again.
    if (refusalCode(error) === CHANNEL_MESSAGE_DELETED) {
      deps.log(
        `[SEND] channel send ${messageId.slice(0, 8)}… was DELETED after it landed: forgotten, its row removed`
      );
      salonSends.delete(messageId);
      endServerHold(messageId);
      clearSalonSendRecord(deps.userId, messageId);
      deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'gone' });
      return leavesTurn('deleted after it landed');
    }
    deps.log(
      `[SEND] channel send ${messageId.slice(0, 8)}… refused (status=${status}): ${String(error)}`
    );
    deps.patchSalonEcho(send.conversationKey, messageId, { kind: 'state', status: 'error' });
    // REFUSED BY THE SALON'S WRITE POLICY - a TYPE, so the line says who may write here rather than
    // a generic "no permission", and the composer that offered the post goes: it was stale.
    const refusedBy = writePolicyOfRefusal(refusalCode(error));
    if (refusedBy) {
      deps.log(
        `[SEND] channel send ${messageId.slice(0, 8)}… refused by the write policy ${refusedBy}: the composer was stale, taken away`
      );
      deps.onChannelWriteRefused?.(send.conversationKey, refusedBy);
      return leavesTurn('refused by the write policy', writePolicyLine(refusedBy));
    }
    return leavesTurn(
      'refused',
      describeApiRefusal(status, m.channel_action_message_send()) ?? m.chat_send_error_generic()
    );
  }
}

/**
 * Posts a salon ATTACHMENT whose file is uploaded and whose echo already shows the real envelope
 * (`salonAttachmentSend.ts`), through the same machinery as a text ({@link deliverSalonSend}): the
 * gate, the offline hold, `unconfirmed`, Retry and Discard. Its LEDGER ENTRY (a file, not a text) was
 * written when the file was kept (`salonAttachmentSend.ts`) and is cleared here with a text's, when
 * the server answers or the member discards it: a kill before the answer resumes it from the kept
 * file, which uploads again under the same client id.
 *
 * @param reelMediaId The CanaReel the attachment carries (reels-in-chat 15.4), declared beside the
 *   ciphertext on every post of this send so a salon moderator's delete can purge the file.
 * @returns the refusal sentence, or `null` when sent or held for the reconnect.
 */
export function deliverSalonAttachment(
  messageId: string,
  conversationKey: string,
  payload: Uint8Array,
  deps: SendMessageDeps,
  reelMediaId?: string
): Promise<string | null> {
  if (reelMediaId) {
    deps.log(
      `[SEND] salon attachment ${messageId.slice(0, 8)}... declares reel ${reelMediaId.slice(0, 8)}...`
    );
  }
  const send: SalonSend = {
    text: '',
    conversationKey,
    channelId: conversationKey.replace(/^channel_/, ''),
    payload,
    mentionedUserIds: [],
    mentionsEveryone: false,
    deps,
    attachment: true,
    ...(reelMediaId ? { reelMediaId } : {}),
  };
  salonSends.set(messageId, send);
  return deliverSalonSend(messageId, send);
}

/** Rows whose retry is on the wire: a second click while one is in flight is refused, not sent. */
const retrying = new Set<string>();

/**
 * Re-sends a salon message from its row's "retry". Same payload, same client id.
 *
 * SAFE WHATEVER THE FIRST ATTEMPT DID: after a refusal (`error`) the server stored nothing, and after
 * an unknown outcome (`unconfirmed`) it answers the repeat with the row it already holds (migration
 * 090, WP-OFF-3). A retry of a salon that could not be loaded waits for it again if a listing is in
 * flight.
 *
 * @returns the refusal sentence when it failed again, `null` when the server took it, and
 *   `undefined` when nothing is registered under `messageId` (a reload, or already sent).
 */
export async function retrySalonSend(
  messageId: string,
  deps: SendMessageDeps
): Promise<string | null | undefined> {
  const send = salonSends.get(messageId);
  if (!send) {
    deps.log(`[SEND] retry ${messageId.slice(0, 8)}…: no salon send registered`);
    return undefined;
  }
  if (retrying.has(messageId)) {
    deps.log(`[SEND] retry ${messageId.slice(0, 8)}…: one is already in flight - ignored`);
    return undefined;
  }
  retrying.add(messageId);
  // The author's gesture IS the delivery: nothing stays owed to the reconnect beside it.
  forgetOwedSalonWrite(sendKey(messageId));
  endServerHold(messageId);
  // ...and a fresh start for the bound on "not now" answers.
  resetUnavailableAnswers(deps.userId, messageId);
  deps.log(`[SEND] retrying salon message ${messageId.slice(0, 8)}…`);
  try {
    send.deps = deps;
    return await deliverSalonSend(messageId, send);
  } finally {
    retrying.delete(messageId);
  }
}

/**
 * Gives an unconfirmed salon send back to its author: forgets it and returns its text for the
 * composer (WP-OFF-1's draft restore), or `null` when nothing is registered under `messageId`.
 */
export function takeBackSalonSend(messageId: string, userId: string): string | null {
  const send = salonSends.get(messageId);
  if (!send) return null;
  if (send.attachment || send.poll) {
    send.deps.log(
      `[SEND] take back ${messageId.slice(0, 8)}…: an attachment or a poll cannot go back to the composer - Retry or Discard`
    );
    return null;
  }
  discardSalonSend(messageId, userId);
  return send.text;
}

/**
 * Forgets a salon send another tab PROVED delivered (its `message_added` carried this client id):
 * nothing is left to retry or to hand back.
 */
export function forgetDeliveredSalonSend(messageId: string, userId: string): void {
  endServerHold(messageId);
  // Nothing is owed to the reconnect for a message the server holds, and the server holds it: the
  // message written after it may go.
  releaseSalonTurn(
    messageId,
    salonSends.get(messageId)?.deps ?? { log: appendLog },
    'its frame proved it delivered'
  );
  if (salonSends.delete(messageId)) clearSalonSendRecord(userId, messageId);
}

/**
 * Forgets every salon send of the session that ended, in memory only: what is still unanswered stays
 * in that account's unsent ledger, and its next session sends it again (`resumeUnsentSalonSends`) -
 * which it could not while this page life still counted them as live.
 */
export function forgetSalonSendsOfEndedSession(): void {
  if (salonSends.size > 0) {
    console.log(
      `[SEND] signed out: ${salonSends.size} salon send(s) left to the ledger for the next session`
    );
  }
  salonSends.clear();
  for (const id of serverHolds.keys()) endServerHold(id);
  clearSalonLanes();
  // A post waiting for its turn is not sent into the next session.
  for (const task of laneTasks.values()) task.reject(new SalonTurnAbandonedError());
  laneTasks.clear();
  // A resume still waiting on its salon's gate re-checks the session itself (`resumeOrphans`); its
  // entries stay in the ledger, so the next session of THAT account takes them.
  resumingSalonSends.clear();
}

/** Forgets a failed salon send the member discarded: its row is removed by the caller. */
export function discardSalonSend(messageId: string, userId: string): void {
  const send = salonSends.get(messageId);
  salonSends.delete(messageId);
  endServerHold(messageId);
  releaseSalonTurn(messageId, send?.deps ?? { log: appendLog }, 'given up by its author');
  // Given up, not answered: a kept file is marked so no later start sends it.
  giveUpUnsentSalonMessage(userId, messageId);
  clearSalonSendRecord(userId, messageId);
}

/** A salon message the unsent ledger can send again: one written with its `sentAt`. */
type QueuedSalonText = UnsentSalonText & { sentAt: number };

/**
 * The payload of a salon text, rebuilt identically from what the ledger keeps: the same client id and
 * author clock are sealed inside, so a repeat is the same message for every reader.
 */
function salonTextPayload(entry: QueuedSalonText): Uint8Array {
  const { messageId, sentAt, text, replyTo, forwarded, linkPreview } = entry;
  return replyTo
    ? encodeAppMessage({ ...mkReply(text, replyTo, linkPreview), messageId, sentAt })
    : encodeAppMessage({ ...mkText(text, forwarded === true, linkPreview), messageId, sentAt });
}

/**
 * Draws a salon text's echo, records it in the unsent ledger, and delivers it - the one path for a
 * fresh send and for one a past page life left unanswered (`resumeUnsentSalonSends`), so the two
 * cannot differ in what they seal or what they keep.
 *
 * `echoed: false` means no row could be drawn, nothing was recorded and nothing was sent: the caller
 * still holds the text.
 *
 * A send a past page life may already have POSTed goes again like any other: the server answers a
 * repeat of its client id with the row it holds (migration 090, in every estate since `v1.3.0`).
 */
async function queueSalonSend(
  entry: QueuedSalonText,
  deps: SendMessageDeps,
  onEnqueued?: (durable: boolean) => void
): Promise<{ echoed: false } | { echoed: true; refusal: string | null }> {
  const { messageId, conversationKey, text, sentAt, replyTo } = entry;
  const send: SalonSend = {
    text,
    conversationKey,
    channelId: conversationKey.replace(/^channel_/, ''),
    payload: salonTextPayload(entry),
    // Cleartext mention targets let the server route the `mentions` notification level.
    mentionedUserIds: extractMentionUserIds(text),
    mentionsEveryone: mentionsEveryone(text),
    deps,
  };
  const echoReply: ChatMessage['replyTo'] = replyTo
    ? { id: replyTo.id, senderId: replyTo.senderId, content: replyTo.preview }
    : undefined;
  // ITS PLACE IN THE SALON'S ORDER IS TAKEN HERE, before the first await: two texts tapped in a row
  // are placed in the order they were tapped, whatever their echoes' writes do. A resumed entry was
  // placed when it was taken from the ledger and keeps that place.
  joinSalonLane(conversationKey, messageId);
  try {
    await deps.addMessageToChat(
      deps.userId,
      serializeEnvelope(
        mkTextEnvelope(text, echoReply, entry.forwarded === true, entry.linkPreview)
      ),
      conversationKey,
      {
        messageId,
        status: 'pending',
        timestamp: new Date(sentAt),
        skipDbSave: true,
        salonEcho: true,
        ...(echoReply ? { replyTo: echoReply } : {}),
      }
    );
  } catch (error: unknown) {
    deps.log(
      `[SEND] salon echo of ${messageId.slice(0, 8)}... could not be shown: ${String(error)}`
    );
    releaseSalonTurn(messageId, deps, 'its row could not be drawn');
    return { echoed: false };
  }
  salonSends.set(messageId, send);
  // Before the POST leaves: a kill from here on sends it again at the next start.
  const durable = recordUnsentSalonText(deps.userId, entry);
  if (!durable) {
    console.warn(
      `[SEND] salon message ${messageId.slice(0, 8)}... is NOT in the ledger (the device refused the write): a kill before the server answers loses it`
    );
  }
  onEnqueued?.(durable);
  // From here the message EXISTS (its row, and its ledger entry unless the write was refused): a
  // throw is typed so that a caller does not send a durable message again.
  try {
    return { echoed: true, refusal: await deliverSalonSend(messageId, send) };
  } catch (e) {
    throw new MessageWrittenError(messageId, e);
  }
}

/**
 * Draws a community poll as a PENDING row, owes it to the durable base, and delivers it through the
 * salon send machinery (2026-12-07, slow-link chantier): the gate, the lane, the offline hold owed
 * to the reconnect, `unconfirmed`, Retry and Discard are a text's, so a poll created with the link
 * down is not refused but shown and sent when the link returns.
 *
 * The poll's message id is minted ONCE here and is the idempotence key everywhere: the in-page retry
 * and the durable entry a restart delivers (`owedWriteHandlers.ts`) both send it, and the server
 * answers a repeat with the row it holds. The durable entry is written BEFORE the first attempt.
 *
 * @returns `echoed: false` when no row could be drawn (nothing recorded, nothing sent: the caller
 *   still holds the draft), else the refusal sentence or `null`.
 */
export async function queueSalonPoll(
  draft: ChannelPollDraft,
  conversationKey: string,
  deps: SendMessageDeps,
  salonName?: string
): Promise<{ echoed: false } | { echoed: true; refusal: string | null }> {
  const messageId = crypto.randomUUID();
  const sentAt = Date.now();
  const channelId = conversationKey.replace(/^channel_/, '');
  deps.log(`[SEND] salon poll ${messageId.slice(0, 8)}... queued in ${channelId.slice(0, 8)}...`);
  const send: SalonSend = {
    text: '',
    conversationKey,
    channelId,
    payload: pollPayload(draft, messageId, sentAt),
    mentionedUserIds: [],
    mentionsEveryone: false,
    deps,
    poll: pollDescriptor(draft),
  };
  const endsAtMs = draft.endsAt ? new Date(draft.endsAt).getTime() : 0;
  joinSalonLane(conversationKey, messageId);
  try {
    await deps.addMessageToChat(
      deps.userId,
      serializeEnvelope(
        mkPollEnvelope(
          draft.question,
          draft.options,
          draft.multipleChoice,
          Number.isFinite(endsAtMs) && endsAtMs > 0 ? new Date(endsAtMs).toISOString() : null
        )
      ),
      conversationKey,
      {
        messageId,
        status: 'pending',
        timestamp: new Date(sentAt),
        skipDbSave: true,
        salonEcho: true,
      }
    );
  } catch (error: unknown) {
    deps.log(
      `[SEND] salon poll echo of ${messageId.slice(0, 8)}... could not be shown: ${String(error)}`
    );
    releaseSalonTurn(messageId, deps, 'its row could not be drawn');
    return { echoed: false };
  }
  salonSends.set(messageId, send);
  // Before the POST leaves: a kill from here on delivers it at the next start (same client id).
  const payload: SalonPollPayload = { channelId, salonName, draft, sentAt };
  oweWrite(deps.userId, { kind: OWED_SALON_POLL, target: messageId, payload, clientId: messageId });
  try {
    return { echoed: true, refusal: await deliverSalonSend(messageId, send) };
  } catch (e) {
    throw new MessageWrittenError(messageId, e);
  }
}

/** The tail of the resumes in flight - see `resumeUnsentSalonSends`. */
let resumeTail: Promise<unknown> = Promise.resolve();

/**
 * Sends again what a PAST page life left unanswered in the unsent ledger (WP-OFF-3), under the same
 * client id - the server answers a repeat with the row it holds, so a message that did arrive is not
 * posted twice (migration 090). Each entry takes its place in its salon's lane in the ledger's order
 * before any of them waits, so they reach the server in the order they were written. Only entries whose
 * writer is PROVEN dead are taken (`takeOrphanedSalonTexts`), and one whose session ends while it
 * waits stays in its account's ledger.
 *
 * `conversationKey` narrows it to one salon (the one just opened); `null` takes every salon's, which
 * the session runs once it is up. An entry's echo needs its salon's conversation, which the listing
 * draws: each entry first waits for its salon's send gate (an event, never a clock), and one whose
 * conversation is still absent is put back, owned by this page life, for the moment its salon opens.
 *
 * @returns the entries this build cannot rebuild as composed (written before `sentAt` was kept) - the
 *   caller hands their text back to the composer, as before WP-OFF-3.
 */
export function resumeUnsentSalonSends(
  userId: string,
  depsFor: (conversationKey: string) => SendMessageDeps | null,
  conversationKey: string | null,
  resumeAttachment?: ResumeSalonAttachment
): Promise<UnsentSalonText[]> {
  // ONE TAKE AT A TIME: the session's resume and a salon opened at the same instant would both read
  // the ledger before either marked an entry live, and draw it twice.
  const run = resumeTail.then(() =>
    resumeOrphans(userId, depsFor, conversationKey, resumeAttachment)
  );
  resumeTail = run.catch(() => undefined);
  return run;
}

/**
 * Draws a kept salon attachment again and uploads it from the file kept on the device. True when the
 * entry is handled (started, or dropped because its file is gone); false to keep it for the salon's
 * next opening.
 */
export type ResumeSalonAttachment = (
  entry: QueuedSalonText & { attachment: NonNullable<UnsentSalonText['attachment']> }
) => Promise<boolean>;

async function resumeOrphans(
  userId: string,
  depsFor: (conversationKey: string) => SendMessageDeps | null,
  conversationKey: string | null,
  resumeAttachment?: ResumeSalonAttachment
): Promise<UnsentSalonText[]> {
  const session = currentSalonSession();
  const orphans = await takeOrphanedSalonTexts(userId, conversationKey, liveSalonSendIds());
  if (orphans.length === 0) return [];
  const legacy = orphans.filter((o) => typeof o.sentAt !== 'number');
  const resumable = orphans.filter((o): o is QueuedSalonText => typeof o.sentAt === 'number');
  console.log(
    `[SEND] ${orphans.length} unanswered salon message(s) of a past page life: ${resumable.length} sent again, ${legacy.length} back to the composer`
  );
  // Owned by this page life from now on, so a sibling tab does not take them while they wait, and
  // LIVE in it, so a second resume (the salon opened meanwhile) does not take them twice.
  for (const o of resumable) {
    if (!recordUnsentSalonText(userId, o)) {
      console.warn(
        `[SEND] resumed salon message ${o.messageId.slice(0, 8)}... could not be re-recorded as owned by this page life (the device refused the write)`
      );
    }
    resumingSalonSends.add(o.messageId);
  }
  // THEIR PLACES IN EACH SALON'S ORDER ARE RESERVED NOW, in the ledger's order (the order they were
  // written in), before any of them waits for its salon: the gates and the echo writes below resolve
  // in whatever order they do, and none of that may decide which one the server receives first.
  // A kept attachment takes its place when its upload ends and it is handed to the send machinery,
  // as a fresh one does: nothing is reserved for it here.
  for (const key of new Set(resumable.map((o) => o.conversationKey))) {
    reserveSalonLaneTurns(
      key,
      resumable.filter((o) => o.conversationKey === key && !o.attachment).map((o) => o.messageId)
    );
  }
  void Promise.all(
    resumable.map(async (entry) => {
      try {
        const gate = await whenSalonSendable(entry.conversationKey.replace(/^channel_/, ''));
        // THE SESSION THAT TOOK IT MAY HAVE ENDED during the wait: the conversation map is not
        // cleared yet, and what would seal it is the NEXT account's session. It stays in this
        // account's ledger, for its next session.
        if (!isCurrentSalonSession(session)) {
          console.log(
            `[SEND] unanswered salon message ${entry.messageId.slice(0, 8)}... kept in the ledger: its session ended while it waited (gate=${gate.kind})`
          );
          return;
        }
        const deps = depsFor(entry.conversationKey);
        if (!deps) {
          console.warn(
            `[SEND] unanswered salon message ${entry.messageId.slice(0, 8)}... kept for later: its salon has no conversation here (gate=${gate.kind})`
          );
          return;
        }
        deps.log(
          `[SEND] unanswered salon message ${entry.messageId.slice(0, 8)}... of a past page life drawn again under its client id`
        );
        if (entry.attachment) {
          const handled = resumeAttachment
            ? await resumeAttachment({ ...entry, attachment: entry.attachment })
            : false;
          if (!handled) {
            console.warn(
              `[SEND] kept salon attachment ${entry.messageId.slice(0, 8)}... not resumed: kept in the ledger for its salon's next opening`
            );
          }
          return;
        }
        const queued = await queueSalonSend(entry, deps);
        if (!queued.echoed) {
          console.error(
            `[SEND] unanswered salon message ${entry.messageId.slice(0, 8)}... not resumed: its row could not be drawn - kept in the ledger`
          );
        }
      } finally {
        // Registered in `salonSends` by now, or left in the ledger for the salon's next opening -
        // and then its reserved place must not hold the salon: the next opening reserves it again.
        resumingSalonSends.delete(entry.messageId);
        if (!entry.attachment && !salonSends.has(entry.messageId)) {
          releaseSalonTurn(entry.messageId, { log: appendLog }, 'not resumed in this opening');
        }
      }
    })
  ).catch((e: unknown) => console.error(`[SEND] resuming unanswered salon messages failed:`, e));
  return legacy;
}

/**
 * The reference a reply (or a file sent as one) carries: the quoted message's id and sender plus
 * its preview, cut the way every quote is. ONE implementation for the text send and the media
 * send, so a photo answering a message quotes it exactly as a text would.
 */
export function quoteReference(replyingTo: ChatMessage): NonNullable<ChatMessage['replyTo']> {
  const replyEnv = parseEnvelope(replyingTo.content);
  const replyPreview =
    replyEnv.kind === 'text' && gifPreviewUrl(replyEnv.text)
      ? // A GIF quote keeps its WHOLE address: cut at 100 characters it is a broken picture.
        replyEnv.text.trim()
      : replyEnv.kind === 'text' || replyEnv.kind === 'system'
        ? cutReplyPreview(replyEnv.text)
        : replyEnv.kind === 'media'
          ? // The kind stays with the caption (owner, 2026-11-20), the caption RAW like a text quote's.
            cutReplyPreview(previewForMedia(replyEnv.media, replyEnv.caption))
          : cutReplyPreview(`${m.chat_preview_poll()} ${replyEnv.question}`);
  return { id: replyingTo.id, senderId: replyingTo.senderId, content: replyPreview };
}

/**
 * Sends a text message in a conversation, optionally as a reply to a previous message.
 *
 * For direct/group MLS conversations the message is captured into the persistent outbox and
 * displayed optimistically with status `'pending'`; the outbox flusher encrypts and delivers it
 * as soon as the group is sendable (now, on reconnect, or after a Welcome),
 * surviving reload/kill. The user never sees a transient "send failed" error - the only hard
 * block is a conversation whose group was deleted server-side (`deletedRemotely`).
 *
 * For channel conversations (`contactName` starts with `'channel_'`) the message is shown as an echo
 * and queued in the unsent ledger, then posted by `deliverSalonSend` - held while its salon is not
 * loaded or the device is offline, and sent again by the next page life if this one dies first
 * (`queueSalonSend`, WP-OFF-3).
 *
 * Returns `{ success: false }` silently when the text is empty.
 *
 * `opts.messageId` names the message instead of a fresh UUID: a notification quick reply is written
 * under its `replyId`, so what the page holds of it answers after a lost acknowledgement
 * (`quickReplyDrain.ts`, review of #3927).
 */
export async function sendChatMessage(
  text: string,
  contactName: string,
  replyingTo: ChatMessage | null,
  deps: SendMessageDeps,
  opts?: {
    messageId?: string;
    forwarded?: boolean;
    /**
     * Called once the text is queued, which for a salon is long before it is delivered. `durable` is
     * false when the salon ledger refused the write: the message then lives in memory only.
     */
    onEnqueued?: (durable: boolean) => void;
  }
): Promise<{ success: boolean; error?: string; echoed?: boolean; messageId?: string }> {
  const { userId, conversation, addMessageToChat } = deps;

  // THE PREVIEW IS READ HERE, SYNCHRONOUSLY, before any await: the composer may clear the draft the
  // moment it hands the text over. What the compose-time fetch finished is sealed; anything else is the
  // bare "none made" marker. The send never waits for the network for a card.
  const linkPreview = sealedPreviewForSend(text, deps.log);

  deps.log(
    `[SEND] sendChatMessage: contact=${JSON.stringify(contactName)} groupId="${conversation.id}" lifecycle=${conversation.lifecycle} chars=${text.length} reply=${!!replyingTo}`
  );

  if (!text.trim()) {
    deps.log('[SEND] Abort: empty text');
    return { success: false };
  }

  if (deps.confirmSelf && !(await deps.confirmSelf())) {
    deps.log(
      `[SEND] Abort: ${conversation.id.slice(0, 8)} is typed as Mes notes but its MLS tree does not confirm it`
    );
    return { success: false, error: m.chat_send_error_generic() };
  }

  const messageId = opts?.messageId ?? crypto.randomUUID();
  const sentAt = Date.now();

  // Reply preview (from the quoted message envelope), shared by the proto and the local echo.
  const replyToData = replyingTo ? quoteReference(replyingTo) : undefined;

  // Channels: the text is SHOWN at once, as a local echo the server's answer settles, and it is
  // queued durably in the unsent ledger, so neither a refusal nor a kill can make it vanish.
  if (isChannelConversationId(contactName)) {
    const queued = await queueSalonSend(
      {
        messageId,
        conversationKey: contactName,
        text,
        sentAt,
        ...(opts?.forwarded ? { forwarded: true as const } : {}),
        ...(linkPreview ? { linkPreview } : {}),
        ...(replyToData
          ? {
              replyTo: {
                id: replyToData.id,
                senderId: replyToData.senderId,
                preview: replyToData.content,
              },
            }
          : {}),
      },
      deps,
      opts?.onEnqueued
    );
    if (!queued.echoed) return { success: false, error: m.chat_send_error_generic() };
    // `echoed`: the text lives in a row now (failed, with its retry), so the composer keeps nothing.
    return queued.refusal === null
      ? { success: true, echoed: true }
      : { success: false, error: queued.refusal, echoed: true };
  }

  // Group deleted/excluded server-side: the only hard block (deletion banner is shown).
  if (conversation.lifecycle === 'removed') {
    return { success: false, error: m.chat_conversation_deleted_message() };
  }

  // A quote from inside a member's exclusion window is decided by the OUTBOX, at the send - not here,
  // where it would cost a round trip per reply and turn an offline compose into a lost quote. See
  // `decideQuote` in `outbox.ts`.

  // THE ECHO AND ITS QUEUE ENTRY ARE ONE WRITE, and the entry is therefore built first.
  //
  // It used to be two awaits in the other order - persist the echo, then queue it - and a document
  // torn down between them left a `pending` message on disk that no queue knew about: never sent,
  // never retried, never reported, and visible to its author for ever. TAB-5 reloads 15 ms after
  // the click and reproduced it on 2026-09-05: the console showed `sendChatMessage` with no
  // `[OUTBOX] Queued` after it, the peer had nothing, the sender had the message.
  //
  // `alreadyDurable` below is exact rather than optimistic: it is what `addMessageToChat` REPORTS
  // it wrote (`onPairWritten`), never inferred. With no storage it wrote nothing and says so; a pair
  // write that failed is thrown typed (`MessagePairWriteError`), and the outbox then writes its own
  // row - the message still leaves (review of #2843, M1: it used to be swallowed, and the row was
  // marked durable when nothing was on disk).
  const entry: OutboxEntry = {
    id: messageId,
    conversationId: conversation.id,
    sentAt,
    kind: replyingTo ? 'reply' : 'text',
    text,
    ...(opts?.forwarded ? { forwarded: true as const } : {}),
    ...(linkPreview ? { linkPreview } : {}),
    ...(replyToData
      ? {
          replyTo: {
            id: replyToData.id,
            senderId: replyToData.senderId,
            preview: replyToData.content,
          },
        }
      : {}),
    status: 'pending',
    attempts: 0,
    createdAt: sentAt,
  };
  const envelope = serializeEnvelope(
    mkTextEnvelope(text, replyToData, opts?.forwarded === true, linkPreview)
  );
  let pairWritten = false;
  try {
    await addMessageToChat(userId, envelope, contactName, {
      messageId,
      status: 'pending',
      timestamp: new Date(sentAt),
      outboxEntry: entry,
      onPairWritten: () => {
        pairWritten = true;
      },
      ...(replyToData ? { replyTo: replyToData } : {}),
    });
  } catch (e) {
    // THE CONVERSATION LEFT BEFORE THE WRITE: nothing was written, and queueing the entry anyway
    // would send into a group that is gone (review of #3992). The send stops, the member is told.
    if (e instanceof ConversationGoneError) {
      deps.log(`[SEND] ${messageId.slice(0, 8)}… not sent: ${e.message}`);
      return { success: false, error: m.chat_send_conversation_gone() };
    }
    if (!(e instanceof MessagePairWriteError)) throw e;
    // The entry reached disk alone (SQLite writes it first): the queue owns it already.
    pairWritten = e.entryWritten;
    deps.log(
      e.entryWritten
        ? `[SEND] ${messageId.slice(0, 8)}… its entry was written WITHOUT its echo - the queue sends it: ${String(e.cause)}`
        : `[SEND] ${messageId.slice(0, 8)}… its echo and entry were NOT written together - the outbox writes its own row: ${String(e.cause)}`
    );
  }
  // Written beside the echo: only the mirror and the flush are owed. Otherwise the outbox writes the
  // row. Either way it classifies its own failures at the throw: `MessageWrittenError` once the row
  // is on disk, `OutboxEnqueueError` before.
  await enqueueOutboxMessage(entry, pairWritten ? { alreadyDurable: true } : undefined);
  deps.log(`[SEND] ${messageId.slice(0, 8)}… queued (pending)`);
  opts?.onEnqueued?.(true);
  return { success: true, messageId };
}

/** Minimal dependencies shared by reaction, edit, delete, and read-receipt helpers. */
interface MessageActionDeps {
  mlsService: IMlsService;
  userId: string;
  deviceKeyB64: string;
  conversation: Conversation;
}

/**
 * Captures a pre-encoded control AppMessage (reaction, edit, delete, pin, read receipt) into the
 * durable outbox instead of sending it fire-and-forget. The flusher delivers it (silent, retried
 * with backoff) as soon as the group is sendable, so control
 * events converge across peers even if the group was momentarily unsendable, or the app reloaded
 * or was killed before the original direct send could go through.
 *
 * @returns true when the queue took the event, false when it REFUSED (`OutboxEnqueueError`): the
 *          caller of a user-visible act (reaction, edit, pin, delete) surfaces that as a mention
 *          with Retry (`controlRefusals.svelte.ts`); the read watermark has no surface and only logs.
 */
async function enqueueControlEvent(
  kind: string,
  conversationId: string,
  proto: Uint8Array,
  latestWins?: LatestWins
): Promise<boolean> {
  try {
    await queueControlEvent(conversationId, proto, latestWins);
    return true;
  } catch (e) {
    // A control event is best-effort by nature (it converges on the next one), so a queue that cannot
    // take it must not throw into the reaction/edit/pin/read UI - but it is NEVER silent: the peers
    // will not hear of this event. Only the typed refusal is absorbed; anything else still throws.
    if (!(e instanceof OutboxEnqueueError)) throw e;
    console.error(
      `[OUTBOX] control event "${kind}" not queued, peers will not receive it: ${e.message}`
    );
    return false;
  }
}

/**
 * The control-event enqueue itself, which THROWS `OutboxEnqueueError` when the queue cannot take it -
 * for a caller that owns the event's durability (the owed DM read mark) and must know.
 */
function queueControlEvent(
  conversationId: string,
  proto: Uint8Array,
  latestWins?: LatestWins
): Promise<void> {
  const now = Date.now();
  return enqueueOutboxMessage(
    {
      id: crypto.randomUUID(),
      conversationId,
      sentAt: now,
      kind: 'control',
      controlProto: proto,
      status: 'pending',
      attempts: 0,
      createdAt: now,
    },
    latestWins ? { latestWins } : undefined
  );
}

/**
 * Sends an emoji reaction to a message via the durable outbox (MLS broadcast), and notifies the
 * message author via a server-side push if they are a different user. The reaction is captured
 * into the outbox so it converges on peers even if the group is momentarily unsendable.
 */
export async function addReaction(
  messageId: string,
  emoji: string,
  at: number,
  deps: MessageActionDeps
): Promise<boolean> {
  const { userId, conversation } = deps;
  // The author as this device holds it: stated in the frame (`target_author_id`) and named to the
  // server below - the ONE claim both of the author's triggers read.
  const targetMsg = conversation.messages.find((m) => m.id === messageId);
  // ONE value for the frame's `target_author_id` and for the owed notice: a message this device does
  // not hold names no author, so the frame carries no hint and the notice is not owed either.
  const targetAuthorId = targetMsg?.senderId;

  // THE FRAME IS ITS OWN NOTICE FOR A DEVICE THAT COMPOSES IT (owner, 2026-12-30): it states the author
  // (`target_author_id`) and the outbox sends it with that author as the clear `notifyUserId` hint
  // (`deliveryForOutboxEntry`), so the server wakes the devices of `wakeVersion >= 3` visibly while the
  // emoji stays sealed and their phone composes the sentence. The author's OLDER devices are served by
  // the owed write below (`notify-reaction`, no emoji on the wire, skipped for the capable ones), so
  // no build is ever rung twice and none is left unrung.
  const queued = await enqueueControlEvent(
    'reaction',
    conversation.id,
    encodeAppMessage(mkReaction(messageId, emoji, at, false, targetAuthorId))
  );
  // A refused reaction reaches nobody, so nobody is notified either.
  if (!queued) return false;
  // Notify the message author's older devices (an owed write: kept for the reconnect, never blocks the
  // reaction). The message's CONTENT is deliberately not read here - see notifyReaction: the author's
  // own devices hold it already. The emoji only keys the owed write and never leaves the device in it.
  if (targetAuthorId && targetAuthorId !== userId) {
    void owePushToAuthor(userId, {
      groupId: conversation.id,
      targetSenderId: targetAuthorId,
      emoji,
      messageId,
      at,
      // The frame above carries this author as its hint (the outbox and both native drains send it),
      // so the server need not serve the author's capable devices here.
      frameRings: true,
    });
  }
  return true;
}

/**
 * Takes an emoji reaction back, as the SAME frame that placed it with `removed` set.
 *
 * It used to be a `remove_reaction` system event carrying JSON, which left the two legs of one
 * operation with two shapes and nowhere to put the timestamp the merge needs on both. Peers still
 * accept the old event when replaying a stream written before this change - see
 * `docs/wiki/legacy-compatibility.md`.
 */
export async function removeReaction(
  messageId: string,
  emoji: string,
  at: number,
  deps: MessageActionDeps
): Promise<boolean> {
  // The reaction is taken back: a push to its author not sent yet would announce what no longer stands.
  forgetPushToAuthor(deps.userId, deps.conversation.id, messageId, emoji);
  return enqueueControlEvent(
    'reaction_remove',
    deps.conversation.id,
    encodeAppMessage(mkReaction(messageId, emoji, at, true))
  );
}
/**
 * Captures an "edit_message" system event in the durable outbox so all peers update the message
 * content in their local history.
 *
 * `editedAt` IS THE CALLER'S, for the same reason `setMessagePinned` takes its `at`: the local apply
 * and the broadcast are one act and must carry one instant. This read the clock itself, so the
 * sending device stored a timestamp a few milliseconds off the one it told everyone else - and once
 * that timestamp decides which of two concurrent edits wins, a device disagreeing with its own
 * broadcast is a device that can lose to itself.
 */
export async function editMessage(
  messageId: string,
  newContent: string,
  editedAt: number,
  deps: MessageActionDeps
): Promise<boolean> {
  return enqueueControlEvent(
    'edit_message',
    deps.conversation.id,
    encodeAppMessage(mkSystem('edit_message', JSON.stringify({ messageId, newContent, editedAt })))
  );
}

/**
 * What a delete actually did, which decides what the caller writes locally.
 *
 * `withdrawn` - the frame never left this device, so no peer has it and none ever will.
 * `broadcast` - the frame is out there and a `delete_message` event is on its way after it.
 * `refused` - the frame is out there and the queue REFUSED the `delete_message` event, so the peers
 *             will keep the message: the caller must NOT show it as deleted, and offers Retry.
 */
export type DeleteOutcome = 'withdrawn' | 'broadcast' | 'refused';

/**
 * Deletes a message: by WITHDRAWING it if it has not left this device, otherwise by broadcasting a
 * `delete_message` system event so peers that already have it remove it from their history.
 *
 * WHY THE WITHDRAWAL COMES FIRST. Both legs used to be ordinary outbox entries side by side, so
 * deleting a message composed offline SENT it and then took it back: the peer received the text,
 * rendered it, and only then received the tombstone. **The user deleted something that had never
 * been sent, and it was sent anyway.** Ordering the two entries could not fix that - the text still
 * goes out - so the queued entry is dropped instead, and the event is enqueued only when there is
 * nothing left to drop, which is precisely the case the event exists for.
 *
 * The two outcomes are one question answered where it is KNOWN rather than learnt by failing: only
 * the outbox can say whether the frame is still on this device, and it answers before either path
 * is taken.
 *
 * WHICH OUTCOME IT WAS IS RETURNED, because the caller's local write differs between them and it
 * cannot recompute the answer afterwards. It used to be dropped here, so the caller tombstoned in
 * both cases - and a withdrawn message left a "deleted message" row on the sender for something no
 * peer had ever received, which every reconciliation then read as a row the peers had LOST.
 */
export async function deleteMessage(
  messageId: string,
  deps: MessageActionDeps
): Promise<DeleteOutcome> {
  if (await cancelOutboxMessage(messageId)) return 'withdrawn';
  const queued = await enqueueControlEvent(
    'delete_message',
    deps.conversation.id,
    encodeAppMessage(mkSystem('delete_message', JSON.stringify({ messageId })))
  );
  return queued ? 'broadcast' : 'refused';
}

/**
 * Captures a "pin"/"unpin" system event in the durable outbox so all members converge.
 *
 * `at` is the sender's clock for this message's pin state, and both legs carry it for the same
 * reason a reaction's two legs do: the merge on the far side keeps the larger one, so an undated
 * leg could never be ordered against a dated one. It is the CALLER's `at`, not one taken here - the
 * optimistic local apply and the broadcast must state the same instant, or the sender's own device
 * disagrees with every peer about when it acted.
 */
export async function setMessagePinned(
  messageId: string,
  pinned: boolean,
  at: number,
  deps: MessageActionDeps
): Promise<boolean> {
  return enqueueControlEvent(
    pinned ? 'pin' : 'unpin',
    deps.conversation.id,
    encodeAppMessage(mkSystem(pinned ? 'pin' : 'unpin', JSON.stringify({ messageId, at })))
  );
}

/**
 * Captures a "nickname" system event in the durable outbox: *`userId` is called `nickname` in this
 * conversation* (`null` = reset), so every member's register converges ("Modifier les pseudos").
 *
 * Silent and durable like every control event (`DELIVERY.mutation`): it notifies nobody, and the
 * group's shared log hands it to a device that was offline. A member admitted later receives the
 * register from the bundles instead (`conversationNicknames.svelte.ts`). The SETTER is never in the
 * payload: every reader takes it from the identity MLS authenticated for the frame.
 *
 * `at` is the CALLER's, for the reason `setMessagePinned` gives: the local apply and the broadcast are
 * one act and must state one instant. The value must already be normalized (`normalizeNickname`).
 */
export async function setConversationNickname(
  userId: string,
  nickname: string | null,
  at: number,
  deps: MessageActionDeps
): Promise<boolean> {
  return enqueueControlEvent(
    'nickname',
    deps.conversation.id,
    encodeAppMessage(mkSystem('nickname', JSON.stringify({ userId, nickname, at })))
  );
}

/**
 * Tells the account's OTHER devices which Discussions rows "Tout marquer comme lu" just cleared: one
 * `discussions_cleared` frame on the self thread ("Mes notes", `selfConversationId`), which only this
 * account's devices belong to. Silent and durable like every control event, so a device that was
 * offline catches it up. No read mark, no receipt: a receiver raises its count-only seed and nothing
 * else (`discussionsClearedFrame.ts`, charter principle 1).
 *
 * @returns false when there is nothing to say or the queue could not take it (logged).
 */
export async function sendDiscussionsCleared(
  selfConversationId: string,
  marks: readonly ClearedMark[]
): Promise<boolean> {
  if (marks.length === 0) {
    Log.d('READ', 'discussions_cleared: no cleared row, nothing to tell the other devices');
    return false;
  }
  Log.d('READ', `discussions_cleared: telling the other devices of ${marks.length} row(s)`);
  return enqueueControlEvent(
    DISCUSSIONS_CLEARED_EVENT,
    selfConversationId,
    encodeAppMessage(mkSystem(DISCUSSIONS_CLEARED_EVENT, JSON.stringify({ marks })))
  );
}

/**
 * Enqueues one `calendar_personal` snapshot of the Calendrier's personal layer on the self thread
 * ("Mes notes"), the only channel only this account's devices belong to. Silent and durable like every
 * control event. A snapshot is the WHOLE layer, so the newest one supersedes every unsent one of the
 * same thread (latest-wins, `queuedCalendarPersonal`): what an older one carried, the newer holds. The
 * caller encodes and enqueues in ONE serialized step (`sendFresh` in `personalLayerSync.ts`), so the
 * snapshot being queued now is the newest and no clock or counter is involved.
 *
 * @returns false when the queue could not take it (logged).
 */
export function sendCalendarPersonal(
  selfConversationId: string,
  snapshotJson: string
): Promise<boolean> {
  return enqueueControlEvent(
    CALENDAR_PERSONAL_EVENT,
    selfConversationId,
    encodeAppMessage(mkSystem(CALENDAR_PERSONAL_EVENT, snapshotJson)),
    // Always the newest: it is never "covered", and it supersedes every unsent snapshot of the thread.
    { always: true, matches: isQueuedCalendarPersonal }
  );
}

/** Whether a queued entry is a `calendar_personal` snapshot (every other entry is left alone). */
function isQueuedCalendarPersonal(entry: OutboxEntry): boolean {
  if (entry.kind !== 'control' || !entry.controlProto) return false;
  return decodeAppMessage(entry.controlProto)?.system?.event === CALENDAR_PERSONAL_EVENT;
}

/**
 * Captures a "read_watermark" system event in the durable outbox: *I have read this conversation
 * up to `at`*, one monotone instant rather than a list of message ids.
 *
 * `at` is drawn from the messages themselves (see `watermarkAfterReading`), never from the clock,
 * so it compares correctly against the population it will be compared against on every other
 * device.
 *
 * LATEST-WINS IN THE QUEUE: an unsent watermark of the same conversation is superseded by this one,
 * and this one is not queued when an unsent one already carries as much. Only the newest needs to
 * reach anyone, and each frame costs every member a decrypt and a checkpoint. See
 * history-reconciliation, "The sender says only what is new".
 *
 * @returns false only when there is nothing to announce (`at` not ahead of what peers were last
 *          told), which is what keeps an open conversation from emitting a frame per render.
 */
export async function sendReadWatermark(at: number, deps: MessageActionDeps): Promise<boolean> {
  if (!Number.isFinite(at) || at <= 0) return false;
  await enqueueControlEvent('read_watermark', deps.conversation.id, ...readWatermarkFrame(at));
  return true;
}

/**
 * The frame and its latest-wins key. `at` is on the SERVER's clock (`readMarkTarget`), and the frame
 * says so with `serverAt`; the same value rides as `at` for an older client (readState.ts).
 */
function readWatermarkFrame(at: number): [Uint8Array, LatestWins] {
  return [
    encodeAppMessage(mkSystem('read_watermark', JSON.stringify(readWatermarkFrameData(at)))),
    { value: at, valueOf: queuedReadWatermarkAt },
  ];
}

/**
 * Hands every DM and group read mark this user still OWES to the outbox, and drops each one only
 * once the outbox took it (`salonReadMarkQueue.ts`, the DM ledger). A mark is owed from the instant
 * it is decided, so a process killed inside the 2 s debounce leaves it here rather than nowhere.
 *
 * @returns how many marks the outbox took.
 */
export function flushOwedDmReadMarks(userId: string): Promise<number> {
  return flushDmReadMarks(userId, (conversationId, at, clock) => {
    if (!(Number.isFinite(at) && at > 0)) return Promise.resolve();
    // A mark owed from before 2026-10-31 is on the authors' `sentAt` clock: it leaves as the older
    // `{at}` frame, which every reader takes into its stamped map - never as `serverAt`.
    return clock === 'server'
      ? queueControlEvent(conversationId, ...readWatermarkFrame(at))
      : queueControlEvent(
          conversationId,
          encodeAppMessage(mkSystem('read_watermark', JSON.stringify({ at })))
        );
  });
}

/**
 * Drains the owed DM read marks now if an outbox is active, and again on every registration - the
 * boot and the sign-in being where a mark left by a killed process becomes deliverable. Never a timer:
 * the registration is the event that changes the answer.
 *
 * @returns the unsubscribe.
 */
export function drainOwedDmReadMarksOnOutbox(currentUserId: () => string | null): () => void {
  const drain = (userId: string, why: string) => {
    flushOwedDmReadMarks(userId)
      .then((n) => {
        if (n > 0) console.log(`[READ] ${n} owed DM read mark(s) handed to the outbox (${why})`);
      })
      .catch((e) => console.error(`[READ] owed DM read marks drain threw (${why}):`, e));
  };
  const userId = currentUserId();
  if (userId && getOutbox()) drain(userId, 'outbox already active');
  return onOutboxRegistered((registered) => drain(registered, 'outbox registered'));
}

/**
 * The instant a queued outbox entry announces when it is a `read_watermark`, else null - which is
 * every other entry, a reaction or an edit included, so the latest-wins supersede never touches one.
 * Read from the entry's own pre-encoded proto: the queue row has no column saying what it carries.
 */
export function queuedReadWatermarkAt(entry: OutboxEntry): number | null {
  if (entry.kind !== 'control' || !entry.controlProto) return null;
  const system = decodeAppMessage(entry.controlProto)?.system;
  if (system?.event !== 'read_watermark') return null;
  try {
    // ONLY A SERVER-CLOCK MARK TAKES PART in latest-wins: a stamped `{at}` (queued before 2026-10-31,
    // or flushed from the stamped ledger) is on another clock, and comparing the two numbers would
    // let one supersede the other on a meaningless order. Each stamped frame is simply sent.
    const mark = readWatermarkFrameMark(JSON.parse(system.data ?? '') as object);
    return mark?.clock === 'server' ? mark.at : null;
  } catch (e) {
    console.warn(
      `[OUTBOX] queued read_watermark ${entry.id.slice(0, 8)}… has unreadable data, left alone:`,
      e
    );
    return null;
  }
}
