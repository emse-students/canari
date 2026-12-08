<script lang="ts">
  /**
   * ONE PERSON, FOR A PLATFORM ADMINISTRATOR (S4, v1, owner decisions of 2026-12-06).
   *
   * Built on the endpoints that already exist: the public profile read, the admin list (which carries
   * the admin flag) and the edit form's write. CHARTER PRINCIPLE 1: this page shows what a profile
   * already shows and the one flag an administrator holds - never a message, a block, a follow, a
   * session, an address or a sign-in time. The server guards every endpoint (global admin only);
   * the check below is the courtesy of not drawing a page that would only answer 403.
   */
  import { onMount, type ComponentProps } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { Copy, ExternalLink, UserPen } from '@lucide/svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import ProfileHeader from '$lib/components/profile/ProfileHeader.svelte';
  import ProfileSummaryLine from '$lib/components/profile/ProfileSummaryLine.svelte';
  import ProfileEditForm from '$lib/components/profile/ProfileEditForm.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { coreUrl } from '$lib/utils/apiUrl';
  import { copyId } from '$lib/utils/copyId';
  import { isGlobalAdmin, getSavedUserId } from '$lib/stores/user';
  import { changeAdminFlag } from '$lib/admin/adminFlag';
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

  const own = $derived(id === getSavedUserId());
  const name = $derived(person?.displayName?.trim() || id);

  async function load() {
    Log.d(`admin.person load id=${id.slice(0, 8)}`);
    loading = true;
    error = '';
    try {
      const [profileRes, listRes] = await Promise.all([
        apiFetch(`${coreUrl()}/api/users/${encodeURIComponent(id)}`),
        apiFetch(`${coreUrl()}/api/users/admin/list`),
      ]);
      if (profileRes.status === 404) {
        Log.d('admin.person not found');
        error = m.admin_person_not_found();
        return;
      }
      if (!profileRes.ok || !listRes.ok) {
        throw new Error(`profile=${profileRes.status} list=${listRes.status}`);
      }
      person = (await profileRes.json()) as Person;
      const rows = (await listRes.json()) as { id: string; admin?: boolean }[];
      isAdmin = rows.find((u) => u.id === id)?.admin ?? false;
    } catch (e) {
      Log.d('admin.person load failed', e);
      error = m.admin_person_loading_error();
    } finally {
      loading = false;
    }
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

  onMount(async () => {
    if (!isGlobalAdmin()) {
      Log.d('admin.person refused: not a global admin');
      goto(resolve('/'));
      return;
    }
    await load();
  });
</script>

<PageHeader
  title={name}
  subtitle={m.admin_person_subtitle()}
  backHref="/admin/people"
  backLabel={m.admin_card_users_label()}
/>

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
    {@const p = person}
    <section class="space-y-4" data-testid="admin-person-profile">
      <h2 class="text-text-main text-sm font-bold">{m.admin_person_profile_title()}</h2>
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
          <Button variant="secondary" class="min-h-11" onclick={() => (editing = true)}>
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
        {/snippet}
      </ProfileHeader>
    </section>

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
  {/if}
</div>

{#if editing && person}
  <ProfileEditForm
    {person}
    onClose={() => (editing = false)}
    onSaved={() => {
      editing = false;
      void load();
    }}
  />
{/if}
