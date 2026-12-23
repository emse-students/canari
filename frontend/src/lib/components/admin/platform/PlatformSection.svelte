<script lang="ts" module>
  import type { PlatformConfig, PlatformFieldKey } from '$lib/admin/platformConfig';

  /**
   * The form values of a section's owned fields, as its inputs edit them. Typed as the whole config
   * (the message as text, never null) so an input binds straight to its field; only the OWNED keys are
   * ever filled, and only those are ever read by the diff.
   */
  export type PlatformDraft = {
    [K in PlatformFieldKey]: K extends 'maintenanceMessage' ? string : PlatformConfig[K];
  };
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { Save } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import PlatformConfigJournal from '$lib/components/admin/PlatformConfigJournal.svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import { changedOwnedFields } from '$lib/admin/platformConfig';
  import { platformConfirmation } from '$lib/admin/platformConfirmations';
  import {
    loadPlatformConfig,
    platformConfigState,
    savePlatformFields,
  } from '$lib/admin/platformConfig.svelte';

  /**
   * ONE SETTINGS SECTION OF THE PLATFORM PAGE: it loads the config, seeds a draft of the fields it
   * OWNS, and saves only those, only when they changed, behind the one-sentence confirmation of
   * `platformConfirmation`. The last three journal lines about those fields sit above the button.
   */
  interface Props {
    title: string;
    /** The fields this section owns: the only ones its save may send. */
    owned: readonly PlatformFieldKey[];
    children: Snippet<[PlatformDraft]>;
    /** Drawn under the inputs, above the messages (the provider's release button). */
    extra?: Snippet;
    /** Where the strip's "see everything" link leads. */
    journalHref: string;
  }

  let { title, owned, children, extra, journalHref }: Props = $props();

  const config = $derived(platformConfigState.config);
  let draft = $state<PlatformDraft>({} as PlatformDraft);
  let saving = $state(false);
  let error = $state<string | null>(null);
  let saved = $state('');

  // The draft follows the server's last word: a load or a save replaces it, as the old page did.
  $effect(() => {
    const c = config;
    if (!c) return;
    const next: Record<string, unknown> = {};
    for (const key of owned) next[key] = key === 'maintenanceMessage' ? (c[key] ?? '') : c[key];
    draft = next as PlatformDraft;
  });

  onMount(() => {
    void loadPlatformConfig();
  });

  async function save() {
    const snapshot = config;
    if (!snapshot) {
      error = m.admin_platform_save_needs_load();
      Log.d('admin.platform.section save refused: no config loaded');
      return;
    }
    const changed = changedOwnedFields(snapshot, draft, owned);
    if (Object.keys(changed).length === 0) {
      saved = m.admin_platform_nothing_to_save();
      return;
    }
    const sentence = platformConfirmation(changed, snapshot);
    if (sentence && !(await showConfirm(sentence, { danger: true }))) {
      Log.d('admin.platform.section save cancelled at the confirmation');
      return;
    }
    saving = true;
    error = null;
    saved = '';
    const outcome = await savePlatformFields(changed);
    saving = false;
    if (outcome === 'saved') saved = m.admin_platform_saved_label();
    else if (outcome === 'release_incomplete') error = m.admin_platform_release_incomplete();
    else error = m.admin_platform_save_error();
  }
</script>

<section class="space-y-5">
  <h2 class="text-text-main text-lg font-bold">{title}</h2>

  {#if platformConfigState.loading && !config}
    <div class="flex justify-center py-16">
      <div
        class="border-accent-icon h-8 w-8 animate-spin rounded-full border-4 border-t-transparent"
      ></div>
    </div>
  {:else if !config}
    <div class="space-y-2">
      <p class="text-red-err text-sm" role="alert">{m.admin_platform_load_error()}</p>
      <Button requiresServer variant="secondary" onclick={() => void loadPlatformConfig()}>
        {m.common_reload_button()}
      </Button>
    </div>
  {:else}
    <form
      class="border-cn-border bg-cn-surface space-y-5 rounded-2xl border p-5"
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {@render children(draft)}
      {@render extra?.()}

      {#if error}
        <p class="text-red-err text-sm" role="alert">{error}</p>
      {/if}
      {#if saved}
        <p class="text-green-ok text-sm" role="status">{saved}</p>
      {/if}

      <PlatformConfigJournal
        revision={platformConfigState.revision}
        fields={owned}
        limit={3}
        allHref={journalHref}
      />

      <div class="flex flex-wrap gap-2">
        <Button requiresServer type="submit" disabled={saving}>
          <Save size={16} />
          {saving ? m.common_saving_label() : m.common_save_button()}
        </Button>
      </div>
    </form>
  {/if}
</section>
