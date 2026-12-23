<script lang="ts">
  import { PackageCheck } from '@lucide/svelte';
  import PlatformSection from './PlatformSection.svelte';
  import PlatformSwitch from './PlatformSwitch.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { m } from '$lib/paraglide/messages';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { coreUrl } from '$lib/utils/apiUrl';
  import { Log } from '$lib/utils/Log';
  import { PLATFORM_OWNED_FIELDS, setDraftValue } from '$lib/admin/platformConfig';
  import { platformConfigState } from '$lib/admin/platformConfig.svelte';
  import { paymentProviderOptions } from '$lib/admin/platformOptions';
  import { readPlatformRefusal } from '$lib/admin/platformRefusal';

  /** Who takes the payments, and the explicit release of the shop items held while they were off. */
  let { title }: { title: string } = $props();

  let releasing = $state(false);
  let releaseError = $state<string | null>(null);
  let releaseMessage = $state('');

  /** The provider the SERVER holds - not the form's pick - which is what the release button reads. */
  const savedProvider = $derived(platformConfigState.config?.paymentProvider ?? 'disabled');

  /**
   * The explicit, idempotent release of the products withheld while payments were disabled. It is
   * the retry for a save answered `WITHHELD_RELEASE_INCOMPLETE`, and it never depends on the form's
   * diff - after a reload the form sends no provider at all, so re-saving could never re-run it.
   */
  async function releaseWithheld() {
    Log.d('admin.platform.releaseWithheld');
    releasing = true;
    releaseError = null;
    releaseMessage = '';
    try {
      const res = await apiFetch(
        `${coreUrl()}/api/users/admin/platform/release-withheld-products`,
        { method: 'POST' }
      );
      if (!res.ok) {
        const refusal = await readPlatformRefusal<unknown>(res);
        throw new Error(`HTTP ${res.status} code=${refusal.code ?? 'none'}`);
      }
      const { released } = (await res.json()) as { released: number; failed: number };
      Log.d(`admin.platform.releaseWithheld released=${released}`);
      releaseMessage = m.admin_platform_released_count({ count: released });
    } catch (e) {
      Log.d('admin.platform.releaseWithheld failed', e);
      releaseError = m.admin_platform_release_error();
    } finally {
      releasing = false;
    }
  }
</script>

<PlatformSection
  {title}
  owned={PLATFORM_OWNED_FIELDS.provider}
  journalHref="/admin/platform/journal"
>
  {#snippet children(d)}
    <PlatformSwitch
      id="payment-provider"
      label={m.admin_platform_payment_provider_label()}
      hint={m.admin_platform_payment_provider_hint()}
      value={d.paymentProvider}
      options={paymentProviderOptions()}
      onchange={(v) => setDraftValue(d, 'paymentProvider', v)}
    />
  {/snippet}
  {#snippet extra()}
    {#if savedProvider !== 'disabled'}
      <div class="space-y-1.5">
        <div class="flex items-center gap-1">
          <Button
            requiresServer
            variant="secondary"
            id="release-withheld"
            disabled={releasing}
            onclick={() => void releaseWithheld()}
          >
            <PackageCheck size={16} />
            {m.admin_platform_release_button()}
          </Button>
          <InfoTip
            label={m.admin_platform_release_button()}
            text={m.admin_platform_release_hint()}
          />
        </div>
        {#if releaseError}
          <p class="text-red-err text-sm" role="alert">{releaseError}</p>
        {/if}
        {#if releaseMessage}
          <p class="text-green-ok text-sm" role="status">{releaseMessage}</p>
        {/if}
      </div>
    {/if}
  {/snippet}
</PlatformSection>
