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

  onMount(load);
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
