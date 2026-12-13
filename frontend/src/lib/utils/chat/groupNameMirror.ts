import { invoke } from '@tauri-apps/api/core';
import { onAppScreenChange } from '$lib/utils/appForeground';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { Log } from '$lib/utils/Log';
import { isRawId } from './rawId';
import type { Conversation } from '$lib/types';

/**
 * The names this device shows for its groups, mirrored for the native push path (sealed names,
 * slice B, 2026-12-01).
 *
 * The server is never told a group's name (step 3, `groupActions.ts`), so a push names none: the
 * FCM service, the iOS extension and `canari_push.mm` title a group's banner from
 * `group_names.json`, which this WebView keeps (`store_group_names`, Rust
 * `commands/group_names.rs`; read by `mobile/unnamed_group_label.rs`, the one native rule). What is
 * mirrored is exactly the name the list shows - the row's own `name`, decided by the MLS frames
 * (`groupName.ts`) - so a banner and the list never disagree.
 *
 * Each write RESTATES THE WHOLE SET (a name the device no longer holds - a group left, renamed to
 * nothing - leaves the copy too), and is skipped when the set is the one already written for this
 * account. One write is in flight at a time; a failed write keeps the set owed for the next one, and
 * hiding the app flushes as an extra chance. No timer. The sign-out removes the copy
 * ({@link forgetGroupNameMirror}).
 */

/** The name each group row shows, by group id; a row with no name of its own is absent. */
export function heldGroupNames(
  conversations: Iterable<[string, Conversation]>
): Record<string, string> {
  const names: Record<string, string> = {};
  for (const [id, row] of conversations) {
    // A row with no type is a group: the reading every other site makes (`conversationType ?? 'group'`).
    if ((row.conversationType ?? 'group') !== 'group') continue;
    const name = row.name.trim();
    // An empty name is an unnamed group (drawn by its members natively too); a raw id is a
    // placeholder, never a name (`placeholderIdentityForPushEntry`).
    if (name === '' || isRawId(name) || name === id) continue;
    names[id] = name;
  }
  return names;
}

/**
 * The ids of the groups this device shows with NO name of its own, sorted: the native copy records them
 * as KNOWN-UNNAMED, so a name relayed by a `memberAdded` frame can only land on a group this device has
 * never seen (a true newcomer), never on one a forger lists among the added users.
 */
export function unnamedGroupIds(conversations: Iterable<[string, Conversation]>): string[] {
  const rows = [...conversations];
  const named = heldGroupNames(rows);
  return rows
    .filter(([id, row]) => (row.conversationType ?? 'group') === 'group' && !(id in named))
    .map(([id]) => id)
    .sort();
}

const isDateMs = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The date a held name carries, by group id (Rust `NameStanding`): the native copy compares it. */
export type GroupNameStandings = Record<
  string,
  { at: number; statement?: true; renameAt?: number }
>;

/**
 * The dated standing of each name {@link heldGroupNames} holds - what lets the native push path,
 * which may learn a newer name while the app is closed, tell a stale restatement from a newer name
 * it learned (`nameRankFields` semantics: a rename has no `renameAt`, an answer carries one).
 */
export function heldGroupStandings(
  conversations: Iterable<[string, Conversation]>
): GroupNameStandings {
  const rows = [...conversations];
  const held = heldGroupNames(rows);
  const standings: GroupNameStandings = {};
  for (const [id, row] of rows) {
    // A date that is not a whole positive millisecond count dates nothing (the native copy holds integers).
    if (!(id in held) || !isDateMs(row.nameAt)) continue;
    const answer = row.nameFromStatement === true && isDateMs(row.nameRenameAt);
    standings[id] = {
      at: row.nameAt,
      ...(row.nameFromStatement === true ? { statement: true as const } : {}),
      ...(answer ? { renameAt: row.nameRenameAt } : {}),
    };
  }
  return standings;
}

/** The set waiting to be written, with the account it belongs to. */
let owed: {
  owner: string;
  names: Record<string, string>;
  standings: GroupNameStandings;
  unnamed: string[];
  signature: string;
} | null = null;
/** The signature last written, by account. */
let written: { owner: string; signature: string } | null = null;
/** The write in flight, if any - there is never more than one. */
let inFlight: Promise<void> | null = null;
/**
 * The accounts whose copy the sign-out removed: nothing more is written for them until a session of
 * theirs opens again ({@link openGroupNameMirror}). The sign-out runs while the session still reads
 * as signed in, so a row change in that window would otherwise write the copy back (review of #4369).
 */
const retired = new Set<string>();
/** Whether the last write found no cache key - said on the transition only, as Rust's `KeyPresence`. */
let keyMissing = false;

/** What `store_group_names` answers (Rust `GroupNamesStored`). */
type GroupNamesStored =
  | { outcome: 'stored'; held: number }
  | { outcome: 'noKey' }
  | { outcome: 'noReader' };

/** `account` in the form the copy names its owner, or null when there is no native reader. */
function ownerOf(account: string | null | undefined): string | null {
  const id = account?.trim().toLowerCase();
  return id && isMobileTauriRuntime() ? id : null;
}

/** A stable text of a name set, to tell an unchanged set from a changed one. */
function signatureOf(
  names: Record<string, string>,
  standings: GroupNameStandings,
  unnamed: string[]
): string {
  return JSON.stringify([
    Object.keys(names)
      .sort()
      .map((id) => [id, names[id], standings[id] ?? null]),
    [...unnamed].sort(),
  ]);
}

/**
 * Owes a write of `names` (from {@link heldGroupNames}) under `account`, THE ACCOUNT THE
 * CONVERSATION SET BELONGS TO - never the one signed in when the write runs, so a set read during
 * an account switch is never tagged as the next account's (review of #4369); the sign-out's
 * {@link forgetGroupNameMirror} of that account removes it. Skipped when that exact set is the one
 * already written. Resolves once the write it scheduled is done or kept.
 */
export async function mirrorGroupNames(
  account: string,
  names: Record<string, string>,
  standings: GroupNameStandings = {},
  unnamed: string[] = []
): Promise<void> {
  const who = ownerOf(account);
  if (!who) return;
  if (retired.has(who)) {
    Log.d('GroupNameMirror', 'the account signed out - its copy is not written again');
    return;
  }
  const signature = signatureOf(names, standings, unnamed);
  if (written?.owner === who && written.signature === signature) {
    owed = null;
    return;
  }
  owed = { owner: who, names, standings, unnamed, signature };
  await flushGroupNameMirror();
}

/** Hands the owed set to Rust in ONE call; on failure it stays owed for the next write. */
async function writeOwed(): Promise<void> {
  const batch = owed;
  if (!batch) return;
  owed = null;
  try {
    const answer = await invoke<GroupNamesStored>('store_group_names', {
      userId: batch.owner,
      names: batch.names,
      standings: batch.standings,
      unnamed: batch.unnamed,
    });
    if (answer.outcome === 'noKey') {
      // KEPT OWED, said on the transition only: Rust says the key's absence once too, and a line
      // per name change is one its reader learns to skip.
      owed ??= batch;
      if (!keyMissing) {
        keyMissing = true;
        console.warn(
          '[GROUP_NAME_MIRROR] no native cache key - nothing written, the set stays owed until the key is readable'
        );
      }
      return;
    }
    if (keyMissing) {
      keyMissing = false;
      Log.i('GroupNameMirror', 'the native cache key is readable again - the set is written');
    }
    written = { owner: batch.owner, signature: batch.signature };
    Log.d(
      'GroupNameMirror',
      answer.outcome === 'stored'
        ? `mirrored ${answer.held} group name(s)`
        : 'no native reader here - nothing mirrored'
    );
  } catch (e) {
    // A newer set, noted while this one failed, wins.
    owed ??= batch;
    console.warn(
      `[GROUP_NAME_MIRROR] store failed, the set stays owed for the next write: ${String(e).slice(0, 160)}`
    );
  }
}

/**
 * Writes the owed set, if any. Resolves once it is written (or kept after a failure), including a
 * write already in flight when it was called.
 */
export async function flushGroupNameMirror(): Promise<void> {
  while (inFlight) await inFlight;
  if (!owed) return;
  inFlight = writeOwed().finally(() => {
    inFlight = null;
  });
  await inFlight;
}

/**
 * Removes `userId`'s native copy and drops what was owed for it - a mirror outliving its account is
 * a defect. Only the copy that names `userId` is removed (Rust checks the owner).
 */
export async function forgetGroupNameMirror(userId: string): Promise<void> {
  const who = userId.trim().toLowerCase();
  if (!who || !isMobileTauriRuntime()) return;
  // RETIRED FIRST, synchronously: no write for this account is noted from here on.
  retired.add(who);
  if (owed?.owner === who) owed = null;
  if (written?.owner === who) written = null;
  // A WRITE ALREADY IN FLIGHT LANDS BEFORE THE REMOVAL, never after it.
  while (inFlight) await inFlight;
  try {
    const removed = await invoke<boolean>('forget_group_names', { userId: who });
    Log.d('GroupNameMirror', `sign-out: native copy ${removed ? 'removed' : 'absent'}`);
  } catch (e) {
    console.error(
      `[GROUP_NAME_MIRROR] the native copy of ${who.slice(0, 8)} was NOT removed: ${String(e)}`
    );
  }
}

/**
 * Opens `account`'s mirror for a new session: a copy its earlier sign-out retired is written again.
 * Called once per signed-in session, before its first {@link mirrorGroupNames}.
 */
export function openGroupNameMirror(account: string): void {
  const who = ownerOf(account);
  if (who) retired.delete(who);
}

// Hiding the app is the last chance before a killed app's pushes read the copy.
onAppScreenChange((onScreen) => {
  if (!onScreen) void flushGroupNameMirror();
});
