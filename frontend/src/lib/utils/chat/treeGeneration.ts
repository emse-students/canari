/**
 * The tree-change generation of a group: how many tree changes (a commit, a Welcome, a replayed
 * commit) this session has noted for it.
 *
 * A PURE MODULE ON PURPOSE. `reconfirmDirectRowFromTree` memoises a read tree keyed to it, and that
 * function is reached from the MLS worker's graph; the label store that also hears every tree change
 * (`groupTreeMembers`) drags page stores in, which the worker bundle must never reach (gate 7).
 */
const treeGeneration = new Map<string, number>();

/** The tree-change generation of `groupId`: moves on every commit or Welcome noted for it. */
export function treeGenerationOf(groupId: string): number {
  return treeGeneration.get(groupId) ?? 0;
}

/** Moves `groupId`'s generation: its tree changed, so every read memoised against the old one is stale. */
export function bumpTreeGeneration(groupId: string): void {
  treeGeneration.set(groupId, treeGenerationOf(groupId) + 1);
}
