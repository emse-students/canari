/**
 * WHAT THE MENU KNOWS BEFORE IT OPENS (owner, 2026-12-23: the CanaQuiz tile and "Mes associations"
 * popped in after the page was drawn).
 *
 * Three facts decide rows of the Menu that are not the same for every reader: the organisations the
 * reader manages, the server's CanaQuiz switch and a referent seat. Each came from a request started
 * on mount, and the page held every probed row back until the SLOWEST of six requests settled, so
 * the rows arrived together but late and the layout jumped.
 *
 * ONE HOLDER, KEPT BETWEEN SESSIONS:
 * - the facts are written to this device (`ACCOUNT_KEY.menuSnapshot`, only the fields the Menu
 *   draws) and adopted SYNCHRONOUSLY when the page is set up, so a reader who has opened the Menu
 *   before gets its first frame complete;
 * - {@link warmMenuFacts} refreshes them over the SAME sources the app already reads
 *   (`ensureMyAssociations`, the CanaQuiz switch, the referent seat - no second request, no second
 *   cache) and an answer REPLACES the held value, a refusal included (a 404 on the switch turns the
 *   kept `true` off). It is asked when the Menu opens, NOT at app start: the switch is one request
 *   and the seat a server-side chain replay, and a reader with a snapshot does not need them before
 *   the first frame. The membership list is already warmed at boot by the root layout and the
 *   holder follows it ({@link onMyAssociationsAnswered}), including the retry after a failed probe;
 * - {@link menuFactsKnown} is true once there is a snapshot OR the memberships and the switch have
 *   settled (a failure settles too and keeps what was held). A reader with no snapshot - the first
 *   ever open on this device - is the only one who can still see the managed groups and the tile
 *   arrive together after the first frame. The seat refines the referents tile only.
 *
 * A failed source never overwrites a held value with its failure default (`[]` is not "manages
 * nothing", see `didMyAssociationsProbeFail`). A run publishes ONLY if the account that started it
 * still owns the holder, and writes its snapshot under that account's key.
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import {
  didMyAssociationsProbeFail,
  ensureMyAssociations,
  onMyAssociationsAnswered,
  type Association,
} from '$lib/associations/api';
import { isCanaquizAvailable } from '$lib/canaquiz/api';
import { currentUserId } from '$lib/stores/user';
import { hasReferentSeat } from '$lib/vss/referent/api';

/** The fields of a membership the Menu draws or groups by, and nothing else of the record. */
export type MenuOrg = Pick<
  Association,
  'id' | 'name' | 'slug' | 'type' | 'logoUrl' | 'role' | 'promo' | 'archived' | 'isAdmin'
>;

interface MenuSnapshot {
  managed: MenuOrg[];
  canaquizAvailable: boolean;
  referentSeat: boolean;
}

let ownerId = $state<string | null>(null);
let managed = $state<MenuOrg[]>([]);
let canaquiz = $state(false);
let seat = $state(false);
let known = $state(false);
/** The warm in flight for `ownerId`, so the page and any other reader share one. */
let warming: { owner: string; run: Promise<void>; settled: boolean } | null = null;
let unfollow: (() => void) | null = null;

function slim(a: MenuOrg): MenuOrg {
  return {
    id: a.id,
    name: a.name,
    slug: a.slug,
    type: a.type,
    logoUrl: a.logoUrl,
    role: a.role,
    promo: a.promo,
    archived: a.archived,
    isAdmin: a.isAdmin,
  };
}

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
    const snap: MenuSnapshot = { managed, canaquizAvailable: canaquiz, referentSeat: seat };
    localStorage.setItem(ACCOUNT_KEY.menuSnapshot(userId), JSON.stringify(snap));
  } catch (err) {
    Log.w('menu', `the menu facts could not be kept: ${String(err)}`);
  }
}

/** Whether `userId` is still the account this holder belongs to AND the signed-in one. */
function stillOwns(userId: string): boolean {
  return ownerId === userId && currentUserId() === userId;
}

/** Publishes the managed list for `userId` when it still owns the holder. */
function publishManaged(userId: string, list: readonly MenuOrg[]): void {
  if (!stillOwns(userId)) {
    Log.d('menu', 'a membership answer for another account was dropped');
    return;
  }
  managed = list.filter((a) => a.isAdmin).map(slim);
  writeSnapshot(userId);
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
  unfollow ??= onMyAssociationsAnswered(() => {
    // A probe answered (the boot one, or the retry after a failure): follow the shared source.
    const who = ownerId;
    if (!who || currentUserId() !== who || !known) return;
    void ensureMyAssociations().then((list) => {
      if (!didMyAssociationsProbeFail()) publishManaged(who, list);
    });
  });
}

/** The organisations the signed-in reader manages (`isAdmin` memberships). */
export function menuManaged(): MenuOrg[] {
  return ownerId !== null && ownerId === currentUserId() ? managed : [];
}

export function menuCanaquizAvailable(): boolean {
  return ownerId !== null && ownerId === currentUserId() ? canaquiz : false;
}

export function menuReferentSeat(): boolean {
  return ownerId !== null && ownerId === currentUserId() ? seat : false;
}

/** Whether the facts are settled for this account (kept from before, or answered now). */
export function menuFactsKnown(): boolean {
  return ownerId !== null && ownerId === currentUserId() && known;
}

/**
 * Asks the three sources and publishes what they say. Safe to call from every reader: a run in
 * flight is shared. `again` also re-asks after a settled run (the Menu opening). Only the seat is
 * really asked again then - the membership list and the CanaQuiz switch are memoized for the
 * session by their own modules, which is right: neither changes under a running client. Never
 * rejects: each source is isolated and logged.
 */
export function warmMenuFacts(again = false): Promise<void> {
  const userId = currentUserId();
  adoptMenuFacts(userId);
  if (!userId) return Promise.resolve();
  if (warming?.owner === userId && (!warming.settled || !again)) return warming.run;
  Log.d('menu', 'warming the menu facts');
  const seatAsk = Promise.allSettled([hasReferentSeat()]);
  const entry = { owner: userId, run: Promise.resolve(), settled: false };
  entry.run = (async () => {
    const [members, sw] = await Promise.allSettled([ensureMyAssociations(), isCanaquizAvailable()]);
    // The outcomes stay local until the owner is checked: an answer for a reader who signed out
    // meanwhile must reach neither the holder nor the next account's snapshot.
    if (!stillOwns(userId)) {
      Log.d('menu', 'menu facts answered for an account no longer signed in, dropped');
      return;
    }
    if (members.status === 'fulfilled' && !didMyAssociationsProbeFail()) {
      managed = members.value.filter((a) => a.isAdmin).map(slim);
    } else {
      Log.w('menu', 'memberships could not be read, the held managed list is kept');
    }
    if (sw.status === 'fulfilled') canaquiz = sw.value;
    else
      Log.w('menu', `the CanaQuiz switch could not be read, the held value is kept: ${sw.reason}`);
    known = true;
    writeSnapshot(userId);
    Log.d('menu', 'menu facts settled', { n: managed.length, canaquiz });
    // The seat (a server-side chain replay) refines the referents tile alone and may come last.
    const [hasSeat] = await seatAsk;
    entry.settled = true;
    if (!stillOwns(userId)) return;
    if (hasSeat.status === 'fulfilled') seat = hasSeat.value;
    else
      Log.w(
        'menu',
        `the referent seat could not be read, the held value is kept: ${hasSeat.reason}`
      );
    writeSnapshot(userId);
  })();
  warming = entry;
  return entry.run;
}

/** Specs only: forgets everything held. */
export function resetMenuFacts(): void {
  unfollow?.();
  unfollow = null;
  ownerId = null;
  warming = null;
  managed = [];
  canaquiz = false;
  seat = false;
  known = false;
}
