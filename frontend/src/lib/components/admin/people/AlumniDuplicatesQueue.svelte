<script lang="ts">
  /**
   * The Alumni duplicates (D47): accounts an Alumni sign-in created that an existing account may be (a search by their name finds one, D55: the lead reading of 2026-11-27) - "Pas un doublon" closes one for good. Whose name and promo match an
   * existing account. "Rattacher" (D48) MARKS the duplicate - MiConnect moves its Alumni link onto
   * the existing account and deletes it at its next Alumni sign-in, and its Canari account is erased
   * after that merge - so the confirmation first NAMES what the duplicate holds in Canari, counted by
   * the services that hold it. THE ADMIN VERIFIES (D51): the duplicate shows what the Alumni base
   * holds (its e-mail, its `af_id`, the name it signed up with), the existing account its name, promo and
   * last MiConnect sign-in - a homonym is not the same person, and the Alumni e-mail is how to ask. The open merges (marked, or interrupted) are listed below, each cancellable, an
   * interrupted one resumable, with its mode and, for a manual one, its reason. "Rattacher à un autre
   * compte" (D55) attaches a duplicate to an account the admin searches for, with a written reason -
   * the only way for an Alumni account that matches nobody, listed apart. The completed merges show
   * what each sibling site did of them (D52-D54). A merge names its target by its Canari account, never
   * by a uuid (owner, 2026-12-06).
   *
   * Drawn by the people page's `?view=duplicates` (S6) and, filtered to one person, by the Alumni
   * identity tab (S7, `userId`). The caller owns the admin check; the server guards every endpoint.
   */
  import { onMount } from 'svelte';
  import { RefreshCw, Link2, RotateCcw, X, UserSearch, UserX } from '@lucide/svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import AlumniManualMerge from '$lib/components/admin/AlumniManualMerge.svelte';
  import { fetchPersonNames, journalPersonName } from '$lib/admin/adminFlag';
  import { Log } from '$lib/utils/Log';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { m } from '$lib/paraglide/messages';
  import { intlLocale } from '$lib/utils/intlLocale';
  import {
    alumniMergeErrorMessage,
    alumniSiteLine,
    cancelAlumniMerge,
    dismissAlumniDuplicate,
    fetchAlumniClosedMerges,
    fetchAlumniDuplicates,
    fetchAlumniHoldings,
    fetchAlumniOpenMerges,
    mergeAlumniDuplicate,
    type AlumniAccount,
    type AlumniClosedMerge,
    type AlumniDuplicate,
    type AlumniHoldings,
    type AlumniOpenMerge,
  } from '$lib/profile/alumniMerge';

  interface Props {
    /** Restricts the duplicates to those where this person's account is the duplicate or a candidate. */
    userId?: string;
  }

  let { userId }: Props = $props();

  /** The username prefix of an account an Alumni sign-in created: `alumni-<af_id>` (D46). */
  const ALUMNI_PREFIX = 'alumni-';

  let rows = $state<AlumniDuplicate[]>([]);
  let merges = $state<AlumniOpenMerge[]>([]);
  let closed = $state<AlumniClosedMerge[]>([]);
  /** The duplicate whose manual merge form is open, at most one. */
  let manualFor = $state<string | null>(null);
  let loading = $state(true);
  let error = $state('');
  let notice = $state('');
  let confirming = $state<{
    duplicate: AlumniAccount;
    target: AlumniAccount;
    held: AlumniHoldings;
    /** Set for a manual merge (D55): the admin's written reason. */
    reason?: string;
  } | null>(null);
  let busy = $state(false);
  /** The names of the merges' target accounts, resolved by Canari id (one batch per reading). */
  let names = $state<{ id: string; displayName: string | null }[]>([]);
  let namesFailed = $state(false);

  /** The one person's duplicates: the duplicate or one of its candidates is that account. */
  const scoped = (all: AlumniDuplicate[]): AlumniDuplicate[] =>
    userId
      ? all.filter(
          (r) =>
            r.duplicate.canariUserId === userId || r.targets.some((t) => t.canariUserId === userId)
        )
      : all;

  /** What a merge says of its target: a name when it has a Canari account, a plain label when not. */
  function targetLabel(userIdOfTarget: string | null | undefined): string {
    if (!userIdOfTarget) return m.alumni_merges_into_unknown();
    return m.alumni_merges_into({ name: journalPersonName(userIdOfTarget, names, namesFailed) });
  }

  async function load() {
    Log.d(`admin.alumni-duplicates load scoped=${userId ? 'person' : 'all'}`);
    loading = true;
    error = '';
    try {
      const [dups, open, done] = await Promise.all([
        fetchAlumniDuplicates(),
        fetchAlumniOpenMerges(),
        fetchAlumniClosedMerges(),
      ]);
      rows = scoped(dups);
      merges = userId ? [] : open;
      closed = userId ? [] : done;
      const ids = [...merges, ...closed].flatMap((x) => (x.targetUserId ? [x.targetUserId] : []));
      const found = await fetchPersonNames(ids);
      names = found.names;
      namesFailed = found.failed;
    } catch (err) {
      Log.d('admin.alumni-duplicates.load failed', err);
      error = alumniMergeErrorMessage(err);
    } finally {
      loading = false;
    }
  }

  /** The count of what the duplicate holds is read FIRST: no confirmation without it. */
  async function askMerge(duplicate: AlumniAccount, target: AlumniAccount, reason?: string) {
    error = '';
    notice = '';
    busy = true;
    try {
      confirming = { duplicate, target, reason, held: await fetchAlumniHoldings(duplicate.uuid) };
    } catch (err) {
      Log.d('admin.alumni-duplicates.holdings failed', err);
      error = alumniMergeErrorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function merge() {
    if (!confirming) return;
    busy = true;
    error = '';
    try {
      await mergeAlumniDuplicate(
        confirming.duplicate.uuid,
        confirming.target.uuid,
        confirming.reason
      );
      confirming = null;
      manualFor = null;
      notice = m.alumni_duplicates_done();
      await load();
    } catch (err) {
      Log.d('admin.alumni-duplicates.merge failed', err);
      error = alumniMergeErrorMessage(err);
      confirming = null;
    } finally {
      busy = false;
    }
  }

  /** "Reprendre" an interrupted merge: the same call, which resumes its open row. */
  async function resume(open: AlumniOpenMerge) {
    busy = true;
    error = '';
    notice = '';
    try {
      await mergeAlumniDuplicate(open.duplicateUuid, open.targetUuid);
      notice = m.alumni_merges_resumed();
      await load();
    } catch (err) {
      Log.d('admin.alumni-duplicates.resume failed', err);
      error = alumniMergeErrorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function cancel(open: AlumniOpenMerge) {
    busy = true;
    error = '';
    notice = '';
    try {
      await cancelAlumniMerge(open.duplicateUuid);
      notice = m.alumni_merges_cancelled();
      await load();
    } catch (err) {
      Log.d('admin.alumni-duplicates.cancel failed', err);
      error = alumniMergeErrorMessage(err);
    } finally {
      busy = false;
    }
  }

  /** "Pas un doublon": terminal for every admin, so it is asked before it is done. */
  async function dismiss(duplicate: AlumniAccount) {
    const ok = await showConfirm(m.alumni_duplicates_not_duplicate_confirm(), {
      danger: true,
      confirmLabel: m.alumni_duplicates_not_duplicate(),
    });
    Log.d('admin.alumni-duplicates.dismiss', { dup: duplicate.uuid.slice(0, 8), ok });
    if (!ok) return;
    busy = true;
    error = '';
    notice = '';
    try {
      await dismissAlumniDuplicate(duplicate.uuid);
      notice = m.alumni_duplicates_dismissed();
      await load();
    } catch (err) {
      Log.d('admin.alumni-duplicates.dismiss failed', err);
      error = alumniMergeErrorMessage(err);
    } finally {
      busy = false;
    }
  }

  const day = (iso: string) => new Date(iso).toLocaleDateString(intlLocale());

  const heldLines = (h: AlumniHoldings): string[] => [
    m.alumni_duplicates_held_posts({ count: h.personalPosts }),
    m.alumni_duplicates_held_associations({ count: h.associations }),
    m.alumni_duplicates_held_communities({ count: h.communities }),
    m.alumni_duplicates_held_forms({ count: h.formSubmissions }),
    m.alumni_duplicates_held_conversations({ count: h.conversations }),
  ];

  onMount(load);
</script>

{#snippet notDuplicate(duplicate: AlumniAccount)}
  <Button
    requiresServer
    size="compact"
    variant="secondary"
    disabled={busy}
    title={m.alumni_duplicates_not_duplicate_hint()}
    onclick={() => void dismiss(duplicate)}
  >
    <UserX size={14} />
    {m.alumni_duplicates_not_duplicate()}
  </Button>
{/snippet}

{#snippet manual(duplicate: AlumniAccount)}
  {#if manualFor === duplicate.uuid}
    <AlumniManualMerge
      {duplicate}
      disabled={busy}
      onSubmit={(target, reason) => void askMerge(duplicate, target, reason)}
    />
  {:else}
    <Button
      requiresServer
      size="compact"
      variant="secondary"
      disabled={busy}
      onclick={() => (manualFor = duplicate.uuid)}
    >
      <UserSearch size={14} />
      {m.admin_alumni_manual_open()}
    </Button>
  {/if}
{/snippet}

{#snippet account(a: AlumniAccount, label: string)}
  <div class="min-w-0">
    <p class="text-text-muted text-xs font-semibold">{label}</p>
    <p class="text-text-main truncate text-sm font-semibold">{a.name}</p>
    {#if a.username.startsWith(ALUMNI_PREFIX)}
      <p class="text-text-muted truncate text-xs">
        {m.alumni_duplicates_alumni_identity({
          afId: a.username.slice(ALUMNI_PREFIX.length),
          name: a.name,
        })}
      </p>
    {/if}
    <p class="text-text-muted truncate text-xs">
      {a.username} - {m.alumni_duplicates_promos({ promos: a.promos.join(', ') })}
      {#if !a.canariUserId}
        - {m.alumni_duplicates_no_canari()}
      {/if}
    </p>
    <p class="text-text-muted truncate text-xs">
      {a.email
        ? a.username.startsWith(ALUMNI_PREFIX)
          ? m.alumni_duplicates_alumni_email({ email: a.email })
          : m.alumni_duplicates_email({ email: a.email })
        : m.alumni_duplicates_no_email()}
      -
      {a.lastLogin
        ? m.alumni_duplicates_last_login({ date: day(a.lastLogin) })
        : m.alumni_duplicates_never_logged_in()}
    </p>
  </div>
{/snippet}

<div class="space-y-4" data-testid="admin-alumni-duplicates">
  <div class="flex items-center justify-between gap-2">
    <p class="text-text-muted text-sm">{m.alumni_duplicates_subtitle()}</p>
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
  <p class="text-text-muted text-sm">{m.alumni_duplicates_self_declared()}</p>
  {#if error}
    <div class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-4 text-sm">
      {error}
    </div>
  {/if}
  {#if notice}
    <div class="text-text-main rounded-xl border border-black/5 p-4 text-sm dark:border-white/10">
      {notice}
    </div>
  {/if}

  {#if loading}
    <div class="text-text-muted text-sm">{m.common_loading_label()}</div>
  {:else if rows.length === 0 && !error}
    <div class="text-text-muted text-sm">{m.alumni_duplicates_empty()}</div>
  {:else}
    <ul class="space-y-3">
      {#each rows as row (row.duplicate.uuid)}
        <li
          class="bg-cn-surface space-y-3 rounded-2xl border border-black/5 p-4 shadow-sm dark:border-white/10"
        >
          {@render account(row.duplicate, m.alumni_duplicates_duplicate_label())}
          {#each row.targets as target (target.uuid)}
            <div class="flex flex-wrap items-center justify-between gap-2">
              {@render account(target, m.alumni_duplicates_target_label())}
              <Button
                requiresServer
                size="compact"
                disabled={busy}
                onclick={() => void askMerge(row.duplicate, target)}
              >
                <Link2 size={14} />
                {m.alumni_duplicates_merge()}
              </Button>
            </div>
          {/each}
          <div class="flex flex-wrap gap-2">
            {@render manual(row.duplicate)}
            {@render notDuplicate(row.duplicate)}
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  {#if merges.length > 0}
    <h2 class="text-text-main pt-2 text-sm font-semibold">{m.alumni_merges_title()}</h2>
    <ul class="space-y-3">
      {#each merges as open (open.duplicateUuid)}
        <li
          class="bg-cn-surface flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-black/5 p-4 shadow-sm dark:border-white/10"
        >
          <div class="min-w-0">
            <p class="text-text-main truncate text-sm font-semibold">{open.duplicateUsername}</p>
            <p class="text-text-muted truncate text-xs">
              {open.status === 'marked' && open.markedAt
                ? m.alumni_merges_marked({ date: day(open.markedAt) })
                : m.alumni_merges_requested({ date: day(open.requestedAt) })}
            </p>
            <p class="text-text-muted truncate text-xs">
              {targetLabel(open.targetUserId)}
            </p>
            <p class="text-text-muted text-xs">
              {open.mode === 'manual'
                ? m.admin_alumni_mode_manual({ reason: open.reason ?? '' })
                : m.admin_alumni_mode_auto()}
            </p>
          </div>
          <div class="flex gap-2">
            {#if open.status === 'requested'}
              <Button
                requiresServer
                size="compact"
                disabled={busy}
                onclick={() => void resume(open)}
              >
                <RotateCcw size={14} />
                {m.alumni_merges_resume()}
              </Button>
            {/if}
            <Button
              requiresServer
              size="compact"
              variant="secondary"
              disabled={busy}
              onclick={() => void cancel(open)}
            >
              <X size={14} />
              {m.alumni_merges_cancel()}
            </Button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  {#if closed.length > 0}
    <h2 class="text-text-main pt-2 text-sm font-semibold">{m.admin_alumni_closed_title()}</h2>
    <ul class="space-y-3">
      {#each closed as done (done.id)}
        <li
          class="bg-cn-surface space-y-1 rounded-2xl border border-black/5 p-4 shadow-sm dark:border-white/10"
        >
          <p class="text-text-main truncate text-sm font-semibold">{done.duplicateUsername}</p>
          <p class="text-text-muted truncate text-xs">
            {done.completedBy === 'reconciler'
              ? m.admin_alumni_closed_by_reconciler({ date: day(done.completedAt) })
              : m.admin_alumni_closed_at({ date: day(done.completedAt) })}
          </p>
          <p class="text-text-muted truncate text-xs">
            {targetLabel(done.targetUserId)}
          </p>
          <p class="text-text-muted text-xs">
            {done.mode === 'manual'
              ? m.admin_alumni_mode_manual({ reason: done.reason ?? '' })
              : m.admin_alumni_mode_auto()}
          </p>
          {#if done.sites.length === 0}
            <p class="text-amber-warn-text text-xs">{m.admin_alumni_sites_none()}</p>
          {:else}
            <ul class="text-xs">
              {#each done.sites as site (site.site)}
                <li class={site.state === 'blocked' ? 'text-red-err' : 'text-text-muted'}>
                  {alumniSiteLine(site)}
                </li>
              {/each}
            </ul>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if confirming}
  <Modal open title={m.alumni_duplicates_confirm_title()} onClose={() => (confirming = null)}>
    <div class="space-y-4">
      {#if confirming.held.canariAccount}
        <p class="text-text-main text-sm">
          {m.alumni_duplicates_confirm_intro({ username: confirming.duplicate.username })}
        </p>
        <ul class="text-text-main list-disc space-y-1 pl-5 text-sm">
          {#each heldLines(confirming.held) as line (line)}
            <li>{line}</li>
          {/each}
        </ul>
      {:else}
        <p class="text-text-main text-sm">{m.alumni_duplicates_held_nothing()}</p>
      {/if}
      {#if confirming.reason !== undefined}
        <p class="text-text-main text-sm">
          {m.admin_alumni_manual_confirm({ name: confirming.target.name })}
        </p>
        <p class="text-text-muted text-sm whitespace-pre-wrap">{confirming.reason}</p>
      {/if}
      <p class="text-text-muted text-sm">{m.alumni_duplicates_confirm_relink()}</p>
      <div class="flex justify-end gap-2">
        <Button variant="secondary" onclick={() => (confirming = null)}>
          {m.common_cancel_button()}
        </Button>
        <Button requiresServer variant="danger" loading={busy} onclick={() => void merge()}>
          {m.alumni_duplicates_confirm_button()}
        </Button>
      </div>
    </div>
  </Modal>
{/if}
