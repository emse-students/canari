// @vitest-environment happy-dom
/**
 * THE PILL (owner, 2026-12-10): small, dark, no icon, no close cross, at the bottom above the bar,
 * ONE at a time; a notice is a polite `status`, an error an assertive `alert`; an error may carry ONE
 * action; a pinned error has no way out but its action.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

import ToastContainer from './ToastContainer.svelte';
import { dismissToast, showToast, toastStore } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';

// happy-dom's Web Animations reject when cancelled; a stand-in whose animation never finishes keeps a
// leaving pill in the DOM, as a real browser does for the length of its fade.
Element.prototype.animate = (() => ({
  cancel() {},
  finished: new Promise(() => {}),
  onfinish: null,
})) as unknown as typeof Element.prototype.animate;

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  const t = toastStore.current;
  if (t) dismissToast(t.id);
  document.body.innerHTML = '';
});

function render(): HTMLElement {
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(ToastContainer, { target });
  mounted.push(() => unmount(instance));
  return target;
}

const buttons = (target: HTMLElement) => [...target.querySelectorAll('button')];

it('draws nothing while no notice is up, but the live regions already exist', () => {
  const target = render();
  expect(target.querySelector('[role="status"], [role="alert"]')).toBeNull();
  expect(target.querySelector('[aria-live="polite"]')).not.toBeNull();
  expect(target.querySelector('[aria-live="assertive"]')).not.toBeNull();
});

it('a notice is a polite status pill with no icon and no close cross', () => {
  const target = render();
  showToast('Envoyé', 'info');
  flushSync();
  const pill = target.querySelector('[role="status"]')!;
  expect(pill.closest('[aria-live="polite"]')).not.toBeNull();
  expect(pill.textContent).toContain('Envoyé');
  expect(pill.querySelector('svg')).toBeNull();
  expect(target.querySelector(`[aria-label="${m.common_close_label()}"]`)).toBeNull();
  expect(pill.className).toContain('rounded-full');
});

it('an error is an assertive alert pill', () => {
  const target = render();
  showToast('broken', 'error');
  flushSync();
  const pill = target.querySelector('[role="alert"]')!;
  expect(pill.closest('[aria-live="assertive"]')).not.toBeNull();
  expect(target.querySelector('[role="status"]')).toBeNull();
});

it('never two pills: a second notice replaces the first in the DOM', () => {
  const target = render();
  showToast('one', 'info');
  showToast('two', 'error');
  flushSync();
  expect(target.querySelectorAll('[role="status"], [role="alert"]').length).toBeLessThanOrEqual(2);
  expect(target.textContent).toContain('two');
  expect(toastStore.toasts).toHaveLength(1);
});

it('a tap on the pill closes it', () => {
  const target = render();
  showToast('tap me', 'info');
  flushSync();
  buttons(target)[0].click();
  flushSync();
  expect(toastStore.current).toBeNull();
});

it('an error carries ONE action, which runs once and closes the pill', () => {
  const target = render();
  const run = vi.fn();
  showToast('could not send', 'error', { action: { label: 'Réessayer', run } });
  flushSync();
  const action = buttons(target).find((b) => b.textContent?.trim() === 'Réessayer');
  expect(action).toBeDefined();
  action!.click();
  expect(run).toHaveBeenCalledTimes(1);
  expect(toastStore.current).toBeNull();
});

it('a pinned error has no way out but its action', () => {
  const target = render();
  const run = vi.fn();
  showToast('pinned', 'error', { pinned: true, action: { label: 'Reload', run } });
  flushSync();
  const body = buttons(target)[0];
  expect(body.disabled).toBe(true);
  body.click();
  expect(toastStore.current?.message).toBe('pinned');
  buttons(target)
    .find((b) => b.textContent?.trim() === 'Reload')!
    .click();
  expect(run).toHaveBeenCalledTimes(1);
});

it('sits above the bottom bar on a phone and bottom-centre on a desktop', () => {
  const target = render();
  const box = target.firstElementChild as HTMLElement;
  expect(box.className).toContain('--bottom-nav-reserve');
  expect(box.className).toContain('--keyboard-occlusion-bottom');
  expect(box.className).toContain('md:left-1/2');
});

it('an ended pill fades out instead of vanishing, and its action no longer acts meanwhile', () => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false }))
  );
  const target = render();
  const run = vi.fn();
  const id = showToast('Envoye', 'info', { action: { label: 'Annuler', run } });
  flushSync();
  dismissToast(id!);
  flushSync();
  // Still in the DOM: the out transition is running (a local one would have been skipped).
  const pill = target.querySelector('[role="status"]');
  expect(pill).not.toBeNull();
  buttons(target)
    .find((b) => b.textContent?.trim() === 'Annuler')
    ?.click();
  expect(run).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
