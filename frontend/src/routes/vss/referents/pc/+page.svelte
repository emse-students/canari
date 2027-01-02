<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import CodeScanner from '$lib/components/vss/referent/CodeScanner.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import { dispositifHex, VssError } from '$lib/vss/engine';
  import { listMySchemes } from '$lib/vss/referent/api';
  import { addScannedPc } from '$lib/vss/referent/phonePairing';
  import { isPcCardText } from '$lib/vss/referent/qr';
  import { spaceFailure } from '$lib/vss/referent/wording';

  /**
   * ADDING A COMPUTER: this phone scans the code the computer shows, says in its OWN words what the
   * computer will be able to do, and only then signs (docs/wiki/protocols/vss-referent-pc.md, "What
   * happens under the QR"). Nothing of the card is shown as proof: it is the newcomer's own word.
   * The space's layout already holds this screen behind the phone's biometric sheet.
   */
  type Step = 'loading' | 'scan' | 'confirming' | 'adding' | 'done' | 'stopped';
  let step = $state<Step>('loading');
  let serves = $state<string[]>([]);
  let failure = $state('');
  /** The screen was left (or the space closed): an answer given after that signs nothing. */
  let left = false;

  async function load(): Promise<void> {
    failure = '';
    step = 'loading';
    try {
      const schemes = await listMySchemes();
      serves = schemes.filter((s) => s.opened).map((s) => dispositifHex(s.id));
      Log.d('VSS', `add a computer: ${serves.length} schemes served`);
      step = 'scan';
    } catch (e) {
      Log.w('VSS', `add a computer: the schemes served were not read: ${String(e)}`);
      failure = spaceFailure(e);
      step = 'stopped';
    }
  }

  function accept(text: string): boolean {
    if (!isPcCardText(text)) return false;
    void add(text);
    return true;
  }

  async function add(text: string): Promise<void> {
    Log.d('VSS', 'add a computer: a computer card was scanned');
    failure = '';
    step = 'confirming';
    const sure = await showConfirm(m.vss_pc_add_confirm(), {
      confirmLabel: m.vss_pc_add_action(),
    });
    if (!sure || left) {
      Log.d('VSS', `add a computer: nothing is signed (${left ? 'screen left' : 'declined'})`);
      step = 'stopped';
      return;
    }
    step = 'adding';
    try {
      await addScannedPc(text, serves);
      step = 'done';
    } catch (e) {
      Log.w('VSS', `add a computer: the computer was not added: ${String(e)}`);
      failure =
        e instanceof VssError && (e.code === 'refused' || e.code === 'malformed')
          ? m.vss_pc_add_refused()
          : spaceFailure(e);
      step = 'stopped';
    }
  }

  onMount(() => void load());
  onDestroy(() => (left = true));
</script>

<PageContainer width="reading">
  <PageHeader title={m.vss_pc_add_title()} backHref="/vss/referents" />
  <div class="space-y-4">
    {#if failure}<p class="text-red-err text-sm" role="alert">{failure}</p>{/if}
    {#if step === 'loading'}
      <p class="text-text-muted py-16 text-center text-sm" role="status">{m.common_loading()}</p>
    {:else if step === 'adding'}
      <p class="text-text-muted py-16 text-center text-sm" role="status">{m.vss_pc_add_adding()}</p>
    {:else if step === 'done'}
      <p class="text-text-main text-sm" role="status">{m.vss_pc_add_done()}</p>
      <Button class="w-full" href={resolve('/vss/referents')}>{m.vss_ref_join_done()}</Button>
    {:else if step === 'stopped'}
      <Button class="w-full" onclick={() => void load()}>{m.vss_pc_add_again()}</Button>
    {:else if serves.length === 0}
      <p class="text-text-main text-sm">{m.vss_ref_none()}</p>
    {:else}
      <div class="flex items-center gap-1">
        <p class="text-text-main flex-1 text-sm">{m.vss_pc_add_scan()}</p>
        <InfoTip label={m.vss_pc_add_title()} text={m.vss_pc_add_info()} />
      </div>
      {#if step === 'scan'}<CodeScanner {accept} />{/if}
    {/if}
  </div>
</PageContainer>
