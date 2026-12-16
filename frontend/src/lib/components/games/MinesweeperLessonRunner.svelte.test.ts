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
import { ALL_LESSON_IDS, locateLesson } from '$lib/minesweeper/tutorial/path';
import { TUTORIAL_PROGRESS_KEY, loadTutorialProgress } from '$lib/minesweeper/tutorial/progress';
import { FLAG_PRIMARY_STORAGE_KEY } from '$lib/minesweeper/controls';
import MinesweeperLessonRunner from './MinesweeperLessonRunner.svelte';
import source from './MinesweeperLessonRunner.svelte?raw';
import miniGridSource from './MinesweeperMiniGrid.svelte?raw';

const declare = vi.hoisted(() => vi.fn());
vi.mock('$lib/minesweeper/api', () => ({ declareMinesweeperAchievement: declare }));

let app: ReturnType<typeof mount> | null = null;

function open(id: string) {
  app = mount(MinesweeperLessonRunner, {
    target: document.body,
    props: { place: locateLesson(id)! },
  });
  flushSync();
}

beforeEach(() => {
  declare.mockReset().mockResolvedValue([]);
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

  it('gives the bubble ONE fixed height, scrolling inside itself, so the panel never jumps and the page never grows (D4, 2026-12-01)', async () => {
    open('one_one');
    const bubble = () => testId('tutorial-bubble')!;
    // No hidden copy of the longest text any more: the box is one height, whatever it says.
    expect(document.querySelector('[data-testid="tutorial-bubble-ghost"]')).toBeNull();
    expect(bubble().className).toContain('overflow-y-auto');
    expect(bubble().parentElement!.className).toContain('ms-bubble');
    const css = source.slice(source.indexOf('<style>'));
    expect(css).toMatch(/\.ms-bubble \{[^}]*height: var\(--ms-bubble-h\)/);
    expect(css).toContain('overscroll-behavior: contain');
    // Pressing the lamp swaps WHICH text is live, inside the same box.
    await press(lamp());
    expect(testId('tutorial-hint')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid="tutorial-hint"]')).toHaveLength(1);
    expect(
      testId('tutorial-bubble')!.querySelector('[data-testid="tutorial-hint"]')
    ).not.toBeNull();
  });

  it('explains the three colours under the grid, always', () => {
    open('flag');
    expect(testId('tutorial-legend')?.textContent).toContain('Mine sûre');
    expect(testId('tutorial-legend')?.textContent).toContain('Groupe de cases');
    expect(testId('tutorial-legend')?.textContent).toContain('Case sûre');
    // One row while it fits, and it wraps rather than clip when a larger text size outgrows the width.
    expect(testId('tutorial-legend')!.className).toContain('flex-wrap');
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
    // The grid stays on screen, locked, with the last step's marks and no bottom bar; the bubble now says the success above the last hint.
    expect(cell(8)).not.toBeNull();
    expect(testId('tutorial-bottom-bar')).toBeNull();
    // The last step's explanation (the "why") stays reachable under the summary, in the bubble.
    expect(
      testId('tutorial-bubble')!.querySelector('[data-testid="tutorial-hint"]')
    ).not.toBeNull();
    expect(document.querySelector('[data-mark]')).not.toBeNull();
    expect(loadTutorialProgress().done).toEqual(['flag']);
    expect(pic().dataset.pose).toBe('flag');
    expect(testId('tutorial-solved-summary')?.textContent).toContain('Leçon réussie !');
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
    expect(document.querySelector('[data-mark]')).not.toBeNull();
    // ANNOUNCED: focus moves to the panel's title, which a screen reader reads out.
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.textContent).toContain('Leçon réussie !');
    expect(testId('tutorial-bubble')?.contains(document.activeElement)).toBe(true);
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
    expect(testId('tutorial-solved-summary')?.textContent).toContain('Motif maîtrisé !');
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

describe('the lesson fits the screen (owner, 2026-12-01: every lesson scrolled on a phone)', () => {
  it('is a fixed-height flex column: the header, the legend and the bar never shrink, the board region takes the rest', () => {
    open('flag');
    const section = document.querySelector('section')!;
    expect(section.className).toContain('h-full');
    expect(section.className).toContain('min-h-0');
    expect(section.className).toContain('flex-col');
    expect(section.querySelector('header')!.className).toContain('shrink-0');
    expect(testId('tutorial-legend')!.className).toContain('shrink-0');
    // THE LEGEND WRAPS, never clips (a label cut to "Case sure" at text 130% on 360 px).
    expect(testId('tutorial-legend')!.className).toContain('flex-wrap');
    expect(testId('tutorial-legend')!.className).not.toMatch(/whitespace-nowrap|overflow-hidden/);
    const region = testId('tutorial-board-region')!;
    expect(region.className).toContain('flex-1');
    expect(region.className).toContain('min-h-0');
    // A SIZE container, so the grid sizes its cells from the height as well as the width.
    expect(region.getAttribute('style')).toContain('container-type: size');
  });

  it('puts the header on one row, the title never clipped, and Le Pic and Le Pic small beside a full-width bubble', () => {
    open('flag');
    expect(document.querySelector('h1')!.className).not.toMatch(/truncate|line-clamp/);
    expect(testId('tutorial-family')!.className).not.toMatch(/truncate|line-clamp/);
    expect(testId('tutorial-bubble')!.parentElement!.className).toContain('flex-1');
    expect(document.querySelector('[data-testid="tutorial-bubble"]')!.className).not.toContain(
      'invisible'
    );
  });

  it('keeps the bottom bar a fixed row in the column, never sticky and never a hard-coded offset', () => {
    open('flag');
    const bar = testId('tutorial-bottom-bar')!;
    const cls = bar.className;
    // The column ends at the scroller's content box (which the shell pads by the tab bar), so the bar rests on it.
    expect(cls).toContain('shrink-0');
    // A MINIMUM height, never a fixed one: a label that wraps at a larger text size grows the bar. Three columns, the
    // outer two sized on their longest word (`minmax(min-content, 1fr)`: equal while they fit, never narrower than their longest word), so "Recommencer" is never cut by a fixed 4rem cell.
    expect(cls).toContain('min-h-20');
    expect(cls).not.toMatch(/(^|\s)h-20(\s|$)/);
    expect(cls).toContain('grid-cols-[minmax(min-content,1fr)_auto_minmax(min-content,1fr)]');
    expect(testId('tutorial-skip')!.className).not.toMatch(/(^|\s)w-16(\s|$)/);
    expect(cls).not.toMatch(/(^|\s)(fixed|sticky)(\s|$)/);
    expect(cls).not.toContain('bottom-[');
    expect(cls).not.toContain('min-h-36');
    // Full-bleed: the page gutter is cancelled by a negative margin.
    expect(cls).toContain('-mx-4');
    expect(bar.contains(testId('tutorial-lamp'))).toBe(true);
    expect(bar.contains(testId('tutorial-skip'))).toBe(true);
    expect(bar.textContent).toContain('Recommencer');
    // The lamp disc is 56 px (3.5rem) with the label and the dots BESIDE it.
    expect(source).toMatch(/\.lamp-button \{[^}]*width: 3\.5rem;[^}]*height: 3\.5rem;/);
    expect(testId('tutorial-lamp')!.className).toContain('items-center');
  });

  it('sizes the board cells from the board slot, which is what the counter and the gestures leave', () => {
    const grid = miniGridSource;
    expect(grid).toContain('100cqh');
    expect(grid).toContain('--ms-rows');
    expect(grid).toMatch(/\[--ms-cell:max\(1rem,/);
    // No guessed allowance for the counter and the gestures: it was outgrown by a larger text size.
    expect(grid).not.toContain('--ms-chrome');
    expect(grid).toMatch(/data-testid="tutorial-board-slot"/);
    // Size containment is asserted on the slot's own element, not anywhere in the source.
    expect(grid).toMatch(
      /<div\s+class="[^"]*items-center-safe[^"]*overflow-auto[^"]*"\s+style="container-type: size;"\s+data-testid="tutorial-board-slot"/
    );
  });
});

describe('the solved state never takes the board its height (2026-12-01: the slot fell to 0-12 px at text 130% on 360x640)', () => {
  it('says the success in the bubble and keeps only the actions in a bar-high panel', async () => {
    open('flag');
    await flag(cell(8));
    const summary = testId('tutorial-solved-summary')!;
    // The bubble is the ONE fixed-height box: the summary lives in it, so the panel under the grid adds nothing.
    expect(testId('tutorial-bubble')!.contains(summary)).toBe(true);
    expect(summary.querySelector('h2')).not.toBeNull();
    expect(testId('tutorial-solved-name')).not.toBeNull();
    const panel = testId('tutorial-solved')!;
    expect(panel.querySelector('h2')).toBeNull();
    expect(panel.contains(testId('tutorial-solved-progress'))).toBe(false);
    expect(panel.contains(testId('tutorial-solved-actions'))).toBe(true);
    // As tall as the bottom bar it replaces, never a stack of rows with their own padding.
    expect(panel.className).toContain('min-h-20');
    expect(panel.className).toContain('shrink-0');
    expect(panel.className).not.toMatch(/(^|\s)py-3(\s|$)/);
  });

  it('gives a short screen its rows back: a smaller bubble floor and a tighter column under the short variant', () => {
    expect(source).toContain('short:[--ms-bubble-h:clamp(5rem,13dvh,12rem)]');
    expect(source).not.toContain('max-height:44rem');
    expect(source).toContain('short:gap-1.5');
    open('flag');
    expect(document.querySelector('section')!.className).toContain('short:gap-1.5');
  });
});

describe('the solve is announced once, and both bars share one height', () => {
  it('drops the bubble live region while solved: the focused title is the only announcement', async () => {
    open('flag');
    expect(testId('tutorial-bubble')!.getAttribute('role')).toBe('status');
    await flag(cell(8));
    const bubbleEl = testId('tutorial-bubble')!;
    expect(bubbleEl.getAttribute('role')).toBeNull();
    expect(bubbleEl.getAttribute('aria-live')).toBeNull();
    expect(bubbleEl.querySelector('[aria-live], [role="status"]')).toBeNull();
    expect(document.activeElement?.tagName).toBe('H2');
  });

  it('gives the playing bar and the solved panel the same height token', async () => {
    expect(source).toMatch(/const barHeight = 'min-h-20';/);
    expect(source.match(/\{barHeight\}/g)).toHaveLength(2);
    open('flag');
    expect(testId('tutorial-bottom-bar')!.className).toContain('min-h-20');
    await flag(cell(8));
    expect(testId('tutorial-solved')!.className).toContain('min-h-20');
  });
});

/**
 * TWO LAYOUT DEFECTS READ ON 2026-12-02 (`1.8.5-alpha.5`). happy-dom has no layout, so what is pinned here is the
 * structure that carries the fix; the capture on a short window / at text 130 % is the gate.
 */
describe('the first-choice card on a short window', () => {
  it('lets the lesson take its natural height while the card is up, and gives the room back at the choice', async () => {
    localStorage.clear();
    open('reveal');
    const section = document.querySelector<HTMLElement>('section[data-choosing]')!;
    expect(section).not.toBeNull();
    expect(section.className).toContain('short:h-auto');
    expect(testId('tutorial-board-region')!.className).toContain('short:min-h-80');

    await press(document.querySelector<HTMLElement>('[data-choice="dig"]')!);

    expect(document.querySelector('section[data-choosing]')).toBeNull();
    expect(testId('tutorial-board-region')!.className).not.toContain('min-h-80');
  });
});

describe('the solved summary row at a large text size', () => {
  it('wraps instead of squeezing the title: a truncating pill, a rem floor on the title, the count on the right', () => {
    expect(source).toMatch(/data-testid="tutorial-solved-summary"/);
    const row = source.slice(source.indexOf('{#snippet solvedSummary()}'));
    expect(row).toContain('flex flex-wrap');
    expect(row).toMatch(
      /max-w-full min-w-0 truncate[^"]*"\s+title=\{lesson\.title\(\)\}\s+data-testid="tutorial-solved-name"/
    );
    expect(row).toContain('min-w-40');
    expect(row).toContain('title={lesson.title()}');
    expect(row).toContain('ms-auto shrink-0');
  });
});

describe('the training declaration', () => {
  const solveFlagLesson = async () => {
    const place = locateLesson(LESSONS.at(-1)!.id)!;
    open(place.lesson.id);
    const width = place.lesson.rows[0].length;
    for (const [x, y] of place.lesson.goal.reveal) await press(cell(y * width + x));
    for (const [x, y] of place.lesson.goal.flag) await flag(cell(y * width + x));
  };
  const allBut = (id: string) => ({
    done: [...ALL_LESSON_IDS].filter((l) => l !== id),
    lampUsed: false,
  });

  it('declares the training once, on the solve that completes it', async () => {
    const last = LESSONS.at(-1)!.id;
    localStorage.setItem(TUTORIAL_PROGRESS_KEY, JSON.stringify(allBut(last)));
    await solveFlagLesson();
    expect(declare.mock.calls).toEqual([['tutorial_done']]);
  });

  it('declares nothing when a lesson is replayed after the training was complete', async () => {
    localStorage.setItem(
      TUTORIAL_PROGRESS_KEY,
      JSON.stringify({ done: [...ALL_LESSON_IDS], lampUsed: false })
    );
    await solveFlagLesson();
    expect(declare).not.toHaveBeenCalled();
  });

  it('declares nothing while the training is incomplete', async () => {
    await solveFlagLesson();
    expect(declare).not.toHaveBeenCalled();
  });
});
