/**
 * Who each group's ratchet tree holds, as last read on THIS device - the member half of an unnamed
 * group's label (`unnamedGroupLabel.ts`; docs/wiki/frontend/modules/chat-new-conversations.md).
 *
 * REACTIVE, because the label is drawn by `$derived` readers (the list, the header, the share
 * sheet) that must redraw when somebody joins or leaves - a plain Map notifies nobody.
 *
 * WHEN IT IS READ. A tree changes only when this device merges a commit or installs a Welcome, so
 * those are the moments it is re-read: every inbound commit and every Welcome
 * (`setupMessageHandler`), every commit of this device's own (`BaseMlsService`, the one merge both
 * the transaction and a settlement go through). A group first drawn before any of them - every
 * group, at launch - is read on sight ({@link ensureGroupTreeMembers}), and one drawn BEFORE the
 * session bound its reader (the read-only draw of a cold start) is read by the binding itself
 * ({@link bindGroupTreeReader}): that draw subscribed to nothing the binding changes, so nothing else
 * would have asked again. No timer is involved: a
 * label is stale exactly as long as a commit this device has not merged, which is the same window
 * in which it cannot read the group's messages either.
 *
 * WHAT IS KEPT is user ids only - never a name, and nothing leaves the device.
 */

import { SvelteMap } from 'svelte/reactivity';
import { bumpTreeGeneration } from './treeGeneration';
import { forgetOwnWindows } from './ownWindowsMemo';
import { Log } from '$lib/utils/Log';
import {
  composeUnnamedGroupLabel,
  labelCollationKey,
  memberUserIdsOfTree,
  otherMembersSorted,
  UNNAMED_GROUP_FACES,
} from './unnamedGroupLabel';
import {
  getUserDisplayNameSync,
  getUserFirstNameSync,
  resolveUserDisplayName,
} from '$lib/utils/users/displayName';

/**
 * What the session offers: the FACT of holding a group (`holdsGroupState`, synchronous) and the read
 * of its leaf identities (`userId:deviceId`), which throws when the group is not held. The fact is
 * asked first, so a refusal is never how this module learns a group is absent.
 */
export interface GroupTreeReader {
  holds: (groupId: string) => boolean;
  read: (groupId: string) => Promise<string[]>;
  /**
   * Erases the stale member name `name` from `groupId`'s stored row, once it is found (see
   * {@link isStaleMemberName}). Optional: a session with no row store has nothing to erase.
   */
  eraseStaleName?: (groupId: string, name: string) => void;
}

const membersByGroup = new SvelteMap<string, readonly string[]>();
/**
 * The newest read asked for each group. A read that finishes after a newer one was asked is
 * dropped: two reads of the same group can straddle a commit, and the older answer landing last
 * would put a departed member back on the label until the next commit.
 */
const latestRead = new Map<string, number>();
/**
 * The groups whose last read found this device NOT holding them - an ordinary state (a newcomer
 * before its Welcome, a group being re-joined), never a fault. A draw that finds one held now asks
 * for the read again ({@link ensureGroupTreeMembers}): the question is a synchronous fact, so it
 * costs no WASM read and cannot loop, unlike a failed read of a held group, which waits for an event.
 */
const askedWhileUnheld = new Set<string>();
/**
 * The groups drawn while no reader was bound. The next binding reads them; a sign-out forgets them.
 * A plain set, not a reactive one: it is written from inside `$derived` readers.
 */
const askedBeforeReader = new Set<string>();
/**
 * Whether such a draw is kept. False from a sign-out until the next login starts: what is still on
 * screen then belongs to the account that left, and must not be read for the next one.
 */
let keepsEarlyDraws = true;
let readSeq = 0;
let reader: GroupTreeReader | null = null;

/** A login has started: groups drawn from now on are read when its reader is bound. */
export function openGroupTreeDraws(): void {
  keepsEarlyDraws = true;
}

/**
 * Binds the session's tree reader, or unbinds it at sign-out. Either way every read so far is
 * forgotten: the trees belong to the account that read them. A binding reads every group drawn while
 * there was none.
 */
export function bindGroupTreeReader(next: GroupTreeReader | null): void {
  reader = next;
  membersByGroup.clear();
  latestRead.clear();
  askedWhileUnheld.clear();
  const drawnEarly = [...askedBeforeReader];
  askedBeforeReader.clear();
  if (!next) {
    keepsEarlyDraws = false;
    return;
  }
  if (drawnEarly.length === 0) return;
  console.debug(
    `[GROUP_LABEL] reader bound - reading the ${drawnEarly.length} group(s) drawn before it`
  );
  for (const groupId of drawnEarly) ensureGroupTreeMembers(groupId);
}

/** The user ids `groupId`'s tree held at the last read, or `undefined` when it was never read. */
export function groupTreeMemberIds(groupId: string): readonly string[] | undefined {
  return membersByGroup.get(groupId);
}

/**
 * Re-reads `groupId`'s tree and publishes who it holds when that changed. A group this device does
 * not hold (a newcomer before its Welcome, a follower tab) has no tree to read and is not asked to:
 * its label keeps the generic word, said at debug because it is an ordinary state and not a fault.
 */
export async function refreshGroupTreeMembers(groupId: string, why: string): Promise<void> {
  if (!reader || !groupId) return;
  const seq = ++readSeq;
  latestRead.set(groupId, seq);
  if (!reader.holds(groupId)) {
    // Asked, not learned by failing: no read is attempted. The group stays recorded as seen, so the
    // Welcome that installs it (`noteGroupTreeChanged`) reads it then.
    membersByGroup.delete(groupId);
    askedWhileUnheld.add(groupId);
    console.debug(
      `[GROUP_LABEL] ${groupId.slice(0, 8)}... tree not read after ${why} - this device does not hold it; the label stays generic until it does`
    );
    return;
  }
  askedWhileUnheld.delete(groupId);
  let identities: string[];
  try {
    identities = await reader.read(groupId);
  } catch (e) {
    if (latestRead.get(groupId) !== seq) return;
    // A HELD group that cannot be read is a fault (WASM not ready, a corrupt group), never an
    // ordinary state: said at warn. It STAYS recorded as asked (the failure mark): a render must
    // never drive the retry, or every list recompute would read WASM and warn again for the whole
    // session. The retry is the next commit or Welcome (`noteGroupTreeChanged`), one read per event.
    membersByGroup.delete(groupId);
    console.warn(
      `[GROUP_LABEL] ${groupId.slice(0, 8)}... tree of a held group could not be read after ${why}: ${String(e).slice(0, 120)}; the label stays generic until the next commit or Welcome`
    );
    return;
  }
  if (latestRead.get(groupId) !== seq) return;
  const ids = memberUserIdsOfTree(identities);
  const held = membersByGroup.get(groupId);
  if (held && held.length === ids.length && held.every((id, i) => id === ids[i])) return;
  membersByGroup.set(groupId, ids);
  console.debug(
    `[GROUP_LABEL] ${groupId.slice(0, 8)}... ${ids.length} member(s) read after ${why}`
  );
  // The label names people by their FIRST name, a profile column: asked once per person here, so
  // the label fills in as profiles land (the first-name cache is reactive).
  for (const id of ids) {
    void resolveUserDisplayName(id).catch((err: unknown) =>
      console.warn(`[GROUP_LABEL] the name of a member could not be asked: ${String(err)}`)
    );
  }
}

/** Reads `groupId`'s tree once, when no read was ever asked for it - a group drawn before any commit. */
export function ensureGroupTreeMembers(groupId: string): void {
  if (!reader) {
    if (keepsEarlyDraws) askedBeforeReader.add(groupId);
    return;
  }
  if (latestRead.has(groupId)) {
    // A GROUP ASKED WHILE NOT HELD, HELD NOW: the install that made it held told nobody (a Welcome
    // handled elsewhere, a background join, a re-add), and the label would stay generic until a
    // reload. The held fact is synchronous and pure, so asking it from a draw is safe; the read it
    // queues is the same deferred one as a first sight, and the mark is spent so it queues once.
    if (askedWhileUnheld.has(groupId) && reader.holds(groupId)) {
      askedWhileUnheld.delete(groupId);
      console.debug(
        `[GROUP_LABEL] ${groupId.slice(0, 8)}... held since it was last asked - the tree read is queued`
      );
      queueMicrotask(() => void refreshGroupTreeMembers(groupId, 'held after being asked'));
    }
    return;
  }
  // THE READ IS DEFERRED A MICROTASK, because this is called from `$derived` readers
  // ({@link unnamedGroupLabelOf}, {@link unnamedGroupFaceIds}, {@link isStaleMemberName}) and
  // `refreshGroupTreeMembers` writes the reactive map before its first await (a group this device
  // does not hold clears its entry): Svelte refuses ANY `SvelteMap.delete` inside a derivation, even of
  // an absent key (`state_unsafe_mutation`, 19 of them on a brand-new device, which holds no group
  // yet). The group is marked as asked NOW, in the plain map, so a second draw before the microtask
  // does not queue a second read. An ordering, never a clock.
  console.debug(`[GROUP_LABEL] ${groupId.slice(0, 8)}... first sight - the tree read is queued`);
  latestRead.set(groupId, ++readSeq);
  queueMicrotask(() => void refreshGroupTreeMembers(groupId, 'first sight'));
}

/**
 * A commit or a Welcome changed `groupId`'s tree on this device: read it again - when a label was
 * ever drawn for it. A group nothing labels (a named group, a community's key group) costs no read;
 * the first time one is drawn, {@link ensureGroupTreeMembers} reads it.
 */
export function noteGroupTreeChanged(groupId: string, why: string): void {
  // The tree-change generation moves FIRST, for every group (a label read or not): what memoises a
  // read of this tree (`reconfirmDirectRowFromTree`) is keyed to it.
  bumpTreeGeneration(groupId);
  // A membership event also makes the device's kept own-windows read of this group stale.
  forgetOwnWindows(groupId);
  if (!latestRead.has(groupId)) return;
  void refreshGroupTreeMembers(groupId, why);
}

/**
 * The label of the unnamed group `groupId` as `viewerId` sees it, or `null` while its tree has not
 * been read (or holds nobody else) - the caller then keeps the generic word. Asks for the first read
 * on sight, so the label appears without anybody having to open the group.
 *
 * Each member is named by their FIRST name, and a nickname set in this group replaces it, as it does
 * everywhere inside the group (`getUserFirstNameSync` with the group as its scope).
 */
export function unnamedGroupLabelOf(groupId: string, viewerId: string): string | null {
  const ids = membersByGroup.get(groupId);
  if (!ids) {
    ensureGroupTreeMembers(groupId);
    return null;
  }
  return composeUnnamedGroupLabel(ids, viewerId, (id) =>
    getUserFirstNameSync(id, getUserDisplayNameSync(id, undefined, groupId), groupId)
  );
}

/** The stale stored names already reported, so a redraw never repeats the line (one per group and name). */
const reportedStaleNames = new Set<string>();

/**
 * Whether `name`, held on an UNDATED row, is a MEMBER'S name written there by an older build - never
 * a name the group was given.
 *
 * Before sealed names (slice C, 1.9.0-alpha.7) a Welcome labelled a new group row with the server's
 * name or, failing that, THE INVITER'S ID, and a row keeps the name it has. Such a value sat in the
 * list as that person's name on a group nobody had named, long after the tree said otherwise; only a
 * device that restored an old row showed it (the web store was younger). The mark is DURABLE STATE,
 * not a clock: the row carries no `nameAt` (no frame of the group ever dated it) AND the text is the
 * id, the full name or the first name of someone the tree holds. A name the members gave is dated;
 * an undated name that is NOT a member's is kept (a legacy real name, healed by the next statement).
 * Asks for the first tree read on sight, like {@link unnamedGroupLabelOf}: until it lands, the
 * stored text stands for one frame.
 */
export function isStaleMemberName(groupId: string, name: string): boolean {
  const ids = membersByGroup.get(groupId);
  if (!ids) {
    ensureGroupTreeMembers(groupId);
    return false;
  }
  const key = labelCollationKey(name.trim());
  if (key === '') return false;
  const stale = ids.some((id) => {
    if (labelCollationKey(id) === key) return true;
    const full = getUserDisplayNameSync(id, undefined, groupId);
    return (
      labelCollationKey(full) === key || labelCollationKey(getUserFirstNameSync(id, full)) === key
    );
  });
  const mark = `${groupId}|${key}`;
  if (stale && !reportedStaleNames.has(mark)) {
    reportedStaleNames.add(mark);
    Log.w(
      'GROUP_LABEL',
      `${groupId.slice(0, 8)}... holds an undated stored name that is a member's (written by a build before sealed names): ignored, the label is drawn from the tree, and the stored name is erased`
    );
    // ERASED ONCE, so the line stops accusing at every cold start: the row is repaired where it is
    // stored. Deferred a microtask because this runs inside a `$derived` render, which may not write
    // state; an ordering, never a clock.
    const erase = reader?.eraseStaleName;
    if (erase) queueMicrotask(() => erase(groupId, name));
  }
  return stale;
}

/**
 * The ids of the faces an unnamed group's avatar draws: the first {@link UNNAMED_GROUP_FACES} of the
 * SAME sorted list the title spells, so the faces and the names are the same people. Reactive like
 * {@link unnamedGroupLabelOf}; empty while the tree is not read yet (the caller draws the generic
 * group icon, and the read this triggers re-renders it).
 */
export function unnamedGroupFaceIds(groupId: string, viewerId: string): string[] {
  const ids = membersByGroup.get(groupId);
  if (!ids) {
    ensureGroupTreeMembers(groupId);
    return [];
  }
  return otherMembersSorted(ids, viewerId, (id) =>
    getUserFirstNameSync(id, getUserDisplayNameSync(id, undefined, groupId), groupId)
  )
    .slice(0, UNNAMED_GROUP_FACES)
    .map((entry) => entry.id);
}
