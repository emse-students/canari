<script lang="ts">
  import { onDestroy } from 'svelte';
  import { KeyRound } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { m } from '$lib/paraglide/messages';
  import type { OwnDossier } from '$lib/vss/ownDossier.svelte';
  import type { VssCode } from '$lib/wasm/mls_wasm.js';
  import FollowUpCode from './FollowUpCode.svelte';

  /** Another code for the same report, when somebody may have seen the first. */
  interface Props {
    own: OwnDossier;
    /** Runs a change of the report, saying why when it fails. */
    act: (change: () => Promise<void>) => Promise<boolean>;
    busy: boolean;
    /** A code is on the screen and not in use yet, bound: leaving would lose it. */
    pending: boolean;
  }

  let { own, act, busy, pending = $bindable() }: Props = $props();

  let next = $state.raw<VssCode | null>(null);
  let noted = $state(false);

  function forget(): void {
    next?.free();
    next = null;
    noted = false;
    pending = false;
  }

  onDestroy(forget);

  async function replace(code: VssCode): Promise<void> {
    if (!(await act(() => own.replaceCode(code)))) return;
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
        pending = true;
      })
    }
  >
    <KeyRound size={16} class="mr-1.5" />{m.vss_replace_start()}
  </Button>
{:else}
  {const code = $derived(next)}
  <div class="mt-4" data-testid="vss-next-code">
    <FollowUpCode code={code.text()} />
    <div class="mt-4">
      <Toggle bind:checked={noted} label={m.vss_code_kept()} disabled={busy} />
    </div>
    {#if own.codeInDoubt && !busy}
      <p class="text-text-main mt-4 text-sm font-semibold" role="alert">
        {m.vss_replace_in_doubt()}
      </p>
    {/if}
    <div class="mt-4 flex flex-wrap justify-end gap-2">
      <!-- The new code may be the only one that opens: it cannot be thrown away. -->
      <Button variant="secondary" disabled={busy || own.codeInDoubt} onclick={forget}>
        {m.common_cancel_button()}
      </Button>
      <Button disabled={!noted} loading={busy} onclick={() => void replace(code)}>
        {m.vss_replace_confirm()}
      </Button>
    </div>
  </div>
{/if}
