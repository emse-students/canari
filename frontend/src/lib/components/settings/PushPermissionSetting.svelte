<script lang="ts">
  import { onMount } from 'svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    askPushPermissionFromSettings,
    pushPermissionGranted,
  } from '$lib/services/PushNotificationService';
  import { isTauriRuntime } from '$lib/utils/openExternal';
  import { permissionPromptShown } from '$lib/services/notificationReport';
  import { Log } from '$lib/utils/Log';

  /**
   * The way to turn the OS notification permission on once the start-up prompt has ended (two
   * "later" answers, or an "Activer"). Shown only in the app, and only while the OS has it off.
   */
  let needed = $state(false);
  /** The OS already answered no (its dialog was shown and it is still off): only its settings page can turn it on. */
  let denied = $state(false);

  onMount(async () => {
    if (!isTauriRuntime()) return;
    needed = !(await pushPermissionGranted());
    denied = needed && permissionPromptShown();
    Log.d('SETTINGS', `push permission row shown: ${needed}`);
  });

  async function enable() {
    needed = !(await askPushPermissionFromSettings());
    denied = needed;
  }
</script>

{#if needed}
  <div class="flex items-center justify-between gap-4" data-push-permission>
    <p class="text-text-muted text-xs">{m.settings_push_permission_hint()}</p>
    <Button variant="secondary" onclick={() => void enable()}>
      {denied
        ? m.settings_push_permission_open_settings_button()
        : m.settings_push_permission_button()}
    </Button>
  </div>
{/if}
