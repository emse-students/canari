<script lang="ts">
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import { Ban, ChartColumn, Gamepad2, Play, Trash2, Undo2 } from '@lucide/svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import MinesweeperStats from '$lib/components/games/MinesweeperStats.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import {
    banMinesweeperUser,
    fetchMinesweeperBans,
    fetchMinesweeperLeaderboard,
    fetchMinesweeperMe,
    fetchMinesweeperPromos,
    formatDurationMs,
    removeMinesweeperScore,
    unbanMinesweeperUser,
    type LeaderboardEntry,
    type ReviewReason,
    type MinesweeperBan,
    type MinesweeperPromo,
    type MinesweeperStanding,
  } from '$lib/minesweeper/api';
  import {
    boardEpoch,
    boardKey,
    invalidateBoards,
    readBoard,
    writeBoard,
  } from '$lib/minesweeper/boardCache';
  import { currentUserId } from '$lib/stores/user';
  import { isAbsentUser } from '$lib/utils/users/absentUsers';
  import { m } from '$lib/paraglide/messages';
  import { declareTrainingIfMissing } from '$lib/minesweeper/declareTraining';
  import { Log } from '$lib/utils/Log';
  import { exactDate, shortDateTime } from '$lib/utils/time';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { globalAdminState } from '$lib/stores/userState.svelte';

  /**
   * THE GAMES PAGE (owner, 2026-11-10; docs/wiki/frontend/modules/minesweeper.md): "Jouer", the
   * reader's own record, and the Minesweeper ranking - overall, one promo's, or the reader's own
   * Stats. Open to every signed-in account; the 5 taps on the settings title still open the game.
   * THE ONE LEADERBOARD (owner, 2026-11-13): the game's own sheet is gone, so the date of each
   * record and the moderation (a global admin removes a score or bans a player) live here.
   *
   * A promo ranking holds only accounts WITH a cursus (the server joins `users.promo`), and the page
   * opens its promo tab on the reader's own promo.
   */
  const PAGE = 25;

  type Tab = 'general' | 'promo' | 'stats';

  let tab = $state<Tab>('general');
  let standing = $state<MinesweeperStanding | null>(null);
  let promos = $state<MinesweeperPromo[]>([]);
  let myPromo = $state<number | null>(null);
  let promo = $state<number | null>(null);
  /** The last overall page of an earlier visit, drawn at once while the fresh one loads (boardCache.ts). */
  const keptOverall = readBoard(boardKey(undefined));
  let entries = $state<LeaderboardEntry[]>(keptOverall?.entries ?? []);
  let total = $state(keptOverall?.total ?? 0);
  let loading = $state(keptOverall === null);
  /** A fresh read failed while a kept page stays on screen: said above the list, never silent. */
  let refreshFailed = $state(false);
  let loadingMore = $state(false);
  let failed = $state(false);
  /** Moves on with every fresh load, so an answer for a tab or promo left behind is dropped. */
  let generation = 0;

  const me = $derived(currentUserId());
  /** The buttons are drawn for a global admin only - the 403 behind them is the real gate. */
  const isAdmin = $derived(globalAdminState());
  let bans = $state<MinesweeperBan[]>([]);
  /** An admin action failed - said on the tab, never swallowed. */
  let moderationFailed = $state(false);
  const promoOptions = $derived<PickerOption[]>(
    promos.map((p) => ({
      value: String(p.promo),
      label: m.games_promo_option({ promo: String(p.promo), players: String(p.players) }),
    }))
  );

  /** The visible day and time of a record; nothing for a date the server did not send. */
  function dateOf(iso: string): string {
    return Number.isNaN(new Date(iso).getTime()) ? '' : shortDateTime(iso);
  }

  async function loadBans() {
    try {
      bans = await fetchMinesweeperBans();
    } catch (e) {
      Log.d('games', `could not load the bans: ${String(e)}`);
      bans = [];
    }
  }

  /**
   * The reader's own record, read again. A moderator's removal may be the reader's own time (an admin playing
   * too), so the record card is refreshed with the board; a failed read keeps what is shown, and logs.
   */
  async function loadStanding() {
    try {
      standing = await fetchMinesweeperMe();
    } catch (e) {
      Log.d('games', `own record failed: ${String(e)}`);
    }
  }

  /**
   * Runs one admin action, then reads again everything that depends on a score: the board, the bans and the
   * reader's own record. A failure is logged and shown.
   */
  async function moderate(action: () => Promise<void>) {
    moderationFailed = false;
    try {
      await action();
    } catch (e) {
      Log.d('games', `moderation action failed: ${String(e)}`);
      moderationFailed = true;
    }
    // A failed action may still have landed (a lost answer): the kept pages are not trusted either way.
    invalidateBoards('moderation settled');
    Log.d('games', 'moderation done: refreshing the board and the own record');
    await Promise.all([loadBoard(), loadStanding()]);
  }

  /** What a moderator reads for one reason the server gave. */
  function reviewLabel(reason: ReviewReason): string {
    if (reason === 'unwitnessed') return m.minesweeper_review_unwitnessed();
    if (reason === 'low_odds') return m.minesweeper_review_low_odds();
    if (reason === 'no_travel_time') return m.minesweeper_review_no_travel_time();
    if (reason === 'no_long_pauses') return m.minesweeper_review_no_long_pauses();
    if (reason === 'fast_game_pace') return m.minesweeper_review_fast_game_pace();
    if (reason === 'fast_median_gap') return m.minesweeper_review_fast_median_gap();
    if (reason === 'narrow_rhythm') return m.minesweeper_review_narrow_rhythm();
    if (reason === 'no_flags_or_chords') return m.minesweeper_review_no_flags_or_chords();
    if (reason === 'dom_tampered') return m.minesweeper_review_dom_tampered();
    return m.minesweeper_review_repeated_rejections();
  }

  async function removeScore(entry: LeaderboardEntry) {
    const confirmed = await showConfirm(
      m.minesweeper_admin_confirm_remove({
        name: entry.displayName,
        time: formatDurationMs(entry.durationMs),
      }),
      { danger: true, confirmLabel: m.minesweeper_admin_confirm_remove_label() }
    );
    if (confirmed) await moderate(() => removeMinesweeperScore(entry.scoreId));
  }

  async function banPlayer(entry: LeaderboardEntry) {
    const confirmed = await showConfirm(
      m.minesweeper_admin_confirm_ban({ name: entry.displayName }),
      { danger: true, confirmLabel: m.minesweeper_admin_confirm_ban_label() }
    );
    if (confirmed) await moderate(() => banMinesweeperUser(entry.userId));
  }

  async function unbanPlayer(ban: MinesweeperBan) {
    const confirmed = await showConfirm(
      m.minesweeper_admin_confirm_unban({ name: ban.displayName }),
      { confirmLabel: m.minesweeper_admin_unban() }
    );
    if (confirmed) await moderate(() => unbanMinesweeperUser(ban.userId));
  }

  /** Loads the first page of the board the reader is looking at. */
  async function loadBoard() {
    if (tab === 'stats') return;
    if (isAdmin) void loadBans();
    const mine = ++generation;
    failed = false;
    refreshFailed = false;
    try {
      const scope = tab === 'promo' ? (promo ?? undefined) : undefined;
      if (tab === 'promo' && scope === undefined) {
        loading = false;
        entries = [];
        total = 0;
        return;
      }
      const key = boardKey(scope);
      const kept = readBoard(key);
      if (kept) {
        Log.d('games', `ranking ${key}: kept page shown while the fresh one loads`);
        entries = kept.entries;
        total = kept.total;
        loading = false;
      } else {
        loading = true;
      }
      const startedAt = boardEpoch();
      let page: Awaited<ReturnType<typeof fetchMinesweeperLeaderboard>>;
      try {
        page = await fetchMinesweeperLeaderboard(PAGE, 0, scope);
      } catch (e) {
        if (mine !== generation) return;
        Log.d('games', `ranking load failed: ${String(e)} (kept page ${kept ? 'stays' : 'none'})`);
        if (kept) {
          refreshFailed = true;
        } else {
          failed = true;
          entries = [];
          total = 0;
        }
        return;
      }
      writeBoard(key, page, startedAt);
      if (mine !== generation) return;
      entries = page.entries;
      total = page.total;
    } finally {
      if (mine === generation) loading = false;
    }
  }

  async function loadMore() {
    if (loadingMore) return;
    const mine = generation;
    loadingMore = true;
    try {
      const scope = tab === 'promo' ? (promo ?? undefined) : undefined;
      const page = await fetchMinesweeperLeaderboard(PAGE, entries.length, scope);
      if (mine !== generation) return;
      // Offset paging over a moving board can repeat a player: a keyed each would throw on it.
      const seen = new Set(entries.map((e) => e.userId));
      entries = [...entries, ...page.entries.filter((e) => !seen.has(e.userId))];
      total = page.total;
    } catch (e) {
      Log.d('games', `next page failed: ${String(e)}`);
    } finally {
      loadingMore = false;
    }
  }

  function selectTab(next: Tab) {
    if (next === tab) return;
    Log.d('games', `ranking tab ${next}`);
    tab = next;
    void loadBoard();
  }

  function selectPromo(value: string) {
    promo = Number(value);
    Log.d('games', `ranking promo ${promo}`);
    void loadBoard();
  }

  onMount(async () => {
    // A training finished before its medal existed was never declared: declare it now (once, only when missing).
    void declareTrainingIfMissing();
    // The overall board needs neither the record nor the promos: it starts NOW, in parallel with them (it used to
    // wait for both, two round trips before the first request for the page's main content).
    Log.d('games', 'opening: overall board, own record and promos start together');
    const board = loadBoard();
    // The record, the promos and the overall board are three independent reads: one failing blanks
    // only its own part.
    const [best, list] = await Promise.allSettled([fetchMinesweeperMe(), fetchMinesweeperPromos()]);
    if (best.status === 'fulfilled') standing = best.value;
    else Log.d('games', `own record failed: ${String(best.reason)}`);
    if (list.status === 'fulfilled') {
      promos = list.value.promos;
      myPromo = list.value.mine;
      // Opens on the reader's own promo when it has a ranking, else the newest one.
      promo = promos.some((p) => p.promo === myPromo) ? myPromo : (promos[0]?.promo ?? null);
      // The promo tab was opened before the list came: its board was waiting on it.
      if (tab === 'promo') void loadBoard();
    } else {
      Log.d('games', `promos failed: ${String(list.reason)}`);
    }
    await board;
  });

  /** A record only from a verified time: the server answers nulls for a player with none. */
  const hasBest = $derived(standing?.personalBestMs != null && standing?.rank != null);
</script>

<PageContainer width="reading">
  <PageHeader title={m.games_page_title()} subtitle={m.games_page_subtitle()} />

  <div class="space-y-5">
    <section
      class="border-cn-border bg-cn-surface flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div class="flex min-w-0 items-center gap-3">
        <span class="text-text-muted shrink-0"><Gamepad2 size={22} /></span>
        <div class="min-w-0">
          <h2 class="text-text-main text-base font-bold">{m.minesweeper_title()}</h2>
          <p class="text-text-muted text-sm" data-testid="games-best">
            {#if hasBest}
              {m.games_best_value({
                time: formatDurationMs(standing!.personalBestMs!),
                rank: String(standing!.rank),
              })}
            {:else}
              {m.games_best_none()}
            {/if}
          </p>
        </div>
      </div>
      <!-- The buttons go UNDER the title on a narrow screen (production audit of 1.8.3, D5: at 360 the title was cut to "Démin..."). -->
      <div class="flex shrink-0 items-center gap-2 *:flex-1 sm:*:flex-none">
        <Button href={resolve('/games/tutorial')} variant="ghost">
          {m.minesweeper_tutorial_open()}
        </Button>
        <Button href={resolve('/games/play')}>{m.games_play()}</Button>
      </div>
    </section>

    <section class="space-y-3">
      <SegmentedControl
        tone="yellow"
        label={m.games_tabs_label()}
        items={[
          { key: 'general', label: m.games_tab_general() },
          { key: 'promo', label: m.games_tab_promo() },
          { key: 'stats', label: m.minesweeper_tab_stats() },
        ]}
        value={tab}
        onSelect={selectTab}
      />

      {#if tab === 'promo' && promos.length > 0}
        <Select
          id="games-promo"
          label={m.games_promo_label()}
          value={promo === null ? '' : String(promo)}
          options={promoOptions}
          onValueChange={selectPromo}
        />
      {/if}

      {#if refreshFailed && tab !== 'stats'}
        <p class="text-red-err text-sm" role="alert" data-testid="games-refresh-failed">
          {m.games_load_error()}
        </p>
      {/if}

      {#if tab === 'stats'}
        <MinesweeperStats />
      {:else if loading}
        <p class="text-text-muted text-sm">…</p>
      {:else if failed}
        <p class="text-red-err text-sm" role="alert">{m.games_load_error()}</p>
      {:else if tab === 'promo' && promos.length === 0}
        <p class="text-text-muted text-sm">{m.games_promo_none()}</p>
      {:else if entries.length === 0}
        <p class="text-text-muted text-sm">
          {tab === 'promo' ? m.games_promo_empty() : m.minesweeper_empty_leaderboard()}
        </p>
      {:else}
        <ol class="space-y-1.5" data-testid="games-ranking">
          {#each entries as entry (entry.userId)}
            <li
              class="border-cn-border bg-cn-surface flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 {entry.userId ===
              me
                ? 'ring-accent/40 ring-2'
                : ''}"
            >
              {#snippet who()}
                <span class="text-text-muted w-8 shrink-0 font-mono text-sm font-bold">
                  #{entry.rank}
                </span>
                <span class="min-w-0">
                  <span class="text-text-main block truncate text-sm font-semibold">
                    {entry.displayName}
                  </span>
                  {#if dateOf(entry.verifiedAt)}
                    <span
                      class="text-text-muted block truncate text-xs"
                      data-testid="games-date"
                      title={exactDate(entry.verifiedAt)}
                    >
                      {dateOf(entry.verifiedAt)}
                    </span>
                  {/if}
                  {#if isAdmin && entry.review && entry.review.length > 0}
                    <span
                      class="text-red-err block truncate text-xs font-semibold"
                      data-testid="games-review"
                    >
                      {m.minesweeper_review_flag({
                        reasons: entry.review.map((r) => reviewLabel(r)).join(', '),
                      })}
                    </span>
                  {/if}
                </span>
              {/snippet}
              <!-- THE NAME AREA IS A LINK TO THE PLAYER'S PROFILE (owner, 2026-12-17); the replay and the moderation controls
                   stay separate buttons beside it, so no button is nested in a link. A deleted account is plain text. -->
              {#if isAbsentUser(entry.userId)}
                <span class="flex min-w-0 items-center gap-2.5">{@render who()}</span>
              {:else}
                <a
                  href={resolve('/games/player/[id]', { id: entry.userId })}
                  class="focus-visible:ring-accent-icon -m-1 flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-1 outline-none focus-visible:ring-2"
                  aria-label={m.minesweeper_player_open_player({ name: entry.displayName })}
                  data-testid="games-player-link"
                >
                  {@render who()}
                </a>
              {/if}
              <span class="flex shrink-0 items-center gap-1">
                <span class="text-text-main font-mono text-sm font-semibold">
                  {formatDurationMs(entry.durationMs)}
                </span>
                <Button
                  icon
                  size="compact"
                  variant="ghost"
                  aria-label={m.minesweeper_replay_open()}
                  title={m.minesweeper_replay_open()}
                  href={resolve('/games/replay/[id]', { id: entry.scoreId })}
                >
                  <Play size={14} strokeWidth={2.25} />
                </Button>
                {#if isAdmin}
                  <Button
                    icon
                    size="compact"
                    variant="ghost"
                    aria-label={m.minesweeper_profile_open()}
                    title={m.minesweeper_profile_open()}
                    href={resolve('/games/profile/[id]', { id: entry.scoreId })}
                    data-testid="games-profile-link"
                  >
                    <ChartColumn size={14} strokeWidth={2.25} />
                  </Button>
                  <Button
                    icon
                    size="compact"
                    variant="ghost"
                    aria-label={m.minesweeper_admin_remove_score()}
                    title={m.minesweeper_admin_remove_score()}
                    onclick={() => void removeScore(entry)}
                  >
                    <Trash2 size={14} strokeWidth={2.25} />
                  </Button>
                  <Button
                    icon
                    size="compact"
                    variant="ghost"
                    aria-label={m.minesweeper_admin_ban()}
                    title={m.minesweeper_admin_ban()}
                    onclick={() => void banPlayer(entry)}
                  >
                    <Ban size={14} strokeWidth={2.25} />
                  </Button>
                {/if}
              </span>
            </li>
          {/each}
        </ol>
        {#if entries.length < total}
          <div class="flex justify-center">
            <Button variant="secondary" onclick={() => void loadMore()} loading={loadingMore}>
              {m.minesweeper_load_more()}
            </Button>
          </div>
        {/if}
      {/if}

      {#if isAdmin && tab !== 'stats'}
        {#if moderationFailed}
          <p class="text-red-err text-xs font-semibold" role="alert">
            {m.minesweeper_admin_failed()}
          </p>
        {/if}
        {#if bans.length > 0}
          <h3 class="text-text-muted text-2xs mt-4 font-bold">
            {m.minesweeper_admin_bans_title()}
          </h3>
          <ul class="space-y-1.5">
            {#each bans as ban (ban.userId)}
              <li
                class="border-cn-border bg-cn-surface flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
              >
                <span class="min-w-0">
                  <span class="text-text-main block truncate text-sm font-semibold">
                    {ban.displayName}
                  </span>
                  {#if ban.reason}
                    <span class="text-text-muted block truncate text-xs">{ban.reason}</span>
                  {/if}
                </span>
                <Button
                  icon
                  size="compact"
                  variant="ghost"
                  aria-label={m.minesweeper_admin_unban()}
                  title={m.minesweeper_admin_unban()}
                  onclick={() => void unbanPlayer(ban)}
                >
                  <Undo2 size={14} strokeWidth={2.25} />
                </Button>
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </section>
  </div>
</PageContainer>
