/**
 * The accounts blocked either way with a reader: the set itself, or a loader the poll calls ONLY when
 * a row actually has to be filtered - an idle poll (nothing past its cursors) reads no block list.
 */
export type BlockedSource = ReadonlySet<string> | (() => Promise<ReadonlySet<string>>);

/** Resolves a {@link BlockedSource} to its set. */
export async function resolveBlocked(source: BlockedSource): Promise<ReadonlySet<string>> {
  return typeof source === 'function' ? source() : source;
}
