<script lang="ts">
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { guestMenuAllowed } from '$lib/forms/guestMenu';

  /**
   * THE TWO FREE TEXTS A MANAGER CAN GIVE A CHOICE QUESTION: an optional comment under it, and an
   * "Autre" option whose picker may type what they mean (owner, 2026-11-21 - people answer a
   * "Commentaire" question that follows a yes/no a third of the time, and a form with no "Autre"
   * forces a second question to say what was left out).
   *
   * The "Autre" switch adds or removes ONE option marked `other`; the option itself is edited as
   * any other in the options list above (its label, its price, its removal), so the switch always
   * reflects whether such an option exists. The text typed beside it is never required: a build
   * older than this one draws it as a plain option and could not satisfy a requirement.
   */
  interface Props {
    /** The choice question, mutated in place (a `$state` proxy held by the card). */
    item: {
      id?: string;
      type?: string;
      allowComment?: boolean;
      /** One option per seat (`guestMenu.ts`), a single choice or drop-down only. */
      quotaPerGuest?: boolean;
      options?: { id?: string; label: string; priceModifier?: number; other?: boolean }[];
    };
  }

  let { item }: Props = $props();

  const offersGuestMenu = $derived(item.type === 'single_choice' || item.type === 'dropdown');
  const guestMenuShut = $derived(!guestMenuAllowed(item));
  const hasOther = $derived((item.options ?? []).some((option) => option.other));

  function setOther(on: boolean) {
    const rest = (item.options ?? []).filter((option) => !option.other);
    item.options = on
      ? [
          ...rest,
          {
            id: crypto.randomUUID(),
            label: m.form_option_other_label(),
            priceModifier: 0,
            other: true,
          },
        ]
      : rest;
    Log.d('ChoiceNotesEditor', `question ${item.id}: "Autre" option ${on ? 'added' : 'removed'}`);
  }
</script>

<div class="space-y-3" data-testid="choice-notes-editor">
  <Toggle
    label={m.form_builder_other_toggle()}
    hint={m.form_builder_other_hint()}
    bind:checked={() => hasOther, setOther}
  />
  {#if offersGuestMenu}
    <Toggle
      label={m.form_builder_guest_menu_toggle()}
      hint={guestMenuShut ? m.form_builder_guest_menu_blocked() : m.form_builder_guest_menu_hint()}
      disabled={guestMenuShut}
      bind:checked={
        () => item.quotaPerGuest === true && !guestMenuShut,
        (on) => {
          item.quotaPerGuest = on;
          Log.d('ChoiceNotesEditor', `question ${item.id}: menu per guest ${on ? 'on' : 'off'}`);
        }
      }
    />
  {/if}
  <Toggle
    label={m.form_builder_comment_toggle()}
    hint={m.form_builder_comment_hint()}
    bind:checked={
      () => item.allowComment === true,
      (on) => {
        item.allowComment = on;
        Log.d('ChoiceNotesEditor', `question ${item.id}: comment ${on ? 'on' : 'off'}`);
      }
    }
  />
</div>
