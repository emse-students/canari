// @vitest-environment happy-dom
/**
 * THE "A VENIR" DRAWER IS A MODAL DIALOG, SO IT OWNS THE KEYBOARD: focus moves in when it opens,
 * Tab stays inside, Escape closes it, and focus goes back to the opener when it closes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { setLocale } from '$lib/paraglide/runtime';
import { flushMacrotask } from '../../../test/flush';
import AgendaDrawer from './AgendaDrawer.svelte';

const mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
});

const children = createRawSnippet(() => ({
  render: () => '<button data-inner type="button">inner</button>',
}));

function setup() {
  setLocale('en', { reload: false });
  const opener = document.createElement('button');
  opener.textContent = 'open';
  document.body.appendChild(opener);
  opener.focus();
  const props = $state({ open: false, title: 'Upcoming', onClose: vi.fn(), children });
  mounted.push(mount(AgendaDrawer, { target: document.body, props }));
  flushSync();
  return { opener, props };
}

/** Opens the drawer and lets the portal move settle, as a browser would before the next key. */
async function openDrawer(props: { open: boolean }) {
  props.open = true;
  flushSync();
  await flushMacrotask();
  flushSync();
}

describe('AgendaDrawer keyboard contract', () => {
  it('moves focus into the dialog when it opens', async () => {
    const { props } = setup();
    await openDrawer(props);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('keeps Tab inside the dialog (wraps from the last control to the first)', async () => {
    const { props } = setup();
    await openDrawer(props);
    const dialog = document.querySelector('[role="dialog"]')!;
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button'));
    const last = controls[controls.length - 1];
    last.focus();
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    dialog.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(controls[0]);
  });

  it('closes on Escape from inside the dialog', async () => {
    const { props } = setup();
    await openDrawer(props);
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('gives focus back to the opener when it closes', async () => {
    const { opener, props } = setup();
    await openDrawer(props);
    expect(document.activeElement).not.toBe(opener);
    props.open = false;
    flushSync();
    expect(document.activeElement).toBe(opener);
  });
});
