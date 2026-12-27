<script lang="ts">
  import { ShieldAlert } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE MODERATION QUEUE AS A SHIELD WITH ITS COUNT, beside the "..." menu (owner, 2026-12-21). It
   * replaced a full-width banner that pushed the agenda down on every visit for the few who moderate.
   * Drawn only for a moderator; the count is in the accessible name as well as on the badge.
   */
  interface Props {
    canModerate: boolean;
    pendingCount: number;
  }

  let { canModerate, pendingCount }: Props = $props();
</script>

{#if canModerate}
  <div class="relative">
    <Button
      variant="ghost"
      icon
      href={resolve('/admin/agenda')}
      aria-label={
        pendingCount > 0
          ? m.calendar_moderate_count({ count: pendingCount })
          : m.calendar_moderate_label()
      }
      data-agenda-moderate
    >
      <ShieldAlert size={20} />
    </Button>
    {#if pendingCount > 0}
      <span
        class="text-2xs text-on-accent bg-accent pointer-events-none absolute top-0.5 right-0.5 min-w-4 rounded-full px-1 text-center leading-4 font-bold"
        aria-hidden="true"
      >
        {pendingCount}
      </span>
    {/if}
  </div>
{/if}
