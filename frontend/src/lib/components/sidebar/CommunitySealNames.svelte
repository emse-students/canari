<script lang="ts">
  /**
   * The explicit step that seals the names a community ALREADY has (sealed-names, the mirrored heal).
   * Offered to a permission holder only (the caller mounts it when the server said
   * `viewerCanManage`), and only while the server reports a scope without a record and accepts
   * writes. It runs ONLY when the person taps the button: never from a boot, a listing or a timer,
   * because the device signs the name the server serves.
   *
   * The work is `healCommunityState` (leader tab only, sequential, only what has no record); this
   * component asks the question, shows the count, runs it and tells the result.
   */
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import {
    healCommunityState,
    planStateHeal,
    type StateHealReport,
  } from '$lib/utils/graine/stateHeal';

  interface Props {
    /** The community's database id. */
    workspaceId: string;
  }

  let { workspaceId }: Props = $props();

  let missing = $state(0);
  let running = $state(false);
  let report = $state<StateHealReport | null>(null);

  async function refreshPlan() {
    const plan = await planStateHeal(workspaceId);
    missing = plan.missing;
    Log.d('CommunitySealNames.plan', { missing: plan.missing, writerEnabled: plan.writerEnabled });
  }

  $effect(() => {
    // Asked again when the community changes; the read is one GET the panel's records already cost.
    void workspaceId;
    report = null;
    void refreshPlan();
  });

  async function run() {
    Log.d('CommunitySealNames.run', { workspaceId: workspaceId.slice(0, 8) });
    running = true;
    try {
      report = await healCommunityState(workspaceId);
      await refreshPlan();
    } finally {
      running = false;
    }
  }

  const stopped = $derived(report?.stoppedBecause ?? null);
</script>

{#if missing > 0 || report}
  <div
    class="border-cn-border bg-cn-surface space-y-3 rounded-xl border p-4 shadow-sm"
    data-testid="seal-names-card"
  >
    <div>
      <h3 class="text-text-main text-sm font-bold">{m.chat_community_seal_names_title()}</h3>
      <p class="text-text-muted mt-1 text-sm">{m.chat_community_seal_names_description()}</p>
    </div>
    {#if missing > 0}
      <p class="text-text-muted text-xs" data-testid="seal-names-count">
        {m.chat_community_seal_names_count({ count: missing })}
      </p>
      <Button variant="primary" disabled={running} loading={running} onclick={() => void run()}>
        {m.chat_community_seal_names_button()}
      </Button>
    {/if}
    {#if report}
      <p class="text-text-muted text-xs" role="status" data-testid="seal-names-result">
        {#if stopped === 'not-leader'}
          {m.chat_community_seal_names_not_leader()}
        {:else if stopped}
          {m.chat_community_seal_names_stopped({ sealed: report.sealed })}
        {:else}
          {m.chat_community_seal_names_done({ sealed: report.sealed })}
        {/if}
      </p>
    {/if}
  </div>
{/if}
