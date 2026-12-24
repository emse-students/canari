<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import { Log } from '$lib/utils/Log';
  import { Trash2, LoaderCircle, CircleAlert } from '@lucide/svelte';
  import { slide } from 'svelte/transition';
  import { currentUserId, deleteMyAccount } from '$lib/stores/user';
  import { globalSession, appendLog } from '$lib/stores/globalChatSingleton.svelte';
  import { clearAuth, leaveSignedOut } from '$lib/stores/auth';
  import {
    decideDeletedAccountWipe,
    markDeletedAccountWipePending,
  } from '$lib/utils/accountLocalWipe';
  import { announceAccountDeleted } from '$lib/utils/deletedAccountGuards';
  import { m } from '$lib/paraglide/messages';

  // Irreversible account deletion. The user must type the localized confirmation word to arm
  // the button, guarding against accidental clicks.
  const DELETION_CONFIRM_WORD = m.profile_delete_confirm_word();

  let deletionDialogOpen = $state(false);
  let deletionConfirmText = $state('');
  let deleting = $state(false);
  let deletionError = $state('');

  async function handleDeleteAccount() {
    if (deletionConfirmText !== DELETION_CONFIRM_WORD) return;
    deleting = true;
    deletionError = '';
    try {
      // What the page SHOWS, read before `clearAuth` forgets it - compared with, never used as, the
      // account the server deleted.
      const displayedUserId = currentUserId();
      const { deletedSubject } = await deleteMyAccount();
      // THE SERVER ANSWERED 204: the account named by the token it accepted is gone. Only THAT
      // account's data may go - the token's subject, never the account on screen when the two
      // differ (`decideDeletedAccountWipe`).
      const decision = decideDeletedAccountWipe(deletedSubject, displayedUserId);
      const wipes = decision.kind === 'wipe' || decision.kind === 'wipe-other-account';
      if (wipes) markDeletedAccountWipePending(decision.userId);
      else appendLog(`[DEL-LOCAL] local data NOT wiped: ${decision.kind}`);
      // Every other tab signed in as the deleted account stops writing and closes its stores.
      if (deletedSubject) announceAccountDeleted(deletedSubject);
      await clearAuth('account-deleted');
      // THE ACCOUNT IS GONE FOR GOOD, so its rows on this device are only a cost. A failure is
      // logged and never blocks the exit: the marker above resumes it at the next start.
      if (wipes) {
        try {
          // This realm's handles are the deleted account's only when it is the one on screen.
          await globalSession.wipeDeletedAccount(
            decision.userId,
            decision.kind === 'wipe',
            appendLog
          );
        } catch (wipeErr) {
          console.error(
            '[DEL-LOCAL] wipeDeletedAccount failed - resumed at the next start:',
            wipeErr
          );
        }
      }
      await leaveSignedOut();
    } catch (err) {
      Log.d('handleDeleteAccount failed', err);
      deletionError = m.profile_delete_error_fallback();
      deleting = false;
    }
  }
</script>

<div
  class="animate-in fade-in slide-in-from-bottom-4 rounded-2xl border border-red-500/20 bg-red-500/5 p-6 shadow-sm delay-300 duration-500 md:p-8"
  style="animation-fill-mode: backwards;"
>
  <div class="flex items-start gap-4">
    <div class="min-w-0 flex-1">
      <h2 class="sr-only">{m.profile_delete_heading()}</h2>
      <p class="text-text-muted mb-4 text-sm leading-relaxed">
        {m.profile_delete_desc()}
      </p>
      {#if !deletionDialogOpen}
        <Button
          variant="danger-outline"
          onclick={() => {
            deletionDialogOpen = true;
            deletionConfirmText = '';
            deletionError = '';
          }}
        >
          <Trash2 size={16} strokeWidth={2.5} />
          {m.profile_delete_heading()}
        </Button>
      {:else}
        <div transition:slide={{ duration: 200 }} class="space-y-4">
          <p id="account-deletion-prompt" class="text-sm font-semibold text-red-400">
            {m.profile_delete_type_prompt({ word: DELETION_CONFIRM_WORD })}
          </p>
          <Input
            type="text"
            bind:value={deletionConfirmText}
            aria-labelledby="account-deletion-prompt"
            placeholder={DELETION_CONFIRM_WORD}
            disabled={deleting}
            class="max-w-xs"
            autocomplete="off"
            spellcheck="false"
            autocapitalize="off"
            inputClass="font-mono font-bold border-red-500/30! bg-red-500/5! text-red-400! placeholder:text-red-err!"
          />
          {#if deletionError}
            <p
              transition:slide={{ duration: 150 }}
              class="flex items-center gap-2 text-sm font-semibold text-red-500"
            >
              <CircleAlert size={16} />
              {deletionError}
            </p>
          {/if}
          <div class="flex flex-wrap gap-3">
            <Button
              variant="ghost"
              onclick={() => {
                deletionDialogOpen = false;
                deletionConfirmText = '';
              }}
              disabled={deleting}
            >
              {m.common_cancel_button()}
            </Button>
            <Button
              variant="danger"
              onclick={handleDeleteAccount}
              disabled={deleting || deletionConfirmText !== DELETION_CONFIRM_WORD}
            >
              {#if deleting}
                <LoaderCircle size={16} class="animate-spin" /> {m.profile_delete_deleting()}
              {:else}
                <Trash2 size={16} strokeWidth={2.5} /> {m.profile_delete_confirm_btn()}
              {/if}
            </Button>
          </div>
        </div>
      {/if}
    </div>
  </div>
</div>
