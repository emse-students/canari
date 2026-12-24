<script lang="ts">
  import { onMount } from 'svelte';
  import { Pin, PinOff } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import { Log } from '$lib/utils/Log';
  import { createLatestOnly } from '$lib/utils/latestOnly';
  import { showToast } from '$lib/stores/toast.svelte';
  import {
    getPostsByIds,
    listPinnableSpaces,
    listSpacePins,
    unpinPost,
    type PinnableSpace,
    type PostByIdResult,
    type SpacePinEntry,
  } from '$lib/posts/api';
  import { campusLabel, formationLabel } from '$lib/profile/miconnectProfile';

  /**
   * THE PINNED POSTS OF A SPACE, in `/admin/moderation` ("Epingles" tab). The pin buttons live on
   * each post card; this is the one place a governor sees a space's pins TOGETHER - the 3 its
   * readers are shown first and those "en attente" - and unpins from the list.
   *
   * Reads `GET /api/posts/space-pins/:spaceId`, which the server refuses to anyone who may not pin
   * in that space (platform admin, or `MODERATE` in the space's BDE): who may pin is who sees this.
   * The picker is `listPinnableSpaces`: every space for the platform admin, the spaces of their BDE
   * for a `MODERATE` holder - the same predicate, so the tab is for whoever holds the pin right.
   */
  interface PinRow extends SpacePinEntry {
    /** The post's first line, or `null` when the server did not serve it to this reader. */
    excerpt: string | null;
  }

  let spaces = $state<PinnableSpace[]>([]);
  let spaceId = $state('');
  let rows = $state<PinRow[]>([]);
  let loadingSpaces = $state(true);
  let loadingPins = $state(false);
  let error = $state('');
  let unpinningId = $state<string | null>(null);
  /** The space list could not be read: the picker has nothing to offer and a retry is drawn. */
  let spacesFailed = $state(false);
  const beginPinsLoad = createLatestOnly();

  const spaceOptions = $derived(
    spaces.map((s) => ({
      value: s.id,
      label: m.post_pin_space_name({
        formation: formationLabel(s.formation),
        campus: campusLabel(s.campus),
      }),
    }))
  );

  /** A post's first non-empty line of text, plain, short; `null` when there is none to show. */
  function excerptOf(result: PostByIdResult | undefined): string | null {
    if (!result || !('post' in result)) return null;
    const plain = result.post.markdown.replace(/[#*`_~[\]]/g, '').trim();
    if (!plain) return null;
    return plain.length > 140 ? plain.slice(0, 140) + '...' : plain;
  }

  async function loadSpaces() {
    Log.d('ModerationPinsList.loadSpaces', 'reading the spaces');
    loadingSpaces = true;
    spacesFailed = false;
    error = '';
    try {
      spaces = await listPinnableSpaces();
    } catch (err) {
      Log.d('ModerationPinsList.loadSpaces failed', err);
      spacesFailed = true;
      error = m.moderation_pins_load_spaces_error();
    } finally {
      loadingSpaces = false;
    }
  }

  async function loadPins(id: string) {
    Log.d('ModerationPinsList.loadPins', `space ${id}`);
    const isCurrent = beginPinsLoad();
    loadingPins = true;
    error = '';
    try {
      const entries = await listSpacePins(id);
      let posts: Record<string, PostByIdResult> | null = null;
      if (entries.length > 0) {
        try {
          posts = await getPostsByIds(entries.map((e) => e.postId));
        } catch (err) {
          // The excerpts are decoration: the list and its unpin still work without them.
          Log.d('ModerationPinsList.loadPins: excerpts unavailable', err);
        }
        if (posts === null)
          Log.d('ModerationPinsList.loadPins', 'no batch route, rows without text');
      }
      if (!isCurrent()) return;
      rows = entries.map((e) => ({ ...e, excerpt: excerptOf(posts?.[e.postId]) }));
    } catch (err) {
      Log.d('ModerationPinsList.loadPins failed', err);
      if (!isCurrent()) return;
      rows = [];
      error = m.moderation_pins_load_error();
    } finally {
      if (isCurrent()) loadingPins = false;
    }
  }

  function choose(id: string) {
    spaceId = id;
    rows = [];
    if (id) void loadPins(id);
  }

  async function unpin(row: PinRow) {
    // The space the click was made in: the picker may move on while the write is in flight.
    const sid = spaceId;
    Log.d('ModerationPinsList.unpin', `${row.postId} from ${sid}`);
    unpinningId = row.postId;
    try {
      await unpinPost(row.postId, sid);
      showToast(m.post_unpinned(), 'info');
      // Read again: unpinning a shown pin promotes a pending one into the shown three. Only while
      // that space is still the one drawn - otherwise its rows would land under another space.
      if (spaceId === sid) await loadPins(sid);
      else Log.d('ModerationPinsList.unpin', `space changed from ${sid}, no re-read`);
    } catch (err) {
      Log.d('ModerationPinsList.unpin failed', err);
      showToast(m.moderation_pins_unpin_error(), 'error');
    } finally {
      unpinningId = null;
    }
  }

  onMount(() => void loadSpaces());
</script>

<div class="space-y-4" data-moderation-pins>
  <Select
    label={m.moderation_pins_space_label()}
    value={spaceId}
    options={spaceOptions}
    placeholder={m.moderation_pins_space_placeholder()}
    disabled={loadingSpaces}
    onValueChange={choose}
  />

  {#if error}
    <div
      class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-4 text-sm"
      role="alert"
      data-moderation-pins-error
    >
      {error}
    </div>
  {/if}

  {#if spacesFailed}
    <div class="flex justify-center py-6">
      <Button
        variant="secondary"
        size="compact"
        onclick={() => void loadSpaces()}
        data-moderation-pins-retry
      >
        {m.moderation_pins_retry()}
      </Button>
    </div>
  {:else if !loadingSpaces && spaces.length === 0}
    <EmptyState
      layout="inline"
      icon={Pin}
      title={m.moderation_pins_no_space()}
      data-moderation-pins-no-space
    />
  {:else if !spaceId}
    <EmptyState
      layout="inline"
      icon={Pin}
      title={m.moderation_pins_pick()}
      data-moderation-pins-pick
    />
  {:else if loadingPins && rows.length === 0}
    <div class="space-y-3">
      {#each { length: 2 } as _, i (i)}
        <div
          data-loading-skeleton
          class="border-cn-border bg-cn-surface animate-pulse space-y-2 rounded-2xl border p-5"
        >
          <div class="bg-cn-border/60 h-3 w-2/3 rounded"></div>
        </div>
      {/each}
    </div>
  {:else if rows.length === 0 && !error}
    <EmptyState
      layout="inline"
      icon={Pin}
      title={m.moderation_pins_empty()}
      data-moderation-pins-empty
    />
  {:else}
    <div class="space-y-3">
      {#each rows as row (row.postId)}
        <div
          class="border-cn-border bg-cn-surface flex items-start gap-3 rounded-2xl border p-4 shadow-sm"
          data-moderation-pin-row={row.postId}
        >
          <div class="min-w-0 flex-1 space-y-1">
            <p
              class="text-2xs font-semibold {row.state === 'shown'
                ? 'text-text-main'
                : 'text-text-muted'}"
              data-moderation-pin-state={row.state}
            >
              {row.state === 'shown'
                ? m.moderation_pins_state_shown()
                : m.moderation_pins_state_pending()}
            </p>
            <p class="text-text-main text-sm">
              {row.excerpt ?? m.moderation_pins_post_unavailable()}
            </p>
          </div>
          <Button
            variant="secondary"
            size="compact"
            onclick={() => void unpin(row)}
            loading={unpinningId === row.postId}
            data-moderation-pin-unpin
          >
            <PinOff size={13} />
            {m.moderation_pins_unpin()}
          </Button>
        </div>
      {/each}
    </div>
  {/if}
</div>
