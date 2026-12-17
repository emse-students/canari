<script lang="ts">
  /**
   * "Longueur de l'aperçu" (docs/wiki/decisions/2026-12-17/mail-list-density-and-day-groups.md): how many
   * lines of preview a mail row takes on THIS device, drawn only where the Mail tab is (as the swipe
   * setting). One line is the list as it always was.
   */
  import Select from '$lib/components/ui/Select.svelte';
  import {
    MAIL_PREVIEW_LINES,
    mailPreviewLines,
    parseMailPreviewLines,
    setMailPreviewLines,
    type MailPreviewLines,
  } from '$lib/mail/mailListDensity.svelte';
  import { currentMailClient, mailTabVisible } from '$lib/mail/mailClient.svelte';
  import { m } from '$lib/paraglide/messages';

  const client = $derived(mailTabVisible() ? currentMailClient() : null);
  const shown = $derived(client !== null && client.store.eligibility === 'eligible');
  const lines = $derived(client ? mailPreviewLines(client.userId) : null);

  const LABELS: Record<MailPreviewLines, () => string> = {
    1: m.mail_preview_lines_choice_1,
    2: m.mail_preview_lines_choice_2,
    3: m.mail_preview_lines_choice_3,
  };
  const options = $derived(
    MAIL_PREVIEW_LINES.map((value) => ({ value: String(value), label: LABELS[value]() }))
  );

  function change(value: string) {
    const choice = parseMailPreviewLines(value);
    if (!client || choice === null) return;
    setMailPreviewLines(client.userId, choice);
  }
</script>

{#if shown && lines !== null}
  <div data-mail-preview-lines-setting>
    <Select
      label={m.mail_preview_lines_label()}
      hint={m.mail_preview_lines_hint()}
      value={String(lines)}
      {options}
      onValueChange={change}
    />
  </div>
{/if}
