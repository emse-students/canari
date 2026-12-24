import { isRawId } from './rawId';
import { createNativeMirror } from './nativeMirror';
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

/** The payload the group mirror restates (Rust `store_group_names`'s arguments). */
interface GroupNamesPayload extends Record<string, unknown> {
  names: Record<string, string>;
  standings: GroupNameStandings;
  unnamed: string[];
}

const mirrorOf = createNativeMirror<GroupNamesPayload>({
  tag: 'GroupNameMirror',
  prefix: 'GROUP_NAME_MIRROR',
  storeCommand: 'store_group_names',
  forgetCommand: 'forget_group_names',
  noun: 'group name',
  signatureOf: ({ names, standings, unnamed }) =>
    JSON.stringify([
      Object.keys(names)
        .sort()
        .map((id) => [id, names[id], standings[id] ?? null]),
      [...unnamed].sort(),
    ]),
});

/**
 * Owes a write of `names` (from {@link heldGroupNames}) under `account`, THE ACCOUNT THE
 * CONVERSATION SET BELONGS TO - never the one signed in when the write runs, so a set read during
 * an account switch is never tagged as the next account's (review of #4369); the sign-out's
 * {@link forgetGroupNameMirror} of that account removes it. Skipped when that exact set is the one
 * already written. Resolves once the write it scheduled is done or kept.
 */
export const mirrorGroupNames = (
  account: string,
  names: Record<string, string>,
  standings: GroupNameStandings,
  unnamed: string[]
): Promise<void> => mirrorOf.mirror(account, { names, standings, unnamed });

/**
 * Writes the owed set, if any. Resolves once it is written (or kept after a failure), including a
 * write already in flight when it was called.
 */
export const flushGroupNameMirror = mirrorOf.flush;

/**
 * Removes `userId`'s native copy and drops what was owed for it - a mirror outliving its account is
 * a defect. Only the copy that names `userId` is removed (Rust checks the owner).
 */
export const forgetGroupNameMirror = mirrorOf.forget;

/**
 * Opens `account`'s mirror for a new session: a copy its earlier sign-out retired is written again.
 * Called once per signed-in session, before its first {@link mirrorGroupNames}.
 */
export const openGroupNameMirror = mirrorOf.open;
