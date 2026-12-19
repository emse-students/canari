<script lang="ts">
  import { ShieldPlus } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { searchUsers } from '$lib/stores/user';
  import { ApiRefusalError } from '$lib/utils/apiRefusalError';
  import { Log } from '$lib/utils/Log';
  import { createScheme } from '$lib/vss/referent/api';

  /**
   * AN ADMINISTRATOR CREATES A REPORTING SCHEME, in public: every depositor sees who created it and
   * who its root is. The administrator gets nothing else - no dossier, no seat in the team - and
   * cannot change the root afterwards; the root opens the scheme from their phone
   * (docs/wiki/vss-reporting.md, "Dispositifs").
   */
  let name = $state('');
  let query = $state('');
  let found = $state<Array<{ id: string; displayName: string | null }>>([]);
  let root = $state<{ id: string; displayName: string | null } | null>(null);
  let demonstration = $state(true);
  let busy = $state(false);
  let failure = $state('');
  let done = $state('');

  async function search(): Promise<void> {
    found = await searchUsers(query);
  }

  async function create(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!root || !name.trim()) return;
    const rootName = root.displayName ?? root.id.slice(0, 8);
    const sure = await showConfirm(m.admin_vss_confirm({ name: name.trim(), root: rootName }), {
      danger: !demonstration,
    });
    if (!sure) return;
    busy = true;
    failure = '';
    done = '';
    try {
      await createScheme({ name: name.trim(), root: root.id, demonstration });
      done = m.admin_vss_created({ root: rootName });
      name = '';
      root = null;
    } catch (e) {
      Log.d('VSS', 'the scheme was not created', e);
      failure =
        e instanceof ApiRefusalError && e.status === 404
          ? m.admin_vss_closed()
          : m.admin_vss_failed();
    } finally {
      busy = false;
    }
  }
</script>

<section class="border-cn-border space-y-5 rounded-2xl border bg-(--cn-surface) p-5">
  <header class="flex items-start gap-3">
    <div
      class="bg-accent/15 text-cn-dark flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
    >
      <ShieldPlus size={18} />
    </div>
    <div>
      <h3 class="text-text-main text-sm font-bold">{m.admin_vss_title()}</h3>
      <p class="text-text-muted mt-0.5 text-xs">{m.admin_vss_desc()}</p>
    </div>
  </header>
  <form class="space-y-4" onsubmit={create}>
    <Input bind:value={name} label={m.admin_vss_name()} maxlength={100} required />
    {#if root}
      <p class="text-text-main text-sm">
        {m.admin_vss_root_chosen({ name: root.displayName ?? root.id.slice(0, 8) })}
      </p>
      <Button variant="ghost" onclick={() => (root = null)}>{m.admin_vss_root_change()}</Button>
    {:else}
      <div class="flex items-end gap-2">
        <Input bind:value={query} label={m.admin_vss_root()} class="flex-1" />
        <Button variant="secondary" onclick={() => void search()}>{m.admin_vss_search()}</Button>
      </div>
      <ul class="space-y-1">
        {#each found as user (user.id)}
          <li>
            <Button variant="ghost" onclick={() => (root = user)}>
              {user.displayName ?? user.id.slice(0, 8)}
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
    <Toggle
      checked={demonstration}
      label={m.admin_vss_demonstration()}
      hint={m.admin_vss_demonstration_hint()}
      onchange={(checked) => (demonstration = checked)}
    />
    {#if failure}<p class="text-sm text-red-500" role="alert">{failure}</p>{/if}
    {#if done}<p class="text-green-ok text-sm" role="status">{done}</p>{/if}
    <Button requiresServer type="submit" loading={busy} disabled={!root || !name.trim()}>
      {m.admin_vss_create()}
    </Button>
  </form>
</section>
