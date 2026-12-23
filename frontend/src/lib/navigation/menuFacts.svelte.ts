/**
 * WHAT THE MENU KNOWS BEFORE IT OPENS (owner, 2026-12-23: the CanaQuiz tile and "Mes associations"
 * popped in after the page was drawn).
 *
 * Three facts decide rows of the Menu that are not the same for every reader: the organisations the
 * reader manages, the server's CanaQuiz switch and a referent seat. Each came from a request started
 * on mount, and the page held every probed row back until the SLOWEST of six requests settled, so
 * the rows arrived together but late and the layout jumped.
 *
 * ONE HOLDER, WARMED AT SESSION START, KEPT BETWEEN SESSIONS:
 * - {@link warmMenuFacts} runs from the root layout once an account is signed in, over the SAME
 *   sources the rest of the app reads (`ensureMyAssociations` for the memberships, the memoized
 *   switch, the memoized seat) - no second request, no second cache;
 * - the answer is written to this device (`ACCOUNT_KEY.menuSnapshot`) and adopted SYNCHRONOUSLY the
 *   next time the account is known, so the Menu's first frame already holds the last known values;
 * - {@link menuFactsKnown} is true once there is a snapshot OR the three sources have settled (a
 *   failure settles too and keeps whatever was held). Until then the rows are absent, as before: a
 *   reader with no snapshot and no answer yet is the only one who can still see a late insertion.
 *
 * A failed source never overwrites a held value with its failure default (`[]` is not "manages
 * nothing", see `didMyAssociationsProbeFail`).
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import {
  didMyAssociationsProbeFail,
  ensureMyAssociations,
  type Association,
} from '$lib/associations/api';
import { isCanaquizAvailable } from '$lib/canaquiz/api';
import { currentUserId } from '$lib/stores/user';
import { hasReferentSeat } from '$lib/vss/referent/api';

interface MenuSnapshot {
  managed: Association[];
  canaquizAvailable: boolean;
  referentSeat: boolean;
}

let ownerId = $state<string | null>(null);
let managed = $state<Association[]>([]);
let canaquiz = $state(false);
let seat = $state(false);
let known = $state(false);
/** The warm in flight for `ownerId`, so the layout and the page share one. */
let warming: { owner: string; run: Promise<void>; settled: boolean } | null = null;

function readSnapshot(userId: string): MenuSnapshot | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.menuSnapshot(userId));
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<MenuSnapshot>;
    if (!Array.isArray(p.managed)) return null;
    return {
      managed: p.managed,
      canaquizAvailable: p.canaquizAvailable === true,
      referentSeat: p.referentSeat === true,
    };
  } catch (err) {
    Log.w('menu', `the kept menu facts could not be read: ${String(err)}`);
    return null;
  }
}

function writeSnapshot(userId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const snap: MenuSnapshot = {
      managed,
      canaquizAvailable: canaquiz,
      referentSeat: seat,
    };
    localStorage.setItem(ACCOUNT_KEY.menuSnapshot(userId), JSON.stringify(snap));
  } catch (err) {
    Log.w('menu', `the menu facts could not be kept: ${String(err)}`);
  }
}

/**
 * Makes the holder belong to `userId`, adopting this device's snapshot for it synchronously. Does
 * nothing when it already does; another account (or none) starts from nothing.
 */
export function adoptMenuFacts(userId: string | null): void {
  if (ownerId === userId) return;
  Log.d('menu', 'adopting the kept menu facts for the signed-in account');
  warming = null;
  ownerId = userId;
  const snap = userId ? readSnapshot(userId) : null;
  managed = snap?.managed ?? [];
  canaquiz = snap?.canaquizAvailable ?? false;
  seat = snap?.referentSeat ?? false;
  known = snap !== null;
}

/** The organisations the signed-in reader manages (`isAdmin` memberships). */
export function menuManaged(): Association[] {
  return ownerId !== null && ownerId === currentUserId() ? managed : [];
}

export function menuCanaquizAvailable(): boolean {
  return ownerId !== null && ownerId === currentUserId() ? canaquiz : false;
}

export function menuReferentSeat(): boolean {
  return ownerId !== null && ownerId === currentUserId() ? seat : false;
}

/** Whether the three facts are settled for this account (kept from before, or answered now). */
export function menuFactsKnown(): boolean {
  return ownerId !== null && ownerId === currentUserId() && known;
}

/**
 * Asks the three sources and publishes what they say. Safe to call from every reader: a run in
 * flight is shared. `again` also re-asks after a settled run (the Menu opening: a seat is not
 * remembered while false, so a grant made meanwhile shows). Never rejects: each source is isolated
 * and logged.
 */
export function warmMenuFacts(again = false): Promise<void> {
  const userId = currentUserId();
  adoptMenuFacts(userId);
  if (!userId) return Promise.resolve();
  if (warming?.owner === userId && (!warming.settled || !again)) return warming.run;
  Log.d('menu', 'warming the menu facts');
  const run = Promise.allSettled([
    ensureMyAssociations().then((list) => {
      if (didMyAssociationsProbeFail()) {
        throw new Error('membership probe failed, the held managed list is kept');
      }
      managed = list.filter((a) => a.isAdmin);
    }),
    isCanaquizAvailable().then((v) => (canaquiz = v)),
    hasReferentSeat().then((v) => (seat = v)),
  ]).then((results) => {
    if (ownerId !== userId) return;
    const names = ['memberships', 'CanaQuiz switch', 'referent seat'];
    for (const [i, r] of results.entries()) {
      if (r.status === 'rejected') {
        console.warn(`[menu] ${names[i]} could not be read, the held value is kept`, r.reason);
      }
    }
    known = true;
    if (warming?.run === run) warming.settled = true;
    writeSnapshot(userId);
    Log.d('menu', 'menu facts settled', { n: managed.length, canaquiz, seat });
  });
  warming = { owner: userId, run, settled: false };
  return run;
}

/** Specs only: forgets everything held. */
export function resetMenuFacts(): void {
  ownerId = null;
  warming = null;
  managed = [];
  canaquiz = false;
  seat = false;
  known = false;
}
