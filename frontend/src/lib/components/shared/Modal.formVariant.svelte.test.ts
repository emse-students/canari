// @vitest-environment happy-dom
/**
 * `variant="form"` IS A PAGE ON A PHONE AND THE USUAL DIALOG FROM `sm` UP (owner, 2026-12-24).
 *
 * happy-dom computes no media query, so the two widths are pinned the way the code expresses them:
 * the `max-sm:` classes are the phone side and the `sm:` ones the wide side, on ONE panel. The
 * default (`confirm`) must stay exactly the dialog it was.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Modal from './Modal.svelte';

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const children = createRawSnippet(() => ({ render: () => '<p data-testid="child">x</p>' }));

function mountModal(props: Record<string, unknown>) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(Modal, {
    target,
    props: { open: true, title: 'T', onClose: () => {}, children, ...props },
  });
  mounted.push(() => unmount(component));
  flushSync();
  return {
    overlay: document.querySelector<HTMLElement>('[data-keyboard-aware-overlay]')!,
    panel: document.querySelector<HTMLElement>('[role="dialog"]')!,
    body: document.querySelector('[data-testid="child"]')!.parentElement!,
  };
}

it('phone: marks the overlay edge to edge, squares the panel and drops the card chrome', () => {
  const { overlay, panel } = mountModal({ variant: 'form' });
  expect(overlay.classList.contains('modal-phone-full')).toBe(true);
  expect(overlay.classList.contains('items-stretch')).toBe(true);
  for (const c of [
    'max-sm:rounded-none',
    'max-sm:border-0',
    'max-sm:shadow-none',
    'max-sm:max-w-none',
  ]) {
    expect(panel.classList.contains(c), c).toBe(true);
  }
});

it('wide: keeps the centred rounded dialog with its height cap', () => {
  const { overlay, panel } = mountModal({ variant: 'form' });
  expect(overlay.classList.contains('sm:items-center')).toBe(true);
  expect(panel.classList.contains('sm:rounded-2xl')).toBe(true);
  expect(panel.classList.contains('sm:max-h-[92dvh]')).toBe(true);
});

it('scrolls the body by itself and shows a back arrow only on a phone', () => {
  const { body } = mountModal({ variant: 'form' });
  expect(body.classList.contains('overflow-y-auto')).toBe(true);
  expect(body.classList.contains('min-h-0')).toBe(true);
  const back = document.querySelector<HTMLElement>('[data-modal-back]')!;
  expect(back.classList.contains('sm:hidden')).toBe(true);
  expect(document.querySelectorAll('[data-modal-header] button').length).toBe(2);
});

it('the back arrow closes through onClose, like the close button', () => {
  const onClose = vi.fn();
  mountModal({ variant: 'form', onClose });
  document.querySelector<HTMLElement>('[data-modal-back]')!.click();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('confirm (default) is unchanged: no phone page, no back arrow', () => {
  const { overlay, panel } = mountModal({});
  expect(overlay.classList.contains('modal-phone-full')).toBe(false);
  expect(document.querySelector('[data-modal-back]')).toBeNull();
  expect(panel.classList.contains('max-sm:rounded-none')).toBe(false);
  expect(panel.classList.contains('rounded-t-3xl')).toBe(true);
});

it('a form that is not dismissible draws no back arrow', () => {
  mountModal({ variant: 'form', dismissible: false });
  expect(document.querySelector('[data-modal-back]')).toBeNull();
});

it('a bodyClass that takes the scroll away (overflow-hidden) still scrolls on a phone', () => {
  const { body } = mountModal({
    variant: 'form',
    bodyClass: 'flex min-h-0 flex-col overflow-hidden',
  });
  expect(body.classList.contains('overflow-hidden')).toBe(true);
  expect(body.classList.contains('max-sm:overflow-y-auto')).toBe(true);
});
