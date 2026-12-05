import { Log } from '$lib/utils/Log';

/**
 * Bring a freshly opened editor into view and put the cursor in its first field.
 *
 * It is an ACTION, not an effect or a timer: an action runs once its element (children included) is
 * in the DOM, so there is no ordering to wait out. Scrolling is `nearest`, so an editor already
 * visible does not move, and focus is taken with `preventScroll` because the scroll is done here,
 * once, deliberately.
 */
export function revealOnMount(node: HTMLElement) {
  const first = node.querySelector<HTMLElement>('input, textarea, [contenteditable="true"]');
  Log.d('revealOnMount', 'editor opened', { focusable: first !== null });
  node.scrollIntoView?.({ block: 'nearest' });
  first?.focus({ preventScroll: true });
}
