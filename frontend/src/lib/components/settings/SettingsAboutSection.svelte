<script lang="ts">
  import { onMount } from 'svelte';
  import { readDesktopInstallerOffer } from '$lib/desktop/desktopInstaller';
  import { Download, Eye, FileText, Lock, Scale, Send } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    getClientAppVersion,
    resolveUpdateTarget,
    type UpdateTarget,
  } from '$lib/utils/appVersion';
  import { openLatestAppUpdate } from '$lib/utils/openLatestAppUpdate';
  import { updateTargetButtonLabel, updateTargetInstruction } from '$lib/utils/updateTargetCopy';
  import {
    getAppVersionCheck,
    isAppUpdateAvailable,
    refreshAppVersionCheck,
  } from '$lib/stores/appVersionCheck.svelte';
  import { m } from '$lib/paraglide/messages';
  import { exportAppLog } from '$lib/utils/appLogExport';
  import { AppLogSendError, sendAppLog, type AppLogSendFailure } from '$lib/utils/appLogSend';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { showToast } from '$lib/stores/toast.svelte';

  // The app stores own updating a store-distributed app, so nothing here interrupts the
  // user: this is the passive counterpart of the blocking minimum-version gate, and the
  // only place the running version is surfaced at all.
  const info = $derived(getAppVersionCheck());
  const updateAvailable = $derived(isAppUpdateAvailable());
  const clientVersion = getClientAppVersion();

  let target = $state<UpdateTarget | null>(null);
  let updating = $state(false);

  // The desktop client's offer (flag-gated, web and wide only): read after mount, never on the server.
  let desktopOffer = $state<ReturnType<typeof readDesktopInstallerOffer>>(null);

  onMount(() => {
    desktopOffer = readDesktopInstallerOffer();
    void refreshAppVersionCheck();
  });

  // On Android the destination depends on how this install arrived (Play Store vs
  // sideloaded APK), which only the native side knows - so resolve before offering it.
  $effect(() => {
    if (!updateAvailable) return;
    const version = info?.serverVersion ?? null;
    void resolveUpdateTarget(version).then((resolved) => {
      target = resolved;
    });
  });

  let exportingLog = $state(false);

  // The ONLY way the in-app log leaves the device: this button, pressed by the member.
  async function handleExportLog() {
    exportingLog = true;
    try {
      await exportAppLog();
    } catch (err) {
      // The save itself reports its own failure; what lands here is the log that could not be read.
      console.error('[APPLOG] export failed', err);
      showToast(m.settings_about_log_failed(), 'error');
    } finally {
      exportingLog = false;
    }
  }

  /** The sentence for each way a send can fail: decided by the typed failure, never the message. */
  function sendFailureMessage(failure: AppLogSendFailure): string {
    switch (failure) {
      case 'too_large':
        return m.settings_about_log_send_too_large();
      case 'rate_limited':
        return m.settings_about_log_send_rate_limited();
      case 'transport':
        return m.settings_about_log_send_offline();
      default:
        return m.settings_about_log_send_failed();
    }
  }

  let sendingLog = $state(false);

  // The second way the log leaves the device, and only after the member confirmed what goes and who
  // reads it. Nothing is read or sent before that answer.
  async function handleSendLog() {
    if (sendingLog) return;
    const confirmed = await showConfirm(m.settings_about_log_send_confirm(), {
      confirmLabel: m.settings_about_log_send_confirm_button(),
    });
    if (!confirmed) return;
    sendingLog = true;
    try {
      await sendAppLog();
      showToast(m.settings_about_log_send_done(), 'info');
    } catch (err) {
      if (err instanceof AppLogSendError) {
        showToast(sendFailureMessage(err.failure), 'error');
      } else {
        // The log that could not be read (a typed send failure is the branch above).
        console.error('[APPLOG] send failed', err);
        showToast(m.settings_about_log_failed(), 'error');
      }
    } finally {
      sendingLog = false;
    }
  }

  async function handleUpdate() {
    updating = true;
    try {
      await openLatestAppUpdate(info?.serverVersion ?? null);
    } finally {
      updating = false;
    }
  }
</script>

<div
  class="border-cn-border animate-in fade-in slide-in-from-bottom-4 rounded-2xl border bg-(--cn-surface) p-6 shadow-sm delay-500 duration-500 md:p-8"
  style="animation-fill-mode: backwards;"
>
  <h2 class="sr-only">{m.settings_about_heading()}</h2>
  <p class="text-text-muted mb-6 text-xs leading-relaxed font-medium">
    {m.settings_about_desc()}
  </p>

  <div class="space-y-3">
    <p class="text-text-main text-sm">
      {m.settings_about_version_label()}
      <strong class="font-bold">{clientVersion}</strong>
    </p>

    {#if updateAvailable}
      <p class="text-text-muted text-sm leading-relaxed">
        {m.settings_about_update_available({ version: info?.serverVersion ?? '' })}
        {#if target}
          {updateTargetInstruction(target.kind)}
        {/if}
      </p>
      <Button
        variant="secondary"
        disabled={updating || target === null}
        onclick={() => void handleUpdate()}
      >
        <Download size={16} />
        {updating
          ? m.update_opening_label()
          : target
            ? updateTargetButtonLabel(target.kind)
            : m.common_loading_label()}
      </Button>
    {:else}
      <p class="text-text-muted text-sm">{m.settings_about_up_to_date()}</p>
    {/if}

    <div class="border-cn-border flex flex-wrap gap-2 border-t pt-4">
      <Button
        variant="secondary"
        href="/settings/principes"
        aria-label={m.settings_principles_aria()}
        data-principles-link
      >
        <Scale size={16} />
        {m.settings_principles_label()}
      </Button>
      <!-- A calm entry to the plain-language encryption guide (owner, 2026-11-19): a link, never a prompt. -->
      <Button
        variant="secondary"
        href="/settings/chiffrement"
        aria-label={m.settings_encryption_guide_aria()}
        data-encryption-guide-link
      >
        <Lock size={16} />
        {m.settings_encryption_guide_label()}
      </Button>
      <!-- A calm second entry: what the server can and cannot read. Never a banner or a prompt. -->
      <Button
        variant="secondary"
        href="/legal/ce-que-voit-le-serveur"
        aria-label={m.settings_server_sees_aria()}
        data-server-sees-link
      >
        <Eye size={16} />
        {m.settings_server_sees_label()}
      </Button>
    </div>

    {#if desktopOffer}
      <div class="border-cn-border space-y-2 border-t pt-4" data-desktop-app>
        <p class="text-text-main text-sm font-bold">{m.settings_desktop_app_heading()}</p>
        <p class="text-text-muted text-xs leading-relaxed">{m.settings_desktop_app_desc()}</p>
        {#if desktopOffer.os === 'windows'}
          <p class="text-text-muted text-xs leading-relaxed" data-desktop-app-warning>
            {m.settings_desktop_app_windows_warning()}
          </p>
        {/if}
        <Button variant="secondary" href={desktopOffer.url} data-desktop-app-download>
          <Download size={16} />
          {desktopOffer.os === 'windows'
            ? m.settings_desktop_app_button_windows()
            : desktopOffer.os === 'macos'
              ? m.settings_desktop_app_button_macos()
              : m.settings_desktop_app_button_linux()}
        </Button>
      </div>
    {/if}

    <div class="border-cn-border space-y-2 border-t pt-4">
      <p class="text-text-main text-sm font-bold">{m.settings_about_log_label()}</p>
      <p class="text-text-muted text-xs leading-relaxed">{m.settings_about_log_desc()}</p>
      <Button variant="secondary" disabled={exportingLog} onclick={() => void handleExportLog()}>
        <FileText size={16} />
        {exportingLog ? m.settings_about_log_busy() : m.settings_about_log_button()}
      </Button>
      <Button
        variant="secondary"
        disabled={sendingLog}
        onclick={() => void handleSendLog()}
        data-send-log
      >
        <Send size={16} />
        {sendingLog ? m.settings_about_log_send_busy() : m.settings_about_log_send_button()}
      </Button>
    </div>
  </div>
</div>
