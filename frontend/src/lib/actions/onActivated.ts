import { Log } from '$lib/utils/Log';

/**
 * A Svelte action: calls `handler` on a click ANYWHERE inside the node, in the capture phase, so a
 * control inside that stops propagation (a reaction, a link) still counts. It is how a result drawn
 * by a component that knows nothing about the search (the feed's post card) tells the search
 * "this result was opened", without an event handler on a non-interactive element.
 *
 * The handler is read at click time, so a re-render that changes it needs no re-attach.
 */
export function onActivated(node: HTMLElement, handler: () => void) {
  let current = handler;
  const listener = () => {
    Log.d('SEARCH', 'a result was activated');
    current();
  };
  node.addEventListener('click', listener, true);
  return {
    update(next: () => void) {
      current = next;
    },
    destroy() {
      node.removeEventListener('click', listener, true);
    },
  };
}
