// @vitest-environment happy-dom
/**
 * ONE LESSON SCREEN (owner, 2026-11-27). Pinned: Le Pic and his bubble (the goal, then each step of the lamp,
 * his mood following), the miner's lamp (a label, the step dots, a pulse until first used and none after, and
 * none at all under reduced motion by CSS), the legend, restart, a mine, solving ONCE and recording it, the
 * solved screen (the flag, the family progress, the next lesson, back to the path) and "Passer".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { LESSONS } from '$lib/minesweeper/tutorial/lessons';
import { PATTERNS } from '$lib/minesweeper/tutorial/patterns';
import { locateLesson } from '$lib/minesweeper/tutorial/path';
import { TUTORIAL_PROGRESS_KEY, loadTutorialProgress } from '$lib/minesweeper/tutorial/progress';
import { FLAG_PRIMARY_STORAGE_KEY } from '$lib/minesweeper/controls';
import MinesweeperLessonRunner from './MinesweeperLessonRunner.svelte';

let app: ReturnType<typeof mount> | null = null;

function open(id: string) {
  app = mount(MinesweeperLessonRunner, {
    target: document.body,
    props: { place: locateLesson(id)! },
  });
  flushSync();
}

beforeEach(() => {
  localStorage.clear();
  // The gestures were chosen already: the first-time choice has its own test.
  localStorage.setItem(FLAG_PRIMARY_STORAGE_KEY, '0');
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  if (app) unmount(app, { outro: false });
  app = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const testId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const lamp = () => testId('tutorial-lamp')!;
const cell = (i: number) => document.querySelector<HTMLButtonElement>(`[data-cell="${i}"]`)!;
const pic = () => document.querySelector<SVGElement>('svg[data-pose]')!;
const byText = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('button, a')].find((b) =>
    b.textContent?.trim().startsWith(text)
  )!;
/** The flag is the other gesture: a right click here. */
const flag = async (el: HTMLElement) => {
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  flushSync();
  await tick();
};
const press = async (el: HTMLElement) => {
  el.click();
  flushSync();
  await tick();
};

describe('a lesson screen', () => {
  it('says the goal first, with Le Pic thinking, and shows the family position', () => {
    open('reveal');
    expect(testId('tutorial-goal')?.textContent).toContain('Creuse la case entourée en vert');
    expect(pic().dataset.mood).toBe('think');
    expect(pic().dataset.pose).toBe('rest');
    expect(testId('tutorial-progress')?.textContent).toContain(`1 / ${LESSONS.length}`);
  });

  it('walks the lamp: each step in the bubble, Le Pic pointing, glad on the last, then hides', async () => {
    open('flag'); // two steps
    expect(lamp().getAttribute('aria-label')).toBe('Indice');
    await press(lamp());
    expect(testId('tutorial-hint')?.textContent).toContain(
      "Ce 1 ne touche qu'une seule case cachée"
    );
    expect(document.body.textContent).toContain('Indice 1 / 2');
    expect(pic().dataset.pose).toBe('point');
    expect(pic().dataset.mood).toBe('neutral');
    expect(lamp().getAttribute('aria-label')).toBe('Indice suivant');
    await press(lamp());
    expect(testId('tutorial-hint')?.textContent).toContain('Cette case est donc une mine sûre');
    expect(pic().dataset.mood).toBe('happy');
    expect(lamp().getAttribute('aria-label')).toBe("Masquer l'indice");
    await press(lamp());
    expect(testId('tutorial-hint')).toBeNull();
    expect(testId('tutorial-goal')).not.toBeNull();
    expect(pic().dataset.pose).toBe('rest');
  });

  it('lights the lamp while a hint is shown, with one dot per step', async () => {
    open('flag');
    expect(lamp().querySelector('svg[data-lit]')?.getAttribute('data-lit')).toBe('false');
    expect(lamp().querySelectorAll('span[aria-hidden="true"] > span')).toHaveLength(2);
    await press(lamp());
    expect(lamp().querySelector('svg[data-lit]')?.getAttribute('data-lit')).toBe('true');
  });

  it('pulses the lamp until it was used once on this device, and never again', async () => {
    open('flag');
    const disc = () => lamp().querySelector('.lamp-button')!;
    expect(disc().classList.contains('lamp-pulse')).toBe(true);
    await press(lamp());
    expect(disc().classList.contains('lamp-pulse')).toBe(false);
    expect(loadTutorialProgress().lampUsed).toBe(true);
    // Another lesson, later: it stays still.
    unmount(app!, { outro: false });
    document.body.innerHTML = '';
    open('chord');
    expect(lamp().querySelector('.lamp-button')!.classList.contains('lamp-pulse')).toBe(false);
  });

  it('keeps the bubble as tall as its LONGEST text, so the panel never jumps when a hint replaces the goal (D4)', async () => {
    open('one_one');
    const ghosts = () => document.querySelectorAll('[data-testid="tutorial-bubble-ghost"]');
    // goal + every hint + the loss, minus the one on show.
    const hints = LESSONS.concat(PATTERNS).find((l) => l.id === 'one_one')!.hints.length;
    expect(ghosts()).toHaveLength(hints + 1);
    for (const g of ghosts()) {
      expect(g.className).toContain('invisible');
      expect(g.getAttribute('aria-hidden')).toBe('true');
      // A ghost carries no test id a reader or a test could take for the live text.
      expect(g.querySelector('[data-testid]')).toBeNull();
    }
    // Pressing the lamp swaps WHICH text is live, never how many there are, and never adds an animation.
    await press(lamp());
    expect(ghosts()).toHaveLength(hints + 1);
    expect(testId('tutorial-hint')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid="tutorial-hint"]')).toHaveLength(1);
    expect(
      document.querySelector('[role="status"]')!.querySelector('[data-testid="tutorial-hint"]')
    ).not.toBeNull();
  });

  it('explains the three colours under the grid, always', () => {
    open('flag');
    expect(testId('tutorial-legend')?.textContent).toContain('Mine sûre');
    expect(testId('tutorial-legend')?.textContent).toContain('Groupe de cases');
    expect(testId('tutorial-legend')?.textContent).toContain('Case sûre');
    // One row: it never wraps (short labels, no `flex-wrap`).
    expect(testId('tutorial-legend')!.className).not.toContain('flex-wrap');
  });

  it('has the lesson header: a back arrow, the family over the lesson title, the position, one segment per lesson', () => {
    open('flag');
    expect(testId('tutorial-family')?.textContent?.trim()).toBe('Les bases');
    expect(document.querySelector('h1')?.textContent?.trim()).toBe('Poser un drapeau');
    expect(testId('tutorial-progress')?.textContent?.trim()).toMatch(
      new RegExp('^[0-9]+ [/] [0-9]+$')
    );
    expect(testId('tutorial-back')?.getAttribute('aria-label')).toBe('Retour au parcours');
    expect(testId('tutorial-back')?.getAttribute('href')).toContain('/games/tutorial');
  });

  it('says a mine is a mine, with Le Pic worried; restart plays it again', async () => {
    open('flag'); // the mine is the bottom-right cell
    await press(cell(8));
    expect(testId('tutorial-lost')).not.toBeNull();
    expect(pic().dataset.mood).toBe('worried');
    await press(byText('Recommencer'));
    expect(testId('tutorial-lost')).toBeNull();
    expect(pic().dataset.mood).toBe('think');
  });

  it('records a solved lesson ONCE and shows the solved screen: the flag, the progress, the next lesson', async () => {
    open('flag');
    await flag(cell(8));
    expect(testId('tutorial-solved')).not.toBeNull();
    // The grid stays on screen under the panel, locked, with the last step's marks and no bottom bar.
    expect(cell(8)).not.toBeNull();
    expect(testId('tutorial-bottom-bar')).toBeNull();
    expect(testId('tutorial-hint')).not.toBeNull();
    expect(loadTutorialProgress().done).toEqual(['flag']);
    expect(pic().dataset.pose).toBe('flag');
    expect(testId('tutorial-solved')?.textContent).toContain('Leçon réussie !');
    expect(testId('tutorial-solved-progress')?.textContent?.trim()).toBe(`1 / ${LESSONS.length}`);
    expect(testId('tutorial-solved-next')?.getAttribute('href')).toContain(
      `/games/tutorial/${LESSONS[2].id}`
    );
    expect(testId('tutorial-solved-back')?.getAttribute('href')).toContain('/games/tutorial');
    expect(JSON.parse(localStorage.getItem(TUTORIAL_PROGRESS_KEY)!).done).toEqual(['flag']);
  });

  it('after the solve the grid is locked, the last step marks stay, and the success is announced', async () => {
    open('flag'); // the mine is the bottom-right cell; every other cell is a safe one still hidden
    await flag(cell(8));
    expect(testId('tutorial-solved')).not.toBeNull();
    // LOCKED: a click on another cell changes nothing (no reveal, no loss, the panel stays).
    const before = cell(0).outerHTML;
    await press(cell(0));
    expect(cell(0).outerHTML).toBe(before);
    expect(testId('tutorial-lost')).toBeNull();
    expect(testId('tutorial-solved')).not.toBeNull();
    // The last step's marks are drawn on the grid (the lit cell wears the hint's ring).
    expect(testId('tutorial-hint')).not.toBeNull();
    expect(document.querySelector('[data-mark]')).not.toBeNull();
    // ANNOUNCED: focus moves to the panel's title, which a screen reader reads out.
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.textContent).toContain('Leçon réussie !');
    expect(testId('tutorial-solved')?.contains(document.activeElement)).toBe(true);
  });

  it('says "Motif maitrise" for a pattern, with the pattern name and the next one', async () => {
    const first = PATTERNS[0];
    const place = locateLesson(first.id)!;
    app = mount(MinesweeperLessonRunner, { target: document.body, props: { place } });
    flushSync();
    // Solve it the way a player does: open what the lesson asks, flag what it asks.
    const board = first.goal;
    for (const [x, y] of board.reveal) await press(cell(y * first.rows[0].length + x));
    for (const [x, y] of board.flag) await flag(cell(y * first.rows[0].length + x));
    expect(testId('tutorial-solved')?.textContent).toContain('Motif maîtrisé !');
    expect(testId('tutorial-solved-name')?.textContent?.trim()).toBe('B1');
    expect(testId('tutorial-solved-next')?.textContent).toContain('Motif suivant ·');
    expect(testId('tutorial-solved-next')?.getAttribute('href')).toContain(PATTERNS[1].id);
    expect(testId('tutorial-solved-back')?.getAttribute('href')).toMatch(/\?tab=patterns$/);
  });

  it('skips without recording: "Passer" leads to the next lesson, and the path at the end', () => {
    open('reveal');
    expect(testId('tutorial-skip')?.getAttribute('href')).toContain(
      `/games/tutorial/${LESSONS[1].id}`
    );
    expect(loadTutorialProgress().done).toEqual([]);
    unmount(app!, { outro: false });
    document.body.innerHTML = '';
    open(LESSONS.at(-1)!.id);
    expect(testId('tutorial-skip')?.getAttribute('href')).toMatch(/\/games\/tutorial\?tab=basics$/);
  });
});

describe('learning continues before a game (owner, 2026-12-01)', () => {
  /** Plays a lesson to its goal the way a player does. */
  async function solveLast(place: NonNullable<ReturnType<typeof locateLesson>>) {
    app = mount(MinesweeperLessonRunner, { target: document.body, props: { place } });
    flushSync();
    const lesson = place.lesson;
    const width = lesson.rows[0].length;
    for (const [x, y] of lesson.goal.reveal) await press(cell(y * width + x));
    for (const [x, y] of lesson.goal.flag) await flag(cell(y * width + x));
  }

  it('after the last lesson of the basics the primary action is the first pattern, not a game', async () => {
    await solveLast(locateLesson(LESSONS.at(-1)!.id)!);
    const next = testId('tutorial-solved-next');
    expect(next?.getAttribute('href')).toContain(`/games/tutorial/${PATTERNS[0].id}`);
    expect(next?.textContent).toContain('Les motifs ·');
    expect(testId('tutorial-solved')?.querySelector('a[href$="/games/play"]')).toBeNull();
  });

  it('after the last pattern there is nothing left to learn: a game is the primary action', async () => {
    await solveLast(locateLesson(PATTERNS.at(-1)!.id)!);
    expect(testId('tutorial-solved-next')).toBeNull();
    expect(testId('tutorial-solved')?.querySelector('a[href$="/games/play"]')).not.toBeNull();
  });

  it('skip keeps the tab own order: the end of the basics leaves for the path', () => {
    open(LESSONS.at(-1)!.id);
    expect(testId('tutorial-skip')?.getAttribute('href')).toMatch(/\/games\/tutorial\?tab=basics$/);
  });
});

describe('the bottom bar and the tab bar', () => {
  it('sits above the shell measure of the tab bar, never a hard-coded offset (iPhone reading, 2026-11-27)', () => {
    open('flag');
    const cls = testId('tutorial-bottom-bar')!.className;
    // THE MECHANISM: `sticky` at the wrapper's padding edge (which the shell sets on the tab bar), never `fixed` - the
    // shell's scroll wrapper is the containing block of a fixed child, so a fixed bar scrolled away with the page.
    expect(cls).toContain('sticky');
    expect(cls).toContain('bottom-0');
    expect(cls).not.toMatch(/(^|\s)fixed(\s|$)/);
    // Full-bleed: the page gutter is cancelled by a negative margin; no rail offset, no spacer in front of it.
    expect(cls).toContain('-mx-4');
    expect(cls).not.toContain('md:left-24');
    expect(testId('tutorial-bottom-bar')!.previousElementSibling?.className ?? '').not.toContain(
      'h-40'
    );
    expect(cls).not.toContain('bottom-(--bottom-nav-reserve)');
    // No literal rem/px bottom offset competes with the measure.
    expect(cls).not.toContain('bottom-[');
    // CONTENT-SIZED (review of #4222): a min-height, never a fixed height, so a larger OS font grows the bar instead of
    // overflowing it; the lamp column has a fixed width so the two labels never move the other controls (measured at
    // 360 x 640: 151 px at the goal and at a hint, against 160 px fixed before).
    expect(cls).toContain('min-h-36');
    expect(cls).not.toMatch(/(^|\s)h-40(\s|$)/);
    expect(testId('tutorial-lamp')!.className).toContain('w-28');
    // Its three controls are all inside the bar, so none can sit under the tab bar.
    const bar = testId('tutorial-bottom-bar')!;
    expect(bar.contains(testId('tutorial-lamp'))).toBe(true);
    expect(bar.contains(testId('tutorial-skip'))).toBe(true);
    expect(bar.textContent).toContain('Recommencer');
  });

  it('asks the gestures the first time, and keeps the choice for the game', () => {
    localStorage.removeItem(FLAG_PRIMARY_STORAGE_KEY);
    open('reveal');
    expect(testId('controls-choice')).not.toBeNull();
    document.querySelector<HTMLButtonElement>('[data-choice="flag"]')!.click();
    flushSync();
    expect(testId('controls-choice')).toBeNull();
    expect(localStorage.getItem(FLAG_PRIMARY_STORAGE_KEY)).toBe('1');
    expect(testId('tutorial-gestures')?.textContent).toContain('Clic gauche : drapeau');
  });
});
