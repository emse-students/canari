<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  /**
   * THE LIVE CARD AT THE TOP OF THE FEED (decision L5, D4; reshaped by the owner on 2026-11-07):
   * ONE open live is a LARGE card - its preview still, the EN DIRECT badge, the viewer count, the
   * title and who broadcasts; SEVERAL are a horizontal carousel of the same cards. A live with no
   * title reads "X est en live". A tap opens the viewer.
   *
   * It asks `GET /api/lives` (no seat taken) whenever `refreshKey` changes - the feed bumps it when
   * it asks for its own first page - AND WHEN IT IS TOLD the list changed: the server's
   * `live.list.changed` frame (a live went on air) or the socket reopening
   * ({@link followLiveListChanges}), so a quiet account with nothing on air asks NOTHING between two
   * feed loads (owner web log 1.8.3: 307 asks in two days, none answering differently). While a live
   * is LISTED and the card's place is on screen in a visible page, it also reads once on each ENTRY
   * into that state (what ended meanwhile is read at once, not a period later) and then every
   * `previewPeriodMs` the server's limits name - the SAME period the broadcaster sends a preview on,
   * so each read can name a new still and none is read twice - so the preview, the count and the end
   * move. The end of a live is not a frame: the timer that runs while one is listed sees it. THE READ
   * DOES NOT DEPEND ON WHAT IS DRAWN: the watched place is an anchor that exists with no live on air
   * too, so a live that STARTS appears with no relaunch (1.7.0-alpha.6). Each answered list drops the
   * kept stills of the lives it no longer names. That period is a cost knob only: were it wrong, the
   * picture would be staler or the list read more often; nothing is decided from it, and no request
   * is in flight twice (the next read is scheduled when the last one answered). Off screen, in a
   * hidden page, or with nothing listed, no timer runs
   * ([live](docs/wiki/frontend/modules/live.md#the-feed-card-is-told-not-polling-2026-12-17)).
   */
  import { onDestroy } from 'svelte';
  import { Radio } from '@lucide/svelte';
  import LiveIdentity from './LiveIdentity.svelte';
  import LivePosterImage from './LivePosterImage.svelte';
  import LiveViewerCount from './LiveViewerCount.svelte';
  import { fetchLiveLimits } from '$lib/live/api';
  import { livesForTab, loadOpenLivesForFeed } from '$lib/live/openLives';
  import { followLiveListChanges } from '$lib/live/liveListSignal';
  import { connectivity } from '$lib/stores/connectivity.svelte';
  import type { PostFeed } from '$lib/posts/api';
  import { forgetLivePostersExcept, type loadLivePoster } from '$lib/live/livePosterView';
  import type { LiveListItem } from '$lib/live/types';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** Bumped by the feed each time it asks for its first page. */
    refreshKey: number;
    /** The feed tab the card sits under: "associations" lists association lives only (owner, 2026-11-19). */
    feed?: PostFeed;
    /** The reader, whose own live is not listed. */
    viewerId: string | null;
    /** Opens the viewer on that live. */
    onOpen: (live: LiveListItem) => void;
    /** The list loader; the server's unless a test hands its own. */
    load?: typeof loadOpenLivesForFeed;
    /** The limits loader (read once, for `previewPeriodMs`); the server's unless a test hands its own. */
    fetchLimits?: typeof fetchLiveLimits;
    /** Reports whether the card intersects the viewport; an IntersectionObserver unless a test hands its own. */
    watchOnScreen?: (el: HTMLElement, report: (onScreen: boolean) => void) => () => void;
    /** The preview loader, handed to each image; the real one unless a test hands its own. */
    loadPoster?: typeof loadLivePoster;
  }

  let {
    refreshKey,
    feed,
    viewerId,
    onOpen,
    load = loadOpenLivesForFeed,
    fetchLimits = fetchLiveLimits,
    watchOnScreen = observeOnScreen,
    loadPoster,
  }: Props = $props();

  let lives = $state<LiveListItem[]>([]);
  /** What the tab shows of {@link lives}; the read and the kept stills follow the whole list. */
  const shown = $derived(livesForTab(lives, feed));
  const names: Record<string, string> = $state({});
  let section = $state<HTMLElement | null>(null);
  let onScreen = $state(false);
  let pageVisible = $state(
    typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  let refreshMs = $state<number | null>(null);
  let limitsAsked = false;
  let generation = 0;
  /** Reads started and not yet answered; an entry read is skipped while one is out (its answer is as fresh). */
  let inFlight = 0;
  /**
   * Whether the list on screen is NOT known to be what the reader is about to see. Durable state,
   * no clock: it is set at mount, whenever a read fails or is dropped, whenever the server says the
   * list changed while the place is not watched, and - ONLY while a live is listed, since an empty
   * list stays empty until the server says otherwise - whenever a read answers while the place is not
   * watched or the place stops being watched (the listed live may have ended); it is cleared by a read
   * that answers WHILE watched. A mount that is already on screen therefore reads once (its answer
   * arrives watched), and a failed read, a change heard unwatched or a return to a place that listed
   * a live owes one entry read.
   */
  let needsEntryRead = true;

  /** The default watcher: an IntersectionObserver on the card. None in this engine is a signal. */
  function observeOnScreen(el: HTMLElement, report: (onScreen: boolean) => void): () => void {
    if (typeof IntersectionObserver === 'undefined') {
      console.warn(
        '[LIVE] feed card: no IntersectionObserver - the card refreshes with the feed only'
      );
      return () => {};
    }
    const io = new IntersectionObserver((entries) => report(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }

  /** One read of the list; an older read answering after a newer one is dropped. */
  async function refresh(why: string): Promise<void> {
    const mine = ++generation;
    console.debug(`[LIVE] feed card: reading the list (${why})`);
    inFlight++;
    const outcome = await load(viewerId).finally(() => inFlight--);
    if (mine !== generation) {
      needsEntryRead = true;
      console.debug('[LIVE] feed card: a newer read superseded this one - an entry read is owed');
      return;
    }
    if (outcome.kind === 'answered') {
      lives = outcome.lives;
      forgetLivePostersExcept(outcome.lives.map((l) => l.id));
    } else if (outcome.kind === 'hidden') lives = [];
    // A refusal is an answer; a lost answer (kept) is neither: the list shown is still unknown.
    const known = outcome.kind === 'answered' || outcome.kind === 'hidden';
    needsEntryRead = !known || (!watching && lives.length > 0);
    if (!known) {
      // A FALLBACK IS A SIGNAL: with an empty list nothing else would run the owed read, and there is
      // no timer. The facts that will: the link coming back, the place watched again, the next frame.
      console.warn(
        '[LIVE] feed card: the list could not be read - a read is owed, run by the link coming back, the place watched again or the next frame'
      );
    }
    console.debug(
      `[LIVE] feed card: read ${outcome.kind} while ${watching ? 'watched' : 'not watched'} (entry read owed: ${needsEntryRead})`
    );
  }

  $effect(() => {
    void refreshKey;
    void viewerId;
    void refresh('feed refresh');
    return () => {
      generation++;
    };
  });

  /** The card's place is on screen in a visible page: the only state in which the list is watched. */
  const watching = $derived(onScreen && pageVisible);

  // THE SERVER SAID THE LIST MAY HAVE CHANGED (a live went on air, or the socket reopened and a frame
  // may have been lost): read now if the place is watched, owe the entry read otherwise.
  $effect(() => {
    return followLiveListChanges((why) => {
      if (watching) {
        void refresh(`told: ${why}`);
        return;
      }
      // A read in flight may predate what we were told: dropping it as superseded (it owes a read
      // itself) is what keeps its answer from clearing the debt below.
      generation++;
      needsEntryRead = true;
      console.debug(`[LIVE] feed card: told (${why}) while not watched - read on the next watch`);
    });
  });

  // THE LINK COMING BACK runs a read that failed (`needsEntryRead` stays true after a lost answer or a
  // server fault) when the place is watched: the one fact that can re-run it for an empty list, which
  // has no timer. Idempotent: it only reads while a read is owed and none is out.
  $effect(() =>
    connectivity.onReconnect(() => {
      if (!needsEntryRead || !watching || inFlight > 0) return;
      void refresh('link back, read owed');
    })
  );

  // The limits are read once, the first time the place is watched WITH a live listed: they only
  // name the preview period, which only a listed live needs, so a quiet account never asks.
  $effect(() => {
    if (!watching || lives.length === 0 || limitsAsked) return;
    limitsAsked = true;
    void fetchLimits().then(
      (limits) => {
        refreshMs = limits.previewPeriodMs ?? null;
        console.debug(`[LIVE] feed card: on-screen refresh every ${refreshMs ?? '-'} ms`);
      },
      (e) =>
        console.warn(`[LIVE] feed card: no limits (${String(e)}) - it refreshes with the feed only`)
    );
  });

  $effect(() => {
    if (!section) return;
    return watchOnScreen(section, (v) => (onScreen = v));
  });

  $effect(() => {
    const onVisibility = () => (pageVisible = document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  });

  // The ENTRY read: what happened while the place was not watched (a live ended, another started)
  // is read the moment it is watched again, not one period later.
  $effect(() => {
    if (!watching) {
      // An empty list stays empty until the server says otherwise; a listed live may have ended.
      if (lives.length > 0) needsEntryRead = true;
      return;
    }
    if (!needsEntryRead) {
      console.debug('[LIVE] feed card: watched, the list was read while watched - no second read');
      return;
    }
    // A read already out answers as fresh as a new one would, and clears the flag if watched then.
    if (inFlight > 0) return;
    void refresh('watched, entry read');
  });

  // The on-screen refresh: one timer, armed only while the place is watched AND a live is listed
  // (the preview, the count and the end move; with nothing listed there is nothing to follow, and a
  // start is told), re-armed after each answer.
  $effect(() => {
    const period = refreshMs;
    if (!period || !watching || lives.length === 0) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      timer = setTimeout(() => {
        void refresh('on screen').finally(() => {
          if (!stopped) arm();
        });
      }, period);
    };
    arm();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });

  onDestroy(() => {
    generation++;
  });

  function label(live: LiveListItem): string {
    const name = names[live.id] ?? '';
    return live.title
      ? m.live_card_is_live_titled({ name, title: live.title })
      : m.live_card_is_live({ name });
  }

  /** The poster's age as read at the list's fetch. An age that rounds to 0 s (under 500 ms) is "just now": "0 s ago" reads
   *  as a glitch (owner, 2026-11-19). */
  function ageText(ms: number): string {
    const seconds = Math.max(0, Math.round(ms / 1000));
    if (seconds === 0) return m.live_card_preview_age_now();
    return seconds < 60
      ? m.live_card_preview_age_seconds({ seconds })
      : m.live_card_preview_age_minutes({ minutes: Math.floor(seconds / 60) });
  }
</script>

{#snippet card(live: LiveListItem, large: boolean)}
  <Button
    variant="bare"
    class="bg-cn-scrim focus-visible:ring-accent-icon relative block w-full touch-manipulation overflow-hidden rounded-2xl text-left text-white outline-none focus-visible:ring-2 {large
      ? 'aspect-[4/5]'
      : 'aspect-[3/4]'}"
    aria-label={label(live)}
    onclick={() => onOpen(live)}
    data-live-open={live.id}
    data-live-card-size={large ? 'large' : 'compact'}
  >
    <span class="absolute inset-0">
      <LivePosterImage
        {live}
        alt={m.live_card_preview_alt({ name: names[live.id] ?? '' })}
        load={loadPoster}
      />
    </span>
    <span class="absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-2">
      <span
        class="bg-red-err text-2xs inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-bold"
        data-live-badge
      >
        <span
          class="size-1.5 rounded-full bg-white motion-safe:animate-pulse"
          aria-hidden="true"
        ></span>
        {m.live_card_badge()}
      </span>
      <LiveViewerCount count={live.viewers ?? null} />
    </span>
    <span
      class="from-cn-scrim/90 absolute inset-x-0 bottom-0 flex flex-col gap-1 bg-gradient-to-t to-transparent p-3 pt-8"
    >
      <span
        class={large ? 'text-base font-bold' : 'line-clamp-2 text-sm font-bold'}
        data-live-card-title
      >
        {live.title ?? m.live_card_is_live({ name: names[live.id] ?? '' })}
      </span>
      <span class="min-w-0">
        <LiveIdentity {live} size="sm" onName={(n) => (names[live.id] = n)} />
      </span>
      {#if large && live.poster}
        <span class="text-2xs text-white/70" data-live-poster-age>
          {ageText(live.poster.ageMs)}
        </span>
      {/if}
    </span>
  </Button>
{/snippet}

<!-- The ANCHOR is always there, empty or not: it is what is watched, so a first live can appear. -->
<div bind:this={section} data-live-feed-anchor>
  {#if shown.length > 0}
    <section
      class="mb-5"
      aria-labelledby="live-feed-card-title"
      data-live-feed-card
      data-live-feed-layout={shown.length === 1 ? 'large' : 'carousel'}
    >
      <h2
        id="live-feed-card-title"
        class="text-text-main mb-2 flex items-center gap-2 text-sm font-bold"
      >
        <Radio size={16} class="text-red-err" aria-hidden="true" />
        {m.live_card_title()}
      </h2>
      {#if shown.length === 1}
        {@render card(shown[0], true)}
      {:else}
        <ul
          class="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-1"
          aria-label={m.live_card_carousel_label()}
          data-live-carousel
        >
          {#each shown as live (live.id)}
            <li class="w-40 shrink-0 snap-start">
              {@render card(live, false)}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
</div>
