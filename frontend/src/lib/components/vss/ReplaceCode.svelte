<script lang="ts">
  import { onDestroy } from 'svelte';
  import { KeyRound } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { m } from '$lib/paraglide/messages';
  import { isTransportFailure } from '$lib/utils/transportFailure';
  import type { OwnDossier } from '$lib/vss/ownDossier.svelte';
  import type { VssCode } from '$lib/wasm/mls_wasm.js';
  import FollowUpCode from './FollowUpCode.svelte';

  /** Another code for the same report, when somebody may have seen the first. */
  interface Props {
    own: OwnDossier;
    /** Runs a change of the report, saying why when it fails. */
    act: (change: () => Promise<void>) => Promise<boolean>;
    busy: boolean;
  }

  let { own, act, busy }: Props = $props();

  let next = $state.raw<VssCode | null>(null);
  let noted = $state(false);
  /** The change was sent and its answer lost: the new code may be the only one that opens. */
  let unsure = $state(false);

  function forget(): void {
    next?.free();
    next = null;
    noted = false;
    unsure = false;
  }

  onDestroy(forget);

  async function replace(code: VssCode): Promise<void> {
    const replaced = await act(async () => {
      try {
        await own.replaceCode(code);
      } catch (e) {
        unsure = isTransportFailure(e);
        throw e;
      }
    });
    if (!replaced) return;
    // The report holds it from here on, and frees it.
    next = null;
    forget();
  }
</script>

<p class="text-text-muted text-sm">{m.vss_replace_body()}</p>
{#if next === null}
  <Button
    variant="secondary"
    class="mt-3"
    disabled={busy}
    onclick={() =>
      void act(async () => {
        next = await own.drawCode();
      })}
  >
    <KeyRound size={16} class="mr-1.5" />{m.vss_replace_start()}
  </Button>
{:else}
  {@const code = next}
  <div class="mt-4" data-testid="vss-next-code">
    <FollowUpCode code={code.text()} />
    <div class="mt-4">
      <Toggle bind:checked={noted} label={m.vss_code_kept()} disabled={busy} />
    </div>
    <div class="mt-4 flex flex-wrap justify-end gap-2">
      <Button variant="secondary" disabled={busy || unsure} onclick={forget}>
        {m.common_cancel_button()}
      </Button>
      <Button disabled={!noted} loading={busy} onclick={() => void replace(code)}>
        {m.vss_replace_confirm()}
      </Button>
    </div>
  </div>
{/if}
