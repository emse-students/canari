/**
 * WHICH CONVERSATIONS ENDED BETWEEN TWO LOOKS AT THE LIST - the one seam that retires their native
 * notifications.
 *
 * Opening the app no longer clears banners (owner, 2026-11-21: "N'effacer que les lues"), so a
 * banner for a conversation that is deleted, left, excluded from, or whose salon or community is
 * gone would stand for good unless the event that ends it takes it down. That event has a dozen
 * writers (`retireConversation`, `purgeConversation`, three salon handlers each deleting the row, a
 * community deletion, sign-out) - enumerating them is how one is missed, so this watches the LIST
 * they all write to: a conversation ENDED when its id was active and now is absent or `removed`.
 *
 * KEYED BY THE CONVERSATION'S ID, never by its map key. A re-key that only moves the map key keeps
 * the id, but the two re-keys that matter (a Welcome folding a duplicate DM onto the joined group,
 * the boot merge) CHANGE the id: the old id vanishes while the thread, and its unread messages,
 * live on under the new one. The native layer cannot re-tag a banner, so the re-key is passed to
 * the watcher as a FACT ({@link recordRekey}), never inferred, and the old id's banners stay.
 *
 * **A `removed` ROW ENDS BANNERS ONLY ON POSITIVE EVIDENCE.** A Welcome can re-admit a row that
 * was marked `removed` by a miss (a refused send, a delivery-service refusal), so the lifecycle
 * alone is not proof. Under principle 2 a stale notice is the safer error: only the writers that
 * hold a confirmed ending (a Remove commit, an announced exclusion, a deletion the server
 * reported) say so, through {@link confirmEnding}. The absence of a row keeps ending banners
 * (purge, salon and community deletions), as it did. PURE once the facts are given, so the matrix
 * is asserted.
 *
 * **THE WATCHER REMEMBERS WHETHER AN ID'S BANNERS WERE ENDED, NOT ONLY ITS LIFECYCLE.** A row marked
 * `removed` without confirmation is still "not ended": a later purge, or a later confirmation (the
 * discovery pass and the Remove commit race), ends it. Only an id the watcher itself ended is
 * marked {@link ENDED} and never ended twice.
 */

import { Log } from '$lib/utils/Log';
import { SvelteSet } from 'svelte/reactivity';

/** Ids whose row was re-keyed onto another id, noted since the watcher last looked. */
// Reactive: the watcher's effect must wake on a fact written for a row the list did not change.
const rekeyedAway = new SvelteSet<string>();
/** Ids whose `removed` transition carried positive evidence, noted since the watcher last looked. */
const confirmedEndings = new SvelteSet<string>();

/**
 * Ids the SERVER said ended (the endings feed, `consumeEndedGroupsFeed`), noted since the watcher
 * last looked. A positive signal that needs no list change: it covers a conversation already gone
 * or `removed` at boot, which the list watcher never saw end.
 */
const serverEndings = new SvelteSet<string>();

/** The facts the watcher is given besides the two lists. */
export interface EndingFacts {
  /** Old ids of re-keyed rows: the conversation continues under another id. */
  rekeyed: ReadonlySet<string>;
  /** Ids whose `removed` is confirmed by a Remove commit, an announcement or a server deletion. */
  confirmed: ReadonlySet<string>;
}

/** Notes that the row `oldId` continues under another id: its banners are not ended. */
export function recordRekey(oldId: string): void {
  if (oldId) rekeyedAway.add(oldId);
}

/** Notes that the row `id` was retired on positive evidence: its banners may be ended. */
export function confirmEnding(id: string): void {
  if (id) confirmedEndings.add(id);
}

/** Notes that the SERVER reported the conversation `id` ended: its banners may be ended. */
export function recordServerEnding(id: string): void {
  if (id) serverEndings.add(id);
}

/** How many server-reported endings wait: read TRACKED by the watcher's effect so a new one wakes it. */
export function serverEndingCount(): number {
  return serverEndings.size;
}

/**
 * The ids the server reported ended that the watcher must now take down, drained once: the facts
 * are cleared whether or not they apply. A re-keyed id is skipped (the conversation continues
 * under another id, which the banner-less old one never ends - the same guard as the list). Signed
 * out, nothing ends and the facts are dropped, like every other fact.
 *
 * Read INSIDE the watcher's effect so a feed consumed after the last list change still wakes it.
 */
export function takeServerEndings(signedIn: boolean, rekeyed: ReadonlySet<string>): string[] {
  const ids = [...serverEndings];
  if (ids.length === 0) return [];
  serverEndings.clear();
  if (!signedIn) {
    // Decision: a lost session ends nothing; the waiters are dropped with the facts, so no cursor
    // moves for banners that were never taken down.
    Log.d('Endings', `signed out: dropping ${ids.length} server-reported ending(s), nothing ended`);
    takedownWaiters.length = 0;
    return [];
  }
  return ids.filter((id) => !rekeyed.has(id));
}

/** Resolvers of {@link whenServerEndingsTaken}, released by {@link markServerEndingsTaken}. */
const takedownWaiters: (() => void)[] = [];

/**
 * Resolves once the watcher has TAKEN DOWN what the server reported (immediately when nothing is
 * waiting). The feed's cursor is acknowledged on this, never on the mere recording: a kill between
 * the two must leave the cursor where it was. Never resolves for facts dropped by a sign-out.
 */
export function whenServerEndingsTaken(): Promise<void> {
  if (serverEndings.size === 0) return Promise.resolve();
  return new Promise((resolve) => takedownWaiters.push(resolve));
}

/** Called by the watcher after it fired `onEnded` for the reported ids: releases the waiters. */
export function markServerEndingsTaken(): void {
  for (const release of takedownWaiters.splice(0)) release();
}

/** The facts noted so far, as a copy: they are dropped by {@link settleEndingFacts} once used. */
export function currentEndingFacts(): EndingFacts {
  return { rekeyed: new Set(rekeyedAway), confirmed: new Set(confirmedEndings) };
}

/** What the watcher remembers of a conversation: its lifecycle, or {@link ENDED}, by id. */
export type KnownConversations = ReadonlyMap<string, string>;

/** The memory of an id whose banners the watcher already ended (its row may still be `removed`). */
const ENDED = 'ended';

/** The minimal row the watcher reads. */
export interface WatchedConversation {
  id: string;
  lifecycle?: string;
}

/** The snapshot of `rows`: every id that is still a live conversation, with its lifecycle. */
export function snapshotConversations(rows: Iterable<WatchedConversation>): Map<string, string> {
  const known = new Map<string, string>();
  for (const row of rows) {
    if (row.id) known.set(row.id, row.lifecycle ?? 'active');
  }
  return known;
}

/**
 * The ids that ENDED between `previous` and `next`, and whose banners were not ended yet:
 * - absent now, unless re-keyed onto another id (a purge, a deletion - whatever the row was before,
 *   `removed` without confirmation included);
 * - `removed` now WITH a confirmed ending, whether the row was active or already `removed`.
 * An id never seen before is not an ending, nor one already {@link ENDED}.
 */
export function endedConversationIds(
  previous: KnownConversations,
  next: KnownConversations,
  facts: EndingFacts = { rekeyed: new Set(), confirmed: new Set() }
): string[] {
  const ended: string[] = [];
  for (const [id, lifecycle] of previous) {
    if (lifecycle === ENDED) continue;
    const now = next.get(id);
    if (now === undefined) {
      if (!facts.rekeyed.has(id)) ended.push(id);
    } else if (now === 'removed' && facts.confirmed.has(id)) {
      ended.push(id);
    }
  }
  return ended;
}

/**
 * One look at the list, from the watcher: what ENDED since the last look and what to remember.
 *
 * **SIGNED OUT, NOTHING ENDED.** A lost session (`reportMlsSessionLost`, the resume that finds no
 * native session) tears the live session down and clears the conversation map in the same tick that
 * `isLoggedIn` goes false: every id "vanishes" although nothing ended, and ending them would delete
 * every unread banner of an account that is only reconnecting. While not signed in the watcher
 * therefore ends nothing and forgets what it knew, so the list the next sign-in restores is a first
 * look, never a comparison with the one that was torn down.
 */
export function watchEndings(
  signedIn: boolean,
  previous: KnownConversations,
  next: KnownConversations,
  facts: EndingFacts = { rekeyed: new Set(), confirmed: new Set() }
): { ended: string[]; known: KnownConversations } {
  if (!signedIn) return { ended: [], known: new Map() };
  const ended = endedConversationIds(previous, next, facts);
  const known = new Map(next);
  for (const id of ended) if (known.has(id)) known.set(id, ENDED);
  // An id ended earlier whose row is still `removed` stays ended; a re-admitted one is live again.
  for (const [id, lifecycle] of previous) {
    if (lifecycle === ENDED && next.get(id) === 'removed') known.set(id, ENDED);
  }
  return { ended, known };
}

/**
 * Settles the facts after a look. A re-key is dropped only once its old id is absent from `next`,
 * never merely because a look happened (the boot merge records it long before the loser leaves the
 * map, after many awaits). A confirmation is used by the look that sees it and dropped, so it
 * cannot outlive a re-admission. Signed out, every fact is dropped.
 */
export function settleEndingFacts(signedIn: boolean, next: KnownConversations): void {
  if (!signedIn) {
    rekeyedAway.clear();
    confirmedEndings.clear();
    serverEndings.clear();
    if (takedownWaiters.length > 0) {
      Log.d(
        'Endings',
        `signed out: dropping ${takedownWaiters.length} feed acknowledgement(s), cursor kept`
      );
    }
    takedownWaiters.length = 0;
    return;
  }
  for (const id of new Set(rekeyedAway)) {
    if (!next.has(id)) rekeyedAway.delete(id);
  }
  // A confirmation is used by the look that sees it: the row is `removed` (ended now), absent, or
  // ACTIVE again - stale, a re-admission, and a fact that outlived it would end a later miss.
  confirmedEndings.clear();
}
