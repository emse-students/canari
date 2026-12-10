<script lang="ts">
  import { resolve } from '$app/paths';
  import { Search } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';

  /**
   * The magnifier that opens the search page: ONE component for the phone header and the desktop
   * feed heading (owner, 2026-12-09: "Loupe seule dans le fil"), so label, icon and target cannot
   * drift apart. A plain link: it needs no shared state, and the page owns its own focus.
   */
</script>

<a
  href={resolve('/search')}
  title={m.search_label()}
  aria-label={m.search_label()}
  class="ui-icon-button text-text-muted hover:text-text-main hover:bg-text-main/10 rounded-full"
>
  <Search size={24} strokeWidth={2.5} />
</a>
