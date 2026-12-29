import type { MessageReaction } from '$lib/types';
import type { StoredMessage } from '$lib/db';
import { isWithinHistoryRange } from './historyWindow';
import type { ExclusionWindow } from '$lib/mls-client/mlsDeliveryApi';
import { withholdReason } from './historyEntitlement';

/**
 * One short string standing for everything two devices must agree on about a conversation, so that
 * agreeing costs one frame instead of a digest exchange.
 *
 * The reconciliation on connect asks a single question - *do we hold the same thing?* - and the
 * common answer is yes. A digest describes a store in proportion to its size; this describes it in
 * 16 characters, and only when the two differ is the digest worth exchanging at all.
 *
 * **What it covers, and why exactly that.**
 *
 * - **The id set**, because that is what "the same messages" means; and
 * - **the mutation state of each message** - deleted, edited (by when), reacted to (by whom, with
 *   what, when, still standing or taken back). Ids alone would let two devices agree that a message
 *   exists while disagreeing about whether it was deleted, and BOTH would then call themselves
 *   complete. The state key exists to be believed, so it has to cover everything a peer could
 *   repair.
 * - **Never the content.** A deleted message keeps its id and loses its text, and the two devices
 *   must still recognise their agreement about it. Hashing content would make a purge look like a
 *   difference for ever - and it would put message text through a function whose output travels.
 *
 * **What it deliberately leaves out.** The read watermarks and the conversation floor are merged as
 * `max` and ride on every bundle; they converge through the shared log, which the reconciliation
 * runs AFTER draining. Putting them in the key would make a difference in read state - the most
 * frequently changing thing in a conversation - trigger a digest exchange that repairs messages
 * nobody was missing.
 *
 * **Why a `max`-free, order-free combine.** The contributions are XOR-folded, so the key does not
 * depend on the order messages are walked in and cannot depend on a sort two devices might do
 * differently - the mistake `compareIds` exists to prevent in the manifest. It also means a future
 * incremental version can maintain the fold across writes, XOR-ing a message out and its new state
 * in, without walking the window at all.
 *
 * @see docs/wiki/protocols/history-reconciliation.md#completeness-is-asked-from-the-requesters-side
 */

/**
 * How many unentitled windows a probe may carry. A device with more has been removed and re-added
 * more often than any real conversation sees; it states none, and the digest path answers as before.
 */
export const UNENTITLED_WINDOWS_MAX = 16;

/** The wire form of a window list: `[from, until|null]` pairs, as the probe carries it. */
export function encodeUnentitledWindows(
  windows: readonly ExclusionWindow[]
): Array<[number, number | null]> | null {
  if (windows.length === 0) return [];
  if (windows.length > UNENTITLED_WINDOWS_MAX) {
    console.warn(
      `[HISTORY_STATE] ${windows.length} unentitled windows exceed ${UNENTITLED_WINDOWS_MAX} - none stated, the digest path answers as before`
    );
    return null;
  }
  return windows.map((w) => [w.from, w.until]);
}

/**
 * Reads the windows a peer stated off a `history_state` frame. Anything that is not a short list of
 * `[from, until|null]` finite pairs is read as NONE (said once), which is what every older build
 * sends: the responder then compares over everything, exactly as before.
 */
export function parseUnentitledWindows(raw: unknown): ExclusionWindow[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > UNENTITLED_WINDOWS_MAX) {
    console.warn('[HISTORY_STATE] unentitled windows malformed or too many - read as none');
    return [];
  }
  const out: ExclusionWindow[] = [];
  for (const pair of raw) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      console.warn('[HISTORY_STATE] unentitled window malformed - the whole list read as none');
      return [];
    }
    const [from, until] = pair as [unknown, unknown];
    const ok =
      typeof from === 'number' &&
      Number.isFinite(from) &&
      from >= 0 &&
      (until === null || (typeof until === 'number' && Number.isFinite(until) && until > from));
    if (!ok) {
      console.warn('[HISTORY_STATE] unentitled window malformed - the whole list read as none');
      return [];
    }
    out.push({ from, until: until as number | null });
  }
  return out;
}

/** A stable identity of a window list, for the cache: the same windows, the same string. */
function windowsSignature(windows: readonly ExclusionWindow[]): string {
  return windows.map((w) => `${w.from}-${w.until ?? ''}`).join(',');
}

/** Hex characters of the key, i.e. 64 bits. See {@link historyStateKey} for why that is enough. */
const STATE_KEY_HEX_CHARS = 16;

/**
 * The canonical form of one reaction: the pair it belongs to, when it last changed, and whether it
 * currently stands.
 *
 * `at` defaults to 0 and `removed` to false for the same reason the type declares them optional - a
 * bare `{emoji, userId}` is a placement of unknown age, which is what it was before those fields
 * existed. Two devices reading the same stored reaction must produce the same string, so every
 * absent field has to have a written-down default rather than an incidental one.
 */
function canonicalReaction(r: MessageReaction): string {
  return `${r.userId?.toLowerCase() ?? ''}\x01${r.emoji ?? ''}\x01${r.at ?? 0}\x01${r.removed ? 1 : 0}`;
}

/**
 * The canonical form of one message's reconcilable state.
 *
 * Reactions are SORTED here, and that is the one place order matters: they are a set, stored as an
 * array, and two devices that received the same two reactions in opposite orders hold the same
 * state. Sorting is by the canonical string itself, which is ASCII-comparable by construction, so
 * no locale can enter into it (`localeCompare` would make two devices in different locales disagree
 * for ever - the manifest carries the same warning for the same reason).
 */
export function canonicalMessageState(m: StoredMessage): string {
  const reactions = (m.reactions ?? []).map(canonicalReaction).sort();
  return [
    m.id,
    m.isDeleted ? 1 : 0,
    // The edit's OWN timestamp, not the flag: two different edits of the same message are two
    // different states, and `isEdited` alone cannot tell them apart. A message edited by a client
    // too old to send the time contributes its flag and no time, which is what it actually knows.
    m.isEdited ? (m.editedAt ?? 1) : 0,
    reactions.join('\x02'),
  ].join('\x03');
}

/**
 * Folds one message's digest into the accumulator.
 *
 * XOR is commutative and associative, which is what makes the key independent of walk order. It is
 * NOT idempotent - a message folded in twice cancels itself out entirely - which is exactly why the
 * caller deduplicates by id before folding, and why that guard is not optional tidiness.
 */
function xorInto(acc: Uint8Array, digest: Uint8Array): void {
  for (let i = 0; i < acc.length; i++) acc[i] ^= digest[i];
}

/**
 * The state key of `messages`, restricted to what falls at or after `since` and outside `unentitled`,
 * the spans the asker was not entitled to (docs/wiki/protocols/history-reconciliation.md, "The
 * entitlement floor").
 *
 * `since` is the asker's stated window and both sides must compute over the SAME one, which is why
 * it is a parameter here rather than derived: a key computed over a boundary the peer did not name
 * answers a question the peer did not ask. `deviceWindowStart` rounds that boundary to the day so
 * two devices connecting the same day can produce comparable keys at all.
 *
 * An empty selection has a key of its own (all zeroes) rather than being an absent value: "I hold
 * nothing in this window" is an answer, and a peer holding nothing either must be able to match it.
 *
 * 64 bits, like the manifest's slice fingerprints and for the same reason: a collision here declares
 * two conversations identical when they are not, and the messages in the difference are lost
 * silently. One in 10^19 against the handful of comparisons a device makes per connect.
 */
/**
 * THE ONE SELECTION a state key and its logged inputs are both made from: each id once, inside the
 * window, outside the spans the asker was not entitled to. Shared so the counts a log line states
 * cannot drift from the key they sit beside.
 *
 * A store should not hold the same id twice, but a key that trusts that is a key which can differ
 * from a peer's for a reason neither device is able to see. A message in a span the ASKER was not
 * entitled to is not part of what the two must agree on: the answerer withholds it by policy, so
 * counting it makes the keys differ for ever (`withholdReason`, over the SAME windows, the asker's).
 */
function* messagesCounted(
  messages: readonly StoredMessage[],
  since: number,
  unentitled: readonly ExclusionWindow[]
): Generator<StoredMessage> {
  const seen = new Set<string>();
  for (const m of messages) {
    const id = m.id?.trim();
    if (!id || seen.has(id)) continue;
    if (!isWithinHistoryRange(Number(m.timestamp), since)) continue;
    if (withholdReason(m, unentitled) !== null) continue;
    seen.add(id);
    yield m;
  }
}

export async function historyStateKey(
  messages: readonly StoredMessage[],
  since: number = 0,
  unentitled: readonly ExclusionWindow[] = []
): Promise<string> {
  const acc = new Uint8Array(STATE_KEY_HEX_CHARS / 2);
  for (const m of messagesCounted(messages, since, unentitled)) {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(canonicalMessageState(m))
    );
    xorInto(acc, new Uint8Array(digest, 0, acc.length));
  }
  return [...acc].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Reads a state key off a frame a peer sent us, or `null` for anything that is not one. */
export function parseHistoryStateKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return key.length === STATE_KEY_HEX_CHARS && /^[0-9a-f]+$/.test(key) ? key : null;
}

// ---------------------------------------------------------------------------
// The cache
//
// WHAT IT PROTECTS AGAINST IS THE WALK, not the frames. Computing a key reads and decrypts the
// whole window, which on a five-year store is the same order of work as the post-ingest freeze this
// rework exists to remove - and the reconciliation asks for one on EVERY connect of EVERY group,
// where the mechanism it replaces read the store only for the few groups carrying a marker. Without
// this, connect cost grows with retention.
//
// The fast path is what makes it worth having on both sides: two devices that agree exchange one
// small frame and neither one opens its store.
//
// INVALIDATION IS CONSERVATIVE IN THE ONLY DIRECTION THAT IS SAFE. A stale key claiming agreement
// loses messages, silently and permanently; an over-eager invalidation costs one walk. So every
// write path drops the entry, including the ones that cannot say which conversation they touched -
// those drop everything. See `IStorage`, where the rule is stated for the next method added.
// ---------------------------------------------------------------------------

/** The last key computed for a conversation, the window it was computed over, and its inputs. */
const cache = new Map<string, { since: number; windows: string; key: string; inputs: string }>();

/**
 * The counts a state key was folded from, as one log fragment: how many messages counted, and how
 * many of them are deleted, edited, or carry reactions (and how many reactions stand or were taken
 * back).
 *
 * WHY IT EXISTS (owner web log 1.8.3: `Keys differ` 96 times, 62 of them ending in "identical
 * stores"). The key folds in the MUTATION state of every message while the digest diff compares ids,
 * so two stores can differ for ever without the diff finding anything. Each side logs these counts
 * on the exchange, and putting the two lines side by side names the input that differs without
 * guessing. Counts only: never an id, a text or a user (the log leaves the device).
 */
export function summarizeStateKeyInputs(
  messages: readonly StoredMessage[],
  since: number = 0,
  unentitled: readonly ExclusionWindow[] = []
): string {
  let counted = 0;
  let deleted = 0;
  let edited = 0;
  let withReactions = 0;
  let standing = 0;
  let removed = 0;
  for (const m of messagesCounted(messages, since, unentitled)) {
    counted++;
    if (m.isDeleted) deleted++;
    if (m.isEdited) edited++;
    const reactions = m.reactions ?? [];
    if (reactions.length > 0) withReactions++;
    for (const r of reactions) {
      if (r.removed) removed++;
      else standing++;
    }
  }
  return `n=${counted} deleted=${deleted} edited=${edited} reacted=${withReactions} (standing ${standing}, removed ${removed}) windows=${unentitled.length}`;
}

/**
 * The state key for `groupId`, reading the store only when there is nothing usable cached.
 *
 * `since` is part of the identity of a cached entry, not a detail of it: a key computed over a
 * different window answers a different question, and `deviceWindowStart` moves the boundary once a
 * day. A day boundary therefore costs one walk per conversation, which is the point of rounding it.
 *
 * @param loadMessages Reads the window from the store. Called ONLY on a miss, and returning `null`
 *                     (an unreadable store) yields `null` rather than a key: a store we could not
 *                     open is not a store we may describe.
 */
export async function cachedHistoryStateKey(
  groupId: string,
  since: number,
  loadMessages: () => Promise<readonly StoredMessage[] | null>,
  unentitled: readonly ExclusionWindow[] = []
): Promise<string | null> {
  return (
    (await cachedHistoryStateKeyWithInputs(groupId, since, loadMessages, unentitled))?.key ?? null
  );
}

/**
 * {@link cachedHistoryStateKey} that also returns the counts the SAME key was folded from
 * ({@link summarizeStateKeyInputs}), taken from the same cache entry, so a log line can never state
 * the inputs of another window, another set of windows, or a store since invalidated.
 */
export async function cachedHistoryStateKeyWithInputs(
  groupId: string,
  since: number,
  loadMessages: () => Promise<readonly StoredMessage[] | null>,
  unentitled: readonly ExclusionWindow[] = []
): Promise<{ key: string; inputs: string } | null> {
  // The windows are part of the identity like `since`: a key over other windows answers another question.
  const windows = windowsSignature(unentitled);
  const hit = cache.get(groupId);
  if (hit && hit.since === since && hit.windows === windows) {
    return { key: hit.key, inputs: hit.inputs };
  }

  const messages = await loadMessages();
  if (messages === null) return null;
  const key = await historyStateKey(messages, since, unentitled);
  const inputs = summarizeStateKeyInputs(messages, since, unentitled);
  cache.set(groupId, { since, windows, key, inputs });
  return { key, inputs };
}

/**
 * Drops the cached key for one conversation. Called by every storage write that knows which
 * conversation it touched.
 */
export function invalidateHistoryStateKey(conversationId: string): void {
  cache.delete(conversationId);
}

/**
 * Drops every cached key. Called by the writes that cannot name a conversation - a patch by message
 * id, a bulk import, an age-based purge, a wipe.
 *
 * Dropping more than necessary is the correct trade here and not a shortcut: the cost is a walk on
 * the next reconciliation, against a key that would otherwise claim an agreement that no longer
 * holds.
 */
export function invalidateAllHistoryStateKeys(): void {
  cache.clear();
}
