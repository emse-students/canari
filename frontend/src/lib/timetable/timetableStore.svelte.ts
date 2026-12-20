/**
 * THE PERSONAL TIMETABLE'S STATE ON THIS DEVICE (owner decisions of 2026-12-18).
 *
 * - The SWITCH and the link names live on the account (server); the section's navigation entry
 *   follows the switch ({@link timetableTabVisible}), like the Mail tab follows its own.
 * - The LESSONS are read at every opening ({@link openTimetable}) and kept nowhere on the server;
 *   this device keeps its LAST read so the section shows at once and offline, replaced the moment a
 *   fresh read lands. There is no refresh button: opening is the refresh.
 *
 * A read is single-flight by sequence number: an answer older than the newest request is dropped,
 * so a slow answer can never overwrite a newer one (no timer, no debounce).
 */
import { untrack } from 'svelte';
import { currentUserId } from '$lib/stores/userState.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import {
  addTimetableLink,
  fetchTimetableAccount,
  fetchTimetableEvents,
  removeTimetableLink,
  setTimetableEnabled,
  updateTimetableLink,
  type TimetableAccount,
  type TimetableRead,
} from './api';
import { addDays, readWindow, windowCovers } from './timetableLogic';
import {
  attachPersonalLayer,
  forgetPersonalLinkEntries,
  purgeOrphans,
} from './personalLayerStore.svelte';

/** The snapshot is skipped above this size: a calendar of a few hundred KB is the realistic ceiling. */
const MAX_SNAPSHOT_CHARS = 900_000;

type ReadStatus = 'idle' | 'reading' | 'ready' | 'failed';

interface Snapshot {
  account: TimetableAccount | null;
  read: TimetableRead | null;
  readAt: number | null;
}

let ownerId = $state<string | null>(null);
let account = $state<TimetableAccount | null>(null);
let read = $state<TimetableRead | null>(null);
let readAt = $state<number | null>(null);
let status = $state<ReadStatus>('idle');
let fromCache = $state(false);
let seq = 0;
/** The account was answered by the server in THIS document: only then may a removed link be told from an unread one. */
let accountFresh = false;

/** What this device last kept for `userId`, or an empty snapshot. */
function readSnapshot(userId: string): Snapshot {
  const empty: Snapshot = { account: null, read: null, readAt: null };
  if (typeof localStorage === 'undefined') return empty;
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.timetableSnapshot(userId));
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<Snapshot>;
    return {
      account: parsed.account ?? null,
      read: parsed.read ?? null,
      readAt: typeof parsed.readAt === 'number' ? parsed.readAt : null,
    };
  } catch (err) {
    Log.w('timetable', `the kept copy could not be read: ${String(err)}`);
    return empty;
  }
}

function writeSnapshot(): void {
  const userId = ownerId;
  if (!userId || typeof localStorage === 'undefined') return;
  try {
    const text = JSON.stringify({ account, read, readAt } satisfies Snapshot);
    if (text.length > MAX_SNAPSHOT_CHARS) {
      // Over the cap: keep the switch and the links, drop the lessons (they are re-read anyway).
      Log.w('timetable', `the last read (${text.length} chars) is over the cap: lessons not kept`);
      localStorage.setItem(
        ACCOUNT_KEY.timetableSnapshot(userId),
        JSON.stringify({ account, read: null, readAt: null } satisfies Snapshot)
      );
      return;
    }
    localStorage.setItem(ACCOUNT_KEY.timetableSnapshot(userId), text);
  } catch (err) {
    Log.w('timetable', `the last read could not be kept: ${String(err)}`);
  }
}

/** Resets everything for another account (or none), adopting what this device kept for it. */
function adopt(userId: string | null): void {
  seq += 1;
  // The previous account's parse has no reader any more: its worker is ended, not left running.
  reading?.abort();
  reading = null;
  accountFresh = false;
  ownerId = userId;
  const snap = userId ? readSnapshot(userId) : { account: null, read: null, readAt: null };
  account = snap.account;
  read = snap.read;
  readAt = snap.readAt;
  status = 'idle';
  fromCache = snap.read !== null;
}

/** The account of the signed-in person: the switch and the links. `null` until known. */
export function timetableAccount(): TimetableAccount | null {
  return ownerId !== null && ownerId === currentUserId() ? account : null;
}

/** Whether the "Calendrier" navigation entry is shown: signed in and switched on. Reactive. */
export function timetableTabVisible(): boolean {
  return timetableAccount()?.enabled === true;
}

/** The last read, a window of lessons per link. */
export function timetableRead(): TimetableRead | null {
  return ownerId !== null && ownerId === currentUserId() ? read : null;
}

export function timetableStatus(): ReadStatus {
  return status;
}

/** True while the lessons on screen are the device's kept copy (the read is on its way or failed). */
export function timetableFromCache(): boolean {
  return fromCache;
}

/** When the lessons on screen were read, in ms. */
export function timetableReadAt(): number | null {
  return readAt;
}

/** Fetches the account (switch and links); the kept copy answers meanwhile. */
export async function loadTimetableAccount(): Promise<void> {
  const userId = currentUserId();
  if (!userId) return;
  if (ownerId !== userId) adopt(userId);
  try {
    const fresh = await fetchTimetableAccount();
    if (ownerId !== userId) return;
    account = fresh;
    accountFresh = true;
    writeSnapshot();
  } catch (err) {
    // The kept copy stays: the entry keeps showing offline. Logged, never silent.
    Log.w('timetable', `the account could not be read, the kept copy stays: ${String(err)}`);
  }
}

let watching = false;

/**
 * Follows the signed-in account, ONCE per document (called by the navigation bars, which is where
 * the entry lives): the kept copy is adopted at once and the server's answer replaces it.
 */
export function watchTimetableTab(): void {
  if (watching) return;
  watching = true;
  $effect.root(() => {
    $effect(() => {
      const userId = currentUserId();
      untrack(() => {
        if (userId === null) adopt(null);
        else void loadTimetableAccount();
      });
    });
  });
}

/** The opening in progress, so a newer one can end its parse. */
let reading: AbortController | null = null;

/**
 * The reading made at every opening of the section: the window around `anchor`, asked of the
 * server. The kept copy shows meanwhile (`fromCache`); a failure keeps it and says so (`failed`).
 */
export async function openTimetable(anchor: Date): Promise<void> {
  const userId = currentUserId();
  if (!userId) return;
  if (ownerId !== userId) adopt(userId);
  const { from, to } = readWindow(anchor);
  const mine = ++seq;
  // A newer opening ends the parse of the older one: its worker is not left running for nothing.
  reading?.abort();
  const controller = new AbortController();
  reading = controller;
  void attachPersonalLayer();
  status = 'reading';
  Log.d('timetable', `opening: reading ${from.toISOString()} .. ${to.toISOString()}`);
  try {
    const fresh = await fetchTimetableEvents(from, to, controller.signal);
    if (mine !== seq || ownerId !== userId) {
      Log.d('timetable', 'a newer read took over, this answer is dropped');
      return;
    }
    read = fresh;
    readAt = Date.now();
    fromCache = false;
    status = 'ready';
    writeSnapshot();
    if (accountFresh && account) {
      // A link the read names is known even when this device's account answer predates it.
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- an argument, not state
      const known = new Set([
        ...account.links.map((l) => l.id),
        ...fresh.links.map((l) => l.linkId),
      ]);
      // A failed purge is the layer's own concern: the read it followed was good.
      await purgeOrphans(fresh, known).catch((e: unknown) =>
        Log.w('timetable', `the personal layer purge failed: ${String(e)}`)
      );
    }
  } catch (err) {
    if (mine !== seq) return;
    Log.w('timetable', `the read failed, the kept copy stays: ${String(err)}`);
    status = 'failed';
  }
}

/** Asks for a new window when the view moved outside the one held; otherwise does nothing. */
export async function ensureTimetableWindow(from: Date, to: Date): Promise<void> {
  if (status === 'reading') return;
  if (windowCovers(read, from, to)) return;
  Log.d('timetable', 'the view left the window held: reading a new one');
  const halfDays = Math.floor((to.getTime() - from.getTime()) / 86_400_000 / 2);
  await openTimetable(addDays(from, halfDays));
}

function adoptAccount(next: TimetableAccount): void {
  account = next;
  writeSnapshot();
}

/** Switches the section on or off. */
export async function switchTimetable(enabled: boolean): Promise<void> {
  adoptAccount(await setTimetableEnabled(enabled));
}

/**
 * THE ONE ACTIVATION: switches the section on. With an `anchor` (the Calendrier page, already open,
 * which no mount will read again) it then reads the window around it; with `null` (the feed card,
 * which leaves for the page, whose own mount reads) it reads nothing. One implementation for both.
 * A refusal of the switch throws (the caller says it to the person); the read never throws.
 */
export async function activateTimetable(anchor: Date | null): Promise<void> {
  Log.d(
    'timetable',
    `activation: switching the section on, read ${anchor ? 'now' : 'left to the page'}`
  );
  await switchTimetable(true);
  if (anchor) await openTimetable(anchor);
}

/** Adds a link, then the section reads it at its next opening (or now, when open). */
export async function addLink(input: { name: string; url: string; color: string }): Promise<void> {
  adoptAccount(await addTimetableLink(input));
}

/** Patches a link. A hide/show is applied at once on the device, the server then confirms. */
export async function patchLink(
  id: string,
  patch: { name?: string; color?: string; hidden?: boolean }
): Promise<void> {
  const before = account;
  if (before) {
    account = {
      ...before,
      links: before.links.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    };
  }
  try {
    adoptAccount(await updateTimetableLink(id, patch));
  } catch (err) {
    Log.w(
      'timetable',
      `the link change was refused, the previous state is restored: ${String(err)}`
    );
    account = before;
    throw err;
  }
}

/** Removes a link and its lessons from what is shown. */
export async function dropLink(
  id: string,
  /** What the confirmation announced ({@link announceLinkEntries}); `null` announced nothing, so nothing goes. */
  announced: readonly string[] | null = null
): Promise<void> {
  // The link's floor FIRST: a refusal throws and leaves the link in place, never a link gone with its
  // notes live and invisible. The confirmation said so: its notes and hides go (never from an absence).
  await forgetPersonalLinkEntries(id, announced);
  adoptAccount(await removeTimetableLink(id));
  if (read) read = { ...read, links: read.links.filter((l) => l.linkId !== id) };
  writeSnapshot();
}

/** For tests: forgets everything held in memory. */
export function resetTimetableForTests(): void {
  watching = false;
  seq += 1;
  ownerId = null;
  account = null;
  read = null;
  readAt = null;
  status = 'idle';
  fromCache = false;
}
