// @vitest-environment happy-dom
/**
 * THE REASON DIALOG OF A HIDE AND A DELETE (decision 14): the choice is handed to the caller as made,
 * and the reason stays OPTIONAL - confirming with nothing chosen hands back none, so an urgent removal
 * is never blocked on the form.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import ModerationActReasonDialog from './ModerationActReasonDialog.svelte';

const mounted: (() => void)[] = [];

function render(extra: Record<string, unknown> = {}) {
  const onConfirm = vi.fn();
  const target = document.createElement('div');
  document.body.append(target);
  const app = mount(ModerationActReasonDialog, {
    target,
    props: {
      open: true,
      title: 'Hide',
      confirmLabel: 'CONFIRM',
      onClose: vi.fn(),
      onConfirm,
      ...extra,
    },
  });
  flushSync();
  mounted.push(() => {
    unmount(app);
    target.remove();
  });
  const button = (label: string) =>
    [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
  return { onConfirm, button };
}

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  vi.restoreAllMocks();
});

describe('ModerationActReasonDialog', () => {
  it('sends the chosen code and the moderator words', () => {
    const { onConfirm, button } = render();
    button(m.post_harassment()).click();
    flushSync();
    const field = document.body.querySelector('textarea')!;
    field.value = '  said more ';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    button('CONFIRM').click();
    expect(onConfirm).toHaveBeenCalledWith({ reason: 'harassment', note: 'said more' });
  });

  it('sends the code alone when no words were typed', () => {
    const { onConfirm, button } = render();
    button(m.post_spam()).click();
    flushSync();
    button('CONFIRM').click();
    expect(onConfirm).toHaveBeenCalledWith({ reason: 'spam' });
  });

  it('is never blocked on the form: nothing chosen confirms with no reason, and a code can be taken back', () => {
    const { onConfirm, button } = render();
    button('CONFIRM').click();
    expect(onConfirm).toHaveBeenLastCalledWith(undefined);
    button(m.post_spam()).click();
    flushSync();
    button(m.post_spam()).click();
    flushSync();
    button('CONFIRM').click();
    expect(onConfirm).toHaveBeenLastCalledWith(undefined);
  });

  it('draws the refusal of the act inside the dialog', () => {
    render({ error: 'Out of scope' });
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('Out of scope');
  });

  it('ignores a confirm while the act is in flight', () => {
    const { onConfirm, button } = render({ loading: true });
    // Every control is disabled while loading; a click that still came through hands nothing back.
    button('CONFIRM').removeAttribute('disabled');
    button('CONFIRM').click();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
