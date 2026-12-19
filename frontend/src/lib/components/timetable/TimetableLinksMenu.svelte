<script lang="ts">
  /**
   * "MES LIENS", an icon beside the settings gear in the page's title row: show or hide each link,
   * remembered on the account (so on every device). Hiding is a display choice: the link is still
   * read, its lessons are only not drawn.
   */
  import { Layers } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import FloatingSurface from '$lib/components/ui/FloatingSurface.svelte';
  import type { TimetableLinkView } from '$lib/timetable/api';
  import { Log } from '$lib/utils/Log';

  interface Props {
    links: TimetableLinkView[];
    asSheet: boolean;
    onToggle: (id: string, hidden: boolean) => void;
  }

  let { links, asSheet, onToggle }: Props = $props();
  let open = $state(false);
  let anchor = $state<HTMLElement | null>(null);

  function toggle(link: TimetableLinkView): void {
    Log.d('timetable', `my links: ${link.hidden ? 'showing' : 'hiding'} ${link.id}`);
    onToggle(link.id, !link.hidden);
  }
</script>

<Button
  variant="ghost"
  icon
  bind:el={anchor}
  aria-label={m.timetable_my_links()}
  aria-haspopup="true"
  aria-expanded={open}
  onclick={() => (open = !open)}
  data-my-links
>
  <Layers size={18} />
</Button>

<FloatingSurface
  {open}
  {asSheet}
  {anchor}
  label={m.timetable_my_links()}
  popoverWidth="content"
  onClose={() => (open = false)}
>
  <ul class="min-w-56 p-2">
    <li class="text-text-muted px-2 pb-1 text-xs">{m.timetable_my_links_hint()}</li>
    {#each links as link (link.id)}
      <li>
        <label
          class="hover:bg-cn-surface-alt flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2.5"
        >
          <input
            type="checkbox"
            class="h-4 w-4"
            checked={!link.hidden}
            onchange={() => toggle(link)}
            data-link-toggle={link.id}
          />
          <span class="h-3 w-3 shrink-0 rounded-full" style:background={link.color}></span>
          <span class="text-text-main min-w-0 truncate text-sm font-medium">{link.name}</span>
        </label>
      </li>
    {/each}
  </ul>
</FloatingSurface>
