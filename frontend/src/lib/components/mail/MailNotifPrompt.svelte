<script lang="ts">
  /**
   * The FIRST-OPENING CARD at the top of the mail list: "Etre prevenu des nouveaux mails ?"
   * (owner, 2026-12-08; docs/wiki/mail-client.md D11). The notifications stay off by default; this only
   * OFFERS the switch once. "Activer" is the settings row's gesture (`turnOnMailNotifications`: asks the
   * permission, a refusal keeps it off and says so); "Plus tard" records the answer per account and
   * device (`answerMailNotifPrompt`, durable, no timer), and the Settings row stays. Its hint says what
   * the switch costs on this platform, as the settings row does.
   */
  import Button from '$lib/components/ui/Button.svelte';
  import { askMailNotificationPermission } from '$lib/mail/mailNotify';
  import {
    answerMailNotifPrompt,
    mailNotifPromptDue,
    turnOnMailNotifications,
  } from '$lib/mail/mailWatchSwitch.svelte';
  import { m } from '$lib/paraglide/messages';
  import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';
  import { Log } from '$lib/utils/Log';

  let { userId, remembered }: { userId: string; remembered: boolean } = $props();

  const due = $derived(mailNotifPromptDue(userId));
  let busy = $state(false);
  let blocked = $state(false);

  const hint = $derived(
    isAndroidTauriRuntime()
      ? remembered
        ? m.mail_notif_setting_hint_android()
        : m.mail_notif_setting_hint_android_not_remembered()
      : isIosTauriRuntime()
        ? m.mail_notif_setting_hint_ios()
        : m.mail_notif_setting_hint_open()
  );

  async function turnOn() {
    if (busy) return;
    busy = true;
    blocked = false;
    Log.d('MAIL-UI', 'first-opening card: turn on');
    try {
      const outcome = await turnOnMailNotifications(userId, askMailNotificationPermission);
      if (outcome === 'blocked') {
        blocked = true;
        // The card is answered either way: the Settings row is where a refusal is undone.
        answerMailNotifPrompt(userId);
      }
    } finally {
      busy = false;
    }
  }

  function later() {
    Log.d('MAIL-UI', 'first-opening card: later');
    answerMailNotifPrompt(userId);
  }
</script>

{#if due || blocked}
  <div class="bg-cn-surface-alt mx-4 mb-2 space-y-2 rounded-lg p-3" data-mail-notif-prompt>
    <p class="text-text-main text-sm font-semibold">{m.mail_notif_prompt_title()}</p>
    <p class="text-text-muted text-xs font-medium">{hint}</p>
    {#if blocked}
      <p class="text-text-muted text-xs font-medium" role="status">
        {m.mail_notif_setting_blocked()}
      </p>
    {:else}
      <div class="flex gap-2">
        <Button variant="soft" loading={busy} onclick={() => void turnOn()}>
          {m.mail_notif_prompt_turn_on()}
        </Button>
        <Button variant="ghost" onclick={later}>{m.mail_notif_prompt_later()}</Button>
      </div>
    {/if}
  </div>
{/if}
