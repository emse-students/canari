<script lang="ts">
  /**
   * `/admin/users` became `/admin/people` (owner decision 1, 2026-12-06). The route stays only so a
   * bookmark or an old link keeps working: a client `goto` with `replace` in `onMount` (the app is
   * a static SPA, no server redirect), the query kept.
   */
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { Log } from '$lib/utils/Log';
  import { internalPath } from '$lib/utils/internalPath';

  onMount(() => {
    Log.d('admin.users redirect to /admin/people');
    void goto(resolve(internalPath(`/admin/people${page.url.search}`)), { replaceState: true });
  });
</script>
