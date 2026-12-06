// @vitest-environment happy-dom
/**
 * THE GAME MODE MODAL (owner, 2026-11-27): "Nouvelle partie", centered, three kinds in order (Apprentissage,
 * Entrainement, Classe - owner, 2026-12-01), the three levels under Entrainement only, "Jouer" commits. Pinned: the
 * kinds and levels, the current mode checked, "Jouer" hands the chosen mode to the caller (and nothing before it),
 * the ways out, Apprentissage turning "Jouer" into the way to the tutorial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MinesweeperModeModal from './MinesweeperModeModal.svelte';
import { historyOverlayStackDepth, initHistoryOverlayStack } from '$lib/utils/historyOverlayStack';
import type { MinesweeperLevel, PlayMode } from '$lib/minesweeper/levels';

const mounted: Array<() => void> = [];
let stopHistoryStack: () => void;
beforeEach(() => {
  // The listener the root layout installs in the app, and a stubbed traversal (as in Modal.dismissal).
  stopHistoryStack = initHistoryOverlayStack();
  vi.spyOn(history, 'back').mockImplementation(() => {});
  history.replaceState(null, '');
});
afterEach(() => {
  stopHistoryStack();
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function open(current: PlayMode = 'beginner', level: MinesweeperLevel = 'beginner') {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  const onPlay = vi.fn();
  const onClose = vi.fn();
  const app = mount(MinesweeperModeModal, {
    target: document.body,
    props: { current, level, onPlay, onClose, durationMs: 0 },
  });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  return { onPlay, onClose };
}

const cards = () => [...document.querySelectorAll<HTMLElement>('[data-mode]')];
const levels = () => [...document.querySelectorAll<HTMLElement>('[data-level]')];
const checked = (els: HTMLElement[]) =>
  els
    .filter((e) => e.getAttribute('aria-checked') === 'true')
    .map((e) => e.dataset.mode ?? e.dataset.level);
const play = () => document.querySelector<HTMLButtonElement>('[data-testid="mode-play"]')!;

describe('MinesweeperModeModal', () => {
  it('is a centered dialog with three big cards, Apprentissage first, each saying what it is', () => {
    open();
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true');
    expect(document.querySelector('h2')?.textContent).toBe('Nouvelle partie');
    expect(cards().map((c) => c.dataset.mode)).toEqual(['learn', 'training', 'ranked']);
    expect(cards().every((c) => c.getAttribute('role') === 'radio')).toBe(true);
    expect(cards()[0].textContent).toContain('Apprentissage');
    expect(cards()[0].textContent).toContain('Le tutoriel, pas à pas.');
    expect(cards()[1].textContent).toContain('Entraînement');
    expect(cards()[1].textContent).toContain("Indices permis, rien n'est compté.");
    expect(cards()[2].textContent).toContain('Classé');
    expect(cards()[2].textContent).toContain("Chrono et classement. Pas d'indice.");
    expect(document.body.textContent).not.toContain('Libre');
  });

  it('draws the three icons inside ONE identically sized box, so the titles line up (owner, 2026-12-06)', () => {
    open();
    const boxes = cards().map((c) => c.querySelector<HTMLElement>('[data-testid="mode-icon-box"]'));
    expect(boxes.every((b) => b !== null)).toBe(true);
    expect(new Set(boxes.map((b) => b!.className)).size).toBe(1);
    expect(boxes[0]!.className).toContain('size-8');
    expect(boxes.every((b) => b!.getAttribute('aria-hidden') === 'true')).toBe(true);
    expect(boxes.every((b) => b!.querySelectorAll('svg').length === 1)).toBe(true);
    expect(
      boxes.every((b) => b!.querySelector('svg')!.getAttribute('aria-hidden') === 'true')
    ).toBe(true);
    // Optical weight: no icon fills the box's width (a wide cap or trophy next to the narrow lamp looked larger).
    const widths = boxes.map((b) => Number(b!.querySelector('svg')!.getAttribute('width')));
    expect(widths.every((w) => w <= 24)).toBe(true);
    // The two new drawings are hand-made SVG, not a library icon.
    expect(boxes[0]!.querySelector('svg')!.getAttribute('data-icon')).toBe('cap');
    expect(boxes[2]!.querySelector('svg')!.getAttribute('data-icon')).toBe('trophy');
  });

  it('starts on the current mode, and shows the three levels under Entrainement only', () => {
    open('expert', 'expert');
    expect(checked(cards())).toEqual(['training']);
    expect(levels().map((l) => l.dataset.level)).toEqual(['beginner', 'intermediate', 'expert']);
    expect(checked(levels())).toEqual(['expert']);
    document.body.innerHTML = '';
    open('ranked', 'intermediate');
    expect(checked(cards())).toEqual(['ranked']);
    expect(levels()).toHaveLength(0);
  });

  it('hands nothing to the caller until "Jouer", then the chosen mode', () => {
    const { onPlay } = open('beginner', 'beginner');
    levels()
      .find((l) => l.dataset.level === 'intermediate')!
      .click();
    flushSync();
    expect(onPlay).not.toHaveBeenCalled();
    play().click();
    expect(onPlay).toHaveBeenCalledExactlyOnceWith('intermediate');
  });

  it('plays ranked, and a ranked game offers no level', () => {
    const { onPlay } = open();
    cards()
      .find((c) => c.dataset.mode === 'ranked')!
      .click();
    flushSync();
    expect(levels()).toHaveLength(0);
    play().click();
    expect(onPlay).toHaveBeenCalledExactlyOnceWith('ranked');
  });

  it('comes back to Entrainement on the stored level when ranked is left again', () => {
    const { onPlay } = open('ranked', 'expert');
    cards()
      .find((c) => c.dataset.mode === 'training')!
      .click();
    flushSync();
    play().click();
    expect(onPlay).toHaveBeenCalledExactlyOnceWith('expert');
  });

  it('closes on Escape, on the scrim and on the cross, choosing nothing', () => {
    const { onClose, onPlay } = open();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    document
      .querySelector<HTMLElement>('[data-testid="mode-modal"] > [role="presentation"]')!
      .click();
    expect(onClose).toHaveBeenCalledTimes(2);
    document.querySelector<HTMLButtonElement>('button[aria-label="Fermer"]')!.click();
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(onPlay).not.toHaveBeenCalled();
  });

  it('closes on the Android Back key, like every overlay: it takes a history entry, so Back never leaves the game (reading item 13)', () => {
    const { onClose, onPlay } = open();
    expect(historyOverlayStackDepth()).toBe(1);
    // The event a WebView delivers when the physical Back button is pressed.
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPlay).not.toHaveBeenCalled();
    expect(historyOverlayStackDepth()).toBe(0);
  });

  it('releases its history entry when it closes by Escape, by Jouer or when it goes', () => {
    open();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(historyOverlayStackDepth()).toBe(0);
    while (mounted.length) mounted.pop()!();
    document.body.innerHTML = '';
    // Jouer hands the choice over; the parent then unmounts the modal, which releases the entry.
    open();
    expect(historyOverlayStackDepth()).toBe(1);
    play().click();
    flushSync();
    while (mounted.length) mounted.pop()!();
    expect(historyOverlayStackDepth()).toBe(0);
    open();
    expect(historyOverlayStackDepth()).toBe(1);
    while (mounted.length) mounted.pop()!();
    expect(historyOverlayStackDepth()).toBe(0);
  });

  it('is a roving radiogroup: one tab stop, arrows move and pick, focus enters on open', () => {
    open('beginner', 'beginner');
    const tabStop = (els: HTMLElement[]) => els.filter((e) => e.getAttribute('tabindex') === '0');
    expect(tabStop(cards())).toHaveLength(1);
    expect(tabStop(cards())[0].dataset.mode).toBe('training');
    const lv = () => [...document.querySelectorAll<HTMLElement>('[data-level]')];
    expect(tabStop(lv())[0].dataset.level).toBe('beginner');
    lv()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    flushSync();
    expect(lv()[1].getAttribute('aria-checked')).toBe('true');
    expect(tabStop(lv())[0].dataset.level).toBe('intermediate');
    expect(document.activeElement).toBe(lv()[1]);
  });

  it('says where to change later; Apprentissage turns "Jouer" into the way to the tutorial, handing no mode', () => {
    const { onPlay } = open();
    expect(document.body.textContent).toContain(
      'Tu pourras changer ensuite depuis la pastille en bas.'
    );
    expect(document.querySelector('a[href*="/games/tutorial"]')).toBeNull();
    cards()[0].click();
    flushSync();
    expect(levels()).toHaveLength(0);
    const go = document.querySelector<HTMLAnchorElement>('[data-testid="mode-play"]');
    expect(go?.tagName).toBe('A');
    expect(go?.getAttribute('href')).toContain('/games/tutorial');
    expect(onPlay).not.toHaveBeenCalled();
  });

  it('stays compact enough to fit a 360 x 640 phone with Android insets, without an inner scroll (review of #4222)', () => {
    // Measured in Chrome in a REAL 360 px wide frame at 360 x 640 with the audit's insets (top 84, bottom 60: a stage of 496, 472 for the dialog):
    // the old spacing needed 554 (an inner scroll, the last line cut, even with 36/48 insets); this one needs 443. jsdom has no layout, so the
    // classes that carry the measure are pinned - a looser gap or a taller "Jouer" would bring the overflow back.
    open('beginner');
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.className).toContain('gap-3');
    expect(dialog.className).not.toContain('gap-4');
    expect(dialog.className).toContain('p-3');
    expect(document.querySelector('[data-testid="mode-modal"]')!.className).toContain('p-3');
    // "Jouer" stays a 48 px target (min-h-12), never below.
    expect(play().className).toContain('min-h-12');
    expect(document.querySelectorAll('[role="radio"][data-mode]')).toHaveLength(3);
    // Three kinds stack as rows (a 360 px phone leaves no room for three columns); the tutorial link under "Jouer" is gone.
    expect(document.querySelector('[role="radiogroup"]')!.className).toContain('flex-col');
  });
});
