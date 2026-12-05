<script lang="ts">
  /**
   * "Photos Gravatar des expéditeurs" (docs/wiki/mail-client.md D14): the account's switch on THIS
   * device, ON by default (owner, 2026-11-30), drawn only where the Mail tab is (D10, D12). Its hint
   * says, in one line, what it sends and to whom: addresses are checked with Gravatar through
   * Canari's server. Off, no sender's hash leaves the device and every non-member gets the initials.
   */
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { currentMailClient, mailTabVisible } from '$lib/mail/mailClient.svelte';
  import { mailGravatarWanted, setMailGravatarWanted } from '$lib/mail/mailGravatarSwitch.svelte';
  import { m } from '$lib/paraglide/messages';

  const client = $derived(mailTabVisible() ? currentMailClient() : null);
  const shown = $derived(client !== null && client.store.eligibility === 'eligible');
  const on = $derived(client ? mailGravatarWanted(client.userId) : false);

  function change(next: boolean) {
    if (!client) return;
    setMailGravatarWanted(client.userId, next);
  }
</script>

{#if shown}
  <div data-mail-gravatar-setting>
    <Toggle
      layout="row"
      checked={on}
      label={m.mail_gravatar_setting_label()}
      hint={m.mail_gravatar_setting_hint()}
      onchange={change}
    />
  </div>
{/if}
