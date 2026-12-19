<script lang="ts">
  import { onDestroy, onMount, type Snippet } from 'svelte';
  import { LockKeyhole, ShieldAlert, Smartphone } from '@lucide/svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
  import { Log } from '$lib/utils/Log';
  import { isTauriRuntime } from '$lib/utils/tauriRuntime';
  import { setPrivacyScreen } from '$lib/mobile/privacyScreen';
  import { VssError } from '$lib/vss/engine';
  import { referentSession } from '$lib/vss/referent/space.svelte';
  import { spaceFailure } from '$lib/vss/referent/wording';

  /**
   * THE DOOR OF THE REFERENTS' SPACE. It opens behind the phone's biometric sheet at every entry, and
   * closes when the space is left or the app goes to the background: the key is then dropped from the
   * native side (docs/wiki/vss-reporting.md, "Referents' side"). The web app never opens it: its code
   * is served by the server the design distrusts.
   */
  let { children }: { children: Snippet } = $props();

  type Door = 'closed' | 'opening' | 'phone-only' | 'lost-key';
  let door = $state<Door>(isTauriRuntime() ? 'closed' : 'phone-only');
  let failure = $state('');

  async function open(): Promise<void> {
    const account = globalSession.userId;
    if (!account) return;
    failure = '';
    door = 'opening';
    try {
      await referentSession.open(account, {
        title: m.vss_ref_unlock_title(),
        subtitle: m.vss_ref_unlock_subtitle(),
        cancelTitle: m.common_cancel_button(),
        reason: m.vss_ref_unlock_subtitle(),
      });
      door = 'closed';
    } catch (e) {
      Log.d('VSS', 'the space did not open', e);
      const code = e instanceof VssError ? e.code : null;
      if (code === 'phone-only') door = 'phone-only';
      else if (code === 'key-absent' || code === 'device-mismatch') door = 'lost-key';
      else {
        door = 'closed';
        if (code !== 'dismissed') failure = spaceFailure(e);
      }
    }
  }

  /** The keystore lost this phone's key: the phone starts again as a new device. */
  async function startAgain(): Promise<void> {
    const account = globalSession.userId;
    if (!account) return;
    const sure = await showConfirm(m.vss_ref_lost_key_confirm(), {
      confirmLabel: m.vss_ref_lost_key_action(),
      danger: true,
    });
    if (!sure) return;
    await referentSession.wipe(account);
    door = 'closed';
  }

  function onVisibility(): void {
    if (document.visibilityState === 'hidden') void referentSession.close();
  }

  onMount(() => {
    // Nothing of the space in the app switcher, the door included: it names the scheme.
    if (isTauriRuntime()) setPrivacyScreen(true);
    document.addEventListener('visibilitychange', onVisibility);
  });

  onDestroy(() => {
    if (isTauriRuntime()) setPrivacyScreen(false);
    document.removeEventListener('visibilitychange', onVisibility);
    void referentSession.close();
  });
</script>

{#if referentSession.isOpen}
  {@render children()}
{:else}
  <PageContainer width="reading">
    <PageHeader title={m.vss_ref_title()} backHref="/" />
    <div class="border-cn-border bg-cn-surface space-y-4 rounded-2xl border p-6 text-center">
      {#if door === 'phone-only'}
        <Smartphone size={28} class="text-text-muted mx-auto" />
        <p class="text-text-main text-sm">{m.vss_ref_phone_only()}</p>
      {:else if door === 'lost-key'}
        <ShieldAlert size={28} class="text-red-err mx-auto" />
        <p class="text-text-main text-sm">{m.vss_ref_lost_key()}</p>
        <Button variant="danger-outline" onclick={() => void startAgain()}>
          {m.vss_ref_lost_key_action()}
        </Button>
      {:else}
        <LockKeyhole size={28} class="text-text-muted mx-auto" />
        <p class="text-text-main text-sm">{m.vss_ref_locked()}</p>
        {#if failure}<p class="text-red-err text-sm" role="alert">{failure}</p>{/if}
        <Button loading={door === 'opening'} onclick={() => void open()}>
          {m.vss_ref_unlock()}
        </Button>
      {/if}
    </div>
  </PageContainer>
{/if}
