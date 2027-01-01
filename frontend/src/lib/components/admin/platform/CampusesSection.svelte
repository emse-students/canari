<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { exactDate } from '$lib/utils/time';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { refreshCampusGrid } from '$lib/grid/campusGrid.svelte';
  import {
    attachCouple,
    blockerCount,
    GridApiError,
    publishGrid,
    pushReasonLabel,
    deleteCampus,
    deleteFormation,
    detachCouple,
    fetchCoupleImpact,
    fetchGridOverview,
    gridErrorMessage,
    saveCampus,
    saveFormation,
    type GridJournalLine,
    type GridOverview,
  } from '$lib/admin/campusGridAdmin';
  import { journalActionLabel } from '$lib/admin/campusGridJournal';

  /**
   * Campuses, formations and the couples between them, edited here and nowhere else (WP-D1b, owner
   * 2026-12-24; platform admin only, the server is the authority and journals every write). A
   * formation is attached to one or several campuses; each attached couple is a space. Removing a
   * couple asks first, counting what it will clean (the audience rules naming exactly that couple, the
   * grants, the governor) - a rule with a free side is never touched. The screen also counts the
   * profiles outside the grid, which open no space for the couple they name.
   */
  let { title }: { title: string } = $props();

  let overview = $state<GridOverview | null>(null);
  let failed = $state(false);
  let busy = $state(false);
  let error = $state('');
  let newCampusSlug = $state('');
  let newCampusLabel = $state('');
  let newFormationSlug = $state('');
  let newFormationLabel = $state('');
  /** The label being typed, per `c:<campus>` and `f:<formation>`: a copy of the saved ones until typed over. */
  let labels = $state<Record<string, string>>({});

  async function load() {
    try {
      const next = await fetchGridOverview();
      labels = Object.fromEntries([
        ...next.grid.campuses.map((c) => [`c:${c.slug}`, c.label]),
        ...next.grid.formations.map((f) => [`f:${f.slug}`, f.label]),
      ]);
      overview = next;
      failed = false;
    } catch (e) {
      Log.w('campusesSection', 'the grid could not be read', e);
      failed = true;
    }
  }

  onMount(() => void load());

  /** Runs one write, then reads again (and refreshes the grid this very app reads). */
  async function act(run: () => Promise<void>, done?: string) {
    busy = true;
    error = '';
    try {
      await run();
      await load();
      await refreshCampusGrid();
      if (done) showToast(done, 'info');
    } catch (e) {
      Log.w('campusesSection', 'a grid write was refused', e);
      error = gridErrorMessage(e);
      // A failed push to MiConnect leaves the change SAVED: read it again so the screen shows it.
      if (e instanceof GridApiError && e.code === 'GRID_PUSH_FAILED') {
        await load();
        await refreshCampusGrid();
      }
    } finally {
      busy = false;
    }
  }

  /** Pushes the grid into MiConnect again, after a push that failed. */
  async function republish() {
    await act(() => publishGrid(), m.admin_grid_published());
  }

  /** The one line saying whether MiConnect holds the current grid. */
  function miconnectLine(): string {
    const push = overview?.miconnect;
    if (!push) return m.admin_grid_miconnect_none();
    return push.ok
      ? m.admin_grid_miconnect_ok({ date: exactDate(push.at) })
      : m.admin_grid_miconnect_failed({ reason: pushReasonLabel(push.reason) });
  }

  async function addCampus() {
    const slug = newCampusSlug.trim();
    await act(async () => {
      await saveCampus(slug, newCampusLabel.trim());
      newCampusSlug = '';
      newCampusLabel = '';
    }, m.admin_grid_saved());
  }

  async function addFormation() {
    const slug = newFormationSlug.trim();
    await act(async () => {
      await saveFormation(slug, newFormationLabel.trim());
      newFormationSlug = '';
      newFormationLabel = '';
    }, m.admin_grid_saved());
  }

  /** Attaches at once; detaches only after the admin read what it will clean. */
  async function toggleCouple(formation: string, campus: string, attached: boolean) {
    if (!attached) {
      await act(() => attachCouple(formation, campus), m.admin_grid_saved());
      return;
    }
    let impact;
    try {
      impact = await fetchCoupleImpact(formation, campus);
    } catch (e) {
      Log.w('campusesSection', 'the impact could not be read', e);
      error = gridErrorMessage(e);
      return;
    }
    if (blockerCount(impact) > 0) {
      // The server refuses the same removal (409): say it before the admin confirms anything.
      Log.d('campusesSection', `detach ${formation}@${campus} blocked by content`);
      error = m.admin_grid_error_has_content({
        posterMaps: impact.posterMaps,
        monthProjects: impact.monthProjectsLost,
        pins: impact.pinsLost,
        reach: impact.reachLost,
      });
      return;
    }
    const ok = await showConfirm(
      m.admin_grid_detach_confirm({
        formation: labelOf(formation, 'formation'),
        campus: labelOf(campus, 'campus'),
        rules: impact.rules,
        grants: impact.grants,
        governor: impact.governor ? 1 : 0,
        users: impact.users,
        kept: impact.rulesKept,
        subscriptions: impact.subscriptions,
        links: impact.monthLinks + impact.pins + impact.reachCleaned,
      }),
      { danger: true, confirmLabel: m.admin_grid_detach_button() }
    );
    if (!ok) {
      Log.d('campusesSection', `detach ${formation}@${campus} cancelled`);
      return;
    }
    await act(async () => {
      await detachCouple(formation, campus);
    }, m.admin_grid_saved());
  }

  async function removeCampus(slug: string) {
    if (
      !(await showConfirm(m.admin_grid_delete_campus_confirm({ name: labelOf(slug, 'campus') }), {
        danger: true,
      }))
    )
      return;
    await act(() => deleteCampus(slug), m.admin_grid_saved());
  }

  async function removeFormation(slug: string) {
    if (
      !(await showConfirm(
        m.admin_grid_delete_formation_confirm({ name: labelOf(slug, 'formation') }),
        { danger: true }
      ))
    )
      return;
    await act(() => deleteFormation(slug), m.admin_grid_saved());
  }

  function labelOf(slug: string, kind: 'campus' | 'formation'): string {
    const g = overview?.grid;
    const list = kind === 'campus' ? g?.campuses : g?.formations;
    return list?.find((x) => x.slug === slug)?.label ?? slug;
  }

  function journalText(line: GridJournalLine): string {
    const where = [line.formation, line.campus].filter(Boolean).join(' - ');
    return `${journalActionLabel(line.action)}${where ? ` (${where})` : ''}`;
  }
</script>

<section class="space-y-6" aria-label={title}>
  <h2 class="text-text-main text-lg font-bold">{title}</h2>
  <p class="text-text-muted text-sm">{m.admin_grid_intro()}</p>

  {#if failed}
    <p class="text-red-err text-sm" role="alert">{m.admin_grid_load_failed()}</p>
    <Button variant="ghost" onclick={() => void load()}>{m.admin_grid_retry()}</Button>
  {:else if !overview}
    <p class="text-text-muted text-sm">{m.admin_grid_loading()}</p>
  {:else}
    <div class="grid grid-cols-2 gap-3" data-testid="grid-counters">
      <div class="border-border-subtle rounded-xl border p-3">
        <p class="text-text-main text-2xl font-bold" data-testid="grid-outside">
          {overview.outsideGrid}
        </p>
        <p class="text-text-muted flex items-center gap-1 text-xs">
          {m.admin_grid_outside_label()}
          <InfoTip label={m.admin_grid_outside_label()} text={m.admin_grid_outside_hint()} />
        </p>
      </div>
      <div class="border-border-subtle rounded-xl border p-3">
        <p class="text-text-main text-2xl font-bold" data-testid="grid-without-space">
          {overview.withoutSpace}
        </p>
        <p class="text-text-muted text-xs">{m.admin_grid_without_space_label()}</p>
      </div>
    </div>

    <div class="flex items-center gap-3" data-testid="grid-miconnect">
      <p
        class={
          overview.miconnect && !overview.miconnect.ok
            ? 'text-red-err flex-1 text-sm'
            : 'text-text-muted flex-1 text-sm'
        }
      >
        {miconnectLine()}
      </p>
      <Button variant="ghost" disabled={busy} onclick={republish}>
        {m.admin_grid_publish_button()}
      </Button>
    </div>

    {#if error}
      <p class="text-red-err text-sm" role="alert">{error}</p>
    {/if}

    <fieldset class="space-y-3">
      <legend class="text-text-main text-sm font-bold">{m.admin_grid_campuses_title()}</legend>
      {#each overview.grid.campuses as campus (campus.slug)}
        <div class="flex items-end gap-2" data-testid={`campus-${campus.slug}`}>
          <Input
            class="min-w-0 flex-1"
            label={campus.slug}
            maxlength="64"
            bind:value={labels[`c:${campus.slug}`]}
          />
          <Button
            variant="ghost"
            disabled={busy || labels[`c:${campus.slug}`] === campus.label}
            onclick={() =>
              act(() => saveCampus(campus.slug, labels[`c:${campus.slug}`]), m.admin_grid_saved())
            }
          >
            {m.common_save_button()}
          </Button>
          <Button variant="ghost" disabled={busy} onclick={() => removeCampus(campus.slug)}>
            {m.admin_grid_delete_button()}
          </Button>
        </div>
      {/each}
      <div class="flex items-end gap-2">
        <Input
          class="w-40"
          label={m.admin_grid_slug_label()}
          maxlength="32"
          bind:value={newCampusSlug}
        />
        <Input
          class="min-w-0 flex-1"
          label={m.admin_grid_name_label()}
          maxlength="64"
          bind:value={newCampusLabel}
        />
        <Button
          variant="primary"
          disabled={busy || !newCampusSlug.trim() || !newCampusLabel.trim()}
          onclick={addCampus}
        >
          {m.admin_grid_add_campus()}
        </Button>
      </div>
    </fieldset>

    <fieldset class="space-y-3">
      <legend class="text-text-main flex items-center gap-1 text-sm font-bold">
        {m.admin_grid_formations_title()}
        <InfoTip label={m.admin_grid_formations_title()} text={m.admin_grid_formations_hint()} />
      </legend>
      {#each overview.grid.formations as formation (formation.slug)}
        <div
          class="border-border-subtle space-y-2 rounded-xl border p-3"
          data-testid={`formation-${formation.slug}`}
        >
          <div class="flex items-end gap-2">
            <Input
              class="min-w-0 flex-1"
              label={formation.slug}
              maxlength="64"
              bind:value={labels[`f:${formation.slug}`]}
            />
            <Button
              variant="ghost"
              disabled={busy || labels[`f:${formation.slug}`] === formation.label}
              onclick={() =>
                act(
                  () => saveFormation(formation.slug, labels[`f:${formation.slug}`]),
                  m.admin_grid_saved()
                )
              }
            >
              {m.common_save_button()}
            </Button>
            <Button variant="ghost" disabled={busy} onclick={() => removeFormation(formation.slug)}>
              {m.admin_grid_delete_button()}
            </Button>
          </div>
          <div class="flex flex-wrap gap-3">
            {#each overview.grid.campuses as campus (campus.slug)}
              {const attached = $derived(formation.campuses.includes(campus.slug))}
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={attached}
                  disabled={busy}
                  data-testid={`couple-${formation.slug}-${campus.slug}`}
                  onchange={() => toggleCouple(formation.slug, campus.slug, attached)}
                />
                {campus.label}
              </label>
            {/each}
          </div>
        </div>
      {/each}
      <div class="flex items-end gap-2">
        <Input
          class="w-40"
          label={m.admin_grid_slug_label()}
          maxlength="16"
          bind:value={newFormationSlug}
        />
        <Input
          class="min-w-0 flex-1"
          label={m.admin_grid_name_label()}
          maxlength="64"
          bind:value={newFormationLabel}
        />
        <Button
          variant="primary"
          disabled={busy || !newFormationSlug.trim() || !newFormationLabel.trim()}
          onclick={addFormation}
        >
          {m.admin_grid_add_formation()}
        </Button>
      </div>
    </fieldset>

    <section class="space-y-2" aria-label={m.admin_grid_journal_title()}>
      <h3 class="text-text-main text-sm font-bold">{m.admin_grid_journal_title()}</h3>
      {#if overview.journal.length === 0}
        <p class="text-text-muted text-sm">{m.admin_grid_journal_empty()}</p>
      {:else}
        <ul class="space-y-1 text-sm">
          {#each overview.journal as line (line.id)}
            <li class="text-text-main" data-testid="grid-journal-line">
              <span class="text-text-muted text-xs">{exactDate(line.at)}</span>
              {journalText(line)}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
</section>
