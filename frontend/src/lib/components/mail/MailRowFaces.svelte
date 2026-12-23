<script lang="ts">
  /**
   * THE FACE OF A MAIL ROW (docs/wiki/mail-client.md, "A row's names and faces"): the OTHER
   * participants, never the account itself - one person is one face, two or more are the stacked
   * pair of an unnamed group in the chat (`GroupAvatar`: two circles overlapping, the MOST RECENT in
   * front at the bottom right, the next behind it at the top left). The account's own face stands only when it is the
   * only participant. Each face is a `MailSenderAvatar`, so the Canari photo, the Gravatar and the
   * initials are chosen as everywhere else in the mail client; the order is the names' (`rowFaces`).
   */
  import MailSenderAvatar from './MailSenderAvatar.svelte';
  import type { MailAddress } from '$lib/mail/mailTypes';
  import { displayNameOf } from '$lib/mail/mailFormat';

  interface Props {
    /** The faces to draw, in order: one or two (`rowFaces`). */
    faces: readonly MailAddress[];
    /** The placeholder's colour seed when an address is missing. */
    seed: string;
    /** Extra classes on the face(s), e.g. the row's fade while hovered or selected. */
    class?: string;
  }

  let { faces, seed, class: className = '' }: Props = $props();
</script>

{#if faces.length > 1}
  <span class="relative isolate block h-14 w-14 shrink-0 {className}" data-mail-row-faces="stack">
    {#each faces.slice(0, 2) as face, i (face.address)}
      <span
        class="ring-cn-surface absolute h-2/3 w-2/3 overflow-hidden rounded-full ring-2 {i === 0
          ? 'right-0 bottom-0 z-10'
          : 'top-0 left-0'}"
        data-mail-row-face={face.address}
      >
        <MailSenderAvatar
          address={face.address}
          name={displayNameOf(face)}
          seed={face.address}
          class="h-full w-full rounded-full text-sm"
        />
      </span>
    {/each}
  </span>
{:else}
  <span class="block shrink-0" data-mail-row-faces="single">
    <MailSenderAvatar
      address={faces[0]?.address ?? null}
      name={faces[0] ? displayNameOf(faces[0]) : ''}
      {seed}
      class="h-14 w-14 rounded-full text-lg {className}"
    />
  </span>
{/if}
