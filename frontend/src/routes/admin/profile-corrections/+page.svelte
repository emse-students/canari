<script lang="ts">
  /**
   * The profile correction queue is the `corrections` view of `/admin/people` since S6 (owner,
   * 2026-12-06). This route stays only so the push notice `admin_profile_correction`, the native
   * `admin-profile-corrections` link and any saved address keep working: it forwards, keeping the
   * query, and replaces its own history entry so Back does not bounce.
   */
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { internalPath } from '$lib/utils/internalPath';
  import { peopleViewQuery } from '$lib/admin/peopleViews';
  import { Log } from '$lib/utils/Log';

  onMount(() => {
    Log.d('admin.profile-corrections redirect -> /admin/people?view=corrections');
    void goto(
      resolve(internalPath(`/admin/people${peopleViewQuery('corrections', page.url.search)}`)),
      {
        replace: true,
      }
    );
  });
</script>
