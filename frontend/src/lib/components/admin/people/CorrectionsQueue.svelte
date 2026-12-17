<script lang="ts">
  /**
   * The queue of profile correction requests (D10), oldest first: what people say is wrong in their
   * MiConnect profile. An admin either applies it - the edit form, whose save answers the request and
   * notifies the person - or refuses it with a note the person is shown.
   *
   * Drawn in TWO places by the same code (owner, 2026-12-06, S6/S7): the people page's
   * `?view=corrections` (every open request) and the Corrections tab of one person (`userId` set:
   * only that person's). The caller owns the admin check; the server guards every endpoint.
   */
  import { onMount, type ComponentProps } from 'svelte';
  import { resolve } from '$app/paths';
  import { RefreshCw, UserPen, Ban } from '@lucide/svelte';
  import ProfileEditForm from '$lib/components/profile/ProfileEditForm.svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { coreUrl } from '$lib/utils/apiUrl';
  import { Log } from '$lib/utils/Log';
  import { exactDate } from '$lib/utils/time';
  import { m } from '$lib/paraglide/messages';
  import {
    CORRECTION_NOTE_MAX,
    fetchCorrectionQueue,
    profileErrorMessage,
    refuseCorrection,
    type CorrectionQueueRow,
  } from '$lib/profile/profileEdit';

  type Person = ComponentProps<typeof ProfileEditForm>['person'];

  interface Props {
    /** Restricts the list to one person's requests (the person page's tab). */
    userId?: string;
    /** Called after a request left the queue, so a page showing a count can read it again. */
    onChanged?: () => void;
  }

  let { userId, onChanged }: Props = $props();

  let rows = $state<CorrectionQueueRow[]>([]);
  let loading = $state(true);
  let error = $state('');
  let editing = $state<{ request: CorrectionQueueRow; person: Person } | null>(null);
  let refusing = $state<CorrectionQueueRow | null>(null);
  let note = $state('');
  let busy = $state(false);

  async function load() {
    Log.d(`admin.corrections load scoped=${userId ? 'person' : 'all'}`);
    loading = true;
    error = '';
    try {
      const all = await fetchCorrectionQueue();
      rows = userId ? all.filter((r) => r.userId === userId) : all;
    } catch (err) {
      Log.d('admin.corrections.load failed', err);
      error = m.profile_corrections_load_error();
    } finally {
      loading = false;
    }
  }

  async function startEdit(request: CorrectionQueueRow) {
    Log.d('admin.corrections.startEdit');
    error = '';
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/${encodeURIComponent(request.userId)}`);
      if (!res.ok) throw new Error(String(res.status));
      editing = { request, person: (await res.json()) as Person };
    } catch (err) {
      Log.d('admin.corrections.person failed', err);
      error = m.profile_corrections_load_error();
    }
  }

  async function refuse() {
    if (!refusing) return;
    Log.d('admin.corrections.refuse');
    busy = true;
    error = '';
    try {
      await refuseCorrection(refusing.id, note);
      refusing = null;
      note = '';
      await load();
      onChanged?.();
    } catch (err) {
      Log.d('admin.corrections.refuse failed', err);
      error = profileErrorMessage(err);
    } finally {
      busy = false;
    }
  }

  onMount(load);
</script>

<div class="space-y-4" data-testid="admin-corrections">
  <div class="flex items-center justify-between gap-2">
    <p class="text-text-muted text-sm">{m.profile_corrections_subtitle()}</p>
    <Button
      requiresServer
      variant="ghost"
      icon
      onclick={load}
      disabled={loading}
      aria-label={m.moderation_refresh()}
      title={m.moderation_refresh()}
    >
      <RefreshCw size={18} class={loading ? 'animate-spin' : ''} />
    </Button>
  </div>

  {#if error}
    <div class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-4 text-sm">
      {error}
    </div>
  {/if}

  {#if loading}
    <div class="text-text-muted text-sm">{m.common_loading_label()}</div>
  {:else if rows.length === 0}
    <div class="text-text-muted text-sm">{m.profile_corrections_empty()}</div>
  {:else}
    <ul class="space-y-3">
      {#each rows as row (row.id)}
        <li
          class="bg-cn-surface space-y-3 rounded-2xl border border-black/5 p-4 shadow-sm dark:border-white/10"
          data-testid="admin-correction-row"
        >
          <div>
            {#if userId}
              <p class="text-text-muted text-xs">{exactDate(row.createdAt)}</p>
            {:else}
              <a
                href={resolve('/admin/people/[id]', { id: encodeURIComponent(row.userId) })}
                class="text-text-main text-sm font-semibold hover:underline"
              >
                {row.displayName ?? row.userId}
              </a>
              <p class="text-text-muted text-xs">{exactDate(row.createdAt)}</p>
            {/if}
          </div>
          <p class="text-text-main text-sm whitespace-pre-wrap">{row.message}</p>
          <div class="flex flex-wrap gap-2">
            <Button requiresServer size="compact" onclick={() => void startEdit(row)}>
              <UserPen size={14} />
              {m.profile_corrections_apply()}
            </Button>
            <Button
              requiresServer
              size="compact"
              variant="secondary"
              onclick={() => (refusing = row)}
            >
              <Ban size={14} />
              {m.profile_corrections_refuse()}
            </Button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if editing}
  <ProfileEditForm
    person={editing.person}
    requestId={editing.request.id}
    onClose={() => (editing = null)}
    onSaved={() => {
      editing = null;
      void load().then(() => onChanged?.());
    }}
  />
{/if}

{#if refusing}
  <Modal open title={m.profile_corrections_refuse_title()} onClose={() => (refusing = null)}>
    <form
      class="space-y-4"
      onsubmit={(e) => {
        e.preventDefault();
        void refuse();
      }}
    >
      <p class="text-text-muted text-sm">{m.profile_corrections_refuse_help()}</p>
      <Textarea
        bind:value={note}
        maxlength={CORRECTION_NOTE_MAX}
        placeholder={m.profile_corrections_note_placeholder()}
      />
      <div class="flex justify-end gap-2">
        <Button variant="secondary" onclick={() => (refusing = null)}>
          {m.common_cancel_button()}
        </Button>
        <Button requiresServer type="submit" variant="danger" loading={busy}>
          {m.profile_corrections_refuse()}
        </Button>
      </div>
    </form>
  </Modal>
{/if}
