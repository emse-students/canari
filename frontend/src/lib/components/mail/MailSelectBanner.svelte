<script lang="ts">
  /**
   * The slim banner under the selection bar (the Gmail pattern): once every LOADED row is selected
   * and the folder holds more, it offers the whole folder; once that is chosen it says how many are
   * selected and offers to cancel; while a batched action runs it shows the progress. Display only:
   * the store owns the mode, the screen owns the actions.
   */
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';

  interface Props {
    /** Whether the loaded rows are all selected and more are still on the server. */
    offerWhole: boolean;
    /** How many conversations the whole-folder mode selected, or `null` when it is off. */
    wholeTotal: number | null;
    /** Ids read so far while the folder is being counted, or `null`. */
    reading: number | null;
    /** A batched action's progress, or `null`. */
    progress: { handled: number; total: number } | null;
    /** How many rows are loaded (the page the first sentence names). */
    loaded: number;
    /** The folder's name, or the search's. */
    folderName: string;
    onSelectWhole: () => void;
    onCancel: () => void;
  }

  let {
    offerWhole,
    wholeTotal,
    reading,
    progress,
    loaded,
    folderName,
    onSelectWhole,
    onCancel,
  }: Props = $props();
</script>

{#if progress}
  <p class="text-text-muted px-4 pb-1 text-xs" role="status" data-mail-select-banner="progress">
    {m.mail_select_whole_progress({ handled: progress.handled, total: progress.total })}
  </p>
{:else if reading !== null}
  <p class="text-text-muted px-4 pb-1 text-xs" role="status" data-mail-select-banner="reading">
    {m.mail_select_whole_reading({ count: reading })}
  </p>
{:else if wholeTotal !== null}
  <p class="text-text-muted px-4 pb-1 text-xs" role="status" data-mail-select-banner="whole">
    {m.mail_select_whole_selected({ count: wholeTotal })}
    <Button variant="link" onclick={onCancel}>
      {m.mail_select_whole_cancel()}
    </Button>
  </p>
{:else if offerWhole}
  <p class="text-text-muted px-4 pb-1 text-xs" role="status" data-mail-select-banner="offer">
    {m.mail_select_page_selected({ count: loaded })}
    <Button variant="link" onclick={onSelectWhole}>
      {m.mail_select_whole_offer({ folder: folderName })}
    </Button>
  </p>
{/if}
