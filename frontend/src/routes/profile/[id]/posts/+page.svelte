<!--
  EVERY PUBLICATION OF ONE PERSON (owner, 2026-12-09): the profile previews the newest three and links
  here, where the list pages with an infinite scroll because nothing is below it. Own profile
  included. The back link returns to the profile. Not offered to a reader the remembered verdict
  places outside the feed audience (the section's own rule, `feedPostsOfferedTo`).
-->
<script lang="ts">
  import { page } from '$app/state';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import ProfilePostsSection from '$lib/components/profile/ProfilePostsSection.svelte';
  import { feedPostsOfferedTo } from '$lib/posts/feedAudience';
  import { getSavedUserId } from '$lib/stores/user';
  import { m } from '$lib/paraglide/messages';
  import { Lock } from '@lucide/svelte';

  const id = $derived(page.params.id ?? '');
</script>

<PageContainer>
  <PageHeader
    title={m.profile_posts_heading()}
    backHref={`/profile/${encodeURIComponent(id)}`}
    backLabel={m.profile_posts_back()}
  />
  {#if id && feedPostsOfferedTo(getSavedUserId())}
    <ProfilePostsSection publisher={{ kind: 'person', id }} infinite />
  {:else}
    <div
      class="border-cn-border bg-cn-surface text-text-muted flex items-center gap-3 rounded-2xl border border-dashed p-5 text-sm"
      role="status"
      data-profile-posts-failure="outside"
    >
      <Lock size={18} class="shrink-0" />
      <span>{m.profile_posts_outside_audience()}</span>
    </div>
  {/if}
</PageContainer>
