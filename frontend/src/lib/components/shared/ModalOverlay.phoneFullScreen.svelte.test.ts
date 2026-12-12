// @vitest-environment happy-dom
/**
 * `phoneFullScreen`: below `sm` the panel IS the screen (no plate margin, no tint, the safe areas and
 * the keyboard padded inside the panel); from `sm` up the ordinary centred panel. The default keeps
 * the bottom sheet with its margin. Every exit still goes through `onClose` (owner, 2026-11-29: the
 * mail composer on a phone).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte';
import { initHistoryOverlayStack } from '$lib/utils/historyOverlayStack';
import ModalOverlay from './ModalOverlay.svelte';

let stop: () => void;
beforeEach(() => {
  stop = initHistoryOverlayStack();
  vi.spyOn(history, 'back').mockImplementation(() => {});
  history.replaceState(null, '');
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const body = createRawSnippet(() => ({ render: () => '<div><button>Go</button></div>' }));

async function open(phoneFullScreen: boolean, onClose = vi.fn(), flushSheet = true) {
  const app = mount(ModalOverlay, {
    target: document.body,
    props: { open: true, label: 'T', onClose, phoneFullScreen, flushSheet, children: body },
  });
  flushSync();
  await tick();
  const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const plate = panel.parentElement!;
  return { app, panel, plate, onClose };
}

/** The classes that apply below `sm` (no responsive prefix). */
function phoneClasses(el: HTMLElement): string[] {
  return [...el.classList].filter((c) => !c.includes(':'));
}

describe('ModalOverlay phoneFullScreen', () => {
  it('the default is a bottom sheet flush with the screen edge, the inset as inner padding', async () => {
    const { app, plate, panel } = await open(false);
    expect(phoneClasses(plate)).toEqual(expect.arrayContaining(['items-end', 'bg-black/40']));
    // No margin on a phone: the plate pads only the keyboard, the sheet sits at bottom 0.
    expect(phoneClasses(plate).some((c) => /^p[xyt]?-/.test(c))).toBe(false);
    expect(phoneClasses(plate)).toContain('pb-[var(--keyboard-occlusion-bottom,0px)]');
    // The inset is INSIDE the sheet, with square bottom corners; centred dialogs keep their margin.
    expect([...panel.classList]).toEqual(
      expect.arrayContaining([
        'max-sm:rounded-b-none',
        'max-sm:w-full',
        'max-sm:pb-[max(1rem,var(--safe-area-inset-bottom,0px))]',
      ])
    );
    expect([...plate.classList]).toEqual(expect.arrayContaining(['sm:items-center', 'sm:p-4']));
    expect(phoneClasses(panel).some((c) => c.startsWith('pt-'))).toBe(false);
    unmount(app);
  });

  it('flushSheet={false} keeps the margined, rounded panel (compact menus, the boot gate)', async () => {
    const { app, plate, panel } = await open(false, vi.fn(), false);
    expect(phoneClasses(plate)).toContain('p-4');
    expect([...panel.classList].some((c) => c.startsWith('max-sm:'))).toBe(false);
    unmount(app);
  });

  it('full screen on a phone: no margin, no tint, the safe areas and the keyboard inside the panel', async () => {
    const { app, plate, panel } = await open(true);
    const plateOnPhone = phoneClasses(plate);
    expect(plateOnPhone).toContain('items-stretch');
    expect(plateOnPhone.some((c) => /^p[bxy]?-/.test(c) || c.startsWith('bg-'))).toBe(false);
    expect([...plate.classList]).toEqual(expect.arrayContaining(['sm:items-center', 'sm:p-4']));
    expect(phoneClasses(panel)).toEqual(
      expect.arrayContaining([
        'pt-[var(--safe-area-inset-top,0px)]',
        'pb-[calc(var(--safe-area-inset-bottom,0px)+var(--keyboard-occlusion-bottom,0px))]',
      ])
    );
    unmount(app);
  });

  it('Escape still closes through onClose', async () => {
    const { app, panel, onClose } = await open(true);
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).toHaveBeenCalled();
    unmount(app);
  });
});
