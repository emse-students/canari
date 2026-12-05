/**
 * The uuid shape a TEXT value must have before SQL casts it to one - a leaf module, so the channels'
 * SQL (`channels/moderation-grant.ts`) and the bell's (`posts/bell-row-gates.ts`, which re-exports
 * both) share ONE definition without importing each other.
 */

/** The shape of a uuid, which a varchar column must have before it is cast to one. */
export const UUID_SHAPE = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

/**
 * `column` (a VARCHAR, or a text expression) as a uuid, or NULL when it does not have the shape of
 * one. Never for a column that already is a `uuid` (`associationId` is, since migration 061): `uuid
 * ~* text` has no operator and fails the whole bell with a 500 (#3019 on dev).
 */
export function asUuidSql(column: string): string {
  return `(CASE WHEN ${column} ~* '${UUID_SHAPE}' THEN ${column}::uuid END)`;
}
