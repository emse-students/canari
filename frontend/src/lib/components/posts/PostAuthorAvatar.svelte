<script lang="ts">
  /**
   * THE PICTURE A POST IS PUBLISHED UNDER - the association's logo, the generic anonymous face for an
   * anonymous post (even for the reader who is served its author: the post is drawn as published,
   * the author is the small line under "Anonyme" - `RevealedAuthorLine`), or the author's avatar. ONE choice, drawn by the post
   * header and by the reel viewer's overlay, so the two never show a different publisher. The link
   * around it is the caller's (`postAuthorHref`).
   */
  import type { PostEntity } from '$lib/posts/api';
  import { nameFromColumns } from '$lib/utils/users/nameFromColumns';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import AnonymousAvatar from '$lib/components/shared/AnonymousAvatar.svelte';

  interface Props {
    post: Pick<
      PostEntity,
      | 'association'
      | 'anonymous'
      | 'authorId'
      | 'authorFirstName'
      | 'authorLastName'
      | 'authorDisplayName'
    >;
    size?: 'sm' | 'md';
    /** Stretch to the parent's box (the post header's 40 dp tile) instead of a preset size. */
    fill?: boolean;
  }

  let { post, size = 'md', fill = false }: Props = $props();
</script>

{#if post.association}
  <AssociationAvatar
    id={post.association.id}
    name={post.association.name}
    logoUrl={post.association.logoUrl}
    {size}
    {fill}
    shape="circle"
  />
{:else if post.anonymous}
  <AnonymousAvatar {size} {fill} shape="circle" />
{:else}
  <!-- The row's own name columns answer the first draw, before any directory or lookup. -->
  <Avatar
    userId={post.authorId ?? ''}
    fallbackLabel={nameFromColumns({
      firstName: post.authorFirstName,
      lastName: post.authorLastName,
      displayName: post.authorDisplayName,
    })}
    {size}
    {fill}
  />
{/if}
