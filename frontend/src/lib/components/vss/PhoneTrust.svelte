<script lang="ts">
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { m } from '$lib/paraglide/messages';
  import type { BlockedPhone } from '$lib/vss/scheme';

  /**
   * THE PHONES AN EXCLUSION CUTS OFF WITHOUT NAMING THEIR OWNER. Whoever adds a phone to the list vouches
   * for it; keep that person out, and nobody the depositor trusts says any more that the phone is
   * really its owner's. So it stops reading, unless the depositor says it may go on.
   */
  interface Props {
    phones: BlockedPhone[];
    nameOf: (account: string) => string;
    /** The phones that go on reading, bound. */
    kept: string[];
    disabled?: boolean;
  }

  let { phones, nameOf, kept = $bindable(), disabled = false }: Props = $props();

  function label(phone: BlockedPhone): string {
    const theirs = phones.filter(({ account }) => account === phone.account);
    const name = nameOf(phone.account);
    return theirs.length === 1
      ? m.vss_phone_of({ name })
      : m.vss_phone_of_numbered({ name, number: theirs.indexOf(phone) + 1 });
  }

  const set = (id: string, trusted: boolean) =>
    (kept = trusted ? [...kept, id] : kept.filter((other) => other !== id));
</script>

{#if phones.length > 0}
  <div class="border-cn-border bg-cn-bg mt-4 rounded-2xl border p-4" data-testid="vss-phones">
    <p class="text-text-main text-sm font-bold">{m.vss_phones_title()}</p>
    <p class="text-text-muted mt-1 text-sm">{m.vss_phones_body()}</p>
    <div class="mt-3 space-y-3">
      {#each phones as phone (phone.id)}
        <Toggle
          checked={kept.includes(phone.id)}
          label={label(phone)}
          layout="row"
          {disabled}
          onchange={(trusted) => set(phone.id, trusted)}
        />
      {/each}
    </div>
  </div>
{/if}
