<script lang="ts">
  import { seenHelps } from '$lib/guidance/seenHelps.svelte';
  import { mailActivationDue } from '$lib/mail/mailClient.svelte';
  import { startSchoolMailActivation } from '$lib/stores/auth';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import FeedPromptCard from './FeedPromptCard.svelte';

  /**
   * THE SCHOOL MAIL ACTIVATION CARD (owner, 2026-12-08; docs/wiki/mail-client-transport.md#the-tab-d10):
   * the Alumni link card's pattern. An account signed in before the `school_mail` claim has no
   * address on this device, so the Mail tab is hidden; this one line offers the MiConnect sign-in
   * that stores it, after which the tab appears. Shown only while the mail switch is on and the
   * eligibility reads `unknown` (`mailActivationDue`): an account that can never have school mail
   * is told nothing.
   *
   * DISMISSED MEANS GONE, FROM DURABLE STATE: the help `prompt-school-mail` in the account's
   * server-side `help_seen`. The action records nothing - the card leaves when the address is stored.
   */
  const visible = $derived(
    seenHelps.ready && !seenHelps.has('prompt-school-mail') && mailActivationDue()
  );

  $effect(() => {
    if (visible) Log.d('MAIL-UI', 'activation card shown: no school address on this device');
  });

  async function activate() {
    Log.d('MAIL-UI', 'activation card: MiConnect sign-in pressed');
    try {
      await startSchoolMailActivation('/posts');
    } catch (err) {
      Log.w('MAIL-UI', 'ERROR: the MiConnect sign-in did not start from the card', err);
    }
  }

  function dismiss() {
    Log.d('MAIL-UI', 'activation card dismissed: recorded as seen');
    seenHelps.markSeen('prompt-school-mail');
  }
</script>

{#if visible}
  <FeedPromptCard
    testid="school-mail-activation-card"
    title={m.mail_activation_card_text()}
    actionLabel={m.mail_activation_card_action()}
    onaction={() => void activate()}
    ondismiss={dismiss}
  />
{/if}
