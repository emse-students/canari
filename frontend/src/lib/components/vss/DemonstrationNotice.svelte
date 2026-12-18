<script lang="ts">
  import { TriangleAlert } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';

  /** Said at the top of every screen of a scheme whose signed first entry calls it a demonstration. */
</script>

<div
  role="note"
  class="border-accent/40 bg-accent/20 text-accent-text mb-4 flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm"
  data-testid="vss-demonstration"
>
  <TriangleAlert size={18} class="mt-0.5 shrink-0" />
  <div>
    <p class="font-bold">{m.vss_demo_title()}</p>
    <p class="mt-0.5">{m.vss_demo_body()}</p>
  </div>
</div>
