/**
 * THE ONE ALLOWLIST OF THROWAWAY GROUP NAMES, shared by every sweep that may delete one.
 *
 * It lived inside `cleanup.mjs` while only that file swept groups. `dismiss.mjs` now needs the same
 * list for the OTHER HALF of the same estate - the client-side copy a tombstone leaves behind - and
 * `cleanup.mjs` cannot be imported to get it, because importing a script runs its sweep. The choice
 * was therefore a module or a second copy, and `cleanup.mjs` says what a second copy costs: "Widen
 * this by ENUMERATING what the runners mint, never by relaxing it: the price of a loose pattern here
 * is a real community, and there is no undo." Two allowlists disagreeing about what may be destroyed
 * is that same defect with a longer fuse.
 *
 * Enumerated from the runners that mint them, never guessed: `READ10-<mark>` (read.mjs),
 * `DEL1-<mark>` (del1.mjs), `HGRP<5>` (heal-w2.mjs), `HEALW2-<mark>` (newgroup.mjs's default),
 * `GRP<n>-<mark>` (grp.mjs). The mark is minted by `results.mjs` from `Date.now()` in base 36 plus a
 * random tail, so nothing a person would type can collide with one.
 */
export const GROUP_DEBRIS = [
  /^READ10-[0-9a-z]+$/,
  /^DEL\d*-[0-9a-z]+$/,
  // The tail is `Math.random().toString(36).slice(2, 7)` (heal-w2.mjs:38), which is five characters
  // almost always and FEWER when the base-36 form is short: `(0.5).toString(36)` is `0.i`, so the
  // group is named `HGRPi`. The old floor of 4 spared those, and a spared row is a row that comes
  // back on every load for ever - the failure this list exists to prevent, hidden behind a bound
  // nobody had reason to doubt. Found by `debris-selftest.mjs`, which builds its names from the
  // minting expression rather than from the shape the name usually has.
  //
  // The bare `HGRP` - `Math.random()` returning exactly 0 - is deliberately NOT covered. It is the
  // one value of that tail a PERSON could also type, and a destructive predicate does not buy a
  // 2^-52 event with a name a human might own.
  /^HGRP[0-9a-z]{1,6}$/,
  /^HEALW2-[0-9a-z]+$/,
  // `-R` is GRP-5's, and it is the reason this list was measured rather than copied: that check
  // RENAMES its group to `<name>-R` (grp.mjs:702) to prove a rename is a broadcast, and the pattern
  // without the suffix matched neither the renamed group nor the tombstone it leaves. Twenty-two of
  // them were sitting in W2's store on 2026-08-24, invisible to both sweeps - the server-side one
  // would equally have spared a LIVE `GRP5-*-R` from a run that died between the rename and the
  // teardown. Enumerated from the runner; `grep -n renameGroup *.mjs` says it is the only one.
  /^GRP\d+-[0-9a-z]+(-R)?$/,
  // `N17B-${mark('G').split('-')[1]}` (notif17b.mjs:137) - the mark's TAIL only, so the prefix here
  // is the row's and the tail is `results.mjs`'s base-36 stamp. THE RESIDUAL RISK THE SELF-TEST
  // NAMED, MATERIALISED: that file's header says "a NEW runner minting a new shape passes here and
  // leaves debris on the rig", and NOTIF-17b was written after this list. Three `N17B-*` groups were
  // alive on the local estate on 2026-09-08, spared by both sweeps, each one a group every member's
  // client re-enters on every load. `debris-selftest.mjs` now refuses when a file calls
  // `createGroup(` and is not enumerated there, so the next one fails a gate instead of a sweep.
  /^N17B-[0-9a-z]+$/,
  // A SANDBOX GROUP, minted by `newgroup.mjs --sandbox <TAG>` as `SBX<TAG>-<mark tail>` (TAG is
  // 1-8 upper-case letters or digits). THE WHY OF `ORD7496` AND `ORE0185` NOT BEING SWEPT (phone
  // pass, 2026-10-06): no runner mints that shape - they were created by hand with `--name`, which
  // is "a person's name for it" and deliberately outside every pattern. Matching them would mean
  // matching three letters and four digits, which a person types. The fix is a MINTED shape for
  // hand-made throwaways, not a looser pattern: `SBX` plus the run mark cannot be typed by chance.
  /^SBX[A-Z0-9]{1,8}-[0-9a-z]+$/,
  // A 1.4.1 ROW'S OWN GROUP, minted by `mlsrow.mjs` `mintRowGroup` as `rowGroupName(rowId)`
  // (`rowkit.mjs`): the row group's prefix, its number, the mark's tail - `FLOOR2-<tail>`. The
  // prefixes are `ROW_GROUPS`, enumerated, never `[A-Z]+`; the one optional lower-case letter is a
  // sibling row's (`RM-4b` -> `RM4b-<tail>`, `rowStem`).
  /^(FLOOR|CC|DUP|OFF|KILL|GAP|RM|ADM|DEV|BIG|TOK|NET|LIST|LEAF)\d+[a-z]?-[0-9a-z]+$/,
];

/** True when `name` is a group a runner minted, and therefore a group a sweep may delete. */
export const isGroupDebris = (name) => GROUP_DEBRIS.some((r) => r.test(name));

/**
 * THE COMMUNITIES A RUNNER MINTS, by the same rule: enumerated from the runners, never relaxed.
 *
 * - `C<n>[ <arm>] COMM<n>-<mark>`: the COMM checks (COMM-12 names its arm between the two).
 * - `RM<n>[<letter>]-<mark tail>`: the 1.4.1 salon runner (`archive/salon.mjs`), which mints its
 *   community as `rowGroupName(rowId)` - `RM4b-<tail>` for RM-4b. RM ONLY: no other row prefix mints
 *   a community a sweep may take, and `cleanup.mjs` reported seven of them as "0 match a check's
 *   venue" on 2026-10-25.
 * - `RM <stem>-<mark tail>`: the removal rows (`archive/removals.mjs`), one community per run, the stem
 *   being the row id without hyphens cut to ten letters - exactly the three rows of `REMOVAL_ROWS`.
 *   Their baselines left two that `cleanup.mjs` listed as "NOT matched" (2026-10-27), and a member's
 *   client kept asking for their history in every later row.
 */
export const COMMUNITY_DEBRIS = [/^C\d+( [a-z]+)? COMM\d+-[0-9a-z]+$/, /^RM\d+[a-z]?-[0-9a-z]+$/, /^RM (KICKCOMMIT|SALONREVOK|DEVREVOKEK)-[0-9a-z]+$/];

/** True when `name` is a community a runner minted, and therefore one a sweep may delete. */
export const isCommunityDebris = (name) => COMMUNITY_DEBRIS.some((r) => r.test(name));

/**
 * THE LIVE GROUPS A SWEEP MAY TAKE, chosen by what is DURABLE - never by the server's name column.
 *
 * Since sealed names the server stores NO name for a group (`dm_groups.name` is NULL), so a sweep that
 * filtered `isGroupDebris(row.name)` matched nothing and reported a clean estate. A group is now a
 * candidate only when BOTH hold: the campaign ledger recorded its id (`mintRowGroup` writes it the
 * moment the server answers) AND the name the ledger recorded beside it has a throwaway shape
 * (`isGroupDebris`) - the id is ownership, the shape is the allowlist, and neither alone suffices. The
 * name a sweep types into the UI is the ledger's. A server that still stores a name (the local estate)
 * must agree with the ledger's, or the row is left alone.
 *
 * What is NOT taken is returned too, so a caller can SAY it: a live group nobody recorded is a person's.
 *
 * @param {{id: string, name: string|null}[]} liveRows live group rows of `dm_groups`
 * @param {{kind: string, id?: string|null, name?: string|null}[]} entries the campaign ledger
 * @returns {{take: {id: string, name: string}[], unowned: {id: string}[], shapeless: {id: string, name: string}[]}}
 */
export function groupDebrisRows(liveRows, entries) {
  const nameById = new Map();
  for (const e of entries) if (e.kind === 'group' && e.id && e.name) nameById.set(e.id, e.name);
  const owned = new Set(entries.filter((e) => e.kind === 'group' && e.id).map((e) => e.id));
  const take = [];
  const unowned = [];
  const shapeless = [];
  for (const r of liveRows) {
    if (!owned.has(r.id)) {
      unowned.push({ id: r.id });
      continue;
    }
    const name = nameById.get(r.id) ?? null;
    if (name && isGroupDebris(name) && (!r.name || r.name === name)) take.push({ id: r.id, name });
    else shapeless.push({ id: r.id, name: name ?? '(no name recorded)' });
  }
  return { take, unowned, shapeless };
}
