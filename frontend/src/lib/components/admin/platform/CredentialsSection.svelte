<script lang="ts">
  import { onMount } from 'svelte';
  import { KeyRound, RefreshCw, ShieldAlert } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import {
    LydiaCredentialRefused,
    checkLydiaCredentials,
    fetchLydiaCredentials,
    describeLydiaEvent,
    filterLydiaBusinesses,
    isLydiaCredentialRefused,
    lydiaCredentialRefusalMessage,
    lydiaRefusedCount,
    saveLydiaBusinessKey,
    saveLydiaProviderCredential,
    type LydiaBusinessKeyStatus,
    type LydiaCheckResult,
    type LydiaCredentialsOverview,
    type LydiaProviderCredentialStatus,
  } from '$lib/admin/lydiaCredentials';

  /**
   * Every Lydia credential of the platform on the admin page: the two Provider tokens and the key of
   * each association's Lydia account. A stored secret is never shown again (only its last 4
   * characters), and a pasted value is checked before it is taken. Associations paste nothing:
   * the platform admins hold them all. No pasted value is ever logged.
   */

  let overview = $state<LydiaCredentialsOverview | null>(null);
  let loadError = $state(false);
  let checking = $state(false);
  let checkError = $state(false);
  let filter = $state('');
  /** What is typed, by row id (`provider:public`, `business:<vendorToken>`); never prefilled. */
  let drafts = $state<Record<string, string>>({});
  /** The row being saved, the last refusal sentence and the last success, by row id. */
  let saving = $state<string | null>(null);
  let errors = $state<Record<string, string>>({});
  let savedRow = $state<string | null>(null);
  /** The business row whose replace field is open. */
  let openRow = $state<string | null>(null);

  const refusedCount = $derived(overview ? lydiaRefusedCount(overview) : 0);
  const rows = $derived(overview ? filterLydiaBusinesses(overview.businesses, filter) : []);

  async function load() {
    Log.d('admin.lydiaCred', 'loading the overview');
    loadError = false;
    try {
      overview = await fetchLydiaCredentials();
    } catch (e) {
      Log.w('admin.lydiaCred', 'the overview could not be loaded', e);
      loadError = true;
    }
  }

  async function checkAll() {
    checking = true;
    checkError = false;
    try {
      overview = await checkLydiaCredentials();
    } catch (e) {
      Log.w('admin.lydiaCred', 'the global check failed', e);
      checkError = true;
    } finally {
      checking = false;
    }
  }

  /** Sends the typed value of `id` through `send`; a refusal keeps the old value and says so. */
  async function replace<T>(
    id: string,
    send: (value: string) => Promise<T>,
    apply: (t: T) => void
  ) {
    const value = (drafts[id] ?? '').trim();
    saving = id;
    savedRow = null;
    errors[id] = '';
    try {
      apply(await send(value));
      drafts[id] = '';
      savedRow = id;
      if (openRow === id) openRow = null;
    } catch (e) {
      if (e instanceof LydiaCredentialRefused) {
        errors[id] = lydiaCredentialRefusalMessage(e.reason);
      } else {
        Log.w('admin.lydiaCred', `the replacement of ${id.split(':')[0]} failed`, e);
        errors[id] = lydiaCredentialRefusalMessage(null);
      }
    } finally {
      saving = null;
    }
  }

  function replaceProvider(kind: 'public' | 'private') {
    void replace(
      `provider:${kind}`,
      (v) => saveLydiaProviderCredential(kind, v),
      (status) => {
        if (overview) overview.provider[kind] = status;
      }
    );
  }

  function replaceBusiness(row: LydiaBusinessKeyStatus) {
    void replace(
      `business:${row.vendorToken}`,
      (v) => saveLydiaBusinessKey(row.vendorToken, v),
      (status) => {
        if (overview) {
          overview.businesses = overview.businesses.map((b) =>
            b.vendorToken === row.vendorToken ? status : b
          );
        }
      }
    );
  }

  const date = (iso: string) => new Date(iso).toLocaleString(intlLocale());

  const ROLE_LABELS = {
    active: m.admin_lydia_cred_role_active,
    pending: m.admin_lydia_cred_role_pending,
    retired: m.admin_lydia_cred_role_retired,
  } as const;

  onMount(() => {
    void load();
  });
</script>

{#snippet checkLine(result: LydiaCheckResult | null, at: string | null, verifiable: boolean)}
  {#if !verifiable}
    <span class="text-text-muted">{m.admin_lydia_cred_unverifiable()}</span>
  {:else if result === 'refused'}
    <span class="text-red-err font-semibold">
      {m.admin_lydia_cred_check_refused({ date: at ? date(at) : '' })}
    </span>
  {:else if result === 'ok' && at}
    <span class="text-green-ok">{m.admin_lydia_cred_check_ok({ date: date(at) })}</span>
  {:else}
    <span class="text-text-muted">{m.admin_lydia_cred_check_never()}</span>
  {/if}
{/snippet}

{#snippet changedLine(at: string | null, by: string | null)}
  {#if at}
    <span class="text-text-muted">
      {by
        ? m.admin_lydia_cred_changed({ date: date(at), name: by })
        : m.admin_lydia_cred_changed_anon({ date: date(at) })}
    </span>
  {/if}
{/snippet}

{#snippet replaceField(id: string, label: string, onreplace: () => void, buttonLabel: string)}
  <form
    class="flex flex-wrap items-end gap-2"
    onsubmit={(e) => {
      e.preventDefault();
      onreplace();
    }}
  >
    <Input
      class="min-w-48 flex-1"
      type="password"
      autocomplete="off"
      {label}
      bind:value={drafts[id]}
    />
    <Button
      type="submit"
      variant="secondary"
      disabled={saving !== null || !(drafts[id] ?? '').trim()}
    >
      {buttonLabel}
    </Button>
  </form>
  {#if errors[id]}
    <p class="text-red-err text-xs" role="alert">{errors[id]}</p>
  {:else if savedRow === id}
    <p class="text-green-ok text-xs" role="status">{m.admin_lydia_cred_saved()}</p>
  {/if}
{/snippet}

{#snippet providerRow(status: LydiaProviderCredentialStatus, label: string)}
  {const id = $derived(`provider:${status.kind}`)}
  {const refused = $derived(isLydiaCredentialRefused(status))}
  <div
    class="space-y-2 rounded-xl border p-3 {refused
      ? 'border-red-err bg-red-err/10'
      : 'border-cn-border'}"
    data-testid={id}
    data-refused={refused}
  >
    <p class="text-text-main flex items-center gap-1 text-sm font-semibold">
      {label}
      {#if !status.verifiable}
        <InfoTip
          label={m.admin_lydia_cred_private_info_label()}
          text={m.admin_lydia_cred_private_info()}
        />
      {/if}
    </p>
    <p class="space-x-2 text-xs">
      {#if status.set}
        <span class="text-text-main">
          {m.admin_lydia_cred_last4({ last4: status.last4 ?? '' })}
        </span>
        {@render changedLine(status.changedAt, status.changedByName)}
      {:else}
        <span class="text-text-muted">{m.admin_lydia_cred_not_set()}</span>
      {/if}
    </p>
    <p class="text-xs">
      {@render checkLine(status.lastCheckResult, status.lastCheckAt, status.verifiable)}
    </p>
    {@render replaceField(
      id,
      m.admin_lydia_cred_new_value(),
      () => replaceProvider(status.kind),
      m.admin_lydia_cred_replace()
    )}
  </div>
{/snippet}

<section class="border-cn-border space-y-5 rounded-2xl border bg-(--cn-surface) p-5">
  <header class="flex items-start gap-3">
    <span
      class="bg-accent/15 text-cn-dark flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
    >
      <KeyRound size={18} />
    </span>
    <div class="flex flex-1 items-center gap-1">
      <h3 class="text-text-main text-sm font-bold">{m.admin_lydia_cred_title()}</h3>
      <InfoTip label={m.admin_lydia_cred_info_label()} text={m.admin_lydia_cred_info()} />
    </div>
    {#if overview}
      <span
        class="text-2xs bg-accent/15 text-cn-dark rounded-full px-2 py-0.5 font-bold"
        data-testid="lydia-cred-env"
      >
        {overview.environment === 'production'
          ? m.admin_lydia_cred_env_production()
          : m.admin_lydia_cred_env_homologation()}
      </span>
    {/if}
  </header>

  {#if loadError}
    <p class="text-sm text-red-500" role="alert">{m.admin_lydia_cred_load_failed()}</p>
    <Button variant="secondary" onclick={() => void load()}>
      <RefreshCw size={16} />
      {m.common_reload_button()}
    </Button>
  {:else if overview}
    {#if refusedCount > 0}
      <p
        class="text-red-err bg-red-err/10 flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold"
        role="alert"
        data-testid="lydia-cred-banner"
      >
        <ShieldAlert size={16} />
        {m.admin_lydia_cred_refused_banner({ count: refusedCount })}
      </p>
    {/if}

    <div class="flex flex-wrap items-center gap-2">
      <Button variant="secondary" disabled={checking} onclick={() => void checkAll()}>
        <RefreshCw size={16} />
        {checking ? m.admin_lydia_cred_checking() : m.admin_lydia_cred_check_all()}
      </Button>
      {#if overview.checkTally}
        <span class="text-text-muted text-xs" data-testid="lydia-cred-tally">
          {m.admin_lydia_cred_check_tally({
            ok: overview.checkTally.ok,
            refused: overview.checkTally.refused,
            skipped: overview.checkTally.skipped,
            superseded: overview.checkTally.superseded,
          })}
        </span>
      {/if}
      {#if checkError}
        <span class="text-xs text-red-500" role="alert">{m.admin_lydia_cred_check_failed()}</span>
      {/if}
    </div>

    <div class="space-y-3">
      <h4 class="text-text-main text-sm font-bold">{m.admin_lydia_cred_provider_title()}</h4>
      {@render providerRow(overview.provider.public, m.admin_lydia_cred_public_label())}
      {@render providerRow(overview.provider.private, m.admin_lydia_cred_private_label())}
    </div>

    <div class="space-y-3">
      <h4 class="text-text-main text-sm font-bold">{m.admin_lydia_cred_businesses_title()}</h4>
      <Input
        type="search"
        autocomplete="off"
        label={m.admin_lydia_cred_filter()}
        bind:value={filter}
      />
      {#if rows.length === 0}
        <p class="text-text-muted text-xs">{m.admin_lydia_cred_no_match()}</p>
      {/if}
      <ul class="space-y-2">
        {#each rows as row (row.vendorToken)}
          {const id = $derived(`business:${row.vendorToken}`)}
          {const refused = $derived(isLydiaCredentialRefused(row))}
          <li
            class="space-y-2 rounded-xl border p-3 text-xs {refused
              ? 'border-red-err bg-red-err/10'
              : 'border-cn-border'}"
            data-testid="lydia-cred-business"
            data-refused={refused}
          >
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-text-main text-sm font-semibold">
                {row.associationName ?? m.admin_lydia_cred_deleted_association()}
              </span>
              <span class="text-2xs bg-accent/15 text-cn-dark rounded-full px-2 py-0.5 font-bold">
                {ROLE_LABELS[row.role]()}
              </span>
              <span class="text-text-muted">
                {row.origin === 'canari'
                  ? m.admin_lydia_cred_origin_canari()
                  : m.admin_lydia_cred_origin_historical()}
              </span>
            </div>
            <p class="space-x-2">
              {#if row.hasKey}
                <span class="text-text-main">
                  {m.admin_lydia_cred_last4({ last4: row.last4 ?? '' })}
                </span>
                {@render changedLine(row.changedAt, row.changedByName)}
              {:else}
                <span class="text-text-muted">{m.admin_lydia_cred_no_key()}</span>
              {/if}
            </p>
            {#if row.hasKey}
              <p>{@render checkLine(row.lastCheckResult, row.lastCheckAt, true)}</p>
            {/if}
            {#if refused}
              <p class="text-red-err font-semibold">{m.admin_lydia_cred_refused_row()}</p>
            {/if}
            {#if row.events.length > 0}
              <details class="text-text-muted" data-testid="lydia-cred-journal">
                <summary class="cursor-pointer font-semibold">
                  {m.admin_lydia_cred_journal()}
                </summary>
                <ul class="mt-1 space-y-0.5">
                  {#each row.events as event, i (i)}
                    <li>
                      <span class="text-text-main">{date(event.at)}</span>
                      {describeLydiaEvent(event)}
                    </li>
                  {/each}
                </ul>
              </details>
            {/if}
            {#if openRow === id}
              {@render replaceField(
                id,
                m.admin_lydia_cred_new_value(),
                () => replaceBusiness(row),
                m.admin_lydia_cred_replace()
              )}
            {:else}
              <Button
                variant="secondary"
                size="compact"
                onclick={() => {
                  Log.d('admin.lydiaCred', 'opening a business replace field');
                  openRow = id;
                  errors[id] = '';
                }}
              >
                {m.admin_lydia_cred_replace_key()}
              </Button>
              {#if savedRow === id}
                <p class="text-green-ok text-xs" role="status">{m.admin_lydia_cred_saved()}</p>
              {/if}
            {/if}
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</section>
