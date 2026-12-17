<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showToast } from '$lib/stores/toast.svelte';
  import { hideLiveMessage } from '$lib/live/api';
  import {
    fetchBureauLiveChatReports,
    type BureauLiveChatReport,
    type ReportedLiveChatLine,
  } from '$lib/moderation/api';
  import { Log } from '$lib/utils/Log';
  import ModerationChatLineBlock from './ModerationChatLineBlock.svelte';

  /**
   * THE BUREAU'S QUEUE of reported live chat lines: the section a reader who holds `POST_AS_ASSO`
   * but is no content moderator is given (`/live-reports`). Only the line, its integrity verdict
   * and the cut: the server states no reporter and no details, and answers an empty list to a
   * reader who speaks for no association, so this component is not the gate, it only draws.
   */
  let loading = $state(true);
  let failed = $state(false);
  let reports = $state<BureauLiveChatReport[]>([]);

  const reasonLabel: Record<string, string> = $derived({
    spam: m.moderation_reason_spam(),
    harassment: m.moderation_reason_harassment(),
    inappropriate: m.moderation_reason_inappropriate(),
    other: m.moderation_reason_other(),
  });

  async function load(): Promise<void> {
    Log.d('bureau.liveReports.load', 'reading the bureau queue');
    try {
      reports = await fetchBureauLiveChatReports();
      failed = false;
    } catch (e) {
      Log.w('bureau.liveReports.load', `refused: ${String(e)}`);
      failed = true;
    } finally {
      loading = false;
    }
  }

  /** The existing lives route hides the line and closes its reports; then the queue is re-read. */
  async function hide(line: ReportedLiveChatLine): Promise<void> {
    Log.d('bureau.liveReports.hide', `${line.messageId} on ${line.liveId}`);
    try {
      const hidden = await hideLiveMessage(line.liveId, line.messageId);
      showToast(
        hidden.closedReports > 0
          ? m.moderation_chat_line_hidden_closed()
          : m.moderation_chat_line_hidden(),
        'info'
      );
    } catch (e) {
      Log.w('bureau.liveReports.hide', `refused: ${String(e)}`);
      showToast(m.moderation_chat_line_hide_failed(), 'error');
    }
    await load();
  }

  onMount(() => void load());
</script>

{#if loading}
  <p class="text-text-muted" role="status">...</p>
{:else if failed}
  <p class="text-red-err" role="alert" data-bureau-live-reports-error>
    {m.bureau_live_reports_load_error()}
  </p>
{:else if reports.length === 0}
  <Card title={m.bureau_live_reports_empty_title()}>
    <p class="text-text-muted" data-bureau-live-reports-empty>
      {m.bureau_live_reports_empty_body()}
    </p>
  </Card>
{:else}
  <ul class="flex flex-col gap-3" data-bureau-live-reports>
    {#each reports as report (report.id)}
      <li>
        <Card title={reasonLabel[report.reason] ?? report.reason}>
          <ModerationChatLineBlock
            line={report.liveChat}
            onHide={report.status === 'pending' ? hide : undefined}
          />
        </Card>
      </li>
    {/each}
  </ul>
{/if}
