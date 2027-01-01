<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  /**
   * THE FACE OF A MAIL SENDER, in this order (docs/wiki/mail-client.md, D13 then D14):
   * 1. the sender's Canari profile photo when their school address belongs to a member the reader
   *    may see, as in a chat (D13);
   * 2. else, once Canari answered "no member" (`null`; never while it is out, nor when Canari said it
   *    CANNOT TELL, `false`), for an address OUTSIDE the school domains, and while the reader's
   *    Gravatar switch is on (the default), the Gravatar of their address, fetched through Canari's
   *    server (D14);
   * 3. else the coloured initials the mail screens always drew.
   * The caller owns size and shape through `class`, exactly as with `AvatarPlaceholder`.
   *
   * NO LAYOUT SHIFT: the initials are drawn at once and stay underneath; a Gravatar is laid over
   * them in the same box once its bytes are in. LAZY: a Gravatar is asked only when the face comes
   * near the viewport (`nearViewport`), and never while the Canari answer is out.
   *
   * THE INITIALS' COLOUR CHANGES SEED ONCE A SENDER IS KNOWN TO BE A MEMBER, by decision: a member
   * with no photo is drawn by `Avatar`, seeded by their USER ID, so their initials have the colour
   * they have in every chat and list of the app; a sender who is not (or not yet) known to be one
   * has no id, so the address seeds it, stable across every mail of theirs. Seeding the member by
   * the address instead would give one person two colours in Canari, which is the worse of the two.
   */
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import AvatarPlaceholder from '$lib/components/shared/AvatarPlaceholder.svelte';
  import { nearViewport } from '$lib/actions/nearViewport';
  import { currentMailClient } from '$lib/mail/mailClient.svelte';
  import { mailClassOf } from '$lib/mail/eligibility';
  import {
    gravatarFaceOf,
    gravatarRetryEpoch,
    wantGravatar,
  } from '$lib/mail/mailGravatarFaces.svelte';
  import { mailGravatarWanted } from '$lib/mail/mailGravatarSwitch.svelte';
  import {
    canariSenderOf,
    senderRetryEpoch,
    wantCanariSender,
  } from '$lib/mail/mailSenderFaces.svelte';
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
  const readerId = $derived(currentMailClient()?.userId ?? null);
  /**
   * Gravatar is the second choice: a known non-member, an address OUTSIDE the school domains (a
   * school address's hash never goes to Gravatar - lead, 2026-12-05, charter principle 1), the
   * reader's switch on.
   */
  const gravatarAllowed = $derived(
    member === null &&
      !!address &&
      mailClassOf(address) === null &&
      readerId !== null &&
      mailGravatarWanted(readerId)
  );
  const gravatar = $derived(gravatarAllowed ? gravatarFaceOf(address) : null);
  let near = $state(false);

  $effect(() => {
    // The retry epoch is read here, not through `member`: a derived that stays `undefined` after a
    // reconnect would never wake this effect.
    void senderRetryEpoch();
    if (member === undefined) wantCanariSender(address);
  });

  $effect(() => {
    void gravatarRetryEpoch();
    if (gravatarAllowed && near && gravatar === undefined) {
      // The switch travels with the ask and is read again before anything leaves the device.
      const reader = readerId;
      wantGravatar(address, () => reader !== null && mailGravatarWanted(reader));
    }
  });
</script>

{#if member}
  <div class="shrink-0 overflow-hidden {className}" data-mail-sender-member>
    <Avatar userId={member} fill fallbackLabel={name} />
  </div>
{:else}
  <div
    class="relative shrink-0 overflow-hidden {className}"
    {@attach fromAction(nearViewport, () => ({ onnear: () => (near = true) }))}
  >
    <AvatarPlaceholder seed={address ?? seed} initials={getInitials(name)} class="h-full w-full" />
    {#if gravatar}
      <img
        src={gravatar}
        alt=""
        loading="lazy"
        decoding="async"
        class="absolute inset-0 h-full w-full object-cover"
        data-mail-sender-gravatar
      />
    {/if}
  </div>
{/if}
