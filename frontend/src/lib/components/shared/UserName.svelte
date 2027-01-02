<script lang="ts">
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { m } from '$lib/paraglide/messages';
  import { userDisplayName } from '$lib/utils/users/displayNames.svelte';
  import { isAbsentUser } from '$lib/utils/users/absentUsers';
  import { profileHref } from '$lib/utils/users/profileHref';

  interface Props {
    /** User ID used to resolve the display name. */
    userId: string;
    /** Text shown while the display name is being resolved. */
    fallback?: string;
    /** Additional CSS classes applied to the rendered element. */
    class?: string;
    /** When true, wraps the name in a profile link; otherwise renders a plain span. */
    link?: boolean;
    /**
     * The conversation this name is drawn in, so a nickname set there shows (`getUserDisplayNameSync`).
     * Omitted outside a conversation: the profile name.
     */
    scope?: string | null;
  }

  let { userId, fallback, class: className = '', link = true, scope = null }: Props = $props();

  // ONE IMPLEMENTATION, shared with every other place that turns an id into a name - see
  // `displayNames.svelte.ts` for why the sync read comes first and why a `null` resolve is ignored.
  const resolved = userDisplayName(
    () => userId,
    // A name not answered yet is not an unknown user: a neutral mark until the lookup says.
    () => fallback || (userId ? m.user_name_pending() : undefined),
    () => scope
  );
  const displayName = $derived(resolved.current);
</script>

{#if link && !isAbsentUser(userId)}
  <a
    href={profileHref(userId)}
    class="{className} hover:underline"
    onclick={(e) => e.stopPropagation()}
  >
    <EmojiText text={displayName} />
  </a>
{:else}
  <span class={className}><EmojiText text={displayName} /></span>
{/if}
