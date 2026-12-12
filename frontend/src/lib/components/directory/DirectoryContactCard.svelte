<script lang="ts">
  /**
   * THE CONTACT CARD (Google Contacts shape, owner 2026-12-08): what a tap on a person of the
   * directory opens. A big photo, the name, who they are (cursus, promo, posts, campus), and ONE row
   * of aligned actions that are the app's own: "Message" asks the chat page for the DM with them
   * (`openDirectMessage`, the same ask as the profile's button) and "Voir le profil" goes to their
   * profile page. A person's "Suivre" stays where it was, on the card, as the quiet text control.
   */
  import { MessageCircle, UserRound } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import Modal from '$lib/components/shared/Modal.svelte';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import FollowChip from '$lib/components/follows/FollowChip.svelte';
  import type { DirectoryUserRow } from '$lib/profile/api';
  import { directoryUserFacts } from '$lib/directory/userFacts';
  import { directoryUserName } from '$lib/directory/userName';
  import { openDirectMessage } from '$lib/utils/chat/openDirectMessage';
  import { currentUserId } from '$lib/stores/user';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** The person shown; `null` keeps the card closed. */
    user: DirectoryUserRow | null;
    onClose: () => void;
  }
  let { user, onClose }: Props = $props();

  const name = $derived(user ? directoryUserName(user) : '');
  const facts = $derived(user ? directoryUserFacts(user) : []);
  const isMe = $derived(user !== null && user.id === currentUserId());

  function message() {
    if (!user) return;
    Log.d('directory', 'contact card: message');
    if (openDirectMessage(user.id)) onClose();
  }
</script>

<Modal open={user !== null} title={m.directory_contact_title()} {onClose} maxWidth="max-w-sm">
  {#if user}
    <div class="flex flex-col items-center gap-4 text-center" data-directory-contact>
      <div class="h-32 w-32 shrink-0 rounded-full">
        <Avatar userId={user.id} fill shape="circle" />
      </div>
      <div class="max-w-full min-w-0 space-y-1">
        <h2 class="text-text-main text-xl font-semibold break-words">{name}</h2>
        {#each facts as fact, i (i)}
          <p class="text-text-muted text-sm">{fact}</p>
        {/each}
        <FollowChip kind="user" targetId={user.id} {name} />
      </div>
      {#if user.bio?.trim()}
        <p class="text-text-muted line-clamp-4 text-sm">{user.bio}</p>
      {/if}
      <div class="flex w-full gap-2" data-directory-contact-actions>
        {#if !isMe}
          <Button variant="primary" class="min-h-11 flex-1" onclick={message}>
            <MessageCircle size={16} class="shrink-0" />
            <span class="whitespace-nowrap">{m.directory_contact_message()}</span>
          </Button>
        {/if}
        <Button
          variant="secondary"
          class="min-h-11 flex-1"
          href={resolve('/profile/[id]', { id: encodeURIComponent(user.id) })}
          onclick={onClose}
        >
          <UserRound size={16} class="shrink-0" />
          <span class="whitespace-nowrap">{m.directory_contact_profile()}</span>
        </Button>
      </div>
    </div>
  {/if}
</Modal>
