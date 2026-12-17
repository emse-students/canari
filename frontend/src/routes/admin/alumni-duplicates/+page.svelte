<script lang="ts">
  /**
   * The Alumni duplicates are the `duplicates` view of `/admin/people` since S6 (owner, 2026-12-06).
   * This route stays only so the native `admin-alumni-duplicates` link and any saved address keep
   * working: it forwards, keeping the query, and replaces its own history entry.
   */
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { internalPath } from '$lib/utils/internalPath';
  import { peopleViewQuery } from '$lib/admin/peopleViews';
  import { Log } from '$lib/utils/Log';

  onMount(() => {
    Log.d('admin.alumni-duplicates redirect -> /admin/people?view=duplicates');
    void goto(
      resolve(internalPath(`/admin/people${peopleViewQuery('duplicates', page.url.search)}`)),
      {
        replace: true,
      }
    );
  });
</script>
