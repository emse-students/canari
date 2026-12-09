import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { currentUserId } from '$lib/stores/userState.svelte';
import { Log } from '$lib/utils/Log';
import { advanceBaseline } from './placeSeenState';

/**
 * The device's "seen" baselines, one per tab and account (owner, 2026-12-08; wiki:
 * frontend/section-navigation.md#the-seen-dot). Durable in `localStorage`
 * (`ACCOUNT_KEY.placeSeen`), never on the server, so a second device starts unseen.
 */

type Baselines = Record<string, number>;

let loadedFor: string | null = null;
let data: Baselines = {};
/** Bumped on every write so readers of {@link seenBaseline} re-run. */
let rev = $state(0);

function load(userId: string): void {
  if (loadedFor === userId) return;
  loadedFor = userId;
  data = {};
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.placeSeen(userId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (parsed && typeof parsed === 'object') {
      for (const [place, n] of Object.entries(parsed)) {
        if (typeof n === 'number' && Number.isFinite(n) && n >= 0) data[place] = n;
      }
    }
  } catch (e) {
    Log.w('NAV', `place-seen copy unreadable, starting unseen: ${String(e)}`);
  }
}

/** The tab's baseline for the signed-in account, null when never visited. Reactive. */
export function seenBaseline(placeId: string): number | null {
  void rev;
  const userId = currentUserId();
  if (!userId) return null;
  load(userId);
  return data[placeId] ?? null;
}

/**
 * Records one observation of a tab's unread total ({@link advanceBaseline}) and persists a change.
 * Returns whether the stored baseline changed.
 */
export function observePlace(
  userId: string,
  placeId: string,
  total: number,
  isActive: boolean,
  known: boolean
): boolean {
  load(userId);
  const previous = data[placeId] ?? null;
  const next = advanceBaseline(previous, total, isActive, known);
  if (next === previous || next === null) return false;
  data = { ...data, [placeId]: next };
  Log.d('NAV', `place-seen ${placeId}: baseline ${String(previous)} -> ${next} (total ${total})`);
  try {
    localStorage.setItem(ACCOUNT_KEY.placeSeen(userId), JSON.stringify(data));
  } catch (e) {
    Log.w('NAV', `place-seen copy not saved, kept in memory: ${String(e)}`);
  }
  rev += 1;
  return true;
}

/**
 * Forgets an account's in-memory baselines once its stored copy is swept (account deletion): a copy
 * kept in memory would be written back by the next observation.
 */
export function forgetPlaceSeen(userId: string): void {
  Log.d('NAV', 'place-seen: forgetting the in-memory baselines of a wiped account');
  if (loadedFor !== userId) return;
  loadedFor = null;
  data = {};
  rev += 1;
}

/** Forgets the in-memory copy (tests, and an account switch reads its own on next access). */
export function resetPlaceSeenForTests(): void {
  loadedFor = null;
  data = {};
  rev += 1;
}
