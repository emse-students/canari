<script lang="ts">
  /**
   * "Glisser vers la gauche / la droite" (docs/wiki/mail-client.md, the row swipe): which action each
   * swipe of a mail row does on THIS device, drawn only where the Mail tab is (as the Gravatar switch).
   * The defaults are the swipe as it always was (right: read / unread, left: archive); "Aucune action"
   * switches a side off. Every action it offers is undoable from the pill the swipe shows.
   */
  import Select from '$lib/components/ui/Select.svelte';
  import {
    MAIL_SWIPE_CHOICES,
    parseMailSwipeChoice,
    type MailSwipeChoice,
  } from '$lib/mail/mailGestures';
  import { currentMailClient, mailTabVisible } from '$lib/mail/mailClient.svelte';
  import { mailSwipeSetting, setMailSwipeChoice } from '$lib/mail/mailSwipeSetting.svelte';
  import { m } from '$lib/paraglide/messages';

  const client = $derived(mailTabVisible() ? currentMailClient() : null);
  const shown = $derived(client !== null && client.store.eligibility === 'eligible');
  const setting = $derived(client ? mailSwipeSetting(client.userId) : null);

  const LABELS: Record<MailSwipeChoice, () => string> = {
    archive: m.mail_swipe_choice_archive,
    trash: m.mail_swipe_choice_trash,
    toggle_read: m.mail_swipe_choice_toggle_read,
    toggle_flag: m.mail_swipe_choice_toggle_flag,
    move: m.mail_swipe_choice_move,
    none: m.mail_swipe_choice_none,
  };
  const options = $derived(MAIL_SWIPE_CHOICES.map((value) => ({ value, label: LABELS[value]() })));

  function change(side: 'left' | 'right', value: string) {
    const choice = parseMailSwipeChoice(value);
    if (!client || choice === null) return;
    setMailSwipeChoice(client.userId, side, choice);
  }
</script>

{#if shown && setting}
  <div class="flex flex-col gap-3" data-mail-swipe-setting>
    <Select
      label={m.mail_swipe_setting_left_label()}
      hint={m.mail_swipe_setting_hint()}
      value={setting.left}
      {options}
      onValueChange={(v) => change('left', v)}
    />
    <Select
      label={m.mail_swipe_setting_right_label()}
      value={setting.right}
      {options}
      onValueChange={(v) => change('right', v)}
    />
  </div>
{/if}
