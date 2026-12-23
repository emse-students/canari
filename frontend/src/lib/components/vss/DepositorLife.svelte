<script lang="ts">
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { eraseText, stateText } from '$lib/vss/lifecycle';
  import type { OwnDossier } from '$lib/vss/ownDossier.svelte';

  /**
   * WHAT A DEPOSITOR DOES WITH THEIR REPORT'S LIFE: where it stands, withdrawing it, asking for it to be
   * erased and taking that back, and the consent a referent needs to export it. Withdrawing and erasing
   * are two separate gestures, each with its own confirmation: withdrawing erases nothing.
   */
  interface Props {
    own: OwnDossier;
    nameOf: (account: string) => string;
    /** Runs a change of the report, saying why when it fails. */
    act: (change: () => Promise<void>) => Promise<boolean>;
    busy: boolean;
  }

  let { own, nameOf, act, busy }: Props = $props();

  const view = $derived(own.caseView);
  const erase = $derived(eraseText(view, own.weeks));
  const days = $derived(own.document.eraseDelayDays);
  const years = $derived(own.document.retentionYears);

  async function withdraw(): Promise<void> {
    if (!(await showConfirm(m.vss_life_withdraw_confirm(), { danger: true }))) return;
    await act(() => own.withdraw());
  }

  async function requestErase(): Promise<void> {
    if (!(await showConfirm(m.vss_life_erase_confirm({ days }), { danger: true }))) return;
    await act(() => own.requestErase());
  }
</script>

<div class="space-y-4" data-testid="vss-life">
  <p class="text-text-main text-sm font-medium">{stateText(view, own.weeks, nameOf)}</p>
  {#if view.state === 'closed'}
    <InfoTip label={m.vss_info_label()} text={m.vss_life_retention_hint({ years })} />
  {/if}
  {#if erase}
    <p class="text-red-err text-sm font-medium" role="status">{erase}</p>
    <Button variant="secondary" disabled={busy} onclick={() => void act(() => own.cancelErase())}>
      {m.vss_life_erase_cancel_button()}
    </Button>
  {:else}
    {#if view.state === 'received' || view.state === 'taken'}
      <div>
        <InfoTip label={m.vss_info_label()} text={m.vss_life_withdraw_hint()} />
        <Button variant="secondary" disabled={busy} onclick={() => void withdraw()}>
          {m.vss_life_withdraw_button()}
        </Button>
      </div>
    {/if}
    <div>
      <p class="text-text-muted mb-2 text-sm">{m.vss_life_erase_hint({ days })}</p>
      <Button variant="danger" disabled={busy} onclick={() => void requestErase()}>
        {m.vss_life_erase_button()}
      </Button>
    </div>
  {/if}

  <div class="border-cn-border border-t pt-4">
    <h3 class="text-text-main mb-1 text-sm font-bold">{m.vss_life_consent_title()}</h3>
    {#if view.consentOpen}
      <p class="text-text-muted mb-2 text-sm">{m.vss_life_consent_open()}</p>
      <Button
        variant="secondary"
        disabled={busy}
        onclick={() => void act(() => own.consent(false, m.vss_life_consent_scope()))}
      >
        {m.vss_life_consent_revoke_button()}
      </Button>
    {:else}
      <InfoTip label={m.vss_info_label()} text={m.vss_life_consent_hint()} />
      <Button
        variant="secondary"
        disabled={busy}
        onclick={() => void act(() => own.consent(true, m.vss_life_consent_scope()))}
      >
        {m.vss_life_consent_button()}
      </Button>
    {/if}
  </div>
</div>
