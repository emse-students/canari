<script lang="ts">
  import { ShieldPlus } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import UserAutocomplete from '$lib/components/shared/UserAutocomplete.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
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
  let root = $state<{ id: string; displayName: string | null } | null>(null);
  /** The id the picker holds; empty until somebody is chosen. */
  let rootId = $state('');
  /** OFF by default: an administrator creates a real scheme, a demonstration is the exception. */
  let demonstration = $state(false);
  let busy = $state(false);
  let failure = $state('');
  let done = $state('');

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
      rootId = '';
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
    <div class="flex-1">
      <h3 class="text-text-main text-sm font-bold">{m.admin_vss_title()}</h3>
    </div>
    <InfoTip label={m.admin_vss_title()} text={m.admin_vss_desc()} />
  </header>
  <form class="space-y-4" onsubmit={create}>
    <Input bind:value={name} label={m.admin_vss_name()} maxlength={100} required />
    <div class="space-y-1">
      <label class="text-text-main text-sm font-medium" for="vss-root">{m.admin_vss_root()}</label>
      <UserAutocomplete
        inputId="vss-root"
        value={rootId}
        onValueChange={(v) => {
          rootId = v;
          if (!v) root = null;
        }}
        onSelect={(user) => (root = user)}
      />
    </div>
    <div class="flex items-center gap-1">
      <Toggle
        checked={demonstration}
        label={m.admin_vss_demonstration()}
        onchange={(checked) => (demonstration = checked)}
      />
      <InfoTip label={m.admin_vss_demonstration()} text={m.admin_vss_demonstration_hint()} />
    </div>
    {#if failure}<p class="text-sm text-red-500" role="alert">{failure}</p>{/if}
    {#if done}<p class="text-green-ok text-sm" role="status">{done}</p>{/if}
    <Button requiresServer type="submit" loading={busy} disabled={!root || !name.trim()}>
      {m.admin_vss_create()}
    </Button>
  </form>
</section>
