<script lang="ts" module>
  /** What the face of a conversation is drawn from: the chat list tile and the search hits pass the same. */
  export interface ConversationFace {
    conversationId: string;
    /** The peer's user id (direct), the account's own (self); unused for a group. */
    contactName: string;
    displayName: string;
    conversationType: 'direct' | 'group' | 'channel' | 'self';
    /** Media id of a group's photo. */
    imageMediaId?: string | null;
    /** An unnamed group draws its members' faces instead of an initials disc. */
    unnamed?: boolean;
    /** A salon draws its community's avatar instead of the bare `#`. */
    communityAvatar?: { id: string; imageMediaId: string | null; name: string };
  }
</script>

<script lang="ts">
  /**
   * THE ONE FACE OF A CONVERSATION, drawn by the chat list's tile and by every search hit that
   * stands for a conversation (owner, 2026-12-08: the search drew a grey bubble where the list shows
   * the real avatar). A direct conversation wears its peer's face, "Mes notes" the account's own, a
   * salon its community's image, a group its photo or its coloured initials. Add a kind here, never
   * a second copy beside it.
   */
  import { Hash } from '@lucide/svelte';
  import Avatar from '../shared/Avatar.svelte';
  import GroupAvatar from '../shared/GroupAvatar.svelte';

  interface Props extends ConversationFace {
    /** The tile's preset size. */
    size?: 'md' | 'xl';
    /** Stretch to the container (a search hit's fixed slot) instead of a preset size. */
    fill?: boolean;
    /** Label for the initials of a direct conversation, when it differs from `displayName`. */
    fallbackLabel?: string;
  }

  let {
    conversationId,
    contactName,
    displayName,
    conversationType,
    imageMediaId = null,
    unnamed = false,
    communityAvatar,
    size = 'xl',
    fill = false,
    fallbackLabel,
  }: Props = $props();
</script>

{#if conversationType === 'direct'}
  <Avatar userId={contactName} {size} {fill} fallbackLabel={fallbackLabel ?? displayName} />
{:else if conversationType === 'channel' && communityAvatar}
  <GroupAvatar
    id={communityAvatar.id}
    imageMediaId={communityAvatar.imageMediaId}
    name={communityAvatar.name}
    {size}
    {fill}
  />
{:else if conversationType === 'channel'}
  <div
    class="text-text-muted flex items-center justify-center {fill
      ? 'h-full w-full'
      : size === 'xl'
        ? 'h-14 w-14'
        : 'h-8 w-8'}"
  >
    <Hash size={size === 'xl' ? 22 : 18} strokeWidth={2.5} />
  </div>
{:else if conversationType === 'self'}
  <div data-self-conversation-icon class={fill ? 'h-full w-full' : ''}>
    <Avatar userId={contactName} {size} {fill} fallbackLabel={displayName} />
  </div>
{:else}
  <GroupAvatar id={conversationId} {imageMediaId} name={displayName} {size} {fill} {unnamed} />
{/if}
