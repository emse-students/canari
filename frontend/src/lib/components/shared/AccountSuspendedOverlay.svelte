<script lang="ts">
  /**
   * THE SCREEN OF A SUSPENDED ACCOUNT (design 2026-12-17, charter principles 1 and 2): shown as soon as
   * the server answers `403 ACCOUNT_SUSPENDED` to anything, it says that the account is suspended, since
   * when and why when known, and offers ONE way out: signing out. It is not dismissible, and it wipes
   * nothing: the encrypted state and the stored identity stay on the device, so a lift needs no
   * re-enrolment.
   */
  import Button from '$lib/components/ui/Button.svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import { Ban } from '@lucide/svelte';
  import { getAccountSuspension } from '$lib/stores/accountSuspension.svelte';
  import {
    confirmChosenSignOut,
    endSessionByChoice,
    leaveSignedOut,
    learnSuspensionDetails,
  } from '$lib/stores/auth';
  import { exactDate } from '$lib/utils/time';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  const suspension = $derived(getAccountSuspension());
  let loggingOut = $state(false);

  // The refusal that raised this screen carries neither the date nor the reason: asked once.
  $effect(() => {
    if (suspension && suspension.suspendedAt === null) void learnSuspensionDetails();
  });

  async function signOut() {
    Log.d('accountSuspension.overlay signOut');
    // Mails owed on the device are said first, as the maintenance screen does.
    if (!(await confirmChosenSignOut())) return;
    loggingOut = true;
    try {
      await endSessionByChoice('account-suspended');
      await leaveSignedOut();
    } finally {
      loggingOut = false;
    }
  }
</script>

{#if suspension}
  <Modal
    open={true}
    title={m.account_suspended_title()}
    dismissible={false}
    maxWidth="max-w-lg"
    onClose={() => {}}
  >
    <div class="text-text-muted space-y-4 text-sm leading-relaxed" data-testid="account-suspended">
      <div class="flex justify-center">
        <span
          class="text-red-err bg-red-err/10 flex h-14 w-14 items-center justify-center rounded-2xl"
        >
          <Ban size={28} />
        </span>
      </div>
      <p>{m.account_suspended_body()}</p>
      {#if suspension.suspendedAt}
        <p data-testid="account-suspended-since">
          {m.account_suspended_since({ date: exactDate(suspension.suspendedAt) })}
        </p>
      {/if}
      {#if suspension.reason}
        <p class="text-text-main" data-testid="account-suspended-reason">
          {m.account_suspended_reason({ reason: suspension.reason })}
        </p>
      {/if}
      <p>{m.account_suspended_contact()}</p>
    </div>

    {#snippet footer()}
      <Button class="w-full" disabled={loggingOut} onclick={() => void signOut()}>
        {loggingOut ? m.platform_gate_logging_out() : m.account_suspended_signout()}
      </Button>
    {/snippet}
  </Modal>
{/if}
