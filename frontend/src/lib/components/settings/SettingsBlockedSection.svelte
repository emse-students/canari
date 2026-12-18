<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { onMount } from 'svelte';
  import { LoaderCircle } from '@lucide/svelte';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import { listBlockedUsers, unblockUser, type BlockedUser } from '$lib/users/blocks';
  import { PERSON_LIST_ERROR, PERSON_ROW_BUTTON } from '$lib/components/follows/personListStyles';
  import { Log } from '$lib/utils/Log';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import { describeRefusalCode } from '$lib/utils/refusalCodes';
  import { isTransportFailure } from '$lib/utils/transportFailure';
  import { m } from '$lib/paraglide/messages';

  /**
   * The people this account has blocked, and the only place a block can be lifted.
   *
   * It has to exist HERE rather than only on each profile: a blocked person is hidden from the user
   * search, so somebody who wanted to undo a block would have no way to reach the profile that
   * offers it. The list carries the names for exactly that reason.
   */
  let blocked = $state<BlockedUser[]>([]);
  let loading = $state(true);
  let error = $state('');
  /** The read got no answer (deadline, dead link): the screen offers a retry instead of waiting. */
  let unreachable = $state(false);
  let pendingId = $state<string | null>(null);

  onMount(load);

  async function load() {
    loading = true;
    error = '';
    unreachable = false;
    try {
      blocked = await listBlockedUsers({ fresh: true });
    } catch (err) {
      Log.d('SettingsBlockedSection.load failed', err);
      // No answer at all is said as such, with a retry: a refusal keeps its own sentence.
      unreachable = isTransportFailure(err);
      error = unreachable ? m.settings_blocked_unreachable() : m.settings_blocked_load_error();
    } finally {
      loading = false;
    }
  }

  async function handleUnblock(userId: string) {
    // The row leaves the list on the tap and comes back if the write is refused. It used to be
    // filtered only AFTER the round trip, with the button disabled meanwhile.
    const previous = blocked;
    blocked = blocked.filter((b) => b.userId !== userId);
    pendingId = userId;
    error = '';
    try {
      await unblockUser(userId);
    } catch (err) {
      Log.d('SettingsBlockedSection.handleUnblock failed', err);
      blocked = previous;
      error = describeRefusalCode(refusalCode(err)) ?? m.settings_blocked_unblock_error();
    } finally {
      pendingId = null;
    }
  }
</script>

<div
  class="border-cn-border animate-in fade-in slide-in-from-bottom-4 rounded-2xl border bg-(--cn-surface) p-6 shadow-sm delay-250 duration-500 md:p-8"
  style="animation-fill-mode: backwards;"
>
  <div class="mb-6 flex items-center gap-3">
    <div>
      <h2 class="sr-only">{m.settings_blocked_heading()}</h2>
      <p class="text-text-muted text-xs font-medium">
        {m.settings_blocked_subtitle()}
      </p>
    </div>
  </div>

  {#if error}
    <p class="mb-4 {PERSON_LIST_ERROR}">{error}</p>
    {#if unreachable}
      <Button variant="bare" onclick={load} class={PERSON_ROW_BUTTON}>
        {m.common_retry_button()}
      </Button>
    {/if}
  {/if}

  {#if loading}
    <div class="text-text-muted flex items-center gap-3 py-2 text-sm font-semibold">
      <LoaderCircle size={18} class="animate-spin" />
      {m.common_loading_label()}
    </div>
  {:else if blocked.length === 0}
    <p class="text-text-muted text-sm font-medium">{m.settings_blocked_empty()}</p>
  {:else}
    <ul class="space-y-2">
      {#each blocked as person (person.userId)}
        <li
          class="flex items-center gap-3 rounded-xl border border-black/5 bg-black/[0.02] px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.02]"
        >
          <div class="h-9 w-9 shrink-0 rounded-full">
            <Avatar userId={person.userId} fill shape="circle" />
          </div>
          <span class="text-text-main min-w-0 flex-1 truncate text-sm font-semibold">
            {person.displayName ?? person.userId}
          </span>
          <Button
            variant="bare"
            onclick={() => handleUnblock(person.userId)}
            disabled={pendingId === person.userId}
            class={PERSON_ROW_BUTTON}
          >
            {m.settings_blocked_unblock_button()}
          </Button>
        </li>
      {/each}
    </ul>
  {/if}
</div>
