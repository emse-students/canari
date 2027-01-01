<script lang="ts">
  import { Check, Menu } from '@lucide/svelte';
  import { onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import Button from '$lib/components/ui/Button.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import LePic from '$lib/components/games/LePic.svelte';
  import PathScenery from '$lib/components/games/PathScenery.svelte';
  import {
    PATH_FAMILIES,
    TUTORIAL_TABS,
    countDone,
    firstUndone,
    shortName,
    tabLessons,
    type TutorialTab,
  } from '$lib/minesweeper/tutorial/path';
  import { isWithinBand } from '$lib/minesweeper/tutorial/pathScroll';
  import { parseTab, tabUrl } from '$lib/navigation/tabQuery';
  import { internalPath } from '$lib/utils/internalPath';
  import { loadTutorialProgress } from '$lib/minesweeper/tutorial/progress';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE TUTORIAL PATH (owner, 2026-11-27): two tabs, "Les bases" and "Motifs", each a zigzag of diamond tiles -
   * done is green with a check, the current one is yellow with Le Pic standing on it, the rest are plain.
   * **The order is advised and EVERYTHING STAYS OPEN**: every tile is a link, whatever is done. Under the tabs,
   * the progress of the family the player is in and a "Continue" button to the first lesson not done.
   * There is no streak, no flame, no medal and no points - a tutorial and its levels, nothing that calls the
   * player back (charter, principle 3). Progress is per device (`progress.ts`).
   * docs/wiki/frontend/modules/minesweeper.md, "The tutorial path"
   */
  const progress = loadTutorialProgress();
  const done = $derived(new Set(progress.done));

  /** With no `?tab=`, the path opens on the basics until they are all done, then on the patterns. */
  const autoTab: TutorialTab = firstUndone('basics', new Set(progress.done))
    ? 'basics'
    : 'patterns';
  /**
   * THE OPEN TAB LIVES IN THE URL (`?tab=`, read once, written with `replaceState` through `tabQuery`): a lesson's Back
   * link carries the tab of its family, so returning from a pattern lands on Motifs, not on the default.
   */
  let tab = $state<TutorialTab>(parseTab(page.url.searchParams.get('tab'), TUTORIAL_TABS, autoTab));

  /**
   * Opens a tab and brings ITS path into view. The other tab's path has another length, so the scroll position of the
   * old one means nothing here: after the new stack is drawn (`await tick()`) the page goes to its own target.
   */
  async function selectTab(next: TutorialTab) {
    tab = next;
    void goto(resolve(internalPath(tabUrl(page.url, next, autoTab))), {
      shallow: true,
      replace: true,
      state: page.state,
    });
    await tick();
    scrollToTarget('tab');
  }

  const lessons = $derived(tabLessons(tab));
  const families = $derived(PATH_FAMILIES[tab]);
  const current = $derived(firstUndone(tab, done));
  /** The family the "Continue" button leads into, or null when the tab is complete. */
  const currentFamily = $derived(
    current ? (families.find((f) => f.lessons.includes(current)) ?? null) : null
  );

  /** The scenery of each family along the path, in turn (decoration, see `PathScenery`). */
  const SCENERY = ['cart', 'headframe', 'ore'] as const;

  /** The zigzag: each tile's horizontal offset from the centre of the path, in rem, cycling. */
  const ZIGZAG = [2.2, -2.2, -5.9, -1.6, 2.8, 5.9, 2.8, -1.6] as const;

  const tabItems = $derived(
    TUTORIAL_TABS.map((key) => {
      const all = tabLessons(key);
      const count = String(countDone(all, done));
      const total = String(all.length);
      return {
        key,
        /** A COMPLETE tab wears a check, as in the design (owner mockup, 2026-11-28). */
        icon: count === total ? Check : undefined,
        label:
          key === 'basics'
            ? m.minesweeper_path_tab_basics({ done: count, total })
            : m.minesweeper_path_tab_patterns({ done: count, total }),
      };
    })
  );

  /** Where a lesson of this tab sits in the zigzag, counted across families so the path flows on. */
  function offsetOf(lessonId: string): number {
    const at = lessons.findIndex((l) => l.id === lessonId);
    return ZIGZAG[at % ZIGZAG.length];
  }

  function stateOf(id: string): 'done' | 'current' | 'todo' {
    return done.has(id) ? 'done' : id === current?.id ? 'current' : 'todo';
  }

  function tileLabel(id: string, title: string): string {
    const state = stateOf(id);
    return state === 'done'
      ? m.minesweeper_path_tile_done({ name: title })
      : state === 'current'
        ? m.minesweeper_path_tile_current({ name: title })
        : m.minesweeper_path_tile_todo({ name: title });
  }

  /** The 1-based position of a lesson within its family, for a tile too small for its name. */
  function positionInFamily(lessons: readonly { id: string }[], id: string): number {
    return lessons.findIndex((l) => l.id === id) + 1;
  }

  let pathEl: HTMLDivElement | undefined;

  /**
   * WHERE THE PAGE BRINGS THE PLAYER: the first lesson not done of the open tab (the current tile) or, when the tab is
   * complete, the bottom of the stack, which is its FIRST lesson (the path runs upward). The motion follows the system
   * setting: none under `prefers-reduced-motion`. Logged with the answer, so a path that did not move says why.
   */
  function scrollToTarget(reason: 'mount' | 'tab' | 'catalogue') {
    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = reason === 'mount' || reduced ? 'auto' : 'smooth';
    const current = pathEl?.querySelector<HTMLElement>('a[data-state="current"]');
    const target = current ?? pathEl?.querySelector<HTMLElement>('a[data-lesson]');
    console.debug('[minesweeper] path scroll target', {
      reason,
      tab,
      found: target !== null && target !== undefined,
      kind: current ? 'current' : target ? 'first-lesson' : 'none',
      behavior,
    });
    if (!target) return;
    // The band the player sees the path in: the scroller's top edge down to the pinned sheet. A target already
    // wholly inside it needs no scroll - centring it would move a page that overflows by a few points (iPhone).
    const scroller = target.closest<HTMLElement>('.page-scroll-wrap');
    const sheet = pathEl?.querySelector<HTMLElement>('[data-testid="tutorial-continue"]');
    if (scroller && sheet) {
      const bandTop = scroller.getBoundingClientRect().top;
      const bandBottom = sheet.getBoundingClientRect().top;
      if (isWithinBand(target.getBoundingClientRect(), bandTop, bandBottom)) {
        console.debug('[minesweeper] path scroll skipped: the target is already visible', {
          reason,
        });
        return;
      }
    }
    target.scrollIntoView({ block: 'center', behavior });
  }

  /**
   * THE CATALOGUE BUTTON of the bottom sheet: the pattern catalogue IS the "Motifs" tab, so it opens that tab (which then
   * scrolls to its target) or, when it is open already, brings the target back into view.
   */
  async function openCatalogue() {
    console.debug('[minesweeper] path catalogue opened', { from: tab });
    if (tab !== 'patterns') {
      await selectTab('patterns');
      return;
    }
    await tick();
    scrollToTarget('catalogue');
  }

  /** THE PATH OPENS ON ITS TARGET (the path runs upward, so a long catalogue starts far below the top). */
  onMount(() => scrollToTarget('mount'));

  console.debug('[minesweeper] tutorial path opened', { done: progress.done.length });
</script>

<div class="flex flex-1 flex-col gap-4" data-testid="tutorial-path" bind:this={pathEl}>
  <SegmentedControl
    items={tabItems}
    value={tab}
    onSelect={selectTab}
    label={m.minesweeper_path_tabs_label()}
  />

  <p
    class="text-text-main rounded-2xl border-b-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel) px-3 py-2.5 text-sm"
    data-testid="path-intro"
  >
    {tab === 'basics' ? m.minesweeper_path_intro_basics() : m.minesweeper_path_intro_patterns()}
  </p>

  <!-- THE PATH RUNS UPWARD (owner mockup, 2026-11-28): the first lesson is at the bottom, next to the sheet. Only the
       VISUAL order is reversed (`flex-col-reverse`); the DOM, the tab order and a reader's order stay first-to-last. The
       tiles carry the path: no label beside them (a tile's accessible name is its full title), a banner marks each family. -->
  <div class="path-board relative flex flex-col-reverse gap-6" data-testid="path-stack">
    {#each families as family, fi (family.key)}
      {const scenery = $derived(SCENERY[fi % SCENERY.length])}
      <section
        aria-labelledby="family-{tab}-{family.key}"
        data-testid="path-family"
        class="relative"
      >
        <PathScenery
          kind={scenery}
          class="absolute {fi % 2 === 0 ? 'left-0' : 'right-0'} {scenery === 'headframe'
            ? 'bottom-4'
            : 'top-1/2'}"
        />
        <!-- The family's SIGN: a banner on the path, the name and nothing else (the progress is the sheet's). -->
        <h2
          id="family-{tab}-{family.key}"
          class="font-display text-text-main relative z-1 mx-auto mb-2 w-max max-w-full rounded-full border-b-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel) px-4 py-1.5 text-sm font-bold"
        >
          {family.label()}
        </h2>
        <ol class="relative flex flex-col-reverse">
          {#each family.lessons as lesson (lesson.id)}
            {const state = $derived(stateOf(lesson.id))}
            {const dx = $derived(offsetOf(lesson.id))}
            {const name = $derived(shortName(lesson.title()))}
            <!-- The CURRENT row carries `mt-6`: Le Pic (64px) is taller than the 58px row and its head reaches into the row ABOVE
               (the path runs upward), where the next tile's diamond overhangs too (Mi 9T: node 2 over the avatar). -->
            <li
              class="relative flex h-14.5 items-center justify-center {state === 'current'
                ? 'mt-6'
                : ''}"
            >
              <a
                href={resolve('/games/tutorial/[id]', { id: lesson.id })}
                class="path-tile"
                data-state={state}
                data-lesson={lesson.id}
                aria-label={tileLabel(lesson.id, lesson.title())}
                title={lesson.title()}
                style:--path-dx="{dx}rem"
              >
                <span class="path-face">
                  {#if state === 'done'}
                    <Check size={26} strokeWidth={3.5} />
                  {:else}
                    <span class="path-name">
                      {name.length > 5 ? String(positionInFamily(family.lessons, lesson.id)) : name}
                    </span>
                  {/if}
                </span>
              </a>
              {#if state === 'current'}
                <span
                  class="pointer-events-none absolute bottom-1 {dx >= 0
                    ? 'path-pic-left'
                    : 'path-pic-right'}"
                  style:--path-dx="{dx}rem"
                >
                  <LePic size={64} mood="happy" pose="rest" />
                </span>
              {/if}
            </li>
          {/each}
        </ol>
      </section>
    {/each}
  </div>

  <!-- THE BOTTOM SHEET of the design (owner mockup, 2026-11-28): the family's progress and "Continuer" stay under the
       thumb whatever the length of the path - the ONLY place where the progress is written. It is `sticky` at `bottom-0`
       of the shell's scroll wrapper, whose padding edge IS the top of the tab bar (the wrapper reserves
       `--bottom-nav-reserve` where the app has one): the same convention as the lesson's bar. -->
  <section
    class="sticky bottom-0 z-10 -mx-4 mt-auto -mb-(--page-column-top) space-y-3 rounded-t-3xl border-t-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel) p-4 shadow-lg md:-mx-8"
    data-testid="tutorial-continue"
  >
    {#if current && currentFamily}
      {const total = $derived(currentFamily.lessons.length)}
      {const count = $derived(countDone(currentFamily.lessons, done))}
      <div class="flex items-center gap-3">
        <span class="text-text-muted text-sm font-semibold">{currentFamily.label()}</span>
        <div
          class="bg-cn-bg h-2.5 flex-1 overflow-hidden rounded-full"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={count}
          aria-label={currentFamily.label()}
        >
          <div class="bg-green-ok h-full rounded-full" style:width="{(count / total) * 100}%"></div>
        </div>
        <span class="text-text-main text-sm font-bold">{count} / {total}</span>
      </div>
      <div class="flex gap-2.5">
        <Button
          variant="soft"
          icon
          class="min-h-14 w-14"
          aria-label={m.minesweeper_path_catalogue()}
          onclick={openCatalogue}
          data-testid="tutorial-catalogue"
        >
          <Menu size={24} strokeWidth={2.4} />
        </Button>
        <Button
          variant="success"
          href={resolve('/games/tutorial/[id]', { id: current.id })}
          class="font-display min-h-14 flex-1 text-lg font-bold"
        >
          {m.minesweeper_path_continue({ name: shortName(current.title()) })}
        </Button>
      </div>
    {:else}
      <p class="text-text-main text-sm font-semibold">{m.minesweeper_path_all_done()}</p>
      <Button href={resolve('/games/play')} class="font-display min-h-14 w-full text-lg font-bold">
        {m.minesweeper_tutorial_play()}
      </Button>
    {/if}
  </section>
</div>

<style>
  /* THE BOARD of the design: a faint checkerboard under the path (the text colour at 4%, so it follows the theme). */
  .path-board {
    background-image: conic-gradient(
      color-mix(in srgb, var(--text-main) 4%, transparent) 25%,
      transparent 0 50%,
      color-mix(in srgb, var(--text-main) 4%, transparent) 0 75%,
      transparent 0
    );
    background-size: 6rem 6rem;
    border-radius: var(--radius-2xl);
    padding-block: 0.5rem;
  }
  /* A diamond tile: a rounded square turned 45 degrees, its label turned back. Colour comes from the app's
     tokens (green-ok, accent, surface); the hard edge is the same colour pulled toward black. */
  .path-tile {
    display: block;
    transform: translateX(var(--path-dx, 0));
    width: 3.5rem;
    height: 3.5rem;
    flex: none;
  }
  .path-face {
    width: 3.5rem;
    height: 3.5rem;
    border-radius: var(--radius-lg);
    transform: rotate(45deg);
    display: flex;
    align-items: center;
    justify-content: center;
    transition: transform 120ms ease-out;
  }
  .path-face > :global(*) {
    transform: rotate(-45deg);
  }
  .path-tile[data-state='done'] .path-face {
    background: var(--green-ok);
    color: var(--cn-surface-solid);
    box-shadow: 0.3rem 0.3rem 0 color-mix(in srgb, var(--green-ok) 70%, black);
  }
  .path-tile[data-state='current'] .path-face {
    background: var(--accent);
    color: var(--color-cn-ink);
    box-shadow:
      0.3rem 0.3rem 0 color-mix(in srgb, var(--accent) 70%, black),
      0 0 0 0.375rem color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .path-tile[data-state='todo'] .path-face {
    background: var(--ms-tile);
    color: var(--text-muted);
    box-shadow: 0.3rem 0.3rem 0 var(--ms-tile-edge);
  }
  .path-tile:hover .path-face,
  .path-tile:focus-visible .path-face {
    transform: rotate(45deg) translateY(-0.125rem);
  }
  .path-tile:focus-visible {
    outline: 2px solid var(--accent-icon);
    outline-offset: 0.5rem;
  }
  .path-name {
    font-family: var(--font-display);
    font-weight: 700;
    font-size: var(--text-base);
  }
  /* Le Pic stands beside the current tile, on the side with the room. */
  .path-pic-left {
    right: 50%;
    margin-right: calc(2.5rem - var(--path-dx, 0rem));
  }
  .path-pic-right {
    left: 50%;
    margin-left: calc(2.5rem + var(--path-dx, 0rem));
  }
  @media (prefers-reduced-motion: reduce) {
    .path-face {
      transition: none;
    }
  }
</style>
