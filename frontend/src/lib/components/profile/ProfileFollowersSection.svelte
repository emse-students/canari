<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  /**
   * "MES ABONNES" (WP-F4): the reader's own followers, each removable, and the requests the reader
   * sent that nobody has answered yet, each withdrawable.
   *
   * Removing a follower tells nobody (decided 2026-10-25); they may ask again, and that new request
   * lands in the inbox. A row leaves its list on the tap and comes back if the write is refused -
   * the same shape as the blocked list in the settings.
   */
  import { onMount } from 'svelte';
  import { Send, UserCheck } from '@lucide/svelte';
  import ProfileCard from '$lib/components/profile/ProfileCard.svelte';
  import FollowPersonRow from '$lib/components/follows/FollowPersonRow.svelte';
  import { withdrawPerson } from '$lib/follows/followState.svelte';
  import {
    appendFollowPage,
    listFollowers,
    listSentFollowRequests,
    nextFollowCursor,
    removeFollower,
    type FollowListEntry,
  } from '$lib/follows/api';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { peekUserDisplayName } from '$lib/utils/users/displayName';
  import { PERSON_LIST_ERROR, PERSON_ROW_BUTTON } from '$lib/components/follows/personListStyles';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  let followers = $state<FollowListEntry[]>([]);
  let sent = $state<FollowListEntry[]>([]);
  let loading = $state(true);
  let error = $state('');
  /** The person whose removal or withdrawal is in flight. */
  let pendingId = $state<string | null>(null);
  /** Where each list's next page starts; `null` once its last page is shown. */
  let followersNext = $state<string | null>(null);
  let sentNext = $state<string | null>(null);
  /** Which list is loading its next page, so its button cannot be pressed twice. */
  let loadingMore = $state<'followers' | 'sent' | null>(null);

  onMount(load);

  async function load() {
    loading = true;
    error = '';
    try {
      [followers, sent] = await Promise.all([listFollowers(), listSentFollowRequests()]);
      followersNext = nextFollowCursor(followers);
      sentNext = nextFollowCursor(sent);
      Log.d('ProfileFollowersSection', `followers=${followers.length} sent=${sent.length}`);
    } catch (e: unknown) {
      Log.d('ProfileFollowersSection.load failed', e);
      error = m.common_load_error();
    } finally {
      loading = false;
    }
  }

  /** Appends the next page of one list - every follower must be reachable to be pruned (WP-F5). */
  async function loadMore(list: 'followers' | 'sent') {
    const after = list === 'followers' ? followersNext : sentNext;
    if (!after || loadingMore) return;
    loadingMore = list;
    error = '';
    try {
      if (list === 'followers') {
        const page = await listFollowers(after);
        followers = appendFollowPage(followers, page);
        followersNext = nextFollowCursor(page);
      } else {
        const page = await listSentFollowRequests(after);
        sent = appendFollowPage(sent, page);
        sentNext = nextFollowCursor(page);
      }
      Log.d('ProfileFollowersSection', `${list} page loaded`);
    } catch (e: unknown) {
      Log.d('ProfileFollowersSection.loadMore failed', e);
      error = m.common_load_error();
    } finally {
      loadingMore = null;
    }
  }

  async function handleRemove(userId: string) {
    const name = peekUserDisplayName(userId) ?? m.notif_actor_unknown();
    const confirmed = await showConfirm(m.profile_followers_remove_confirm({ name }), {
      danger: true,
      confirmLabel: m.profile_followers_remove(),
    });
    if (!confirmed) return;
    const previous = followers;
    followers = followers.filter((f) => f.userId !== userId);
    pendingId = userId;
    error = '';
    try {
      await removeFollower(userId);
    } catch (e: unknown) {
      Log.d('ProfileFollowersSection.remove failed', e);
      followers = previous;
      error = m.profile_followers_remove_error();
    } finally {
      pendingId = null;
    }
  }

  async function handleWithdraw(userId: string) {
    const previous = sent;
    sent = sent.filter((r) => r.userId !== userId);
    pendingId = userId;
    error = '';
    try {
      // Only a request is withdrawn here; one accepted meanwhile stays a follow (the ledger says so).
      await withdrawPerson(userId);
    } catch (e: unknown) {
      Log.d('ProfileFollowersSection.withdraw failed', e);
      sent = previous;
      error = m.profile_sent_requests_withdraw_error();
    } finally {
      pendingId = null;
    }
  }
</script>

{#if error}
  <p class={PERSON_LIST_ERROR}>{error}</p>
{/if}

<ProfileCard icon={UserCheck} heading={m.profile_followers_heading()} {loading}>
  {#if !loading && followers.length === 0}
    <p class="text-text-muted text-sm font-medium">{m.profile_followers_empty()}</p>
  {:else}
    <ul class="space-y-2" data-followers-list>
      {#each followers as follower (follower.userId)}
        <FollowPersonRow userId={follower.userId} createdAt={follower.createdAt}>
          {#snippet actions()}
            <Button
              variant="bare"
              type="button"
              class={PERSON_ROW_BUTTON}
              disabled={pendingId === follower.userId}
              onclick={() => handleRemove(follower.userId)}
            >
              {m.profile_followers_remove()}
            </Button>
          {/snippet}
        </FollowPersonRow>
      {/each}
    </ul>
    {#if followersNext}
      <Button
        variant="bare"
        type="button"
        class={PERSON_ROW_BUTTON}
        data-followers-more
        disabled={loadingMore !== null}
        onclick={() => loadMore('followers')}
      >
        {m.follow_list_more()}
      </Button>
    {/if}
  {/if}
</ProfileCard>

<ProfileCard icon={Send} heading={m.profile_sent_requests_heading()} {loading}>
  {#if !loading && sent.length === 0}
    <p class="text-text-muted text-sm font-medium">{m.profile_sent_requests_empty()}</p>
  {:else}
    <ul class="space-y-2" data-sent-requests-list>
      {#each sent as request (request.userId)}
        <FollowPersonRow userId={request.userId} createdAt={request.createdAt}>
          {#snippet actions()}
            <Button
              variant="bare"
              type="button"
              class={PERSON_ROW_BUTTON}
              disabled={pendingId === request.userId}
              onclick={() => handleWithdraw(request.userId)}
            >
              {m.profile_sent_requests_withdraw()}
            </Button>
          {/snippet}
        </FollowPersonRow>
      {/each}
    </ul>
    {#if sentNext}
      <Button
        variant="bare"
        type="button"
        class={PERSON_ROW_BUTTON}
        data-sent-requests-more
        disabled={loadingMore !== null}
        onclick={() => loadMore('sent')}
      >
        {m.follow_list_more()}
      </Button>
    {/if}
  {/if}
</ProfileCard>
