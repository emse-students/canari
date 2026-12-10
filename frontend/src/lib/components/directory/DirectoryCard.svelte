<script lang="ts">
  /**
   * ONE PERSON IN THE GRID: a big photo over the name and the promo / cursus line. The whole card is
   * ONE button opening the contact card, as the list's row is.
   */
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import type { DirectoryUserRow } from '$lib/profile/api';
  import { directoryUserFacts } from '$lib/directory/userFacts';
  import { directoryUserName } from '$lib/directory/userName';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    user: DirectoryUserRow;
    onOpen: (user: DirectoryUserRow) => void;
  }
  let { user, onOpen }: Props = $props();

  const name = $derived(directoryUserName(user));
  const facts = $derived(directoryUserFacts(user).join(' · '));
</script>

<li data-directory-card class="min-w-0">
  <Button
    variant="bare"
    class="bg-cn-surface border-cn-border hover:bg-cn-surface-alt flex h-full w-full min-w-0 flex-col items-center gap-3 rounded-2xl border p-4 text-center transition-colors"
    aria-label={m.directory_contact_open({ name })}
    onclick={() => onOpen(user)}
  >
    <span class="block aspect-square w-full max-w-36 rounded-full">
      <Avatar userId={user.id} fill shape="circle" />
    </span>
    <span class="max-w-full min-w-0">
      <span class="text-text-main block truncate text-base font-semibold">{name}</span>
      {#if facts}
        <span class="text-text-muted line-clamp-2 block text-sm">{facts}</span>
      {/if}
    </span>
  </Button>
</li>
