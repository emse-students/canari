/**
 * AN ADDRESSED HISTORY ANSWER IS ACCEPTED ONLY AS THE ANSWER TO OUR OWN QUESTION - rule 5 of step A
 * (docs/wiki/protocols/history-answer-addressing.md).
 *
 * Since step A every history answer on a conversation is routed by the server to the device that
 * asked (`recipientDevices`), and the server says so on the frame (`addressed`). MLS still encrypts
 * it for the whole group, so the routing is the only thing that made it private - and the same
 * routing would let a member show ONE device a frame the rest of the group never sees. So an
 * addressed frame is believed only when this device asked for exactly that:
 *
 * - every ask (`history_digest`, `history_pull`, `history_range`) carries a fresh `requestId`, kept
 *   here with the BOUND it stated; the answer echoes it;
 * - the inviter's push is solicited by this device's own admission: processing a Welcome records a
 *   `join` ask for the group, with the user the Welcome came from - and only a device of THAT user
 *   may answer it (the push restates the floor and the read marks, which no other member may set);
 * - an ask takes at most {@link MAX_ANSWERERS_PER_ASK} answering devices - the elected responder and
 *   one re-elected over a stored probe - each closing it for itself with its chunk marked `last`,
 *   and is gone once they all have. The answerer is the device MLS verified (the caller refuses an
 *   addressed answer whose envelope names no device). The open asks are also a bounded FIFO per
 *   conversation ({@link MAX_OPEN_ASKS_PER_GROUP}) - state, never a clock.
 *
 * **THE SERVER ROUTES AN ANSWER TO THE DEVICE, NOT TO THE PAGE THAT ASKED** (2026-12-05), so a page
 * started between an ask and its answer - a reload, the user's or a test rig's - receives answers to
 * asks an earlier page of this device made. Two durable facts per account and device, written
 * where the ask is made, carry that to the gate ({@link startHistoryAskSession}):
 *
 * - **the admission** (group, inviter): the inviter's push carries no key, so the next page ACCEPTS
 *   it as the earlier page would have - the admission solicited it, and that is a fact, not memory;
 * - **the request id of every keyed ask** (the id only - the secret that opens its answer never
 *   leaves page memory): an answer to one the page no longer holds is refused as
 *   `ask-no-longer-held`, the designed outcome of a restart, and said apart from `no-open-ask`
 *   (an id this device never made, or an ask its answerers already closed), which stays an
 *   accusation.
 *
 * What an accepted answer may DO is decided by the bundle handler (add messages, nothing else); what
 * it may CARRY is decided here ({@link boundAddressedMessages}).
 *
 * **An ask also keeps the SECRET its answer is sealed to** (option B, `$lib/crypto/historySeal`):
 * the ask carried the public half, the answerer sealed the answer's content to it, and the secret
 * lives here beside the ask, in memory, for exactly as long as the ask is open.
 */
import { canonicalUserId, userIdOfLeaf } from '$lib/mls-client/leafIdentity';
import { UNDATED_SKEW_MARGIN_MS } from '$lib/utils/chat/historyEntitlement';
import { selectEntryIdsForPrefixes } from '$lib/utils/chat/historyManifest';
import { isWithinHistoryRange } from '$lib/utils/chat/historyWindow';
import type { GrantedAsk } from '$lib/utils/chat/historyGrant';
import { sameDeviceIdentity } from '$lib/mls-client/leafIdentity';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * What one ask stated, and therefore everything its answer may carry. `askedAt` is this device's
 * clock when the ask left: no answer can carry a message sent after the question.
 */
export type HistoryAsk =
  | {
      kind: 'digest';
      since: number;
      askedAt: number;
      /**
       * The digest also asked for the conversation's STATE (`registerOwed.ts`): its answer may then
       * hand over the register, the pins, the floor and the read marks, as the join push does.
       */
      register?: boolean;
      /**
       * The digest was sent under a HISTORY GRANT (`historyGrant.ts`): only the granting device may
       * answer it, and its answer is checked against our windows lifted from the grant's date.
       */
      grant?: GrantedAsk;
    }
  | {
      kind: 'pull';
      since: number;
      ids: readonly string[];
      prefixes: readonly string[];
      depth?: number;
      askedAt: number;
    }
  | { kind: 'range'; since: number; before: number; askedAt: number }
  | {
      kind: 'join';
      askedAt: number;
      /**
       * The user the Welcome came from (canonical): the inviter, whose devices alone may answer this
       * ask. The delivery envelope's word, as the routing of every addressed answer is.
       */
      inviter: string;
    };

/**
 * How many asks one conversation keeps open. A reconciliation asks one digest and at most a handful
 * of pulls, a reader one range per scroll; an ask whose answer never comes (a responder that went
 * away, a chunk that was entirely withheld) is pushed out by the next ones rather than by a timer.
 */
export const MAX_OPEN_ASKS_PER_GROUP = 32;

/**
 * How many devices may answer one ask. The rendezvous ELECTS one responder per solicitation; a
 * re-election can reuse a stored probe and hand the same ask to ONE more (an older probe answered
 * after the first responder went quiet). Nothing honest produces a third, so a third is refused and
 * logged by the caller - the bound is on the TOTAL answers an ask takes, not only on each answer.
 */
export const MAX_ANSWERERS_PER_ASK = 2;

/** The key a `join` ask is kept under - the push carries no request id, nobody asked it one. */
const JOIN_ASK = '__join__';

/**
 * How many admissions whose push is still awaited the account keeps - far above the joins of one
 * absence; a FIFO, state and never a clock. One pushed out is one whose push, if it ever comes after
 * a restart, is refused - and whose state the newcomer asks for anyway (`registerOwed.ts`).
 */
export const DURABLE_JOIN_ASKS_LIMIT = 256;

/**
 * How many request ids of open keyed asks the account keeps. Every reconciliation pass asks at most
 * a digest and a handful of pulls per group; an id pushed out only loses its classification - its
 * answer is refused either way, since no page holds its key.
 */
export const DURABLE_ASK_IDS_LIMIT = 512;

/**
 * One admission whose inviter's push is still awaited, as {@link noteJoinSolicited} wrote it - of
 * ONE device: a device minted on the same account in the same browser was admitted to nothing.
 */
type DurableJoin = { device: string; group: string; inviter: string; askedAt: number };

/**
 * Whose durable ask records this page reads and writes: the account, and the device as it stands
 * when each record is read or written (it can rotate after the session starts). Bound at the
 * session's start ({@link startHistoryAskSession}); `null` before one, and after
 * {@link forgetHistoryAsks}.
 */
let bound: { account: string; device: () => string } | null = null;

/**
 * One open ask: the answering devices (`sender:senderDeviceId`) it has taken, and those whose `last`
 * chunk closed it.
 */
type OpenAsk = {
  ask: HistoryAsk;
  answerers: Set<string>;
  closedBy: Set<string>;
  /** The secret the answer is sealed to, or `null` for an ask that carried no key (the join push). */
  answerSecret: Uint8Array | null;
};

/**
 * What {@link takeAddressedAsk} hands the receiver: the ask, and whether it carried a key (its answer
 * must then have come sealed). The secret itself is read before the take ({@link answerSecretOf}).
 */
type TakenAsk = { ask: HistoryAsk; keyed: boolean };

/**
 * Why {@link takeAddressedAsk} refused an answer, classified where it is decided so the receiver
 * logs each cause by NAME rather than one sentence covering all of them:
 * - `no-open-ask`: this device holds no such ask in this conversation, and made none under that id
 *   that is still unanswered - never made, or already closed by every answerer it took;
 * - `ask-no-longer-held`: this device MADE the ask (its durable record says so) but this page does
 *   not hold it - made by an earlier page (a restart between the ask and its answer) or pushed out
 *   by newer asks ({@link MAX_OPEN_ASKS_PER_GROUP}). Its key went with it, so the answer cannot be
 *   opened: the designed outcome of a restart, and the next reconciliation asks again;
 * - `answered-already`: the ask is still open, but THIS answerer already closed it - a second copy
 *   of one answer, which is what one device elected twice for one ask produced (2026-11-24);
 * - `not-the-inviter`: a join push from a device of a user other than the one the Welcome came from;
 * - `answerers-full`: a device beyond the first {@link MAX_ANSWERERS_PER_ASK}, which nothing honest
 *   produces;
 * - `not-the-granter`: an answer to a grant ask from any device but the one that granted - the
 *   grant lifts our pre-arrival drop for that device's answer alone.
 */
type AskRefusal =
  | 'no-open-ask'
  | 'ask-no-longer-held'
  | 'answered-already'
  | 'not-the-inviter'
  | 'answerers-full'
  | 'not-the-granter';

/** What {@link takeAddressedAsk} decided: the ask taken, or the named reason it was refused. */
type TakeAskResult = { taken: TakenAsk; refused?: never } | { taken?: never; refused: AskRefusal };

/** Overwrites a secret this module is letting go of - JS frees nothing on demand, so it is wiped. */
function wipe(open: OpenAsk | undefined): void {
  open?.answerSecret?.fill(0);
}

/** Open asks, per conversation, in the order they were made. Insertion order is the FIFO. */
const openAsks = new Map<string, Map<string, OpenAsk>>();

/** Reads one durable list, or an empty one - an unreadable list is said at error, never guessed. */
function readDurable<T>(key: string, valid: (e: unknown) => e is T): T[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(valid) : [];
  } catch (e) {
    console.error(
      `[HISTORY_ADDRESSED] durable ask record unreadable - read as empty: ${String(e).slice(0, 120)}`
    );
    return [];
  }
}

/** Writes one durable list, keeping its newest `limit` entries. A failed write is said at error. */
function writeDurable(key: string, list: readonly unknown[], limit: number): void {
  try {
    localStorage.setItem(key, JSON.stringify(list.slice(-limit)));
  } catch (e) {
    console.error(
      `[HISTORY_ADDRESSED] durable ask record not written - a page started before the answer refuses it as unsolicited: ${String(e).slice(0, 120)}`
    );
  }
}

const isDurableJoin = (e: unknown): e is DurableJoin =>
  typeof e === 'object' &&
  e !== null &&
  typeof (e as DurableJoin).device === 'string' &&
  typeof (e as DurableJoin).group === 'string' &&
  typeof (e as DurableJoin).inviter === 'string' &&
  typeof (e as DurableJoin).askedAt === 'number';

const isString = (e: unknown): e is string => typeof e === 'string';

/** The durable key of a keyed ask: the device that made it, its conversation and its request id. */
const askIdEntry = (device: string, groupId: string, requestId: string) =>
  `${device}|${groupId}|${requestId}`;

function durableJoins(account: string): DurableJoin[] {
  return readDurable(ACCOUNT_KEY.historyJoinAsks(account), isDurableJoin);
}

function durableAskIds(account: string): string[] {
  return readDurable(ACCOUNT_KEY.historyAsksMade(account), isString);
}

/** Records (or replaces) the durable admission `join` - the newest last. */
function recordDurableJoin(account: string, join: DurableJoin): void {
  const joins = durableJoins(account).filter(
    (j) => !(j.device === join.device && j.group === join.group)
  );
  joins.push(join);
  writeDurable(ACCOUNT_KEY.historyJoinAsks(account), joins, DURABLE_JOIN_ASKS_LIMIT);
}

/** Records the request id of a keyed ask this device is about to send. */
function recordDurableAskId(account: string, entry: string): void {
  const ids = durableAskIds(account).filter((e) => e !== entry);
  ids.push(entry);
  writeDurable(ACCOUNT_KEY.historyAsksMade(account), ids, DURABLE_ASK_IDS_LIMIT);
}

/**
 * Lets the durable record of an ask go once its answerers closed it - or, for an admission, once
 * this page let it go for any reason: a durable admission outliving its ask would re-open, on the
 * next page, an ask this one had closed.
 */
function releaseDurable(groupId: string, id: string): void {
  if (bound === null) return;
  const { account } = bound;
  const device = bound.device();
  if (id === JOIN_ASK) {
    const joins = durableJoins(account);
    const kept = joins.filter((j) => !(j.device === device && j.group === groupId));
    if (kept.length !== joins.length) {
      writeDurable(ACCOUNT_KEY.historyJoinAsks(account), kept, DURABLE_JOIN_ASKS_LIMIT);
    }
    return;
  }
  const entry = askIdEntry(device, groupId, id);
  const ids = durableAskIds(account);
  const kept = ids.filter((e) => e !== entry);
  if (kept.length !== ids.length) {
    writeDurable(ACCOUNT_KEY.historyAsksMade(account), kept, DURABLE_ASK_IDS_LIMIT);
  }
}

/** A fresh request id for one ask. */
export function mintHistoryRequestId(): string {
  return crypto.randomUUID();
}

/**
 * The `requestId` a history frame carries, or `undefined` when it carries none usable (absent, or a
 * value shaped like nothing this build mints - a UUID: letters, digits and hyphens). An ASK must
 * carry one, and is refused without it where it is parsed (`historyAskId`, D211); an incoming
 * `history_bundle` may still carry none, since the inviter's push names `join` instead. Echoed
 * verbatim by the answerer, so it is checked where it enters rather than trusted into a log line or
 * a map key.
 */
export function parseHistoryRequestId(raw: unknown): string | undefined {
  return typeof raw === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(raw) ? raw : undefined;
}

function remember(
  groupId: string,
  requestId: string,
  ask: HistoryAsk,
  answerSecret: Uint8Array | null
): void {
  let asks = openAsks.get(groupId);
  if (!asks) {
    asks = new Map();
    openAsks.set(groupId, asks);
  }
  wipe(asks.get(requestId));
  asks.delete(requestId);
  asks.set(requestId, { ask, answerers: new Set(), closedBy: new Set(), answerSecret });
  while (asks.size > MAX_OPEN_ASKS_PER_GROUP) {
    const oldest = asks.keys().next().value;
    if (oldest === undefined) break;
    wipe(asks.get(oldest));
    asks.delete(oldest);
    // An evicted ADMISSION goes durably too (`releaseDurable`); an evicted keyed ask keeps its id,
    // so its honest answer is still told apart as an ask this page no longer holds.
    if (oldest === JOIN_ASK) releaseDurable(groupId, oldest);
  }
}

/**
 * Records an ask this device is about to send, under the id the frame carries, with the secret of
 * the `answerKey` it carries - the answer is sealed to that key, and opens only with this secret.
 * Every ask carries one since option B; only the inviter's join push is unkeyed
 * ({@link noteJoinSolicited}).
 */
export function noteHistoryAsk(
  groupId: string,
  requestId: string,
  ask: HistoryAsk,
  answerSecret: Uint8Array
): void {
  remember(groupId, requestId, ask, answerSecret);
  if (bound !== null) {
    recordDurableAskId(bound.account, askIdEntry(bound.device(), groupId, requestId));
  }
}

/**
 * Records that this device was just ADMITTED to `groupId` (its Welcome was processed), which is what
 * solicits the inviter's push - from `inviter`, the user the Welcome came from, and no one else. A
 * Welcome processed again re-opens it, which is the same fact. Written durably as well, so a page
 * started before the push arrives accepts it ({@link takeAddressedAsk}).
 */
export function noteJoinSolicited(
  groupId: string,
  inviter: string,
  now: number = Date.now()
): void {
  const invitedBy = canonicalUserId(inviter);
  remember(groupId, JOIN_ASK, { kind: 'join', askedAt: now, inviter: invitedBy }, null);
  if (bound !== null) {
    recordDurableJoin(bound.account, {
      device: bound.device(),
      group: groupId,
      inviter: invitedBy,
      askedAt: now,
    });
  }
}

/**
 * The admission an EARLIER page of this device recorded for `groupId`, re-opened in this page's
 * memory - or `undefined` when there is none. Read only when this page holds no join ask; one it
 * closed was released durably with it, so it is never re-opened here.
 */
function reopenDurableJoin(groupId: string): OpenAsk | undefined {
  if (bound === null) return undefined;
  const device = bound.device();
  const join = durableJoins(bound.account).find((j) => j.device === device && j.group === groupId);
  if (!join) return undefined;
  remember(groupId, JOIN_ASK, { kind: 'join', askedAt: join.askedAt, inviter: join.inviter }, null);
  return openAsks.get(groupId)?.get(JOIN_ASK);
}

/**
 * The ask an addressed answer in `groupId` claims to answer, or the reason it is refused
 * ({@link AskRefusal}) - the frame is then refused by the caller, which logs that reason. `requestId` absent is the inviter's push.
 * `answerer` is the device the answer came from (`sender:senderDeviceId`, checked against the MLS
 * credential on decrypt): its chunk marked `last` closes the ask FOR IT, a device beyond the first
 * {@link MAX_ANSWERERS_PER_ASK} is refused, and the ask is gone once every answerer it took is done.
 * The ask comes back with whether it carried a key ({@link TakenAsk}); its secret is wiped when the
 * ask is closed, so a sealed answer is opened BEFORE it is taken.
 */
export function takeAddressedAsk(
  groupId: string,
  requestId: string | undefined,
  answerer: string,
  last: boolean
): TakeAskResult {
  const id = requestId ?? JOIN_ASK;
  // AN ADMISSION OUTLIVES THE PAGE: the push it solicited is taken by the next one (module doc).
  const open =
    openAsks.get(groupId)?.get(id) ?? (id === JOIN_ASK ? reopenDurableJoin(groupId) : undefined);
  if (!open) {
    const madeHere =
      requestId !== undefined &&
      bound !== null &&
      durableAskIds(bound.account).includes(askIdEntry(bound.device(), groupId, requestId));
    return { refused: madeHere ? 'ask-no-longer-held' : 'no-open-ask' };
  }
  const asks = openAsks.get(groupId);
  if (open.closedBy.has(answerer)) return { refused: 'answered-already' };
  // THE PUSH IS THE INVITER'S: a join ask takes no device of another member, whatever slot is free.
  if (open.ask.kind === 'join' && userIdOfLeaf(answerer) !== open.ask.inviter) {
    return { refused: 'not-the-inviter' };
  }
  // A GRANT ASK IS THE GRANTER'S: no other device's answer is taken under it, whatever slot is free.
  if (
    open.ask.kind === 'digest' &&
    open.ask.grant !== undefined &&
    !sameDeviceIdentity(answerer, open.ask.grant.granter)
  ) {
    return { refused: 'not-the-granter' };
  }
  if (!open.answerers.has(answerer)) {
    if (open.answerers.size >= MAX_ANSWERERS_PER_ASK) return { refused: 'answerers-full' };
    open.answerers.add(answerer);
  }
  if (last) {
    open.closedBy.add(answerer);
    if (open.closedBy.size >= MAX_ANSWERERS_PER_ASK) {
      asks?.delete(id);
      wipe(open);
      if (asks?.size === 0) openAsks.delete(groupId);
      releaseDurable(groupId, id);
    }
  }
  return { taken: { ask: open.ask, keyed: open.answerSecret !== null } };
}

/**
 * A COPY of the secret an open ask's answer is sealed to, or `undefined` when `groupId` holds no
 * such ask or it carried no key. A copy, because the ask may be closed (and its secret wiped) while
 * the caller's open is in flight; the caller wipes the copy when done.
 */
export function answerSecretOf(groupId: string, requestId: string): Uint8Array | undefined {
  const secret = openAsks.get(groupId)?.get(requestId)?.answerSecret;
  return secret ? secret.slice() : undefined;
}

/** How many asks `groupId` holds open - the tests, and a diagnostic. */
export function openHistoryAskCount(groupId: string): number {
  return openAsks.get(groupId)?.size ?? 0;
}

/**
 * Forgets every open ask this page holds and unbinds the account - a sign-out, and the tests. The
 * durable records stay: they are the account's, wiped with it (`accountLocalKeys.ts`).
 */
export function forgetHistoryAsks(): void {
  for (const asks of openAsks.values()) for (const open of asks.values()) wipe(open);
  openAsks.clear();
  bound = null;
}

/**
 * Starts a session's asks for `account` on the device `device()` names: nothing held in memory (an
 * answer is opened only by the page that asked), and the durable records bound, so an admission an
 * earlier page of this device recorded is honoured and an answer to an ask it made is told from a
 * forgery.
 */
export function startHistoryAskSession(account: string, device: () => string): void {
  forgetHistoryAsks();
  bound = { account, device };
}

/** What {@link boundAddressedMessages} kept, and how many it dropped for lying outside the ask. */
export type BoundedMessages<M> = { kept: M[]; outOfBound: number };

/**
 * The messages of an addressed answer that lie inside what `ask` asked for. Placement uses the
 * sender's `timestamp`, which is what the answerer selected on; the latest instant is the ask
 * widened by the same skew margin an undated message is placed with
 * ({@link UNDATED_SKEW_MARGIN_MS}), because the two clocks are different devices'.
 */
export function boundAddressedMessages<M extends { id: string; timestamp: number }>(
  ask: HistoryAsk,
  messages: readonly M[]
): BoundedMessages<M> {
  const latest = ask.askedAt + UNDATED_SKEW_MARGIN_MS;
  let slice: Set<string> | null = null;
  if (ask.kind === 'pull' && ask.prefixes.length > 0 && ask.depth) {
    slice = new Set(selectEntryIdsForPrefixes(messages, ask.prefixes, ask.depth));
  }
  const named = ask.kind === 'pull' ? new Set(ask.ids) : null;
  const kept = messages.filter((m) => {
    const at = Number(m.timestamp);
    if (Number.isFinite(at) && at > latest) return false;
    switch (ask.kind) {
      case 'join':
        return true;
      case 'digest':
        return isWithinHistoryRange(at, ask.since);
      case 'range':
        return Number.isFinite(at) && at >= ask.since && at < ask.before;
      case 'pull':
        return (
          isWithinHistoryRange(at, ask.since) &&
          (named?.has(m.id) === true || slice?.has(m.id) === true)
        );
    }
  });
  return { kept, outOfBound: messages.length - kept.length };
}
