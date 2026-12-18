<script lang="ts">
  import { ExternalLink, Phone } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import type { EmergencyContact } from '$lib/vss/document';

  /**
   * Who to turn to at once, as the referents signed it. Above the form on purpose: a report is read when
   * somebody reads it, and this is for whoever cannot wait.
   */
  interface Props {
    contacts: EmergencyContact[];
  }

  let { contacts }: Props = $props();
</script>

{#if contacts.length > 0}
  <section
    class="border-red-err/40 bg-cn-surface rounded-2xl border p-5"
    aria-labelledby="vss-emergency"
  >
    <h2 id="vss-emergency" class="text-text-main text-lg font-bold">{m.vss_emergency_title()}</h2>
    <p class="text-text-muted mt-1 text-sm">{m.vss_emergency_hint()}</p>
    <ul class="mt-4 space-y-4">
      {#each contacts as contact, i (i)}
        <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div class="min-w-0">
            <p class="text-text-main text-sm font-bold">{contact.name}</p>
            {#if contact.note}<p class="text-text-muted text-xs">{contact.note}</p>{/if}
          </div>
          <div class="flex flex-wrap gap-2">
            {#if contact.phone}
              <Button
                variant="secondary"
                href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`}
                aria-label={m.vss_emergency_call({ name: contact.name, phone: contact.phone })}
              >
                <Phone size={16} class="mr-1.5" />{contact.phone}
              </Button>
            {/if}
            {#if contact.url}
              <Button
                variant="secondary"
                href={contact.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={m.vss_emergency_site({ name: contact.name })}
              >
                <ExternalLink size={16} class="mr-1.5" />{m.vss_emergency_site_label()}
              </Button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  </section>
{/if}
