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

/** The three kinds of record, each with its OWN text so one can never open as another. */
export type StateRecordKind = 'community' | 'salon' | 'roles';

/** What a state text names: a community (community, roles) or one salon. */
export type StateScope =
  | { kind: 'community'; workspaceId: string }
  | { kind: 'roles'; workspaceId: string }
  | { kind: 'salon'; channelId: string };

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
  const id = scope.kind === 'salon' ? scope.channelId : scope.workspaceId;
  return `${STATE_PREFIX}${scope.kind}:${id.toLowerCase()}`;
}
