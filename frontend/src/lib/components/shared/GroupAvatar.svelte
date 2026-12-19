<script lang="ts" module>
  import { SvelteSet } from 'svelte/reactivity';

  /**
   * Group images this page already loaded: the browser holds them, so showing one again asks nothing
   * of the network and waits for no tile to come near the screen (the same rule as a logo already
   * held, `isAssociationLogoHeld`).
   */
  const loadedImages = new SvelteSet<string>();
</script>

<script lang="ts">
  import { Users } from '@lucide/svelte';
  import { publicMediaSrc } from '$lib/utils/apiUrl';
  import { getInitials } from '$lib/utils/avatar';
  import AvatarPlaceholder from '$lib/components/shared/AvatarPlaceholder.svelte';
  import { m } from '$lib/paraglide/messages';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import { nearViewportWhen } from '$lib/actions/nearViewportWhen';
  import { currentUserId } from '$lib/stores/user';
  import { unnamedGroupFaceIds } from '$lib/utils/chat/groupTreeMembers';

  interface Props {
    /** Stable id of the conversation, group or community: seeds the placeholder colour, never the name. */
    id: string;
    /** Media-service ID of the avatar image. When absent, falls back to icon/initials. */
    imageMediaId?: string | null;
    /** Display name used for initials fallback. */
    name?: string;
    /** Avatar size preset. */
    size?: 'sm' | 'md' | 'lg' | 'xl';
    /** When true, the avatar stretches to fill its container instead of using a preset size. */
    fill?: boolean;
    /** Border-radius style of the avatar. */
    shape?: 'soft' | 'circle';
    /**
     * True for a group with no name of its own: with no image, the avatar draws the faces of its first
     * members (the same sorted ones its title names), each an `Avatar`, so initials and the birthday
     * ring come with them. Until the member list is read, the generic icon stands.
     */
    unnamed?: boolean;
  }

  let {
    id,
    imageMediaId = null,
    name = '',
    size = 'md',
    fill = false,
    shape = 'soft',
    unnamed = false,
  }: Props = $props();

  let loadFailed = $state(false);
  /**
   * The image is requested once the avatar is near the screen (a conversation list of 170 rows used
   * to ask for every group image at the start, one path each). The placeholder holds the same box.
   */
  let near = $state(false);

  const imageSrc = $derived(imageMediaId ? publicMediaSrc(imageMediaId) : null);

  const sizeClasses = $derived(
    fill
      ? 'w-full h-full text-base'
      : size === 'sm'
        ? 'w-6 h-6 text-xs'
        : size === 'xl'
          ? 'w-14 h-14 text-lg'
          : size === 'lg'
            ? 'w-12 h-12 text-base'
            : 'w-8 h-8 text-sm'
  );
  const shapeClasses = $derived(shape === 'circle' ? 'rounded-full' : 'squircle');

  const iconSize = $derived(size === 'sm' ? 14 : size === 'xl' ? 26 : size === 'lg' ? 22 : 18);

  /**
   * The letters drawn when there is no image, or nothing when the icon should show instead.
   *
   * THE PRIVATE COPY THIS REPLACES CUT A NAME IN HALF, NOT A CHARACTER. It took `w[0]` of each
   * word - a UTF-16 code UNIT, not a character - so a group whose name begins with an emoji
   * rendered that emoji's lone high surrogate, which is not a character and draws as a placeholder
   * box. Reported from a real group on 2026-09-16. The shared `getInitials` had solved it from the
   * start by keeping only letters and digits, and is already the implementation the Carte uses; a
   * second one existed here only because this component was written later.
   *
   * The empty name is the one case the shared function answers differently: it returns `?`, which
   * is right for a USER whose name is missing, where a group with no name has an icon to show. So
   * emptiness is decided here and `?` can never reach the box.
   */
  const initials = $derived(name.trim() ? getInitials(name) : '');

  /** The member ids to draw, in the title's order; empty when none are known (then the icon shows). */
  const faceIds = $derived(unnamed ? unnamedGroupFaceIds(id, currentUserId() ?? '') : []);

  $effect(() => {
    void imageMediaId;
    loadFailed = false;
  });
</script>

{#if imageSrc && !loadFailed && (near || loadedImages.has(imageSrc))}
  <img
    src={imageSrc}
    crossorigin="anonymous"
    alt={name || m.group_avatar_fallback_alt()}
    loading="lazy"
    decoding="async"
    class="{shapeClasses} shrink-0 object-cover shadow-sm select-none {sizeClasses}"
    onload={() => loadedImages.add(imageSrc)}
    onerror={() => (loadFailed = true)}
  />
{:else if faceIds.length > 0}
  <span
    class="relative block shrink-0 {sizeClasses}"
    data-unnamed-group-faces
    title={name}
    use:nearViewportWhen={imageSrc ? () => (near = true) : undefined}
  >
    {#each faceIds as faceId, i (faceId)}
      <span
        class="ring-cn-surface absolute h-2/3 w-2/3 rounded-full ring-2 {i === 0
          ? 'top-0 left-0'
          : 'right-0 bottom-0'}"
        data-unnamed-group-face={faceId}
      >
        <Avatar userId={faceId} fill shape="circle" />
      </span>
    {/each}
  </span>
{:else}
  {#if initials}
    <AvatarPlaceholder
      seed={id}
      {initials}
      class="{shapeClasses} shrink-0 shadow-sm {sizeClasses}"
      title={name}
      onnear={imageSrc ? () => (near = true) : undefined}
    />
  {:else}
    <AvatarPlaceholder
      seed={id}
      class="{shapeClasses} shrink-0 shadow-sm {sizeClasses}"
      title={name}
      onnear={imageSrc ? () => (near = true) : undefined}
    >
      <Users size={iconSize} />
    </AvatarPlaceholder>
  {/if}
{/if}
