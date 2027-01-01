<script lang="ts">
  /**
   * ONE PERSON, FOR A PLATFORM ADMINISTRATOR (S4, v1, owner decisions of 2026-12-06), in the five
   * tabs of decision 1 (S7, `?tab=`): Profil (the history of edits), Acces (the admin flag),
   * Corrections (this person's requests), Alumni (the duplicates that touch the account, with the
   * Alumni e-mail and last sign-in) and Moderation (the account restriction).
   *
   * Built on the public profile read, the server-searched admin list (asked for this one id, it
   * carries the admin flag), the edit form's write and the profile change history (S5: which fields
   * changed and who changed them, never the values). CHARTER PRINCIPLE 1: this page shows what a profile
   * already shows and the one flag an administrator holds - never a message, a block, a follow, a
   * session, an address or a sign-in time. The server guards every endpoint (global admin only);
   * the check below is the courtesy of not drawing a page that would only answer 403.
   */
  import { onMount, untrack, type ComponentProps } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { internalPath } from '$lib/utils/internalPath';
  import {
    Copy,
    Eye,
    ExternalLink,
    GraduationCap,
    ShieldCheck,
    ShieldAlert,
    User,
    UserPen,
  } from '@lucide/svelte';
  import ProfileHeader from '$lib/components/profile/ProfileHeader.svelte';
  import ProfileSummaryLine from '$lib/components/profile/ProfileSummaryLine.svelte';
  import ProfileEditForm from '$lib/components/profile/ProfileEditForm.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import CorrectionsQueue from '$lib/components/admin/people/CorrectionsQueue.svelte';
  import AlumniDuplicatesQueue from '$lib/components/admin/people/AlumniDuplicatesQueue.svelte';
  import PersonModerationTab from '$lib/components/admin/people/PersonModerationTab.svelte';
  import { parsePersonTab, personTabQuery, type PersonTab } from '$lib/admin/peopleViews';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { coreUrl } from '$lib/utils/apiUrl';
  import { copyId } from '$lib/utils/copyId';
  import { isGlobalAdmin, getSavedUserId } from '$lib/stores/user';
  import {
    changeAdminFlag,
    fetchAdminPeople,
    fetchPersonNames,
    fetchProfileChanges,
    journalPersonName,
    type ProfileChangeRow,
  } from '$lib/admin/adminFlag';
  import { exactDate } from '$lib/utils/time';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  type Person = ComponentProps<typeof ProfileEditForm>['person'];

  const id = $derived(page.params.id ?? '');
  let person = $state<Person | null>(null);
  let isAdmin = $state(false);
  let loading = $state(true);
  let error = $state('');
  let saving = $state(false);
  let editing = $state(false);

  let changes = $state<ProfileChangeRow[]>([]);
  let changesNext = $state<string | null>(null);
  let changesError = $state(false);
  let changesMoreBusy = $state(false);
  let names = $state<{ id: string; displayName: string | null }[]>([]);
  let namesFailed = $state(false);

  const tab = $derived(parsePersonTab(page.url.searchParams.get('tab')));
  const tabItems = $derived([
    { key: 'profile' as const, label: m.admin_person_tab_profile(), icon: User },
    { key: 'rights' as const, label: m.admin_person_tab_rights(), icon: ShieldCheck },
    { key: 'corrections' as const, label: m.admin_person_tab_corrections(), icon: UserPen },
    { key: 'alumni' as const, label: m.admin_person_tab_alumni(), icon: GraduationCap },
    { key: 'moderation' as const, label: m.admin_person_tab_moderation(), icon: ShieldAlert },
  ]);

  /** A tab is an address: the change replaces the history entry, so Back leaves the person. */
  function selectTab(next: PersonTab) {
    Log.d(`admin.person tab -> ${next}`);
    void goto(
      resolve(internalPath(`/admin/people/${encodeURIComponent(id)}${personTabQuery(next)}`)),
      { replace: true, reset: false }
    );
  }

  const own = $derived(id === getSavedUserId());
  const name = $derived(person?.displayName?.trim() || id);

  /** Set once the admin check passed; the load below waits for it. */
  let allowed = $state(false);

  /** Forgets the previous person: going from A to B must never draw A's data under B's name. */
  function reset() {
    person = null;
    isAdmin = false;
    error = '';
    changes = [];
    changesNext = null;
    changesError = false;
    changesMoreBusy = false;
    names = [];
    namesFailed = false;
    editing = false;
    saving = false;
  }

  async function load() {
    const asked = id;
    Log.d(`admin.person load id=${id.slice(0, 8)}`);
    loading = true;
    error = '';
    try {
      const [profileRes, flagPage] = await Promise.all([
        apiFetch(`${coreUrl()}/api/users/${encodeURIComponent(id)}`),
        fetchAdminPeople({ q: id }),
      ]);
      if (asked !== id) {
        Log.d('admin.person load dropped: the page moved to another person');
        return;
      }
      if (profileRes.status === 404) {
        Log.d('admin.person not found');
        error = m.admin_person_not_found();
        return;
      }
      if (!profileRes.ok) throw new Error(`profile=${profileRes.status}`);
      const body = (await profileRes.json()) as Person;
      if (asked !== id) return;
      person = body;
      isAdmin = flagPage.rows.find((u) => u.id === id)?.admin ?? false;
    } catch (e) {
      Log.d('admin.person load failed', e);
      if (asked === id) error = m.admin_person_loading_error();
    } finally {
      if (asked === id) loading = false;
    }
  }

  /** Names for the actors of the history rows shown; a failure logs and leaves them unnamed. */
  async function resolveNames(rows: ProfileChangeRow[]) {
    const known = new Set(names.map((n) => n.id));
    const missing = rows.map((r) => r.actorId).filter((a) => !known.has(a));
    if (missing.length === 0) return;
    const asked = id;
    const found = await fetchPersonNames(missing);
    if (asked !== id) return;
    names = [...names, ...found.names];
    namesFailed = found.failed;
  }

  /** The newest page of the profile history, replacing what is shown. */
  async function loadChanges() {
    const asked = id;
    try {
      const page = await fetchProfileChanges(id);
      if (asked !== id) return;
      changes = page.rows;
      changesNext = page.next;
      changesError = false;
      await resolveNames(page.rows);
    } catch (e) {
      Log.d('admin.person changes failed', e);
      changesError = true;
    }
  }

  /** The next older page, appended. */
  async function loadMoreChanges() {
    if (!changesNext || changesMoreBusy) return;
    changesMoreBusy = true;
    const asked = id;
    try {
      const page = await fetchProfileChanges(id, changesNext);
      if (asked !== id) return;
      changes = [...changes, ...page.rows];
      changesNext = page.next;
      await resolveNames(page.rows);
    } catch (e) {
      Log.d('admin.person changes more failed', e);
      changesError = true;
    } finally {
      changesMoreBusy = false;
    }
  }

  /** The fields of a history row, as the words a person reads, in the order the server names them. */
  function fieldsText(fields: string[]): string {
    const label: Record<string, () => string> = {
      firstName: m.admin_person_field_first_name,
      lastName: m.admin_person_field_last_name,
      campus: m.admin_person_field_campus,
      cursus: m.admin_person_field_cursus,
      posts: m.admin_person_field_posts,
    };
    return fields.map((f) => label[f]?.() ?? f).join(', ');
  }

  /** The switch was flipped to `grant`: ask, write, and put the switch back unless it was written. */
  async function toggleAdmin(grant: boolean) {
    saving = true;
    try {
      const outcome = await changeAdminFlag({ targetId: id, name, grant });
      Log.d(`admin.person flag outcome=${outcome}`);
      if (outcome === 'done') isAdmin = grant;
      else isAdmin = !grant;
    } finally {
      saving = false;
    }
  }

  onMount(() => {
    if (!isGlobalAdmin()) {
      Log.d('admin.person refused: not a global admin');
      goto(resolve('/'));
      return;
    }
    allowed = true;
  });

  /** The page is KEYED ON THE ID: a new id (A to B in the same component) resets and reads again. */
  $effect(() => {
    if (!allowed) return;
    void id;
    untrack(() => {
      reset();
      void load().then(() => (person ? loadChanges() : undefined));
    });
  });
</script>

<div class="space-y-6">
  {#if loading}
    <div class="text-text-muted text-sm">{m.common_loading_label()}</div>
  {:else if error}
    <div
      class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-4 text-sm"
      data-testid="admin-person-error"
    >
      {error}
    </div>
  {:else if person}
    {const p = $derived(person)}
    <section data-testid="admin-person-profile">
      <ProfileHeader userId={p.id} {name}>
        {#snippet details()}
          <ProfileSummaryLine userId={p.id} profile={p} />
          <Button
            variant="ghost"
            class="text-2xs min-h-0 gap-1 px-0 font-mono"
            onclick={() => void copyId(p.id)}
            title={m.admin_copy_id_label()}
          >
            {p.id.slice(0, 8)}…
            <Copy size={10} />
          </Button>
        {/snippet}
        {#snippet actions()}
          <Button
            requiresServer
            variant="secondary"
            class="min-h-11"
            onclick={() => (editing = true)}
          >
            <UserPen size={16} class="shrink-0" />
            <span class="whitespace-nowrap">{m.admin_person_edit_profile_label()}</span>
          </Button>
          <a
            href={resolve('/profile/[id]', { id: encodeURIComponent(p.id) })}
            class="text-accent-text inline-flex min-h-11 items-center gap-1 text-sm font-semibold hover:underline"
          >
            <ExternalLink size={14} class="shrink-0" />
            {m.admin_person_open_public_label()}
          </a>
          <a
            href={resolve('/admin/people/[id]/view-as', { id: encodeURIComponent(p.id) })}
            class="text-accent-text inline-flex min-h-11 items-center gap-1 text-sm font-semibold hover:underline"
            data-testid="admin-person-view-as"
          >
            <Eye size={14} class="shrink-0" />
            {m.admin_viewas_open()}
          </a>
        {/snippet}
      </ProfileHeader>
    </section>

    <SegmentedControl
      items={tabItems}
      value={tab}
      onSelect={selectTab}
      label={m.admin_person_tabs_label()}
      tone="yellow"
      idPrefix="admin-person-"
    />

    {#key id}
      {#if tab === 'rights'}
        <section class="space-y-3" data-testid="admin-person-rights">
          <h2 class="text-text-main text-sm font-bold">{m.admin_person_rights_title()}</h2>
          <div
            class="bg-cn-surface flex items-center justify-between gap-3 rounded-2xl border border-black/5 px-4 py-3 shadow-sm dark:border-white/10"
          >
            <p class="text-text-muted min-w-0 text-sm">
              {own ? m.admin_person_rights_self_hint() : m.admin_person_rights_admin_hint()}
            </p>
            <Toggle
              bind:checked={isAdmin}
              label={m.admin_person_rights_admin_label()}
              disabled={own}
              busy={saving}
              onchange={(checked) => void toggleAdmin(checked)}
            />
          </div>
        </section>
      {:else if tab === 'corrections'}
        <section class="space-y-3" data-testid="admin-person-corrections">
          <h2 class="text-text-main text-sm font-bold">{m.admin_person_corrections_title()}</h2>
          <CorrectionsQueue userId={id} />
        </section>
      {:else if tab === 'alumni'}
        <section class="space-y-3" data-testid="admin-person-alumni">
          <h2 class="text-text-main text-sm font-bold">{m.admin_person_alumni_title()}</h2>
          <p class="text-text-muted text-sm">{m.admin_person_alumni_hint()}</p>
          <AlumniDuplicatesQueue userId={id} />
        </section>
      {:else if tab === 'moderation'}
        <PersonModerationTab userId={id} {name} />
      {:else}
        <section class="space-y-2" data-testid="admin-person-changes">
          <h2 class="text-text-main text-sm font-bold">{m.admin_person_changes_title()}</h2>
          {#if changesError}
            <p class="text-red-err text-sm">{m.admin_person_changes_load_error()}</p>
          {:else if changes.length === 0}
            <p class="text-text-muted text-sm">{m.admin_person_changes_empty()}</p>
          {:else}
            <ul class="space-y-1">
              {#each changes as row (row.id)}
                <li class="text-text-main text-sm" data-testid="admin-person-change-row">
                  {m.admin_person_changes_line({
                    actor: journalPersonName(row.actorId, names, namesFailed),
                    fields: fieldsText(row.fields),
                  })}
                  <span class="text-text-muted text-xs">· {exactDate(row.at)}</span>
                </li>
              {/each}
            </ul>
            {#if changesNext}
              <Button
                requiresServer
                variant="secondary"
                onclick={loadMoreChanges}
                loading={changesMoreBusy}
              >
                {m.admin_person_changes_more()}
              </Button>
            {/if}
          {/if}
        </section>
      {/if}
    {/key}
  {/if}
</div>

{#if editing && person}
  <ProfileEditForm
    {person}
    onClose={() => (editing = false)}
    onSaved={() => {
      editing = false;
      void load().then(loadChanges);
    }}
  />
{/if}
