<script lang="ts">
  import { resolve } from '$app/paths';
  import { Log } from '$lib/utils/Log';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { onMount, type ComponentProps } from 'svelte';
  import { Shield, RefreshCw, Copy, UserPen } from '@lucide/svelte';
  import ProfileEditForm from '$lib/components/profile/ProfileEditForm.svelte';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { coreUrl } from '$lib/utils/apiUrl';
  import { isGlobalAdmin, getSavedUserId } from '$lib/stores/user';
  import { goto } from '$app/navigation';
  import { m } from '$lib/paraglide/messages';
  import { foldForSearch } from '$lib/utils/textFold';
  import { copyId } from '$lib/utils/copyId';
  import { showToast } from '$lib/stores/toast.svelte';
  import { exactDate } from '$lib/utils/time';
  import {
    changeAdminFlag,
    fetchAdminFlagJournal,
    journalPersonName,
    type AdminFlagJournalRow,
  } from '$lib/admin/adminFlag';

  interface AdminUser {
    id: string;
    displayName?: string | null;
    admin?: boolean;
  }

  let users = $state<AdminUser[]>([]);
  let loading = $state(true);
  let error = $state('');
  /** The switch of each row, as drawn: reverted when the confirmation is declined or the write fails. */
  let flags = $state<Record<string, boolean>>({});
  let saving = $state<Record<string, boolean>>({});
  let searchQuery = $state('');
  let adminsOnly = $state(false);
  let journal = $state<AdminFlagJournalRow[]>([]);
  let journalError = $state(false);
  /** The cursor of the next older page, or `null` when the journal is shown whole. */
  let journalNext = $state<string | null>(null);
  let journalMoreBusy = $state(false);

  const selfId = getSavedUserId();

  let filtered = $derived.by(() => {
    const terms = foldForSearch(searchQuery).split(/\s+/).filter(Boolean);
    return users.filter((u) => {
      if (adminsOnly && !flags[u.id]) return false;
      if (terms.length === 0) return true;
      const name = foldForSearch(u.displayName ?? '');
      const id = foldForSearch(u.id);
      return terms.every((t) => name.includes(t) || id.includes(t));
    });
  });

  const nameOf = (id: string) => journalPersonName(id, users);

  /** The newest page, replacing what is shown (after a change, a refresh). */
  async function loadJournal() {
    try {
      const page = await fetchAdminFlagJournal();
      journal = page.rows;
      journalNext = page.next;
      journalError = false;
    } catch (e) {
      Log.d('admin.users.journal failed', e);
      journalError = true;
    }
  }

  /** The next older page, appended: older rows stay reachable past the first page. */
  async function loadMoreJournal() {
    if (!journalNext || journalMoreBusy) return;
    journalMoreBusy = true;
    try {
      const page = await fetchAdminFlagJournal(journalNext);
      journal = [...journal, ...page.rows];
      journalNext = page.next;
    } catch (e) {
      Log.d('admin.users.journal more failed', e);
      showToast(m.admin_users_journal_load_error(), 'error');
    } finally {
      journalMoreBusy = false;
    }
  }

  async function load() {
    loading = true;
    error = '';
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/list`);
      if (!res.ok) throw new Error(m.admin_users_http_error_label({ status: res.status }));
      users = await res.json();
      flags = Object.fromEntries(users.map((u) => [u.id, u.admin ?? false]));
    } catch (e) {
      Log.d('admin.users.load failed', e);
      error = m.admin_users_load_error();
    } finally {
      loading = false;
    }
    await loadJournal();
  }

  let editing = $state<ComponentProps<typeof ProfileEditForm>['person'] | null>(null);

  /** Opens the profile form on the person's current profile, read from the public endpoint. */
  async function startEdit(user: AdminUser) {
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/${encodeURIComponent(user.id)}`);
      if (!res.ok) throw new Error(m.admin_users_http_error_label({ status: res.status }));
      editing = await res.json();
    } catch (e) {
      Log.d('admin.users.startEdit failed', e);
      showToast(m.common_generic_error_label(), 'error');
    }
  }

  /** The switch was flipped to `grant`: ask, write, and put the switch back unless it was written. */
  async function toggleAdmin(user: AdminUser, grant: boolean) {
    saving = { ...saving, [user.id]: true };
    try {
      const outcome = await changeAdminFlag({
        targetId: user.id,
        name: user.displayName ?? user.id,
        grant,
      });
      if (outcome === 'done') {
        users = users.map((u) => (u.id === user.id ? { ...u, admin: grant } : u));
        await loadJournal();
      } else {
        flags = { ...flags, [user.id]: !grant };
      }
    } finally {
      saving = { ...saving, [user.id]: false };
    }
  }

  onMount(async () => {
    if (!isGlobalAdmin()) {
      goto(resolve('/'));
      return;
    }
    await load();
  });
</script>

<PageHeader title={m.admin_card_users_label()} subtitle={m.admin_users_subtitle()}>
  {#snippet actions()}
    <Button
      variant="ghost"
      icon
      onclick={load}
      disabled={loading}
      aria-label={m.moderation_refresh()}
      title={m.moderation_refresh()}
    >
      <RefreshCw size={18} class={loading ? 'animate-spin' : ''} />
    </Button>
  {/snippet}
</PageHeader>

<div class="space-y-6">
  {#if error}
    <div class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-4 text-sm">
      {error}
    </div>
  {/if}

  <input
    type="search"
    bind:value={searchQuery}
    placeholder={m.admin_users_search_placeholder()}
    class="bg-cn-surface focus:ring-accent/50 w-full rounded-xl border border-black/10 px-4 py-3 text-sm outline-none focus:ring-2 dark:border-white/10"
  />

  <Toggle bind:checked={adminsOnly} label={m.admin_users_admins_only_label()} />

  {#if loading}
    <div class="text-text-muted text-sm">{m.common_loading_label()}</div>
  {:else if filtered.length === 0}
    <div class="text-text-muted text-sm">{m.admin_users_empty()}</div>
  {:else}
    <ul class="space-y-2" data-testid="admin-users-list">
      {#each filtered as user (user.id)}
        {@const own = user.id === selfId}
        <li
          data-testid="admin-user-row"
          class="bg-cn-surface flex items-center justify-between gap-3 rounded-2xl border border-black/5 px-4 py-3 shadow-sm dark:border-white/10"
        >
          <div class="flex min-w-0 items-center gap-3">
            {#if flags[user.id]}
              <Shield size={16} class="text-accent-text shrink-0" strokeWidth={2.5} />
            {:else}
              <Shield size={16} class="text-text-muted shrink-0 opacity-30" strokeWidth={2} />
            {/if}
            <div class="min-w-0">
              <a
                href={resolve('/profile/[id]', { id: encodeURIComponent(user.id) })}
                class="text-text-main block truncate text-sm font-semibold hover:underline"
                aria-label={m.admin_users_open_profile_label({ name: user.displayName ?? user.id })}
              >
                {user.displayName ?? user.id}
                {#if own}
                  <span class="text-text-muted text-xs font-medium"
                    >({m.admin_users_you_label()})</span
                  >
                {/if}
              </a>
              <!--
                SHORTENED AND COPIED, NEVER TRUNCATED - the shape `/admin/moderation` has carried
                all along, and the reason this row was the one that clipped. A 64-hex id rendered
                whole wants 457px of monospace; the row gives it 234px at 390px, so `truncate` cut
                24 characters off and left them unreadable AND unselectable, on the one page whose
                search box matches against that very id.
              -->
              <button
                type="button"
                onclick={() => void copyId(user.id)}
                class="text-text-muted/70 hover:text-text-muted text-2xs flex items-center gap-1 font-mono transition-colors"
                title={m.admin_copy_id_label()}
              >
                {user.id.slice(0, 8)}…
                <Copy size={10} />
              </button>
            </div>
          </div>

          <div class="flex shrink-0 items-center gap-3">
            <Button
              variant="ghost"
              icon
              onclick={() => void startEdit(user)}
              aria-label={m.profile_edit_action()}
              title={m.profile_edit_action()}
            >
              <UserPen size={16} />
            </Button>
            <Toggle
              bind:checked={flags[user.id]}
              label={m.admin_users_admin_label()}
              disabled={own}
              busy={saving[user.id]}
              onchange={(checked) => void toggleAdmin(user, checked)}
            />
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  <section class="space-y-2" data-testid="admin-flag-journal">
    <h2 class="text-text-main text-sm font-bold">{m.admin_users_journal_title()}</h2>
    {#if journalError}
      <p class="text-red-err text-sm">{m.admin_users_journal_load_error()}</p>
    {:else if journal.length === 0}
      <p class="text-text-muted text-sm">{m.admin_users_journal_empty()}</p>
    {:else}
      <ul class="space-y-1">
        {#each journal as row (row.id)}
          <li class="text-text-main text-sm">
            {(row.action === 'granted'
              ? m.admin_users_journal_granted
              : m.admin_users_journal_removed)({
              actor: nameOf(row.actorId),
              target: nameOf(row.targetId),
            })}
            <span class="text-text-muted text-xs">· {exactDate(row.at)}</span>
          </li>
        {/each}
      </ul>
      {#if journalNext}
        <Button variant="secondary" onclick={loadMoreJournal} loading={journalMoreBusy}>
          {m.admin_users_journal_more()}
        </Button>
      {/if}
    {/if}
  </section>
</div>

{#if editing}
  <ProfileEditForm
    person={editing}
    onClose={() => (editing = null)}
    onSaved={() => {
      editing = null;
      void load();
    }}
  />
{/if}
