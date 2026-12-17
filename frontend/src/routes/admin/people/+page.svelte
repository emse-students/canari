<script lang="ts">
  /**
   * `/admin/people`: ONE hub for people (owner, 2026-12-06). The directory, and the two queues that
   * used to be pages of their own - the profile correction requests and the Alumni duplicates - as
   * views of this page, chosen by `?view=`. The old routes redirect here, so the push notice and the
   * native deep link keep working. The server guards every endpoint; the check below is the
   * courtesy of not drawing a screen that would only answer 403.
   */
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { internalPath } from '$lib/utils/internalPath';
  import { BookUser, UserPen, UsersRound } from '@lucide/svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import PeopleDirectory from '$lib/components/admin/people/PeopleDirectory.svelte';
  import CorrectionsQueue from '$lib/components/admin/people/CorrectionsQueue.svelte';
  import AlumniDuplicatesQueue from '$lib/components/admin/people/AlumniDuplicatesQueue.svelte';
  import { parsePeopleView, peopleViewQuery, type PeopleView } from '$lib/admin/peopleViews';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  const view = $derived(parsePeopleView(page.url.searchParams.get('view')));
  let allowed = $state(false);

  const items = $derived([
    { key: 'directory' as const, label: m.admin_people_view_directory(), icon: BookUser },
    { key: 'corrections' as const, label: m.admin_people_view_corrections(), icon: UserPen },
    { key: 'duplicates' as const, label: m.admin_people_view_duplicates(), icon: UsersRound },
  ]);

  /** A view is an address: the change is a replaced history entry, so Back leaves the page. */
  function select(next: PeopleView) {
    Log.d(`admin.people view -> ${next}`);
    void goto(resolve(internalPath(`/admin/people${peopleViewQuery(next)}`)), {
      replace: true,
      reset: false,
    });
  }

  onMount(() => {
    if (!isGlobalAdmin()) {
      Log.d('admin.people refused: not a global admin');
      void goto(resolve('/'));
      return;
    }
    allowed = true;
  });
</script>

<PageHeader title={m.admin_card_users_label()} subtitle={m.admin_users_subtitle()} />

{#if allowed}
  <div class="space-y-6">
    <SegmentedControl
      {items}
      value={view}
      onSelect={select}
      label={m.admin_people_views_label()}
      tone="yellow"
      idPrefix="admin-people-view-"
    />
    {#if view === 'corrections'}
      <CorrectionsQueue />
    {:else if view === 'duplicates'}
      <AlumniDuplicatesQueue />
    {:else}
      <PeopleDirectory />
    {/if}
  </div>
{/if}
