<script lang="ts">
  import { Eye } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import type { Referent } from '$lib/vss/scheme';

  /** Who will read, by name: what every choice of this scheme comes down to. */
  interface Props {
    people: Referent[];
    nameOf: (account: string) => string;
    title: string;
  }

  let { people, nameOf, title }: Props = $props();
</script>

<div class="flex items-start gap-3" data-testid="vss-readers">
  <Eye size={18} class="text-text-muted mt-0.5 shrink-0" />
  <div class="min-w-0">
    <p class="text-text-main text-sm font-bold">{title}</p>
    <ul class="text-text-main mt-1 text-sm">
      {#each people as person (person.account)}
        <li>
          {nameOf(person.account)}
          {#if person.root}<span class="text-text-muted">({m.vss_role_root()})</span>{/if}
        </li>
      {/each}
    </ul>
  </div>
</div>
