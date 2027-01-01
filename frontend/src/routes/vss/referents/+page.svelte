<script lang="ts">
  import { onMount } from 'svelte';
  import { ChevronRight, ScanLine } from '@lucide/svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import { dispositifHex } from '$lib/vss/engine';
  import { appendTeamEntry, listMySchemes, type MyScheme } from '$lib/vss/referent/api';
  import { writeGenesis } from '$lib/vss/referent/native';
  import { serverName, spaceFailure } from '$lib/vss/referent/wording';
  import { forgetRetiredSchemes } from '$lib/vss/referent/space.svelte';

  /**
   * THE SCHEMES THIS ACCOUNT SERVES, and those an administrator created naming it root: the root opens
   * one by signing its first entry from this phone.
   */
  let schemes = $state<MyScheme[] | null>(null);
  let failure = $state('');
  let opening = $state<string | null>(null);

  async function load(): Promise<void> {
    failure = '';
    try {
      schemes = await listMySchemes();
      void forgetRetiredSchemes(schemes.map((scheme) => scheme.id));
    } catch (e) {
      Log.d('VSS', 'the schemes served were not read', e);
      failure = spaceFailure(e);
    }
  }

  /** The root signs the first entry: the scheme exists from then on, with this phone in it. */
  async function openScheme(scheme: MyScheme): Promise<void> {
    // Everything the genesis signs is shown before it is signed: the server proposed all of it.
    const creator =
      (await serverName(scheme.creator)) ??
      m.vss_referent_unnamed({ ref: scheme.creator.slice(0, 6) });
    const message = m.vss_ref_open_confirm({
      name: scheme.name,
      mode: scheme.demonstration ? m.vss_ref_open_demonstration() : m.vss_ref_open_real(),
      creator,
    });
    const sure = await showConfirm(message, {
      confirmLabel: m.vss_ref_open_action(),
    });
    if (!sure) return;
    opening = scheme.id;
    failure = '';
    try {
      const entry = await writeGenesis(
        dispositifHex(scheme.id),
        scheme.name,
        scheme.demonstration,
        scheme.creator
      );
      await appendTeamEntry(scheme.id, entry);
      await goto(resolve('/vss/referents/[id]', { id: scheme.id }));
    } catch (e) {
      Log.d('VSS', 'the scheme was not opened', e);
      failure = spaceFailure(e);
      await load();
    } finally {
      opening = null;
    }
  }

  /**
   * THE NEUTRAL "NEW ACTIVITY" PUSH (owner, 2026-12-19): ONE push-only switch, off until turned on, drawn
   * here and nowhere in the general notification settings (`SWITCHED_ELSEWHERE_CATEGORIES`). Turning
   * it on asks the account's own stored set, like every other switch.
   */
  let activityFailed = $state(false);
  /** ON unless the account switched it off: a referent who never chose is told (owner, 2026-12-23). */
  const activityOn = $derived(notificationPreferences.isEnabled('referent_activity'));

  async function toggleActivity(): Promise<void> {
    activityFailed = false;
    const on = !notificationPreferences.isEnabled('referent_activity');
    Log.d('VSS', `the activity push is switched ${on ? 'on' : 'off'}`);
    const ok = await notificationPreferences.setEnabled('referent_activity', on);
    if (!ok) Log.d('VSS', 'the activity push switch was not saved');
    activityFailed = !ok;
  }

  onMount(() => {
    void load();
    void notificationPreferences.load();
  });
</script>

<PageContainer width="reading">
  <PageHeader title={m.vss_ref_title()} backHref="/" />
  {#if failure}<p class="text-red-err mb-4 text-sm" role="alert">{failure}</p>{/if}
  {#if schemes === null}
    {#if !failure}
      <p class="text-text-muted py-16 text-center text-sm" role="status">{m.common_loading()}</p>
    {/if}
  {:else if schemes.length === 0}
    <EmptyState title={m.vss_ref_none()} titleLevel="p" layout="inline" announce />
  {:else}
    <ul class="space-y-3">
      {#each schemes as scheme (scheme.id)}
        <li>
          {#if scheme.opened}
            <a
              href={resolve('/vss/referents/[id]', { id: scheme.id })}
              class="border-cn-border bg-cn-surface text-text-main flex items-center justify-between gap-3 rounded-2xl border p-5 font-bold"
            >
              {scheme.name}<ChevronRight size={18} class="text-text-muted shrink-0" />
            </a>
          {:else}
            <div class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-5">
              <p class="text-text-main font-bold">{scheme.name}</p>
              <p class="text-text-muted text-sm">{m.vss_ref_waiting_root()}</p>
              <Button loading={opening === scheme.id} onclick={() => void openScheme(scheme)}>
                {m.vss_ref_open_action()}
              </Button>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  <div class="mt-6" data-testid="vss-activity-switch">
    <div class="flex items-center gap-1">
      <div class="flex-1">
        <Toggle
          layout="row"
          checked={activityOn}
          label={m.vss_ref_activity_label()}
          onchange={() => void toggleActivity()}
        />
      </div>
      <InfoTip label={m.vss_ref_activity_label()} text={m.vss_ref_activity_hint()} />
    </div>
    {#if activityFailed}
      <p class="text-red-err mt-2 text-sm" role="alert">{m.vss_ref_activity_error()}</p>
    {/if}
  </div>
  <Button variant="secondary" class="mt-6" href={resolve('/vss/referents/join')}>
    <ScanLine size={16} class="mr-1.5" />{m.vss_ref_join()}
  </Button>
</PageContainer>
