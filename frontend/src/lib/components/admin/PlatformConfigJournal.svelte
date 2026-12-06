<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { coreUrl } from '$lib/utils/apiUrl';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import { exactDate } from '$lib/utils/time';
  import { journalPersonName } from '$lib/admin/adminFlag';
  import {
    fetchPlatformConfigJournal,
    journalValueText,
    type PlatformConfigJournalRow,
  } from '$lib/admin/platformConfigJournal';

  /**
   * "Historique des reglages": who moved which platform setting, from what to what, and when, newest
   * first (the durable journal of `platform_config_changes`, which a deploy does not erase the way
   * it erases the WARN line). Names are resolved from the admin user list exactly like the
   * administrator-rights journal; an erased or unlisted account reads "a deleted account".
   */
  interface Props {
    /** Bumped by the page after each load or save: the newest page is read again. */
    revision: number;
  }

  let { revision }: Props = $props();

  let rows = $state<PlatformConfigJournalRow[]>([]);
  let users = $state<{ id: string; displayName?: string | null }[]>([]);
  let failed = $state(false);
  let next = $state<string | null>(null);
  let moreBusy = $state(false);

  /** The administrators' names, read once: the journal only ever names global admins. */
  async function loadUsers() {
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/list`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      users = await res.json();
    } catch (e) {
      // Names are a courtesy: without them every actor reads "a deleted account", and the list stays.
      Log.d('admin.platform.journal users failed', e);
    }
  }

  async function loadNewest() {
    try {
      const page = await fetchPlatformConfigJournal();
      rows = page.rows;
      next = page.next;
      failed = false;
    } catch (e) {
      Log.d('admin.platform.journal failed', e);
      failed = true;
    }
  }

  async function loadMore() {
    if (!next || moreBusy) return;
    moreBusy = true;
    try {
      const page = await fetchPlatformConfigJournal(next);
      rows = [...rows, ...page.rows];
      next = page.next;
    } catch (e) {
      Log.d('admin.platform.journal more failed', e);
      failed = true;
    } finally {
      moreBusy = false;
    }
  }

  $effect(() => {
    void revision;
    void loadNewest();
  });

  $effect(() => {
    void loadUsers();
  });
</script>

<section class="space-y-2" data-testid="platform-config-journal">
  <h2 class="text-text-main text-sm font-bold">{m.admin_platform_journal_title()}</h2>
  {#if failed}
    <p class="text-red-err text-sm" data-testid="platform-config-journal-error">
      {m.admin_platform_journal_load_error()}
    </p>
  {:else if rows.length === 0}
    <p class="text-text-muted text-sm">{m.admin_platform_journal_empty()}</p>
  {:else}
    <ul class="space-y-1">
      {#each rows as row (row.id)}
        <li class="text-text-main text-sm" data-testid="platform-config-journal-row">
          {m.admin_platform_journal_change({
            actor: journalPersonName(row.actorId, users),
            field: row.field,
            from: journalValueText(row.oldValue),
            to: journalValueText(row.newValue),
          })}
          <span class="text-text-muted text-xs">· {exactDate(row.at)}</span>
        </li>
      {/each}
    </ul>
    {#if next}
      <Button variant="secondary" onclick={loadMore} loading={moreBusy}>
        {m.admin_platform_journal_more()}
      </Button>
    {/if}
  {/if}
</section>
