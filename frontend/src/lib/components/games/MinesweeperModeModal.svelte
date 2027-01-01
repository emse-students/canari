<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { untrack } from 'svelte';
  import {
    closeHistoryOverlayFromUi,
    pushHistoryOverlay,
    releaseHistoryOverlay,
  } from '$lib/utils/historyOverlayStack';
  import { fade, scale } from 'svelte/transition';
  import { X } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import LePic from '$lib/components/games/LePic.svelte';
  import MinerCap from '$lib/components/games/MinerCap.svelte';
  import MinerLamp from '$lib/components/games/MinerLamp.svelte';
  import MinerTrophy from '$lib/components/games/MinerTrophy.svelte';
  import { focusTrap } from '$lib/actions/focusTrap.svelte';
  import { rovingTarget } from '$lib/components/ui/rovingFocus';
  import { LEVELS, type MinesweeperLevel, type PlayMode } from '$lib/minesweeper/levels';
  import { levelLabel } from '$lib/minesweeper/modeLabels';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE GAME MODE MODAL, "Nouvelle partie" (owner, 2026-11-27): ONE centered chooser, replacing the bottom sheet
   * of the four modes. Three big cards, in the order a newcomer climbs them (owner, 2026-12-01): "Apprentissage"
   * (the tutorial, put forward instead of a link under the button), "Entraînement" (hints allowed, nothing counted)
   * and "Classé" (timed and ranked, no hint) - the three levels under Entraînement, and a "Jouer" button that
   * commits, or opens the tutorial when Apprentissage is picked. It opens by itself when a game is launched (`askMode`, set by the `/games/play` route); afterwards, and any time, the pastille
   * of the bottom bar opens this same modal. The game's own stored settings are written by the caller, exactly
   * as before (`canari.minesweeper.unranked` and `.level`): this component only chooses.
   * docs/wiki/frontend/modules/minesweeper.md, "The game mode modal"
   */
  interface Props {
    /** The mode of the game about to start: where the choice begins. */
    current: PlayMode;
    /** The level Entraînement plays at, when it is picked (the stored one). */
    level: MinesweeperLevel;
    /** "Jouer": the chosen mode, the ranked game or an unranked level. */
    onPlay: (mode: PlayMode) => void;
    /** Escape, the scrim or the close button: nothing is chosen. */
    onClose: () => void;
    /** Length of the modal's own motion, the game's animation setting applied (0 = none). */
    durationMs: number;
  }

  let { current, level, onPlay, onClose, durationMs }: Props = $props();

  type Kind = 'learn' | 'training' | 'ranked';

  /** The three kinds, in the order a newcomer climbs them (owner, 2026-12-01). */
  const KINDS: { kind: Kind; title: () => string; desc: () => string }[] = [
    { kind: 'learn', title: m.minesweeper_learn, desc: m.minesweeper_mode_learn_desc },
    { kind: 'training', title: m.minesweeper_training, desc: m.minesweeper_mode_training_desc },
    { kind: 'ranked', title: m.minesweeper_ranked, desc: m.minesweeper_mode_ranked_desc },
  ];

  /** The draft starts at the mode the game is in; it is read ONCE, the modal is mounted per opening. */
  let kind = $state<Kind>(untrack(() => (current === 'ranked' ? 'ranked' : 'training')));
  let picked = $state<MinesweeperLevel>(untrack(() => (current === 'ranked' ? level : current)));

  /** What "Jouer" commits: ranked, or the level picked under Entraînement (Apprentissage navigates instead). */
  const chosen = $derived<PlayMode>(kind === 'ranked' ? 'ranked' : picked);

  /**
   * THE ANDROID BACK KEY CLOSES THE MODAL, NOT THE GAME (reading of the mode sheet, Mi 9T, 2026-11-27): the modal
   * takes a history entry like every other overlay (`historyOverlayStack`, as `shared/Modal` does), so a Back press pops
   * it and calls `onClose` instead of leaving `/games/play`. The entry is released when the modal goes, whoever closed it.
   */
  let historyClose: (() => void) | null = null;
  $effect(() => {
    const entry = () => onClose();
    historyClose = entry;
    pushHistoryOverlay(entry);
    return () => {
      releaseHistoryOverlay(entry);
      historyClose = null;
    };
  });

  /** Escape, the scrim and the cross: closed through the stack so the entry is released with it. */
  function dismiss() {
    if (historyClose) closeHistoryOverlayFromUi(historyClose);
    else onClose();
  }

  /**
   * THE ARROW KEYS OF A RADIO GROUP: roving tabindex (only the checked radio is a tab stop) and the arrows move AND
   * select, wrapping, as `rovingTarget` does for every group in the app.
   */
  function roving(e: KeyboardEvent) {
    const el = e.currentTarget as HTMLElement;
    const group = [...(el.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])];
    const next = rovingTarget(e.key, group.indexOf(el), group.length);
    if (next < 0) return;
    e.preventDefault();
    group[next].focus();
    group[next].click();
  }

  function pickKind(next: Kind) {
    kind = next;
  }

  function play() {
    console.debug('[minesweeper] mode modal: play', { mode: chosen });
    onPlay(chosen);
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape') dismiss();
  }}
/>

<div class="absolute inset-0 z-30 flex items-center justify-center p-3" data-testid="mode-modal">
  <!-- The scrim is a way out for a pointer; the keyboard has Escape and the close button. -->
  <div
    role="presentation"
    class="bg-cn-scrim/55 absolute inset-0"
    onclick={dismiss}
    transition:fade={{ duration: durationMs }}
  ></div>

  <div
    role="dialog"
    aria-modal="true"
    aria-label={m.minesweeper_modal_title()}
    {@attach fromAction(focusTrap, () => ({ initial: '[role="radio"][aria-checked="true"]' }))}
    class="relative flex max-h-full w-full max-w-sm flex-col gap-3 overflow-y-auto rounded-3xl border-b-(length:--ms-border-w) border-(--ms-panel-edge) bg-(--ms-panel) p-3 shadow-2xl"
    transition:scale={{ start: 0.96, duration: durationMs }}
  >
    <div class="flex items-center gap-3">
      <LePic size={44} mood="happy" pose="rest" />
      <div class="min-w-0 flex-1">
        <h2 class="font-display text-text-main text-xl font-bold">{m.minesweeper_modal_title()}</h2>
        <p class="text-text-muted text-sm">{m.minesweeper_modal_subtitle()}</p>
      </div>
      <Button
        variant="ghost"
        icon
        onclick={dismiss}
        aria-label={m.minesweeper_close()}
        class="self-start"
      >
        <X size={20} />
      </Button>
    </div>

    <!-- One row per kind, stacked: three side-by-side cards leave under 90 px for "Entraînement" on a 360 px phone. -->
    <div
      role="radiogroup"
      aria-label={m.minesweeper_modal_kind_label()}
      class="flex flex-col gap-2"
    >
      {#each KINDS as k (k.kind)}
        <Button
          variant="bare"
          role="radio"
          aria-checked={kind === k.kind}
          tabindex={kind === k.kind ? 0 : -1}
          onkeydown={roving}
          data-mode={k.kind}
          onclick={() => pickKind(k.kind)}
          class="flex items-center gap-3 rounded-2xl border-(length:--ms-border-w) px-3 py-2 text-left {kind ===
          k.kind
            ? 'border-accent bg-accent/15'
            : 'border-(--ms-panel-edge) bg-(--ms-panel)'}"
        >
          <!-- ONE fixed box for the three icons (owner, 2026-12-06): the lamp is tall and narrow, the cap and the
               trophy square, and without it the titles started at three different columns. -->
          <span
            class="flex size-8 shrink-0 items-center justify-center"
            data-testid="mode-icon-box"
            aria-hidden="true"
          >
            {#if k.kind === 'learn'}
              <MinerCap size={24} />
            {:else if k.kind === 'training'}
              <MinerLamp lit size={30} />
            {:else}
              <MinerTrophy size={30} />
            {/if}
          </span>
          <span class="flex min-w-0 flex-col">
            <span class="font-display text-text-main text-base font-bold">{k.title()}</span>
            <span class="text-text-muted text-xs">{k.desc()}</span>
          </span>
        </Button>
      {/each}
    </div>

    {#if kind === 'training'}
      <div class="flex flex-col gap-1.5">
        <span class="text-text-muted text-xs font-bold">{m.minesweeper_modal_level_label()}</span>
        <div
          role="radiogroup"
          aria-label={m.minesweeper_modal_level_label()}
          class="bg-cn-bg grid grid-cols-3 gap-1 rounded-full p-1"
        >
          {#each LEVELS as lvl (lvl)}
            <Button
              variant="bare"
              role="radio"
              aria-checked={picked === lvl}
              tabindex={picked === lvl ? 0 : -1}
              onkeydown={roving}
              data-level={lvl}
              onclick={() => (picked = lvl)}
              class="min-h-9 rounded-full px-1 text-xs font-bold {picked === lvl
                ? 'bg-cn-surface text-text-main shadow-sm'
                : 'text-text-muted'}"
            >
              {levelLabel(lvl)}
            </Button>
          {/each}
        </div>
      </div>
    {/if}

    <Button
      href={kind === 'learn' ? resolve('/games/tutorial') : undefined}
      onclick={kind === 'learn' ? undefined : play}
      class="font-display min-h-12 w-full text-xl font-bold"
      data-testid="mode-play"
    >
      {m.minesweeper_modal_play()}
    </Button>
    <p class="text-text-muted text-center text-xs">{m.minesweeper_modal_change_later()}</p>
  </div>
</div>
