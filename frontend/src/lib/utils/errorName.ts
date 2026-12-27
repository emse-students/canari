/**
 * The NAME of a thrown value (`TypeError`, `SecurityError`), never its message: a message can carry
 * parsed text (a stored record, a key, an id) and these lines reach the persistent in-app log.
 */
export function errorName(e: unknown): string {
  return e instanceof Error ? e.name : typeof e;
}
