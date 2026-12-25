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
 *   it as the earlier page would have - the admission solicited it, and that is a fact, not memory.
 *   It is let go when the first push is TAKEN: the push is the one answer that is not add-only (it
 *   sets the floor, the read marks, the pins), so no later page re-opens it for a second one;
 * - **the request id of every keyed ask, with the page that made it** (the id only - the secret that
 *   opens its answer never leaves page memory): an answer to one an EARLIER page made, and that no
 *   answerer had finished, is refused as `ask-no-longer-held`, the designed outcome of a restart;
 *   one an answerer DID finish stays on record as closed, so a copy the server redelivers after a
 *   restart is `ask-already-closed`. Both are said apart from `no-open-ask` - an id never made, or
 *   one THIS page made and pushed out - which stays an accusation.
 *
 * Both lists are read from `localStorage` once, when the session starts, and written through from
 * memory: an ask costs one serialisation of its list (at most {@link DURABLE_JOIN_ASKS_LIMIT}
 * admissions, or 512 ids), never a read and parse of it. **That assumes ONE WRITER per account and
 * device**, which holds: only the leader tab runs the MLS client and its message handler (a follower
 * tab sends no ask and receives no frame), and the binding is dropped when the session's client is
 * let go (`mlsHolder.ts`: a sign-out, a revoked device, a failed login), so a list read at a
 * session's start is never written back after that session's keys were wiped.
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

/**
 * How many closed ask ids one conversation remembers, so a late answer to an ask every answerer
 * finished is told from an id never made ({@link AskRefusal}). A FIFO of ids only - no secret, no
 * ask, state and never a clock; an id pushed out reads `no-open-ask` again, the accusation. (The
 * in-page list; the durable closed marks are bounded by {@link DURABLE_CLOSED_IDS_LIMIT}.)
 */
export const MAX_CLOSED_ASKS_PER_GROUP = 64;

/** The key a `join` ask is kept under - the push carries no request id, nobody asked it one. */
const JOIN_ASK = '__join__';

/**
 * How many admissions whose push is still awaited the account keeps, across its devices - far above
 * the joins of one mint; a FIFO, state and never a clock. An admission whose push never comes (an
 * inviter offline at the delivery) stays until newer ones push it out; one pushed out whose push
 * then reaches a restarted page is refused, and the newcomer asks for that state anyway
 * (`registerOwed.ts`).
 */
export const DURABLE_JOIN_ASKS_LIMIT = 256;

/**
 * How many request ids of OPEN keyed asks the account keeps. Every reconciliation pass asks at most
 * a digest and a handful of pulls per group; an id pushed out only loses its classification - its
 * answer is refused either way, since no page holds its key.
 */
const DURABLE_ASK_IDS_LIMIT = 512;

/**
 * How many CLOSED ask ids the account keeps beside them, in a bound of their own so a finished ask
 * never pushes an unanswered one out of its window. One reconciliation pass of a mint closes a few
 * dozen; a mark pushed out only turns a redelivered copy back into `no-open-ask`.
 */
export const DURABLE_CLOSED_IDS_LIMIT = 128;

/**
 * One admission whose inviter's push is still awaited, as {@link noteJoinSolicited} wrote it - of
 * ONE device: a device minted on the same account in the same browser was admitted to nothing.
 */
type DurableJoin = { device: string; group: string; inviter: string; askedAt: number };

/**
 * One keyed ask, as {@link noteHistoryAsk} wrote it - with the page that made it. `closed` is set
 * once an answerer finished it: the record then only CLASSIFIES a redelivered copy of that answer
 * (`ask-already-closed`), it never opens anything.
 */
type DurableAsk = { page: string; device: string; group: string; id: string; closed?: boolean };

/**
 * Whose durable ask records this page reads and writes, and the records themselves, loaded once:
 * the account; the device as it stands when a record is read or written (it can rotate after the
 * session starts); this page's own id, minted at its start, which tells an EARLIER page's ask from
 * one this page made. Bound by {@link startHistoryAskSession}; `null` before, and after
 * {@link forgetHistoryAsks}.
 */
let bound: {
  account: string;
  device: () => string;
  page: string;
  joins: DurableJoin[];
  asked: DurableAsk[];
} | null = null;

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
 * - `no-open-ask`: this page holds no such ask in this conversation, and no earlier page of this
 *   device left one unanswered - never made, already answered, or made by THIS page and pushed out
 *   ({@link MAX_OPEN_ASKS_PER_GROUP}), which nothing honest answers late;
 * - `ask-already-closed`: this page HAD the ask and every answerer it allows has finished it - a
 *   late extra answer (the same account's other seat answering after the elected responder and the
 *   re-elected one, observed on a brand-new device 2026-12-10), or a frame the server REDELIVERED after
 *   a restart because its ack had not left (HEAL-REVOKE-5, 2026-12-25). Nothing is lost: the answers it
 *   would repeat were taken. Told from `no-open-ask` by a bounded record of closed ask ids
 *   ({@link MAX_CLOSED_ASKS_PER_GROUP}), so the receiver logs it for what it is;
 * - `ask-no-longer-held`: an EARLIER page of this device made the ask (its durable record says so)
 *   and no answerer finished it - a restart between the ask and its answer. Its key went with that
 *   page, so the answer cannot be opened: the designed outcome, and the next reconciliation asks
 *   again;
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
  | 'ask-already-closed'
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

/** The ids of asks this page had and every answerer finished, per conversation, oldest first. */
const closedAsks = new Map<string, Set<string>>();

/** Remembers `id` as closed in `groupId`, forgetting the oldest beyond the bound. */
function noteClosed(groupId: string, id: string): void {
  let closed = closedAsks.get(groupId);
  if (!closed) {
    closed = new Set();
    closedAsks.set(groupId, closed);
  }
  closed.delete(id);
  closed.add(id);
  while (closed.size > MAX_CLOSED_ASKS_PER_GROUP) {
    const oldest = closed.values().next().value;
    if (oldest === undefined) break;
    closed.delete(oldest);
  }
}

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

const isDurableAsk = (e: unknown): e is DurableAsk =>
  typeof e === 'object' &&
  e !== null &&
  typeof (e as DurableAsk).page === 'string' &&
  typeof (e as DurableAsk).device === 'string' &&
  typeof (e as DurableAsk).group === 'string' &&
  typeof (e as DurableAsk).id === 'string';

/** Writes the bound admissions through, keeping the newest. */
function saveJoins(): void {
  if (bound === null) return;
  bound.joins = bound.joins.slice(-DURABLE_JOIN_ASKS_LIMIT);
  writeDurable(ACCOUNT_KEY.historyJoinAsks(bound.account), bound.joins, DURABLE_JOIN_ASKS_LIMIT);
}

/** Writes the bound ask ids through, keeping the newest. */
function saveAsked(): void {
  if (bound === null) return;
  // TWO BOUNDS, ONE LIST: open asks (oldest asked first out) and closed marks (oldest CLOSED first
  // out - `releaseDurable` moves a mark to the end when it is set) are trimmed apart.
  const open = new Set(bound.asked.filter((a) => a.closed !== true).slice(-DURABLE_ASK_IDS_LIMIT));
  const closed = new Set(
    bound.asked.filter((a) => a.closed === true).slice(-DURABLE_CLOSED_IDS_LIMIT)
  );
  bound.asked = bound.asked.filter((a) => (a.closed === true ? closed.has(a) : open.has(a)));
  writeDurable(
    ACCOUNT_KEY.historyAsksMade(bound.account),
    bound.asked,
    DURABLE_ASK_IDS_LIMIT + DURABLE_CLOSED_IDS_LIMIT
  );
}

/**
 * Lets the durable record of an ask go: an admission once its first push is taken or this page let
 * it go; a keyed ask is only MARKED closed once an answerer finished it (it classifies a redelivered
 * copy and opens nothing). A join record outliving its push would let the next page take a second one.
 */
function releaseDurable(groupId: string, id: string): void {
  if (bound === null) return;
  const device = bound.device();
  if (id === JOIN_ASK) {
    const before = bound.joins.length;
    bound.joins = bound.joins.filter((j) => !(j.device === device && j.group === groupId));
    if (bound.joins.length !== before) saveJoins();
    return;
  }
  // A KEYED ASK IS CLOSED, NOT FORGOTTEN: the server redelivers a frame this device applied but had
  // not yet acknowledged when its page restarted (acks go out at the end of a drain), and that copy
  // is the same answer again - classified as such, never accused.
  const record = bound.asked.find((a) => a.device === device && a.group === groupId && a.id === id);
  if (record && record.closed !== true) {
    record.closed = true;
    // Closure order: the most recently closed mark is the last, so the trim keeps it.
    bound.asked = bound.asked.filter((a) => a !== record);
    bound.asked.push(record);
    console.debug(
      `[HISTORY_ADDRESSED] ask ${id.slice(0, 8)} in ${groupId.slice(0, 8)}... closed durably - a redelivered copy is told apart and ignored (a crash before its rows landed is healed by the next reconciliation asking again)`
    );
    saveAsked();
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

/**
 * Opens `ask` under `requestId` in `groupId`, pushing out the oldest asks beyond
 * {@link MAX_OPEN_ASKS_PER_GROUP} - unless `evict` is false: an admission RE-OPENED from its durable
 * record is a fact this device already held, never a new ask that may push one of ours out.
 */
function remember(
  groupId: string,
  requestId: string,
  ask: HistoryAsk,
  answerSecret: Uint8Array | null,
  evict = true
): void {
  let asks = openAsks.get(groupId);
  if (!asks) {
    asks = new Map();
    openAsks.set(groupId, asks);
  }
  wipe(asks.get(requestId));
  asks.delete(requestId);
  closedAsks.get(groupId)?.delete(requestId);
  asks.set(requestId, { ask, answerers: new Set(), closedBy: new Set(), answerSecret });
  while (evict && asks.size > MAX_OPEN_ASKS_PER_GROUP) {
    const oldest = asks.keys().next().value;
    if (oldest === undefined) break;
    wipe(asks.get(oldest));
    asks.delete(oldest);
    // An evicted ADMISSION goes durably too (`releaseDurable`). An evicted keyed ask keeps its
    // record, which names THIS page: its answer is told apart only on a later page.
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
    const device = bound.device();
    bound.asked = bound.asked.filter(
      (a) => !(a.device === device && a.group === groupId && a.id === requestId)
    );
    bound.asked.push({ page: bound.page, device, group: groupId, id: requestId });
    saveAsked();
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
    const device = bound.device();
    bound.joins = bound.joins.filter((j) => !(j.device === device && j.group === groupId));
    bound.joins.push({ device, group: groupId, inviter: invitedBy, askedAt: now });
    saveJoins();
  }
}

/**
 * The admission an EARLIER page of this device recorded for `groupId`, re-opened in this page's
 * memory - or `undefined` when there is none. Read only when this page holds no join ask. The record
 * is let go when it is re-opened and when the first push is taken, so an admission is honoured on
 * one restarted page at most, and never once answered.
 */
function reopenDurableJoin(groupId: string): OpenAsk | undefined {
  if (bound === null) return undefined;
  const device = bound.device();
  const join = bound.joins.find((j) => j.device === device && j.group === groupId);
  if (!join) return undefined;
  const ask: HistoryAsk = { kind: 'join', askedAt: join.askedAt, inviter: join.inviter };
  remember(groupId, JOIN_ASK, ask, null, false);
  // RE-OPENED ONCE: the record goes now and the ask lives in this page's memory alone, so an
  // admission is honoured across ONE restart. A push cut by a second restart (or an inviter that
  // never marks `last`) re-opens nothing more; the newcomer's own register ask covers it
  // (`registerOwed.ts`).
  releaseDurable(groupId, JOIN_ASK);
  return openAsks.get(groupId)?.get(JOIN_ASK);
}

/**
 * Whether `requestId` names a keyed ask an EARLIER page of this device made in `groupId` and that no
 * answerer finished - the one case `ask-no-longer-held` excuses. An ask this page made and pushed
 * out is not one: this page knows it lost it, and nothing honest answers what it already answered.
 */
function askedByAnEarlierPage(groupId: string, requestId: string | undefined): boolean {
  if (requestId === undefined || bound === null) return false;
  const device = bound.device();
  const page = bound.page;
  return bound.asked.some(
    (a) =>
      a.device === device &&
      a.group === groupId &&
      a.id === requestId &&
      a.page !== page &&
      a.closed !== true
  );
}

/** Whether a keyed ask of this device in `groupId` was durably closed - an answerer finished it. */
function closedDurably(groupId: string, requestId: string | undefined): boolean {
  if (requestId === undefined || bound === null) return false;
  const device = bound.device();
  return bound.asked.some(
    (a) => a.device === device && a.group === groupId && a.id === requestId && a.closed === true
  );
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
    if (closedAsks.get(groupId)?.has(id) || closedDurably(groupId, requestId)) {
      return { refused: 'ask-already-closed' };
    }
    return {
      refused: askedByAnEarlierPage(groupId, requestId) ? 'ask-no-longer-held' : 'no-open-ask',
    };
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
    // THE FIRST FINISHED ANSWER ENDS THE DURABLE RECORD OF A JOIN AND CLOSES THAT OF A KEYED ASK: a
    // restarted page takes no second push (the push sets state no other answer may) and tells a
    // redelivered copy of a keyed answer from a forgery. This page keeps the
    // ask in memory for the one re-elected answerer it still allows.
    releaseDurable(groupId, id);
    open.closedBy.add(answerer);
    if (open.closedBy.size >= MAX_ANSWERERS_PER_ASK) {
      asks?.delete(id);
      noteClosed(groupId, id);
      wipe(open);
      if (asks?.size === 0) openAsks.delete(groupId);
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
 * Forgets every open ask this page holds and unbinds the durable records - the start of every
 * session ({@link startHistoryAskSession}), its end (`mlsHolder.ts`), and the tests. The records themselves stay in
 * `localStorage`: they are the account's, wiped with it (`accountLocalKeys.ts`).
 */
export function forgetHistoryAsks(): void {
  for (const asks of openAsks.values()) for (const open of asks.values()) wipe(open);
  openAsks.clear();
  closedAsks.clear();
  bound = null;
}

/**
 * Starts a session's asks for `account` on the device `device()` names: nothing held in memory (an
 * answer is opened only by the page that asked), a fresh page id, and the durable records read
 * ONCE, so an admission an earlier page of this device recorded is honoured and an answer to an
 * ask it made is told from a forgery. Unbound again when the session's MLS client is let go
 * (`mlsHolder.ts`), so nothing of an ended session is written back over a wipe.
 */
export function startHistoryAskSession(account: string, device: () => string): void {
  forgetHistoryAsks();
  bound = {
    account,
    device,
    page: crypto.randomUUID(),
    joins: readDurable(ACCOUNT_KEY.historyJoinAsks(account), isDurableJoin),
    asked: readDurable(ACCOUNT_KEY.historyAsksMade(account), isDurableAsk),
  };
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
