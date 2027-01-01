<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { playBackLabel } from '$lib/canaquiz/playBackLabel';
  import BackArrow from '$lib/components/layout/BackArrow.svelte';
  import CanaCharacter from '../CanaCharacter.svelte';
  import AnswerShape from './AnswerShape.svelte';
  import { DEFAULT_CHARACTER, type CanaquizCharacter } from '$lib/canaquiz/character';
  import { companionsOf } from '$lib/canaquiz/companions';

  /**
   * THE ONE STAGE OF EVERY PLAYER SCREEN (owner, 2026-12-17, on the code page at 1912 px: "beaucoup de
   * vide", a narrow column stuck to the top, a seam where the column's background met the page's, and no
   * way back). The stage owns what a screen must not each redo: the background over the WHOLE viewport
   * (so no seam), the column centred on both axes at every size, the soft drifting shapes and, on a wide
   * screen, the player's character with two friends, and the way back.
   *
   * It draws nothing of the game: a screen puts its content in the column. Nothing moves under
   * `prefers-reduced-motion` or when `still` is set. docs/wiki/frontend/modules/canaquiz.md, "The player's stage".
   */
  interface Props {
    /** The colour of the whole viewport: the reveal and the final screen take over the page. */
    surface?: '' | 'win' | 'lose' | 'party';
    /**
     * `shapes`: the four answer shapes drift behind the column. `sides`: the same, but only OUTSIDE the column
     * (a wide screen), so nothing sits behind a question, its timer or its tiles. `full`: shapes, and the
     * characters beside the column on a wide screen. `none`: nothing.
     */
    ambient?: 'none' | 'shapes' | 'sides' | 'full';
    /** The player's own character, one of the three that keep company on a wide screen. */
    character?: CanaquizCharacter;
    /**
     * Where the arrow goes when the app has no history to give: the structural parent. ABSENT for a person
     * who has no Canari behind them (a guest on the QR link), who gets no arrow rather than one to nowhere.
     */
    backHref?: string;
    /** Skip every animation (tests, screenshots). */
    still?: boolean;
    children: Snippet;
  }

  let {
    surface = '',
    ambient = 'shapes',
    character = DEFAULT_CHARACTER,
    backHref,
    still = false,
    children,
  }: Props = $props();

  let reduced = $state(false);
  /** The document is hidden: nothing drifts for nobody (the animations are paused, not removed). */
  let hidden = $state(false);
  onMount(() => {
    reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const sync = () => (hidden = document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  });
  const calm = $derived(still || reduced);
  const friends = $derived(companionsOf(character));

  /** Where each drifting shape rests (percent of the viewport), its size step and its own rhythm. */
  const SCATTER = [
    { x: 7, y: 14, s: 3, r: -14, d: 0 },
    { x: 88, y: 10, s: 2, r: 12, d: 0.6 },
    { x: 18, y: 78, s: 2, r: 20, d: 1.2 },
    { x: 79, y: 70, s: 3, r: -8, d: 0.3 },
    { x: 93, y: 44, s: 1, r: 30, d: 0.9 },
    { x: 4, y: 30, s: 1, r: -24, d: 1.5 },
  ] as const;
</script>

<div class={['stage', surface, { paused: hidden }]} data-surface={surface} data-ambient={ambient}>
  <div class="ambient" aria-hidden="true">
    {#if ambient !== 'none'}
      {#each SCATTER as spot, i (i)}
        <span
          class="drift s{spot.s} {calm ? 'calm' : ''}"
          style="left:{spot.x}%;top:{spot.y}%;--r:{spot.r}deg;animation-delay:{spot.d}s"
        >
          <AnswerShape index={i % 4} class="drift-shape k{i % 4}" />
        </span>
      {/each}
    {/if}
    {#if ambient === 'full'}
      <div class="friends">
        <div class="side">
          <CanaCharacter
            {character}
            mood="joy"
            fill
            decorative
            class="friend own {calm ? '' : 'bob'}"
          />
        </div>
        <div class="side">
          <CanaCharacter
            character={friends[0]}
            mood="happy"
            fill
            decorative
            class="friend {calm ? '' : 'bob'}"
          />
          <CanaCharacter
            character={friends[1]}
            mood="happy"
            fill
            decorative
            class="friend small {calm ? '' : 'bob'}"
          />
        </div>
      </div>
    {/if}
  </div>

  {#if backHref}
    <div class="back" data-play-back>
      <BackArrow href={backHref} label={playBackLabel()} class="" />
    </div>
  {/if}

  <div class={['col', { 'has-back': Boolean(backHref) }]}>
    {@render children()}
  </div>
</div>

<style>
  .stage {
    --stage-ink: var(--text-main);
    position: relative;
    isolation: isolate;
    display: flex;
    flex-direction: column;
    min-height: 100dvh;
    width: 100%;
    box-sizing: border-box;
    overflow: hidden;
    color: var(--stage-ink);
    font-family: var(--font-body);
    background:
      radial-gradient(
        60rem 40rem at 12% 8%,
        color-mix(in srgb, var(--cq-b) 16%, transparent),
        transparent 70%
      ),
      radial-gradient(
        56rem 38rem at 92% 94%,
        color-mix(in srgb, var(--cq-d) 24%, transparent),
        transparent 70%
      ),
      radial-gradient(
        40rem 30rem at 85% 12%,
        color-mix(in srgb, var(--cq-c) 14%, transparent),
        transparent 70%
      ),
      var(--cn-bg);
  }
  .stage.win {
    --stage-ink: var(--cq-white);
    background: var(--cq-win-surface);
  }
  .stage.lose {
    --stage-ink: var(--cq-white);
    background: var(--cq-lose-surface);
  }
  .stage.party {
    /* The party gradient is light in BOTH themes, so its text is the fixed dark ink, never the theme's. */
    --stage-ink: var(--cq-on-accent);
    background: linear-gradient(160deg, var(--cq-party-1), var(--cq-party-2));
  }

  .col {
    position: relative;
    z-index: 1;
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    width: 100%;
    max-width: 26rem;
    margin: 0 auto;
    padding: 1rem 1.2rem calc(1.4rem + var(--safe-area-inset-bottom, 0px));
    box-sizing: border-box;
  }
  .col.has-back {
    padding-top: 3.5rem;
  }
  @media (min-width: 48rem) {
    .col {
      max-width: 32rem;
      padding-block: 2.5rem calc(2.5rem + var(--safe-area-inset-bottom, 0px));
    }
    .col.has-back {
      padding-top: 2.5rem;
    }
  }

  .back {
    position: absolute;
    z-index: 2;
    top: max(0.5rem, var(--safe-area-inset-top, 0px));
    left: 0.5rem;
    display: flex;
    align-items: center;
    color: var(--stage-ink);
  }
  /* The arrow takes the stage ink, so it reads on the green, red and party surfaces as on the page. */
  .back :global(a) {
    color: var(--stage-ink);
  }
  @media (min-width: 48rem) {
    .back {
      top: 1.25rem;
      left: 1.25rem;
    }
  }

  .ambient {
    position: absolute;
    inset: 0;
    z-index: 0;
    pointer-events: none;
    overflow: hidden;
  }
  .drift {
    position: absolute;
    display: block;
    opacity: 0.3;
    transform: rotate(var(--r));
    animation: cq-stage-drift 6s ease-in-out infinite;
  }
  .drift.calm {
    animation: none;
  }
  .paused .drift,
  .paused :global(.friend.bob) {
    animation-play-state: paused;
  }
  /* Behind a question nothing may sit: its shapes live only beside the column, so none on a phone. */
  .stage[data-ambient='sides'] .drift {
    display: none;
  }
  @media (min-width: 64rem) {
    .stage[data-ambient='sides'] .drift {
      display: block;
    }
  }
  .drift.s1 {
    width: 1.5rem;
    height: 1.5rem;
  }
  .drift.s2 {
    width: 2.25rem;
    height: 2.25rem;
  }
  .drift.s3 {
    width: 3.25rem;
    height: 3.25rem;
  }
  @media (min-width: 64rem) {
    .drift {
      opacity: 0.42;
    }
    .drift.s1 {
      width: 2.5rem;
      height: 2.5rem;
    }
    .drift.s2 {
      width: 4rem;
      height: 4rem;
    }
    .drift.s3 {
      width: 6rem;
      height: 6rem;
    }
  }
  :global(.drift-shape) {
    display: block;
    width: 100%;
    height: 100%;
  }
  :global(.drift-shape.k0) {
    color: var(--cq-a);
  }
  :global(.drift-shape.k1) {
    color: var(--cq-b);
  }
  :global(.drift-shape.k2) {
    color: var(--cq-c);
  }
  :global(.drift-shape.k3) {
    color: var(--cq-d);
  }
  /* On a coloured surface the answer colours would vanish into it or fight it: white shapes instead. */
  .win :global(.drift-shape),
  .lose :global(.drift-shape),
  .party :global(.drift-shape) {
    color: var(--cq-white);
  }
  .win .drift,
  .lose .drift,
  .party .drift {
    opacity: 0.22;
  }
  @keyframes cq-stage-drift {
    50% {
      transform: translateY(-0.9rem) rotate(calc(var(--r) + 8deg));
    }
  }

  .friends {
    display: none;
  }
  /* Beside the column, never behind it: only where there is room for both, and room above the fold. */
  @media (min-width: 64rem) and (min-height: 34rem) {
    .friends {
      position: absolute;
      inset-inline: 0;
      bottom: 0;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      padding-inline: clamp(2rem, 9vw, 12rem);
    }
    .side {
      display: flex;
      align-items: flex-end;
      gap: 1.5rem;
    }
    .friends :global(.friend) {
      width: clamp(6rem, 9vw, 11rem);
      aspect-ratio: 156 / 228;
      height: auto;
    }
    .friends :global(.friend.own) {
      width: clamp(8rem, 12vw, 15rem);
    }
    .friends :global(.friend.small) {
      width: clamp(4.5rem, 6.5vw, 8rem);
    }
    .friends :global(.friend.bob.small) {
      animation-delay: 0.7s;
    }
    .friends :global(.friend.bob) {
      animation: cq-stage-bob 2.6s ease-in-out infinite;
    }
  }
  @keyframes cq-stage-bob {
    50% {
      transform: translateY(-0.6rem);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .drift,
    .friends :global(.friend.bob) {
      animation: none;
    }
  }
</style>
