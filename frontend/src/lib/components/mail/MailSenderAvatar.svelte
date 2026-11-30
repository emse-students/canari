<script lang="ts">
  /**
   * THE FACE OF A MAIL SENDER (docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30):
   * the sender's Canari profile photo when their school address belongs to a member the reader may
   * see, as in a chat - else the initials placeholder the mail screens always drew. The caller owns
   * size and shape through `class`, exactly as with `AvatarPlaceholder`.
   *
   * The lookup is `mailSenderFaces.svelte.ts` (one request per burst of rows, no clock); the photo is
   * the shared `Avatar`, so its cache, its absence ledger and its birthday ring come with it. While
   * the answer is out, and for anyone who is not a member, the initials are drawn - never a blank.
   */
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import AvatarPlaceholder from '$lib/components/shared/AvatarPlaceholder.svelte';
  import { canariSenderOf, wantCanariSender } from '$lib/mail/mailSenderFaces.svelte';
  import { getInitials } from '$lib/utils/avatar';

  interface Props {
    /** The sender's address, or null when the mail names none. */
    address: string | null;
    /** The sender's display name (the mail's, else the address), for the initials. */
    name: string;
    /** The placeholder's colour seed when there is no address. */
    seed: string;
    /** Shape and size, as for `AvatarPlaceholder` (`h-11 w-11 rounded-full text-base`). */
    class?: string;
  }

  let { address, name, seed, class: className = '' }: Props = $props();

  const member = $derived(canariSenderOf(address));

  $effect(() => {
    if (member === undefined) wantCanariSender(address);
  });
</script>

{#if member}
  <div class="shrink-0 {className}" data-mail-sender-member>
    <Avatar userId={member} fill fallbackLabel={name} />
  </div>
{:else}
  <AvatarPlaceholder seed={address ?? seed} initials={getInitials(name)} class={className} />
{/if}
