<script lang="ts">
  import { onMount } from 'svelte';
  import { onAppForegroundChange } from '$lib/utils/appForeground';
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

  /** Reads the OS permission; called at mount and on every return to the foreground (it can be granted from outside). Latest call wins: an older, slower read never overwrites a newer one. */
  let readSeq = 0;
  async function refresh() {
    const seq = ++readSeq;
    const granted = await pushPermissionGranted();
    if (seq !== readSeq) {
      Log.d('SETTINGS', 'push permission read superseded by a newer one, dropped');
      return;
    }
    needed = !granted;
    denied = needed && permissionPromptShown();
    Log.d('SETTINGS', `push permission row shown: ${needed}`);
  }

  onMount(() => {
    if (!isTauriRuntime()) return;
    void refresh();
    return onAppForegroundChange((foreground) => {
      if (!foreground) return;
      Log.d('SETTINGS', 'push permission row: app back in the foreground, re-reading');
      void refresh();
    });
  });

  async function enable() {
    needed = !(await askPushPermissionFromSettings());
    denied = needed;
  }
</script>

{#if needed}
  <div
    class="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
    data-push-permission
    data-denied={denied}
  >
    <p class="text-text-muted text-xs">{m.settings_push_permission_hint()}</p>
    <Button variant="secondary" onclick={() => void enable()}>
      {m.settings_push_permission_button()}
    </Button>
  </div>
{/if}
