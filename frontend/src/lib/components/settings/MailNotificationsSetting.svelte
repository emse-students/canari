<script lang="ts">
  /**
   * "Notifications de nouveaux mails" (lot 4, docs/wiki/mail-client-transport.md#as-built---lot-4):
   * the account's switch on THIS device, off by default, drawn only where the Mail tab is (D10, D12).
   * Its hint says what it costs here: on Android a connection kept open and a notification that stays
   * shown, on an iPhone a check when the system allows, elsewhere while Canari is open. On Android the
   * background watch is the native watcher's, which needs the remembered password: with "remember"
   * unticked the hint says, truthfully, that alerts come only while Canari is open
   * (docs/wiki/mail-client-transport.md#per-platform).
   *
   * Turning it on asks the notification permission first - from this gesture, never from the
   * watcher - and a device that refuses keeps it off and says so.
   */
  import Button from '$lib/components/ui/Button.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { currentMailClient, mailTabVisible } from '$lib/mail/mailClient.svelte';
  import { askMailNotificationPermission } from '$lib/mail/mailNotify';
  import {
    mailNotificationsWanted,
    setMailNotificationsWanted,
    turnOnMailNotifications,
  } from '$lib/mail/mailWatchSwitch.svelte';
  import { openAndroidMailWatchChannelSettings } from '$lib/mobile/androidMailWatch';
  import { m } from '$lib/paraglide/messages';
  import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';

  const client = $derived(mailTabVisible() ? currentMailClient() : null);
  const shown = $derived(client !== null && client.store.eligibility === 'eligible');
  const on = $derived(client ? mailNotificationsWanted(client.userId) : false);
  /** Android with the mailbox open and its password NOT remembered: no background watch is possible. */
  const foregroundOnly = $derived(
    isAndroidTauriRuntime() &&
      client?.store.sessionState.kind === 'ready' &&
      !client.store.sessionState.remembered
  );
  let busy = $state(false);
  let blocked = $state(false);

  const hint = $derived(
    isAndroidTauriRuntime()
      ? foregroundOnly
        ? m.mail_notif_setting_hint_android_not_remembered()
        : m.mail_notif_setting_hint_android()
      : isIosTauriRuntime()
        ? m.mail_notif_setting_hint_ios()
        : m.mail_notif_setting_hint_open()
  );

  async function change(next: boolean) {
    if (!client || busy) return;
    const userId = client.userId;
    blocked = false;
    if (!next) {
      setMailNotificationsWanted(userId, false);
      return;
    }
    busy = true;
    try {
      blocked =
        (await turnOnMailNotifications(userId, askMailNotificationPermission)) === 'blocked';
    } finally {
      busy = false;
    }
  }
</script>

{#if shown}
  <div class="space-y-1.5" data-mail-notifications>
    <Toggle
      layout="row"
      checked={on}
      {busy}
      label={m.mail_notif_setting_label()}
      {hint}
      onchange={(next) => void change(next)}
    />
    {#if on && isAndroidTauriRuntime() && !foregroundOnly}
      <p class="text-text-muted text-xs font-medium" data-mail-notifications-hide>
        {m.mail_notif_setting_hide_android()}
      </p>
      <Button
        variant="secondary"
        onclick={() => void openAndroidMailWatchChannelSettings()}
        data-mail-notifications-channel
      >
        {m.mail_notif_setting_channel_button()}
      </Button>
    {/if}
    {#if blocked}
      <p class="text-text-muted text-xs font-medium" role="status">
        {m.mail_notif_setting_blocked()}
      </p>
    {/if}
  </div>
{/if}
