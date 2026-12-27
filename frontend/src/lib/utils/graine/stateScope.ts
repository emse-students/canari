/**
 * The reserved `channelId` text of a sealed community state record, and its ONE parser.
 *
 * A state record (sealed-names, slice E1) is a Graine v2 one-message session whose header names
 * this text where a salon's id would go. Every site that decides by `channelId` - which key group
 * may hold a seed, whether a history floor applies, whom a repair asks, whether a purge or a
 * retention sweep keeps it - must read it through {@link stateScopeOf} and nowhere else: a site
 * that parsed its own prefix is the one that would drop a whole bundle under `joined`.
 *
 * Pure: no storage, no network, no runtime. Protocol: `docs/wiki/protocols/sealed-names.md`.
 */

/**
 * What a state text names: a community (community, roles), one salon, or one member's nickname in a
 * community. Each kind has its OWN text, so one record can never open as another.
 *
 * A nickname names its COMMUNITY too (`state1:nickname:<workspaceId>:<memberId>`, four segments, the
 * member being the community membership row's id): the text alone must place the record on the
 * community's key group, as a community's or roles' text does, and a member row id carries no
 * community. The only four-segment text; every other is three.
 */
export type StateScope =
  | { kind: 'community'; workspaceId: string }
  | { kind: 'roles'; workspaceId: string }
  | { kind: 'salon'; channelId: string }
  | { kind: 'nickname'; workspaceId: string; memberId: string };

/**
 * The scopes of the NAMES' records (community, roles, salon): the ones the writer, the heal and the
 * reader of the names' step handle, which the server's `sealed_state_records` table holds. A nickname
 * has its own step and its own place; a site that handles only the names says so in its type, so a
 * nickname text reaching it is a compile error and not a silent wrong branch.
 */
export type NameStateScope = Exclude<StateScope, { kind: 'nickname' }>;

const STATE_PREFIX = 'state1:';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The scope a `channelId` text names, or null when it is not a state text (an ordinary salon id,
 * with or without the `channel_` conversation prefix, is never one).
 *
 * A malformed state text (unknown kind, an id that is not a uuid, extra segments) is also null: it
 * names no record, so it must fall to the ordinary path, which refuses it as an unknown salon.
 */
export function stateScopeOf(channelId: string): StateScope | null {
  const text = String(channelId ?? '');
  if (!text.startsWith(STATE_PREFIX)) return null;
  const parts = text.split(':');
  if (parts[1] === 'nickname') {
    if (parts.length !== 4) return null;
    const [, , workspaceId, memberId] = parts;
    if (!UUID.test(workspaceId) || !UUID.test(memberId)) return null;
    return {
      kind: 'nickname',
      workspaceId: workspaceId.toLowerCase(),
      memberId: memberId.toLowerCase(),
    };
  }
  if (parts.length !== 3) return null;
  const [, kind, id] = parts;
  if (!UUID.test(id)) return null;
  if (kind === 'community' || kind === 'roles') return { kind, workspaceId: id.toLowerCase() };
  if (kind === 'salon') return { kind, channelId: id.toLowerCase() };
  return null;
}

/** Whether `channelId` is a state text: the question most sites ask, and nothing else. */
export function isStateChannelId(channelId: string): boolean {
  return stateScopeOf(channelId) !== null;
}

/** The text a record of `scope` carries as its `channelId`: the inverse of {@link stateScopeOf}. */
export function stateChannelIdOf(scope: StateScope): string {
  if (scope.kind === 'nickname') {
    return `${STATE_PREFIX}nickname:${scope.workspaceId.toLowerCase()}:${scope.memberId.toLowerCase()}`;
  }
  const id = scope.kind === 'salon' ? scope.channelId : scope.workspaceId;
  return `${STATE_PREFIX}${scope.kind}:${id.toLowerCase()}`;
}
