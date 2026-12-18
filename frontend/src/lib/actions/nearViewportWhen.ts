import { nearViewport } from '$lib/actions/nearViewport';

/**
 * {@link nearViewport} made optional: with no callback the node is not observed at all. For a
 * shared component (an avatar placeholder) whose caller may or may not defer work until it is near,
 * so the observer exists only where something waits on it.
 */
export function nearViewportWhen(node: HTMLElement, onnear: (() => void) | undefined) {
  let inner = onnear ? nearViewport(node, { onnear }) : null;
  return {
    update(next: (() => void) | undefined) {
      if (inner && next) inner.update({ onnear: next });
      // A node that had nothing to wait for and now has (an avatar given its image) starts observing.
      else if (!inner && next) inner = nearViewport(node, { onnear: next });
    },
    destroy() {
      inner?.destroy();
      inner = null;
    },
  };
}
