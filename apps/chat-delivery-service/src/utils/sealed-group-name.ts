import type { Group } from '../entities/group.entity';

/**
 * THE SERVER KNOWS NO GROUP'S NAME (sealed names, slice C; docs/wiki/protocols/sealed-names.md).
 *
 * Principle 1 of the charter (docs/principes.md, "Vos messages sont à vous"): a group's name is
 * group STATE carried by MLS - the members state it in a frame of the group's own log, and each
 * device keeps it beside the row it names. Since `1.8.6` no build sends it here, and from this slice
 * the server refuses one (`POST mls/groups`), has no rename route, and answers none: the list, the
 * group row, the invite preview and both pushes are name-free for a group.
 *
 * A DM's `name` is NOT a name anyone chose: it is the canonical `self::peer` key of the 1:1, an id
 * pair the 1:1 lookup reads (`resolveDirectPeerId` on the device). It is still accepted and served.
 * A self conversation ("Mes notes", `isGroup` false) is written with none.
 */

/**
 * The `name` a reader of `dm_groups` may answer for a conversation row: a DM's canonical key, and
 * the EMPTY STRING for every GROUP - whatever the column still holds (a name a build up to `1.8.5`
 * wrote, nulled by slice D's held migration). The ONE rule behind every route that serves the row.
 *
 * **EMPTY, NEVER `null`, BECAUSE OF THE BUILDS THE FLOOR STILL ADMITS** (review of slice C): from
 * `1.8.6` to `1.9.0-alpha.6` the Welcome labels a group row `gData?.name ?? senderNorm`, and their
 * `getGroupMeta` reads a non-string `name` as `undefined` - so a `null` here labelled a newly joined
 * group by the SENDER's id (the 2026-09-08 defect) and a re-Welcome wrote that id over a dated name.
 * `''` survives the `??`: such a build draws the group by its members' first names instead
 * (docs/wiki/legacy-compatibility.md).
 */
export function servedConversationName(row: Pick<Group, 'isGroup' | 'name'>): string | null {
  return row.isGroup ? '' : (row.name ?? null);
}

/**
 * Whether a creation body states a name the server must refuse: any `name` but an absent, `null` or
 * blank one, on anything but an ordinary 1:1 - a group (`isGroup` absent or true) or a self
 * conversation. A blank string names nothing (builds of "Mes notes" sent `name: ''`), and a
 * non-string is refused as one. Its value is never read further, never stored and never printed.
 */
export function creationStatesAGroupName(body: {
  name?: unknown;
  isGroup?: boolean;
  kind?: unknown;
}): boolean {
  if (body.name === undefined || body.name === null) return false;
  if (typeof body.name === 'string' && body.name.trim() === '') return false;
  const direct =
    body.isGroup === false &&
    (body.kind === undefined || body.kind === null || body.kind === 'conversation');
  return !direct;
}
