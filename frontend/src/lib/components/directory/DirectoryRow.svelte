<script lang="ts">
  /**
   * ONE PERSON IN THE A-Z LIST (Google Contacts shape, owner 2026-12-08): a clearly visible round
   * photo on the left, the name, and the promo / cursus line under it. The whole row is ONE button
   * opening the contact card; nothing else is tappable inside it, so there is no control nested in
   * another.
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
  /** The line under the name: cursus entries, posts, campus, joined by a dot. */
  const facts = $derived(directoryUserFacts(user).join(' · '));
</script>

<li data-directory-row>
  <Button
    variant="bare"
    class="hover:bg-cn-surface-alt flex w-full min-w-0 items-center gap-4 rounded-xl px-3 py-2 text-left transition-colors"
    aria-label={m.directory_contact_open({ name })}
    onclick={() => onOpen(user)}
  >
    <span class="block h-14 w-14 shrink-0 rounded-full">
      <Avatar userId={user.id} fill shape="circle" />
    </span>
    <span class="min-w-0 flex-1">
      <span class="text-text-main text-fade block text-base font-semibold">{name}</span>
      {#if facts}
        <span class="text-text-muted text-fade block text-sm">{facts}</span>
      {/if}
    </span>
  </Button>
</li>
