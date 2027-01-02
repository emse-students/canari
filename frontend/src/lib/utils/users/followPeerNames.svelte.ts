import type { FeedStoreAccess } from '$lib/posts/feedStore';
import { bindPeerNames } from './peerNameStore';

/**
 * Keeps the name directory bound to whatever `read` answers, for the component that calls it.
 *
 * A `$effect.pre`, AND THE ORDER IS THE POINT: a child's `$effect` runs before its parent's, so a
 * plain effect in the layout bound the directory AFTER the feed had already asked
 * `peerNamesSettled()`, which then had nothing to wait for and the stored page was drawn nameless.
 * A pre effect of the layout runs before every effect of what it renders.
 */
export function followPeerNames(read: () => FeedStoreAccess | null): void {
  $effect.pre(() => bindPeerNames(read()));
}
