// @vitest-environment happy-dom
/**
 * A CONFIRM OVER A FORM PAGE: ONE ESCAPE CLOSES ONE LAYER, THE TOP ONE.
 *
 * On a phone a `variant="form"` modal is the whole screen, and the question it asks ("discard the
 * changes?") is a second `Modal` portalled over it. Both window listeners are live, so the panel's
 * stop is what keeps the Escape from closing the form under the question as well.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Modal from './Modal.svelte';
import { historyOverlayStackDepth, clearHistoryOverlayStack } from '$lib/utils/historyOverlayStack';

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  clearHistoryOverlayStack();
  document.body.innerHTML = '';
});

const children = createRawSnippet(() => ({ render: () => '<button>ok</button>' }));

function open(title: string, variant: 'form' | 'confirm', onClose: () => void) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(Modal, {
    target,
    props: { open: true, title, variant, onClose, children },
  });
  mounted.push(() => unmount(component));
  flushSync();
  return document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${title}"]`)!;
}

const escapeFrom = (el: Element) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

it('Escape inside the confirm closes the confirm only; the form page stays', () => {
  const closeForm = vi.fn();
  const closeConfirm = vi.fn();
  const form = open('Form', 'form', closeForm);
  const confirm = open('Confirm', 'confirm', closeConfirm);

  escapeFrom(confirm.querySelector('button')!);
  expect(closeConfirm).toHaveBeenCalledTimes(1);
  expect(closeForm).not.toHaveBeenCalled();

  // Once the question is gone, the next Escape belongs to the form page.
  escapeFrom(form.querySelector('button')!);
  expect(closeForm).toHaveBeenCalledTimes(1);
  expect(historyOverlayStackDepth()).toBeLessThanOrEqual(1);
});
