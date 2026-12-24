<script lang="ts">
  /**
   * THE MODERATION TAB of one person (S7): whether the account is restricted (the mute, social-service
   * and moderation-authority rules apply: a platform admin may always), and the two actions that
   * change it, with the same dialog and the same calls as `/admin/moderation`. Never a report's
   * content, never a message (charter principle 1): the reports and the journal stay in the
   * moderation page, one link away.
   */
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import { ExternalLink } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import ModerationMuteDialog from '$lib/components/moderation/ModerationMuteDialog.svelte';
  import SuspensionReasonDialog from '$lib/components/admin/people/SuspensionReasonDialog.svelte';
  import {
    closeAccountSockets,
    endAccountSessions,
    fetchSuspension,
    liftSuspension,
    suspendAccount,
    type SuspensionState,
  } from '$lib/admin/accountSuspension';
  import { listMutedUsers, muteUser, unmuteUser, type MutedUser } from '$lib/moderation/api';
  import { exactDate } from '$lib/utils/time';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    userId: string;
    /** The name the dialog calls the person by. */
    name: string;
  }

  let { userId, name }: Props = $props();

  let standing = $state<MutedUser | null>(null);
  let loading = $state(true);
  let failed = $state(false);
  let busy = $state(false);
  let dialog = $state(false);

  /** The suspension of the account (design of 2026-12-17); null until read or when the read failed. */
  let suspension = $state<SuspensionState | null>(null);
  let suspensionFailed = $state(false);
  let suspendDialog = $state(false);

  async function loadSuspension() {
    Log.d('admin.person.suspension load');
    suspensionFailed = false;
    try {
      suspension = await fetchSuspension(userId);
    } catch (e) {
      Log.d('admin.person.suspension load failed', e);
      suspensionFailed = true;
    }
  }

  async function suspend(reason: string) {
    busy = true;
    try {
      const outcome = await suspendAccount({ targetId: userId, name, reason });
      if (
        outcome === 'done' ||
        outcome === 'sockets-open' ||
        outcome === 'failed' ||
        outcome === 'self'
      )
        suspendDialog = false;
      await loadSuspension();
    } finally {
      busy = false;
    }
  }

  async function lift() {
    busy = true;
    try {
      await liftSuspension({ targetId: userId, name });
      await loadSuspension();
    } finally {
      busy = false;
    }
  }

  async function closeSockets() {
    busy = true;
    try {
      await closeAccountSockets({ targetId: userId, name });
    } finally {
      busy = false;
    }
  }

  async function endSessions() {
    busy = true;
    try {
      await endAccountSessions({ targetId: userId, name });
    } finally {
      busy = false;
    }
  }

  const muted = $derived(standing?.isMuted === true);

  async function load() {
    Log.d('admin.person.moderation load');
    loading = true;
    failed = false;
    try {
      standing = (await listMutedUsers()).find((u) => u.userId === userId && u.isMuted) ?? null;
    } catch (e) {
      Log.d('admin.person.moderation load failed', e);
      failed = true;
    } finally {
      loading = false;
    }
  }

  async function mute(reason: string) {
    Log.d('admin.person.moderation mute');
    busy = true;
    failed = false;
    try {
      await muteUser(userId, reason);
      dialog = false;
      await load();
    } catch (e) {
      Log.d('admin.person.moderation mute failed', e);
      failed = true;
    } finally {
      busy = false;
    }
  }

  async function unmute() {
    Log.d('admin.person.moderation unmute');
    busy = true;
    failed = false;
    try {
      await unmuteUser(userId);
      await load();
    } catch (e) {
      Log.d('admin.person.moderation unmute failed', e);
      failed = true;
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    void load();
    void loadSuspension();
  });
</script>

<section class="space-y-3" data-testid="admin-person-moderation">
  <h2 class="text-text-main text-sm font-bold">{m.admin_person_moderation_title()}</h2>
  <p class="text-text-muted text-sm">{m.admin_person_moderation_hint()}</p>

  {#if failed}
    <p class="text-red-err text-sm" role="alert">{m.admin_person_moderation_error()}</p>
  {/if}

  {#if loading}
    <p class="text-text-muted text-sm">{m.common_loading_label()}</p>
  {:else if muted && standing}
    <div
      class="bg-cn-surface space-y-1 rounded-2xl border border-black/5 p-4 shadow-sm dark:border-white/10"
    >
      <p class="text-text-main text-sm font-semibold">{m.admin_person_moderation_muted()}</p>
      {#if standing.mutedAt}
        <p class="text-text-muted text-xs">
          {m.moderation_muted_on_label({ date: exactDate(standing.mutedAt) })}
        </p>
      {/if}
      <Button
        requiresServer
        class="mt-2"
        variant="secondary"
        loading={busy}
        onclick={() => void unmute()}
      >
        {m.moderation_demuter()}
      </Button>
    </div>
  {:else if !failed}
    <div
      class="bg-cn-surface space-y-1 rounded-2xl border border-black/5 p-4 shadow-sm dark:border-white/10"
    >
      <p class="text-text-main text-sm">{m.admin_person_moderation_free()}</p>
      <Button requiresServer class="mt-2" variant="danger-outline" onclick={() => (dialog = true)}>
        {m.admin_person_moderation_action_mute()}
      </Button>
    </div>
  {/if}

  <h2 class="text-text-main pt-2 text-sm font-bold">{m.admin_suspension_action_suspend()}</h2>
  <p class="text-text-muted text-sm">{m.admin_suspension_hint()}</p>
  {#if suspensionFailed}
    <p class="text-red-err text-sm" role="alert">{m.admin_person_moderation_error()}</p>
  {:else if suspension}
    <div
      class="bg-cn-surface space-y-1 rounded-2xl border border-black/5 p-4 shadow-sm dark:border-white/10"
      data-testid="admin-person-suspension"
    >
      {#if suspension.suspended}
        <p class="text-text-main text-sm font-semibold">{m.admin_suspension_state_suspended()}</p>
        {#if suspension.suspendedAt}
          <p class="text-text-muted text-xs">
            {m.admin_suspension_state_since({ date: exactDate(suspension.suspendedAt) })}
          </p>
        {/if}
        {#if suspension.reason}
          <p class="text-text-muted text-xs">
            {m.admin_suspension_state_reason({ reason: suspension.reason })}
          </p>
        {/if}
        <Button
          requiresServer
          class="mt-2"
          variant="secondary"
          loading={busy}
          data-testid="suspension-lift"
          onclick={() => void lift()}
        >
          {m.admin_suspension_action_lift()}
        </Button>
        <Button
          requiresServer
          class="mt-2"
          variant="secondary"
          loading={busy}
          data-testid="suspension-close-sockets"
          onclick={() => void closeSockets()}
        >
          {m.admin_suspension_close_sockets_button()}
        </Button>
      {:else}
        <p class="text-text-main text-sm">{m.admin_suspension_state_free()}</p>
        <Button
          requiresServer
          class="mt-2"
          variant="danger-outline"
          data-testid="suspension-open"
          onclick={() => (suspendDialog = true)}
        >
          {m.admin_suspension_action_suspend()}
        </Button>
      {/if}
    </div>
  {/if}

  <h2 class="text-text-main pt-2 text-sm font-bold">{m.admin_sessions_end_action()}</h2>
  <p class="text-text-muted text-sm">{m.admin_sessions_end_hint()}</p>
  <Button
    requiresServer
    variant="secondary"
    loading={busy}
    data-testid="sessions-end"
    onclick={() => void endSessions()}
  >
    {m.admin_sessions_end_action()}
  </Button>

  <a
    href={resolve('/admin/moderation')}
    class="text-accent-text inline-flex min-h-11 items-center gap-1 text-sm font-semibold hover:underline"
  >
    <ExternalLink size={14} class="shrink-0" />
    {m.admin_person_moderation_open()}
  </a>
</section>

<ModerationMuteDialog
  open={dialog}
  targetLabel={name}
  loading={busy}
  onClose={() => (dialog = false)}
  onConfirm={(reason) => void mute(reason)}
/>

<SuspensionReasonDialog
  open={suspendDialog}
  {name}
  loading={busy}
  onClose={() => (suspendDialog = false)}
  onConfirm={(reason) => void suspend(reason)}
/>
