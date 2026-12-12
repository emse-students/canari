<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { Download } from '@lucide/svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { showToast } from '$lib/stores/toast.svelte';
  import { downloadDecryptedFile } from '$lib/utils/fileDownload';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import {
    fetchAppLogText,
    listAppLogs,
    receivedLogFileName,
    type AppLogSummary,
  } from '$lib/admin/appLogs';

  /**
   * The logs members chose to send ("Envoyer mon journal a l'equipe"), newest first, for platform
   * administrators. Each row downloads the text; the server deletes a log 30 days after it arrived
   * (docs/wiki/app-log-submission.md).
   */
  let logs = $state<AppLogSummary[]>([]);
  let loading = $state(true);
  let failed = $state(false);
  let downloading = $state<string | null>(null);

  async function load() {
    try {
      logs = await listAppLogs();
      failed = false;
    } catch (e) {
      Log.w('admin.app-logs', 'the list could not be read', e);
      failed = true;
    } finally {
      loading = false;
    }
  }

  async function download(log: AppLogSummary) {
    downloading = log.id;
    try {
      const text = await fetchAppLogText(log.id);
      await downloadDecryptedFile(
        new Blob([text], { type: 'text/plain;charset=utf-8' }),
        receivedLogFileName(log)
      );
    } catch (e) {
      Log.w('admin.app-logs', 'the download failed', e);
      showToast(m.admin_app_logs_download_failed(), 'error');
    } finally {
      downloading = null;
    }
  }

  onMount(() => {
    if (!isGlobalAdmin()) {
      void goto(resolve('/admin'), { replace: true });
      return;
    }
    void load();
  });
</script>

<PageHeader title={m.admin_app_logs_label()} subtitle={m.admin_app_logs_subtitle()} />

{#if failed}
  <p class="text-red-err mb-4 text-sm">{m.admin_app_logs_load_failed()}</p>
{:else if loading}
  <p class="text-text-muted text-sm">{m.common_loading_label()}</p>
{:else if logs.length === 0}
  <p class="text-text-muted text-sm" data-app-logs-empty>{m.admin_app_logs_empty()}</p>
{:else}
  <ul class="space-y-2">
    {#each logs as log (log.id)}
      <li
        class="border-cn-border flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-(--cn-surface) px-4 py-3"
      >
        <div class="min-w-0 text-sm">
          <p class="text-text-main font-semibold">
            {new Date(log.receivedAt).toLocaleString(intlLocale())}
          </p>
          <p class="text-text-muted wrap-break-word">
            {log.platform} · {log.appVersion} · {Math.ceil(log.sizeBytes / 1024)} ko · {log.userId}
          </p>
        </div>
        <Button
          variant="secondary"
          disabled={downloading === log.id}
          onclick={() => void download(log)}
        >
          <Download size={16} />
          {m.admin_app_logs_download()}
        </Button>
      </li>
    {/each}
  </ul>
{/if}
