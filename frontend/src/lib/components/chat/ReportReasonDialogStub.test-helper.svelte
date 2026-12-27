<script lang="ts">
  /**
   * Stands in for `ReportReasonDialog`: an open dialog is one button that submits the reason
   * `harassment` and shows the preview it was given. The real dialog's Modal outro throws an
   * unhandled `AbortError` when happy-dom cancels its animation at close, which a test of the PANEL's
   * own wiring (what it sends with the report) has no reason to exercise.
   */
  import type { ReportReason } from '$lib/moderation/reasons';

  let {
    open,
    targetPreview = '',
    onSubmit,
  }: {
    open: boolean;
    targetPreview?: string;
    onSubmit: (reason: ReportReason) => void;
  } = $props();
</script>

{#if open}
  <p data-stub-report-preview>{targetPreview}</p>
  <button data-stub-report-submit onclick={() => onSubmit('harassment')}>submit</button>
{/if}
