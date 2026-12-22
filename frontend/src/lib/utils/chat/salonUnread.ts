/**
 * The unread count of a salon, taken from the server and merged with what arrived live.
 *
 * WHY THE SERVER. A salon's `unreadCount` used to be a tally of what arrived while this device was
 * listening - never persisted (a salon's messages are not stored on the device) and fed only by the
 * live socket. So a reload, a cold start, a phone that was asleep, a socket that was down: every
 * badge read zero while the server's read mark for the member said the salon was unread. Measured
 * 2026-10-08 with ten communities: the reader's marks never moved and every badge vanished at the
 * first reload. The server holds both halves of the question (the member's mark and the rows), so
 * it answers (`GET /api/channels/unread-counts`) and this module merges the answer.
 *
 * THE MERGE IS A SUM, NOT A MAX, AND IT IS CLOCKED BY THE SERVER'S OWN CLOCK. The answer carries
 * `asOf`, the server's time when it counted. A message that landed live AFTER that instant is not in
 * the answer and is added; one before it is in the answer and is not added again. Both sides of the
 * comparison are the row's `createdAt` (`ChatMessage.serverTimestamp`), never the author's `sentAt`,
 * so no clock of a device enters it.
 *
 * A SALON OPENED WHILE THE ANSWER WAS IN FLIGHT IS LEFT ALONE. Its mark is on its way to the server
 * and the answer was counted before it landed, so applying the answer would put back the badge the
 * reader had just cleared. {@link beginUnreadReconcile} takes a token from a counter, and
 * {@link noteSalonOpened} stamps the same counter - an ORDER, not a duration, so there is no timer
 * to be wrong.
 */
import { SvelteSet } from 'svelte/reactivity';
import type { Conversation } from '$lib/types';
import { salonMarksDeliveredCount } from '$lib/utils/chat/salonReadMarkQueue';
import { Log } from '$lib/utils/Log';
import {
  noteTailLiveChange,
  noteTailStreamState,
  resetTailLedger,
} from '$lib/utils/chat/salonTailLedger.svelte';
import { wasSalonRowRemoved } from '$lib/utils/chat/salonRemovals';
import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
import { everyoneMentionOf, mentionsUser } from '$lib/notifications/conversationLevel';
import { publishUnreadCounts } from '$lib/mls-client/tabMessageSync';
import {
  countUnreadForUser,
  isUnreadForUser,
  readOrderKey,
  watermarkFor,
} from '$lib/utils/chat/readState';

/** A salon's conversation key is `channel_<uuid>`; kept local so this module stays pure. */
const isSalonKey = (key: string): boolean => key.startsWith('channel_');

/** What `GET /api/channels/unread-counts` answers. */
export interface SalonUnreadAnswer {
  asOf: number;
  counts: Record<string, number>;
  /** Raw channel ids of the salons the member set to `none`: counted for nothing, live included. */
  muted?: string[];
  /**
   * Raw channel ids of the salons the member set to `mentions`: the server counted only the rows
   * that name them, and the live tally counts only the arrivals that do (2026-12-08).
   */
  mentionsOnly?: string[];
  /**
   * The time (ms) of each countable salon's newest visible row, keyed by lowercase raw channel id.
   * Orders the home "Discussions" card; applied to a salon's `serverLastMessageAt`.
   */
  lastAt?: Record<string, number>;
  /**
   * The id of each countable salon's newest visible row, keyed like `lastAt`: the proof a stored
   * copy of that row is current. Absent from an older server: no stored copy is then proven.
   */
  lastId?: Record<string, string>;
}

/** A monotonic counter: every reconcile start and every salon opening takes the next value. */
let ticks = 0;
/** Bumped when the session ends: an answer asked under an earlier session belongs to nobody now. */
let generation = 0;
const openedAtTick = new Map<string, number>();
/**
 * The salons (raw channel ids) this member muted, as the server last said. A muted salon shows no
 * badge: the server leaves it out of the counts, and this set keeps the LIVE tally from raising what
 * the server's zero just cleared. Empty until the first answer - a salon is not muted until told.
 */
const mutedSalons = new SvelteSet<string>();
/**
 * The salons (raw channel ids) this member set to `mentions`, as the server last said or as chosen
 * here: only an arrival that names the member raises a badge there, the server's count following the
 * same rule. Empty until the first answer - a salon counts everything until told otherwise.
 */
const mentionsOnlySalons = new SvelteSet<string>();
/**
 * The tick at which a level was last noted HERE, per raw channel id. An answer asked before that
 * tick was counted before the change and must not undo it - the same ORDER as `openedAtTick`.
 */
const levelNotedAtTick = new Map<string, number>();
/**
 * The `asOf` of the last server count applied, 0 before the first one: the newest instant the
 * server's half of every badge on screen speaks for. See {@link communityUnreadUpTo}.
 */
let lastAppliedAsOf = 0;
/**
 * The `asOf` of the newest PER-SALON count applied, by conversation key. A per-salon answer speaks
 * for one salon only, so it must not raise {@link lastAppliedAsOf} (every badge's bound); it bounds
 * its own salon in {@link communityUnreadUpTo}.
 */
const salonAppliedAsOf = new Map<string, number>();

/** The newest server instant any applied count (batch or per-salon) speaks for, for one salon. */
function appliedAsOfFor(key: string): number {
  return Math.max(lastAppliedAsOf, salonAppliedAsOf.get(key) ?? 0);
}

/**
 * Whether a newer count of this salon was already applied than `asOf`: a PER-SALON answer applied
 * earlier is newer than a batch counted before it (the batch is skipped for that salon), and a
 * per-salon answer is stale against any newer applied count, batch or per-salon. Orders by the
 * server's own clock, so no timer is involved.
 */
function isSupersededFor(key: string, asOf: number, scoped: boolean): boolean {
  const applied = scoped ? appliedAsOfFor(key) : (salonAppliedAsOf.get(key) ?? 0);
  return applied > asOf;
}

/**
 * Replaces the muted set IN PLACE: the set is reactive (a `SvelteSet`), so the home card's
 * `$derived` re-runs when a salon is muted from another device or when the first answer lands - a
 * new Set object would be invisible to a reader that tracked the old one.
 */
function replaceMuted(next: Iterable<string>): void {
  replaceInPlace(mutedSalons, next);
}

/** The same in-place replacement for the `mentions` set. */
function replaceMentionsOnly(next: Iterable<string>): void {
  replaceInPlace(mentionsOnlySalons, next);
}

function replaceInPlace(set: SvelteSet<string>, next: Iterable<string>): void {
  const wanted = new Set(next);
  for (const id of set) if (!wanted.has(id)) set.delete(id);
  for (const id of wanted) set.add(id);
}

/** Records that the reader opened `conversationId` now, for the reconcile that may be in flight. */
export function noteSalonOpened(conversationId: string): void {
  if (!isSalonKey(conversationId)) return;
  openedAtTick.set(conversationId, ++ticks);
}

/** Starts a reconcile: the token a later {@link reconcileSalonUnread} is called with. */
export function beginUnreadReconcile(): number {
  return ++ticks;
}

/**
 * Forgets every stamp and orphans every request still in flight. Called when the session ends, and
 * by tests: an answer counted for the account that just left must not land on the next one's salons.
 */
export function resetSalonUnread(): void {
  ticks = 0;
  countsInFlight = null;
  uncountedAsks.clear();
  generation++;
  openedAtTick.clear();
  levelNotedAtTick.clear();
  replaceMuted([]);
  replaceMentionsOnly([]);
  lastAppliedAsOf = 0;
  salonAppliedAsOf.clear();
  editedLastIds.clear();
  resetTailLedger();
}

/** True when the member muted this salon (`channel_<uuid>` or the raw id): its arrivals raise no badge. */
export function isSalonMuted(conversationId: string): boolean {
  return mutedSalons.has(conversationId.replace(/^channel_/, '').toLowerCase());
}

/** True when the member set this salon to `mentions`: only an arrival naming them raises a badge. */
export function isSalonMentionsOnly(conversationId: string): boolean {
  return mentionsOnlySalons.has(conversationId.replace(/^channel_/, '').toLowerCase());
}

/**
 * Whether ONE arrival in this salon may raise its unread badge, under the member's level: nothing
 * at `none`, only a message that names them at `mentions`, everything otherwise. The live tally's
 * single question, so the two arrival paths and the reconcile cannot disagree.
 *
 * @param mentionsMe - whether the message names this member (`mentionsUser`, `@tous` included).
 */
export function salonArrivalCounts(conversationId: string, mentionsMe: boolean): boolean {
  if (isSalonMuted(conversationId)) return false;
  return !isSalonMentionsOnly(conversationId) || mentionsMe;
}

/**
 * Records a notification level the member just chose here, so the live tally follows at once
 * instead of at the next server answer. `none` mutes and `mentions` keeps only the arrivals that
 * name the member; the badge already on screen falls at the next count. Stamped with the next tick,
 * so an answer asked before it cannot undo it.
 */
export function noteSalonNotificationLevel(conversationId: string, level: string): void {
  const id = conversationId.replace(/^channel_/, '').toLowerCase();
  Log.d('UNREAD', `salon ${id}: level noted here as ${level}`);
  if (level === 'none') mutedSalons.add(id);
  else mutedSalons.delete(id);
  if (level === 'mentions') mentionsOnlySalons.add(id);
  else mentionsOnlySalons.delete(id);
  levelNotedAtTick.set(id, ++ticks);
}

/**
 * The muted set an answer leaves: the server's, except for every salon whose level was noted here
 * AFTER the answer was asked for (`token`) - that local choice is newer than what the server counted.
 */
function mergeMuted(answerMuted: readonly string[], token: number): Set<string> {
  return mergeNoted(answerMuted, token, mutedSalons);
}

/**
 * What ONE salon's answer says of its level: that salon's membership in the set, taken from the
 * answer, except when the level was noted here after the answer was asked. Every other salon of the
 * set is left as it is - a per-salon answer knows nothing of them.
 */
function applyScopedLevel(
  set: SvelteSet<string>,
  id: string,
  inAnswer: boolean,
  token: number
): void {
  if ((levelNotedAtTick.get(id) ?? 0) > token) {
    Log.d('UNREAD', `salon ${id}: level chosen after the count was asked - kept over the answer`);
    return;
  }
  if (inAnswer) set.add(id);
  else set.delete(id);
}

/** {@link mergeMuted} for the `mentions` set. */
function mergeMentionsOnly(answerIds: readonly string[], token: number): Set<string> {
  return mergeNoted(answerIds, token, mentionsOnlySalons);
}

function mergeNoted(
  answerIds: readonly string[],
  token: number,
  current: ReadonlySet<string>
): Set<string> {
  const next = new Set(answerIds);
  for (const [id, tick] of levelNotedAtTick) {
    if (tick <= token) continue;
    Log.d('UNREAD', `salon ${id}: level chosen after the counts were asked - kept over the answer`);
    if (current.has(id)) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** Reads the wire answer defensively: a shape nobody recognises is reported, never half-applied. */
export function parseSalonUnreadAnswer(raw: unknown): SalonUnreadAnswer | null {
  if (!raw || typeof raw !== 'object') return null;
  const { asOf, counts } = raw as { asOf?: unknown; counts?: unknown };
  if (typeof asOf !== 'number' || !Number.isFinite(asOf) || !counts || typeof counts !== 'object') {
    return null;
  }
  const clean: Record<string, number> = {};
  for (const [id, n] of Object.entries(counts as Record<string, unknown>)) {
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) clean[id.toLowerCase()] = n;
  }
  // An older server sends no `muted`: nothing is muted then, which is what it counted too.
  const muted = Array.isArray((raw as { muted?: unknown }).muted)
    ? ((raw as { muted: unknown[] }).muted.filter((id) => typeof id === 'string') as string[]).map(
        (id) => id.toLowerCase()
      )
    : [];
  // An older server sends no `lastAt`: no salon has a server-known activity then, and the home card
  // lists the salons whose rows this device holds, nothing invented.
  const lastAt: Record<string, number> = {};
  const rawLast = (raw as { lastAt?: unknown }).lastAt;
  if (rawLast && typeof rawLast === 'object') {
    for (const [id, at] of Object.entries(rawLast as Record<string, unknown>)) {
      if (typeof at === 'number' && Number.isFinite(at) && at > 0) lastAt[id.toLowerCase()] = at;
    }
  }
  const lastId: Record<string, string> = {};
  const rawId = (raw as { lastId?: unknown }).lastId;
  if (rawId && typeof rawId === 'object') {
    for (const [id, row] of Object.entries(rawId as Record<string, unknown>)) {
      if (typeof row === 'string' && row) lastId[id.toLowerCase()] = row;
    }
  }
  // An older server sends no `mentionsOnly`: it counted every row of such a salon, so none is
  // narrowed here either.
  const mentionsOnly = Array.isArray((raw as { mentionsOnly?: unknown }).mentionsOnly)
    ? (
        (raw as { mentionsOnly: unknown[] }).mentionsOnly.filter(
          (id) => typeof id === 'string'
        ) as string[]
      ).map((id) => id.toLowerCase())
    : [];
  return { asOf, counts: clean, muted, mentionsOnly, lastAt, lastId };
}

/**
 * Writes the server's newest-row time of every salon onto its conversation's `serverLastMessageAt`,
 * the field every list orders by (`conversationRecency`). Raised only, never lowered: a row that
 * arrived live after the server answered is newer than the answer. Applies to the open salon too -
 * unlike the counts, the time is a fact no reader gesture can make stale.
 *
 * @returns the keys whose time moved, for logging.
 */
export function applySalonLastActivity<C extends { serverLastMessageAt?: number }>(
  conversations: Map<string, C>,
  lastAt: Record<string, number> | undefined
): string[] {
  const moved: string[] = [];
  if (!lastAt) return moved;
  for (const [key, convo] of conversations.entries()) {
    if (!isSalonKey(key)) continue;
    const at = lastAt[key.replace(/^channel_/, '').toLowerCase()];
    if (at === undefined || at <= (convo.serverLastMessageAt ?? 0)) continue;
    conversations.set(key, { ...convo, serverLastMessageAt: at } as C);
    moved.push(key);
  }
  return moved;
}

/**
 * WHETHER THE LIVE STREAM IS UP, as the layer holding the socket last said (`noteSalonStreamState`),
 * and how many times it went down. A last-message proof (`lastId`) is TRUSTED only when its answer
 * was asked while the stream was up AND the stream did not drop before it landed: a delete or edit
 * made between that answer and the first connect, or during a gap, reaches this device by no path.
 * An answer asked without the stream is applied for everything else; the proof waits for the answer
 * that the stream coming up asks for. A flag and a counter, no clock. Starts down: nothing is proven
 * before the stream is known to be up.
 */
let streamUp = false;
let streamDrops = 0;

/**
 * Records the live stream coming up or going down. Called by the layer holding the socket on every
 * reading, the first one included.
 */
export function noteSalonStreamState(up: boolean): void {
  if (!up) streamDrops++;
  if (up !== streamUp)
    Log.d('UNREAD', `live stream ${up ? 'up' : 'down'} - last-message proofs follow it`);
  streamUp = up;
  noteTailStreamState(up);
}

/**
 * The salon rows edited live this session: an answer counted before the edit still names the row as
 * current, and its stored copy holds the text from before. Same shape as the removals ledger, kept
 * apart because an edit is NOT a removal (pages in hand must keep the row). Bounded by the edits one
 * session sees; cleared with the session.
 */
const editedLastIds = new Set<string>();

/**
 * Withdraws the proof of a salon's last message because that message just changed live: it was
 * removed (`removed`) or edited, so a stored copy can no longer stand for it. Clears
 * `serverLastMessageId` only when it names `messageId`; an edit is also noted so a stale answer
 * cannot re-apply the id.
 *
 * @returns whether the proof was withdrawn.
 */
export function withdrawSalonLastMessageProof<C extends { serverLastMessageId?: string }>(
  conversations: Map<string, C>,
  key: string,
  messageId: string,
  why: 'removed' | 'edited'
): boolean {
  if (why === 'edited' && messageId) editedLastIds.add(messageId);
  // The fetched line of the same salon (salonTailLedger) follows the same events.
  noteTailLiveChange(key, messageId);
  const convo = conversations.get(key);
  if (
    !convo ||
    convo.serverLastMessageId === undefined ||
    convo.serverLastMessageId !== messageId
  ) {
    return false;
  }
  const { serverLastMessageId: _gone, ...rest } = convo;
  conversations.set(key, rest as C);
  Log.d('UNREAD', `salon ${key.slice(0, 16)} last-message proof withdrawn: row ${why}`);
  return true;
}

/**
 * Withdraws EVERY salon's proof of its last message: the live stream is down, so a delete or an edit
 * made meanwhile reaches this device by no path. Nothing is proven again until the next answer
 * (`reconcileSalonUnreadFromServer`, run when the stream returns) - no timer.
 *
 * @returns how many salons lost their proof.
 */
export function withdrawAllSalonLastMessageProofs<C extends { serverLastMessageId?: string }>(
  conversations: Map<string, C>
): number {
  let n = 0;
  for (const [key, convo] of conversations.entries()) {
    if (!isSalonKey(key) || convo.serverLastMessageId === undefined) continue;
    const { serverLastMessageId: _gone, ...rest } = convo;
    conversations.set(key, rest as C);
    n++;
  }
  if (n > 0) Log.d('UNREAD', `live stream lost: ${n} salon last-message proof(s) withdrawn`);
  noteTailStreamState(false);
  return n;
}

/**
 * Applies the server's newest-row ids (`lastId`) to the salon conversations: the proof the home card
 * needs before it draws a stored row as a preview. A salon the answer does not name has no proven
 * last message (an empty salon, or an older server), so its id is CLEARED. An id this session saw
 * removed live is never applied: an answer counted before the removal must not bring it back.
 *
 * @returns the keys whose id changed, for logging.
 */
export function applySalonLastMessageIds<C extends { serverLastMessageId?: string }>(
  conversations: Map<string, C>,
  lastId: Record<string, string> | undefined,
  only?: string,
  skip?: (key: string) => boolean
): string[] {
  const changed: string[] = [];
  if (!lastId) return changed;
  for (const [key, convo] of conversations.entries()) {
    if (!isSalonKey(key)) continue;
    if (only && key !== only) continue;
    if (skip?.(key)) continue;
    const proposed = lastId[key.replace(/^channel_/, '').toLowerCase()];
    const next =
      proposed && !wasSalonRowRemoved(proposed) && !editedLastIds.has(proposed)
        ? proposed
        : undefined;
    if (next === convo.serverLastMessageId) continue;
    const { serverLastMessageId: _old, ...rest } = convo;
    conversations.set(key, (next ? { ...rest, serverLastMessageId: next } : rest) as C);
    changed.push(key);
  }
  return changed;
}

/**
 * Sets every salon conversation's unread count to the server's count plus the messages that arrived
 * live after the server counted.
 *
 * Nothing else about a conversation is touched, and the open salon is skipped: the reader is
 * looking at it and the receipt effect owns its count.
 *
 * @param token what {@link beginUnreadReconcile} returned BEFORE the request was made.
 * @returns the keys whose count changed, for logging.
 */
export function reconcileSalonUnread(
  conversations: Map<string, Conversation>,
  answer: SalonUnreadAnswer,
  selectedId: string | null,
  userId: string,
  token: number,
  only?: string
): string[] {
  const me = userId.toLowerCase();
  const changed: string[] = [];
  if (only) {
    // ONE salon's answer: only that salon's level and count are applied, never the rest's.
    const id = only.replace(/^channel_/, '').toLowerCase();
    if (isSupersededFor(only, answer.asOf, true)) {
      Log.d('UNREAD', `salon ${id}: a newer count was already applied - this answer is stale`);
      return changed;
    }
    if (!conversations.has(only))
      Log.d('UNREAD', `salon ${id}: no conversation held here - nothing to apply`);
    applyScopedLevel(mutedSalons, id, (answer.muted ?? []).includes(id), token);
    applyScopedLevel(mentionsOnlySalons, id, (answer.mentionsOnly ?? []).includes(id), token);
  } else {
    // A salon already counted by a per-salon answer NEWER than this batch keeps its level too.
    const newer = [...salonAppliedAsOf.keys()].filter((k) =>
      isSupersededFor(k, answer.asOf, false)
    );
    const keepLevels = (next: Set<string>, current: ReadonlySet<string>) => {
      for (const k of newer) {
        const id = k.replace(/^channel_/, '').toLowerCase();
        if (current.has(id)) next.add(id);
        else next.delete(id);
      }
      return next;
    };
    replaceMuted(keepLevels(mergeMuted(answer.muted ?? [], token), mutedSalons));
    replaceMentionsOnly(
      keepLevels(mergeMentionsOnly(answer.mentionsOnly ?? [], token), mentionsOnlySalons)
    );
  }
  // The server answered: a salon level read that failed may be asked again (one warning per episode).
  notificationPreferences.forgetChannelReadFailures();
  for (const [key, convo] of conversations.entries()) {
    if (!isSalonKey(key) || key === selectedId) continue;
    if (only && key !== only) continue;
    if (!only && isSupersededFor(key, answer.asOf, false)) {
      Log.d(
        'UNREAD',
        `salon ${key.slice(0, 16)}: a newer per-salon count was applied - the older batch skips it`
      );
      continue;
    }
    if ((openedAtTick.get(key) ?? 0) > token) continue;
    if (isSalonMuted(key)) {
      if ((convo.unreadCount ?? 0) === 0) continue;
      conversations.set(key, { ...convo, unreadCount: 0 });
      changed.push(key);
      continue;
    }
    const counted = answer.counts[key.replace(/^channel_/, '').toLowerCase()] ?? 0;
    const watermark = watermarkFor(convo.readWatermarks, me);
    let after = 0;
    for (const m of convo.messages) {
      if (
        m.serverTimestamp !== undefined &&
        m.serverTimestamp > answer.asOf &&
        isUnreadForUser(m, watermark) &&
        salonArrivalCounts(
          key,
          mentionsUser(m.content, userId, everyoneMentionOf(true, m.everyoneVouched === true))
        )
      ) {
        after++;
      }
    }
    const next = counted + after;
    if ((convo.unreadCount ?? 0) === next) continue;
    conversations.set(key, { ...convo, unreadCount: next });
    changed.push(key);
  }
  return changed;
}

/**
 * The ONE `unread-counts` request on the wire, shared while it is in flight (a cold start sent it
 * twice: the community load and the live stream coming back). Keyed by the session generation so an
 * answer asked under an ended session is never handed to the next one. The entry lives exactly as
 * long as the request - no clock; a failure rejects every joiner and is not remembered.
 */
let countsInFlight: {
  generation: number;
  deliveredAtStart: number;
  promise: Promise<unknown>;
  /** The stream state when the request was SENT: a joiner inherits it, never its own (see below). */
  streamUpAtSend: boolean;
  dropsAtSend: number;
} | null = null;

/** The one request on the wire and the stream state it was sent under. */
interface CountsRequest {
  promise: Promise<unknown>;
  streamUpAtSend: boolean;
  dropsAtSend: number;
}

function countsRequest(
  fetchCounts: () => Promise<unknown>,
  startedIn: number,
  mayJoin: boolean,
  opts: { reason: string; log: (message: string) => void },
  scoped: boolean
): CountsRequest {
  if (scoped) {
    // A per-salon request is its own: it never joins the batch on the wire nor offers itself to one
    // (its answer speaks for one salon). Coalescing for one salon is the caller's ledger.
    return {
      promise: Promise.resolve().then(fetchCounts),
      streamUpAtSend: streamUp,
      dropsAtSend: streamDrops,
    };
  }
  // A request on the wire may be joined only if no salon mark reached the server after it was sent -
  // whoever delivered it (another caller's flush may still be running). A mark still owed at this
  // caller's own flush was resent by it, so a joiner owing nothing saw every earlier mark delivered
  // and the counter is the only thing left to compare. Otherwise the answer predates a mark and
  // would re-raise the badge that mark cleared.
  if (
    mayJoin &&
    countsInFlight &&
    countsInFlight.generation === startedIn &&
    countsInFlight.deliveredAtStart === salonMarksDeliveredCount()
  ) {
    opts.log(`[UNREAD] ${opts.reason}: joined the counts request already in flight`);
    return countsInFlight;
  }
  const entry = {
    generation: startedIn,
    deliveredAtStart: salonMarksDeliveredCount(),
    promise: Promise.resolve().then(fetchCounts),
    streamUpAtSend: streamUp,
    dropsAtSend: streamDrops,
  };
  countsInFlight = entry;
  const release = () => {
    if (countsInFlight === entry) countsInFlight = null;
  };
  entry.promise.then(release, release);
  return entry;
}

/**
 * Asks the server for the counts and applies them - the one entry both callers (the community load
 * and the socket coming back) go through. A failure is a warning and leaves every count as it was:
 * a count that could not be refreshed is stale, not wrong, and the next occasion asks again.
 */
export async function reconcileSalonUnreadFromServer(opts: {
  conversations: Map<string, Conversation>;
  selectedId: string | null;
  userId: string;
  fetchCounts: () => Promise<unknown>;
  /**
   * Runs BEFORE the counts are asked for: the server counts against the marks it holds, so marks
   * this device still owes must reach it first or the answer re-raises the badge just cleared.
   * Its own failure is already reported by the flush and never blocks the counts.
   */
  settleOwedMarks?: () => Promise<number>;
  log: (message: string) => void;
  /** Where the counts were asked for, for the one line this leaves. */
  reason: string;
  /**
   * False when the answer must count something that reached this device JUST NOW: a request
   * already on the wire may have been counted before that row existed, so it is never joined.
   * Default true.
   */
  joinInFlight?: boolean;
  /**
   * ONE salon (its conversation key, `channel_<uuid>`): `fetchCounts` read that salon alone, so
   * only its count, level, activity time and last-message proof are applied. Absent for the batch.
   */
  only?: string;
}): Promise<void> {
  // NOTHING OWED = THE REQUEST ALREADY ON THE WIRE IS AS FRESH AS OURS. Only a flush that delivered
  // no mark (or no flush at all) lets this caller join; one that delivered marks asks for itself,
  // because the request in flight was sent before those marks reached the server.
  let nothingOwed = true;
  if (opts.settleOwedMarks) {
    try {
      const delivered = await opts.settleOwedMarks();
      nothingOwed = delivered === 0;
    } catch (e) {
      nothingOwed = false;
      console.warn(`[UNREAD] ${opts.reason}: owed read marks not settled: ${String(e)}`);
    }
  }
  const token = beginUnreadReconcile();
  const startedIn = generation;
  try {
    // THE TRUST BELONGS TO THE REQUEST, NOT TO ITS CALLER: a caller that joins a request sent while
    // the stream was down must not trust its answer because the stream is up by now.
    const request = countsRequest(
      opts.fetchCounts,
      startedIn,
      nothingOwed && opts.joinInFlight !== false,
      opts,
      !!opts.only
    );
    const raw = await request.promise;
    if (startedIn !== generation) {
      opts.log(
        `[UNREAD] ${opts.reason}: the session ended while the counts were in flight - dropped`
      );
      return;
    }
    const answer = parseSalonUnreadAnswer(raw);
    if (!answer) {
      console.warn(
        `[UNREAD] ${opts.reason}: the server answered a shape nobody recognises - counts left as they were`
      );
      return;
    }
    if (opts.only && isSupersededFor(opts.only, answer.asOf, true)) {
      opts.log(
        `[UNREAD] ${opts.reason}: a newer count of this salon was already applied - this answer is stale and dropped`
      );
      return;
    }
    const changed = reconcileSalonUnread(
      opts.conversations,
      answer,
      opts.selectedId,
      opts.userId,
      token,
      opts.only
    );
    if (opts.only) {
      salonAppliedAsOf.set(opts.only, Math.max(salonAppliedAsOf.get(opts.only) ?? 0, answer.asOf));
    } else {
      lastAppliedAsOf = Math.max(lastAppliedAsOf, answer.asOf);
    }
    const activityMoved = applySalonLastActivity(opts.conversations, answer.lastAt);
    const proofTrusted = request.streamUpAtSend && streamUp && request.dropsAtSend === streamDrops;
    if (!proofTrusted) {
      opts.log(
        `[UNREAD] ${opts.reason}: the live stream was not up for the whole request - last-message proofs left unproven`
      );
    }
    const idsMoved = proofTrusted
      ? applySalonLastMessageIds(
          opts.conversations,
          answer.lastId,
          opts.only,
          opts.only ? undefined : (key) => isSupersededFor(key, answer.asOf, false)
        )
      : [];
    if (idsMoved.length > 0) Log.d('UNREAD', `${idsMoved.length} salon last-message id(s) moved`);
    const movedAt = Object.fromEntries(
      activityMoved.map((key) => [
        key.replace(/^channel_/, '').toLowerCase(),
        opts.conversations.get(key)?.serverLastMessageAt ?? 0,
      ])
    );
    // A follower tab of this browser asks no server for these counts on a reconnect or a clear made
    // on another device - it has no socket to learn of either - so the leader hands it what moved.
    // Each count travels with this tab's OWN mark of the salon as it applied it: a follower that read
    // the salon after this answer was counted holds a newer mark, and keeps its own count.
    const me = opts.userId.toLowerCase();
    publishUnreadCounts(
      Object.fromEntries(
        changed.map((key) => {
          const convo = opts.conversations.get(key);
          return [
            key,
            { count: convo?.unreadCount ?? 0, mark: watermarkFor(convo?.readWatermarks, me) },
          ];
        })
      ),
      movedAt
    );
    opts.log(
      `[UNREAD] ${opts.reason}: ${Object.keys(answer.counts).length} salon(s) unread on the server, ${changed.length} count(s) and ${activityMoved.length} activity time(s) moved here`
    );
  } catch (e) {
    console.warn(
      `[UNREAD] ${opts.reason}: counts not refreshed - badges may be stale until the next load: ${String(e)}`
    );
  }
}

/**
 * The counts request owed to live salon messages this device could not open, while one runs.
 * `owed` is set by an arrival that lands DURING the run: that run's request may have been counted
 * before the arrival's row existed, so exactly one more follows it. A flag and a loop, not a timer.
 */
const uncountedAsks = new Map<string, { generation: number; owed: boolean; done: Promise<void> }>();

/**
 * A live salon message reached this device and could not be counted here - its frame could not be
 * opened (a salon granted, or a community joined, before the seed of its first messages landed) -
 * so its badge is taken from the server's count, which holds the row (`ask`, a reconcile that never
 * joins an older request).
 *
 * WHY NOT A LOCAL +1. The frame names its author and `silent`, but a local tally of rows nobody can
 * show yet needs its own ledger to survive a re-delivered frame and the repair's history load, and
 * the server's count already IS that ledger (`listUnreadCounts`: not silent, not own, newer than the
 * mark). One question, the same answer a reload would give, and nothing to reconcile afterwards.
 *
 * A burst of such frames costs at most two requests: the one running, and one after it for every
 * arrival it may have missed. Resolves when the counts that cover this arrival are applied.
 */
export function noteUncountedSalonArrival(
  channelId: string,
  ask: () => Promise<void>,
  log: (message: string) => void
): Promise<void> {
  // One ledger PER SALON: each ask reads that salon alone, so a burst in one salon is two requests at
  // most and an arrival in another salon never borrows the first one's answer.
  const running = uncountedAsks.get(channelId);
  if (running && running.generation === generation) {
    running.owed = true;
    log(
      `[UNREAD] salon ${channelId.slice(0, 8)}: an uncounted arrival during a counts request - one more is owed after it`
    );
    return running.done;
  }
  const state = { generation, owed: false, done: Promise.resolve() };
  uncountedAsks.set(channelId, state);
  state.done = (async () => {
    try {
      do {
        state.owed = false;
        await ask();
      } while (state.owed && state.generation === generation);
    } finally {
      if (uncountedAsks.get(channelId) === state) uncountedAsks.delete(channelId);
    }
  })();
  return state.done;
}

/**
 * The newest instant the badges of `salonKeys` speak for, on the SERVER's clock: what "Marquer tout
 * comme lu" may clear up to, and nothing later.
 *
 * A badge is the server's count (taken at {@link lastAppliedAsOf}) plus the messages that landed
 * live, each dated by its row's `createdAt` - which a salon row's `timestamp` is on every client
 * path (`readOrderKey`). So the later of the two covers every message the reader was SHOWN a count
 * for, and a message created after it - posted while the menu was open, or in flight - stays unread.
 * No device clock enters it: `Date.now()` here would clear messages the screen never counted.
 *
 * @returns 0 when nothing was ever counted for these salons - there is nothing to clear.
 */
export function communityUnreadUpTo(
  conversations: Map<string, Conversation>,
  salonKeys: readonly string[]
): number {
  // THE SERVER HALF IS THE OLDEST instant any of these salons' badge speaks for: a per-salon count
  // newer than the batch speaks for its own salon only, and clearing another salon up to it would
  // clear rows that salon's badge never counted.
  let upTo = salonKeys.length === 0 ? lastAppliedAsOf : Infinity;
  for (const key of salonKeys) upTo = Math.min(upTo, appliedAsOfFor(key));
  for (const key of salonKeys) {
    for (const m of conversations.get(key)?.messages ?? []) {
      upTo = Math.max(upTo, readOrderKey(m));
    }
  }
  return upTo;
}

/**
 * Empties the badges of `salonKeys` up to `upTo` on this device, at once, before the server answers.
 *
 * The count only FALLS, exactly like `withOwnReadAdvanced`: it becomes the smaller of what it
 * was and the held messages still unread past `upTo` (and past the reader's own watermark). The
 * watermark itself is NOT moved - it is the reader's "Lu par" receipt, and clearing a badge from a
 * menu is not reading (see `clearWorkspaceUnread` on the server).
 *
 * @returns the keys whose count changed, for the log line.
 */
export function clearSalonUnreadLocally(
  conversations: Map<string, Conversation>,
  salonKeys: readonly string[],
  upTo: number,
  userId: string
): string[] {
  const me = userId.toLowerCase();
  const changed: string[] = [];
  for (const key of salonKeys) {
    if (!isSalonKey(key)) continue;
    const convo = conversations.get(key);
    if (!convo) continue;
    const held = convo.unreadCount ?? 0;
    const floor = Math.max(watermarkFor(convo.readWatermarks, me), upTo);
    const next = Math.min(held, countUnreadForUser(convo.messages, floor));
    if (next === held) continue;
    conversations.set(key, { ...convo, unreadCount: next });
    changed.push(key);
  }
  return changed;
}
