<script lang="ts">
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import { exactDate } from '$lib/utils/time';
  import { fetchPersonNames, journalPersonName } from '$lib/admin/adminFlag';
  import {
    fetchPlatformConfigJournal,
    journalValueText,
    type PlatformConfigJournalRow,
  } from '$lib/admin/platformConfigJournal';
  import { journalFieldLabel, journalValueLabel } from '$lib/admin/platformJournalLabels';

  /**
   * "Historique des reglages": who moved which platform setting, from what to what, and when, newest
   * first (the durable journal of `platform_config_changes`, which a deploy does not erase the way
   * it erases the WARN line). Names are resolved by id on the server for the actors of the rows shown,
   * like the administrator-rights journal; an erased or unlisted account reads "a deleted account".
   */
  interface Props {
    /** Bumped by the page after each load or save: the newest page is read again. */
    revision: number;
    /**
     * Only these settings, and at most `limit` of them: the short "last changes" strip a section
     * shows above its save button, with a link to the whole journal. Unset: the full, paged list.
     */
    fields?: readonly string[];
    limit?: number;
    /** Draw the link to the whole journal under the strip (only with `limit`). */
    seeAll?: boolean;
  }

  let { revision, fields, limit, seeAll }: Props = $props();

  let rows = $state<PlatformConfigJournalRow[]>([]);
  let users = $state<{ id: string; displayName?: string | null }[]>([]);
  let failed = $state(false);
  let namesFailed = $state(false);
  let next = $state<string | null>(null);
  let moreBusy = $state(false);

  const visible = $derived(
    (fields ? rows.filter((r) => fields.includes(r.field)) : rows).slice(0, limit ?? rows.length)
  );

  /** Resolves the actors of the rows shown that are not named yet (a failure logs and names none). */
  async function resolveNames(shown: PlatformConfigJournalRow[]) {
    const known = new Set(users.map((u) => u.id));
    const missing = shown.map((r) => r.actorId).filter((id) => !known.has(id));
    if (missing.length === 0) return;
    const found = await fetchPersonNames(missing);
    users = [...users, ...found.names];
    namesFailed = found.failed;
  }

  async function loadNewest() {
    try {
      const page = await fetchPlatformConfigJournal();
      rows = page.rows;
      next = page.next;
      failed = false;
      await resolveNames(page.rows);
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
      await resolveNames(page.rows);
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
</script>

<section class="space-y-2" data-testid="platform-config-journal">
  <h2 class="text-text-main text-sm font-bold">
    {limit ? m.admin_platform_journal_recent() : m.admin_platform_journal_title()}
  </h2>
  {#if failed}
    <p class="text-red-err text-sm" data-testid="platform-config-journal-error">
      {m.admin_platform_journal_load_error()}
    </p>
  {:else if visible.length === 0}
    <!-- The strip filters the NEWEST page only, so "empty" would be a claim about older changes. -->
    <p class="text-text-muted text-sm">
      {limit ? m.admin_platform_journal_recent_empty() : m.admin_platform_journal_empty()}
    </p>
    {@render allLink()}
  {:else}
    <ul class="space-y-1">
      {#each visible as row (row.id)}
        <li class="text-text-main text-sm" data-testid="platform-config-journal-row">
          {m.admin_platform_journal_change({
            actor: journalPersonName(row.actorId, users, namesFailed),
            field: journalFieldLabel(row.field),
            from: journalValueText(journalValueLabel(row.field, row.oldValue)),
            to: journalValueText(journalValueLabel(row.field, row.newValue)),
          })}
          <span class="text-text-muted text-xs">· {exactDate(row.at)}</span>
        </li>
      {/each}
    </ul>
    {#if limit}
      {@render allLink()}
    {:else if next}
      <Button variant="secondary" onclick={loadMore} loading={moreBusy}>
        {m.admin_platform_journal_more()}
      </Button>
    {/if}
  {/if}
</section>

{#snippet allLink()}
  {#if limit && seeAll}
    <a
      href={resolve('/admin/platform/[...section]', { section: 'journal' })}
      class="text-accent-text text-xs font-bold underline"
    >
      {m.admin_platform_journal_all()}
    </a>
  {/if}
{/snippet}
