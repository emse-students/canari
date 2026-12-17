<script lang="ts">
  import { resolve } from '$app/paths';
  import { Log } from '$lib/utils/Log';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { onMount, type ComponentProps } from 'svelte';
  import { Shield, RefreshCw, Copy, UserPen } from '@lucide/svelte';
  import ProfileEditForm from '$lib/components/profile/ProfileEditForm.svelte';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { coreUrl } from '$lib/utils/apiUrl';
  import { isGlobalAdmin, getSavedUserId } from '$lib/stores/user';
  import { goto } from '$app/navigation';
  import { m } from '$lib/paraglide/messages';
  import { copyId } from '$lib/utils/copyId';
  import { showToast } from '$lib/stores/toast.svelte';
  import { exactDate } from '$lib/utils/time';
  import {
    changeAdminFlag,
    fetchAdminFlagJournal,
    fetchAdminPeople,
    fetchAdminPeopleSummary,
    fetchPersonNames,
    journalPersonName,
    type AdminFlagJournalRow,
    type AdminPeopleSummary,
    type AdminPersonRow,
  } from '$lib/admin/adminFlag';

  /**
   * The list is ONE SERVER PAGE at a time (S5): the search and the administrators filter run on the
   * server, "show more" follows the cursor, and the counts come from their own endpoint. The page
   * never holds every account, so it does not slow down as the school grows.
   */
  let users = $state<AdminPersonRow[]>([]);
  let loading = $state(true);
  let error = $state('');
  /** The cursor of the next page of people, or `null` on the last. */
  let next = $state<string | null>(null);
  let moreBusy = $state(false);
  let summary = $state<AdminPeopleSummary | null>(null);
  /** The names the journal mentions, resolved by id on the server. */
  let names = $state<{ id: string; displayName: string | null }[]>([]);
  /** Bumped by every list read: an older answer arriving late is dropped. */
  let readSeq = 0;
  /** The switch of each row, as drawn: reverted when the confirmation is declined or the write fails. */
  let flags = $state<Record<string, boolean>>({});
  let saving = $state<Record<string, boolean>>({});
  /** What the field holds; it is applied on submit, never per keystroke. */
  let searchQuery = $state('');
  let adminsOnly = $state(false);
  let journal = $state<AdminFlagJournalRow[]>([]);
  let journalError = $state(false);
  /** The cursor of the next older page, or `null` when the journal is shown whole. */
  let journalNext = $state<string | null>(null);
  let journalMoreBusy = $state(false);

  const selfId = getSavedUserId();

  let namesFailed = $state(false);
  const nameOf = (id: string) => journalPersonName(id, names, namesFailed);

  /** Resolves the names a journal page mentions that are not known yet. */
  async function resolveJournalNames(rows: AdminFlagJournalRow[]) {
    const known = new Set(names.map((n) => n.id));
    const missing = rows.flatMap((r) => [r.actorId, r.targetId]).filter((id) => !known.has(id));
    if (missing.length === 0) return;
    const found = await fetchPersonNames(missing);
    names = [...names, ...found.names];
    namesFailed = found.failed;
  }

  /** The newest page, replacing what is shown (after a change, a refresh). */
  async function loadJournal() {
    try {
      const page = await fetchAdminFlagJournal();
      journal = page.rows;
      journalNext = page.next;
      journalError = false;
      await resolveJournalNames(page.rows);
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
      await resolveJournalNames(page.rows);
    } catch (e) {
      Log.d('admin.users.journal more failed', e);
      showToast(m.admin_users_journal_load_error(), 'error');
    } finally {
      journalMoreBusy = false;
    }
  }

  /** The counts above the list; a failure leaves them out, the list is unaffected. */
  async function loadSummary() {
    try {
      summary = await fetchAdminPeopleSummary();
    } catch (e) {
      Log.d('admin.users.summary failed', e);
    }
  }

  /** The FIRST page for the current search and filter, replacing what is shown. */
  async function loadList() {
    const seq = ++readSeq;
    loading = true;
    error = '';
    try {
      const page = await fetchAdminPeople({ q: searchQuery, adminsOnly });
      if (seq !== readSeq) {
        Log.d('admin.users.load dropped: a newer read started');
        return;
      }
      users = page.rows;
      next = page.next;
      flags = Object.fromEntries(page.rows.map((u) => [u.id, u.admin]));
    } catch (e) {
      Log.d('admin.users.load failed', e);
      if (seq === readSeq) error = m.admin_users_load_error();
    } finally {
      if (seq === readSeq) loading = false;
    }
  }

  /** The next page, appended: every account stays reachable without loading them all. */
  async function loadMore() {
    if (!next || moreBusy) return;
    const seq = readSeq;
    moreBusy = true;
    try {
      const page = await fetchAdminPeople({ q: searchQuery, adminsOnly, cursor: next });
      if (seq !== readSeq) return;
      users = [...users, ...page.rows];
      next = page.next;
      flags = { ...flags, ...Object.fromEntries(page.rows.map((u) => [u.id, u.admin])) };
    } catch (e) {
      Log.d('admin.users.more failed', e);
      showToast(m.admin_users_load_error(), 'error');
    } finally {
      moreBusy = false;
    }
  }

  /** The whole page again: list, counts and journal (the refresh button, a saved profile). */
  async function load() {
    await Promise.all([loadList(), loadSummary()]);
    await loadJournal();
  }

  function submitSearch(event: SubmitEvent) {
    event.preventDefault();
    Log.d('admin.users.search submitted');
    void loadList();
  }

  function onAdminsOnlyChange(checked: boolean) {
    adminsOnly = checked;
    Log.d(`admin.users.filter admins=${checked}`);
    void loadList();
  }

  let editing = $state<ComponentProps<typeof ProfileEditForm>['person'] | null>(null);

  /** Opens the profile form on the person's current profile, read from the public endpoint. */
  async function startEdit(user: AdminPersonRow) {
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
  async function toggleAdmin(user: AdminPersonRow, grant: boolean) {
    saving = { ...saving, [user.id]: true };
    try {
      const outcome = await changeAdminFlag({
        targetId: user.id,
        name: user.displayName ?? user.id,
        grant,
      });
      if (outcome === 'done') {
        users = users.map((u) => (u.id === user.id ? { ...u, admin: grant } : u));
        await Promise.all([loadSummary(), loadJournal()]);
        if (adminsOnly) await loadList();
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
  {/snippet}
</PageHeader>

<div class="space-y-6">
  {#if error}
    <div class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-4 text-sm">
      {error}
    </div>
  {/if}

  <form class="flex items-end gap-2" onsubmit={submitSearch} role="search">
    <div class="min-w-0 flex-1">
      <Input
        type="search"
        bind:value={searchQuery}
        placeholder={m.admin_users_search_placeholder()}
      />
    </div>
    <Button requiresServer type="submit" variant="secondary" disabled={loading}>
      {m.admin_people_search_button()}
    </Button>
  </form>

  <div class="flex flex-wrap items-center justify-between gap-3">
    <Toggle
      bind:checked={adminsOnly}
      label={m.admin_users_admins_only_label()}
      onchange={onAdminsOnlyChange}
    />
    {#if summary}
      <p class="text-text-muted text-xs" data-testid="admin-people-summary">
        {m.admin_people_summary({ total: summary.total, admins: summary.admins })}
      </p>
    {/if}
  </div>

  {#if loading}
    <div class="text-text-muted text-sm">{m.common_loading_label()}</div>
  {:else if users.length === 0}
    <div class="text-text-muted text-sm">{m.admin_users_empty()}</div>
  {:else}
    <ul class="space-y-2" data-testid="admin-users-list">
      {#each users as user (user.id)}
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
                href={resolve('/admin/people/[id]', { id: encodeURIComponent(user.id) })}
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
              <Button
                variant="ghost"
                class="text-2xs min-h-0 gap-1 px-0 font-mono"
                onclick={() => void copyId(user.id)}
                title={m.admin_copy_id_label()}
              >
                {user.id.slice(0, 8)}…
                <Copy size={10} />
              </Button>
            </div>
          </div>

          <div class="flex shrink-0 items-center gap-3">
            <Button
              requiresServer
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
    {#if next}
      <Button requiresServer variant="secondary" onclick={loadMore} loading={moreBusy}>
        {m.admin_people_load_more()}
      </Button>
    {/if}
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
        <Button
          requiresServer
          variant="secondary"
          onclick={loadMoreJournal}
          loading={journalMoreBusy}
        >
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
