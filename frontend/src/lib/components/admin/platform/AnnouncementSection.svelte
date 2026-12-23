<script lang="ts">
  import { onMount } from 'svelte';
  import { Save, Trash2 } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { apiFetch } from '$lib/utils/apiFetch';
  import { coreUrl } from '$lib/utils/apiUrl';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  /** The one live announcement: shown once per account, to the clients inside the version range. */
  /** The live announcement as the server holds it, or null when none is published. */
  type ActiveAnnouncement = {
    id: string;
    titleFr: string;
    titleEn: string;
    bodyFr: string;
    bodyEn: string;
    minClientVersion: string | null;
    maxClientVersion: string | null;
    seenCount: number;
  };

  let { title }: { title: string } = $props();

  let announcement = $state<ActiveAnnouncement | null>(null);
  let announcementSaving = $state(false);
  let announcementError = $state<string | null>(null);
  let announcementSaved = $state('');

  let titleFr = $state('');
  let titleEn = $state('');
  let bodyFr = $state('');
  let bodyEn = $state('');
  let annMinVersion = $state('');
  let annMaxVersion = $state('');

  const announcementComplete = $derived(
    titleFr.trim() !== '' && titleEn.trim() !== '' && bodyFr.trim() !== '' && bodyEn.trim() !== ''
  );

  /** Loads the live announcement into the form, so publishing an edit starts from what is out. */
  async function loadAnnouncement() {
    announcementError = null;
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/platform/announcement`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Wrapped server-side so that "nothing published" is a body rather than no body at all.
      const data = ((await res.json()) as { announcement: ActiveAnnouncement | null }).announcement;
      announcement = data;
      titleFr = data?.titleFr ?? '';
      titleEn = data?.titleEn ?? '';
      bodyFr = data?.bodyFr ?? '';
      bodyEn = data?.bodyEn ?? '';
      annMinVersion = data?.minClientVersion ?? '';
      annMaxVersion = data?.maxClientVersion ?? '';
    } catch (e) {
      Log.d('admin.platform.loadAnnouncement failed', e);
      announcementError = m.admin_announcement_load_error();
    }
  }

  async function publishAnnouncement() {
    // Replacing is not an edit: the "seen" rows are keyed by announcement, so everyone sees the new
    // one, including the accounts that had already read the old. Said out loud before it happens.
    if (
      announcement &&
      !(await showConfirm(m.admin_announcement_replace_confirm(), {
        confirmLabel: m.admin_announcement_publish_button(),
      }))
    ) {
      return;
    }
    announcementSaving = true;
    announcementError = null;
    announcementSaved = '';
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/platform/announcement`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          titleFr: titleFr.trim(),
          titleEn: titleEn.trim(),
          bodyFr: bodyFr.trim(),
          bodyEn: bodyEn.trim(),
          minClientVersion: annMinVersion.trim(),
          maxClientVersion: annMaxVersion.trim(),
        }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `HTTP ${res.status}`);
      }
      announcement = (await res.json()) as ActiveAnnouncement;
      announcementSaved = m.admin_announcement_published_label();
    } catch (e) {
      Log.d('admin.platform.publishAnnouncement failed', e);
      announcementError = m.admin_announcement_save_error();
    } finally {
      announcementSaving = false;
    }
  }

  async function retireAnnouncement() {
    if (
      !(await showConfirm(m.admin_announcement_retire_confirm(), {
        danger: true,
        confirmLabel: m.admin_announcement_retire_button(),
      }))
    ) {
      return;
    }
    announcementSaving = true;
    announcementError = null;
    announcementSaved = '';
    try {
      const res = await apiFetch(`${coreUrl()}/api/users/admin/platform/announcement`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      announcement = null;
      announcementSaved = m.admin_announcement_retired_label();
    } catch (e) {
      Log.d('admin.platform.retireAnnouncement failed', e);
      announcementError = m.admin_announcement_save_error();
    } finally {
      announcementSaving = false;
    }
  }

  onMount(() => {
    // The page's guard is sending a non-administrator away: no request for them.
    if (isGlobalAdmin()) void loadAnnouncement();
  });
</script>

<section class="space-y-5">
  <h2 class="text-text-main text-lg font-bold">{title}</h2>
  <form
    class="border-cn-border space-y-5 rounded-2xl border bg-(--cn-surface) p-5"
    onsubmit={(e) => {
      e.preventDefault();
      void publishAnnouncement();
    }}
  >
    <div class="flex items-center gap-1">
      <h3 class="text-text-main text-sm font-bold">{m.admin_announcement_section_title()}</h3>
      <InfoTip
        label={m.admin_announcement_section_title()}
        text={m.admin_announcement_section_desc()}
      />
    </div>

    <p class="text-text-muted text-xs">
      {#if announcement}
        <span class="text-text-main font-bold">{m.admin_announcement_active_label()}</span>
        - {m.admin_announcement_seen_count({ count: announcement.seenCount })}
      {:else}
        {m.admin_announcement_none_label()}
      {/if}
    </p>

    <div class="grid gap-4 sm:grid-cols-2">
      <div class="space-y-1.5">
        <label for="ann-title-fr" class="text-text-main text-sm font-bold">
          {m.admin_announcement_title_fr_label()}
        </label>
        <Input id="ann-title-fr" type="text" bind:value={titleFr} maxlength="200" />
      </div>
      <div class="space-y-1.5">
        <label for="ann-title-en" class="text-text-main text-sm font-bold">
          {m.admin_announcement_title_en_label()}
        </label>
        <Input id="ann-title-en" type="text" bind:value={titleEn} maxlength="200" />
      </div>
      <div class="space-y-1.5">
        <label for="ann-body-fr" class="text-text-main text-sm font-bold">
          {m.admin_announcement_body_fr_label()}
        </label>
        <textarea
          id="ann-body-fr"
          bind:value={bodyFr}
          rows="5"
          maxlength="4000"
          class="border-cn-border text-text-main w-full rounded-xl border bg-transparent px-3 py-2 text-sm focus:outline-none"
        ></textarea>
      </div>
      <div class="space-y-1.5">
        <label for="ann-body-en" class="text-text-main text-sm font-bold">
          {m.admin_announcement_body_en_label()}
        </label>
        <textarea
          id="ann-body-en"
          bind:value={bodyEn}
          rows="5"
          maxlength="4000"
          class="border-cn-border text-text-main w-full rounded-xl border bg-transparent px-3 py-2 text-sm focus:outline-none"
        ></textarea>
      </div>
    </div>
    <div class="flex items-center gap-1 text-xs">
      <span class="text-text-muted">{m.admin_announcement_languages_label()}</span>
      <InfoTip
        label={m.admin_announcement_languages_label()}
        text={m.admin_announcement_both_languages_hint()}
      />
    </div>

    <div class="grid gap-4 sm:grid-cols-2">
      <div class="space-y-1.5">
        <label for="ann-min-version" class="text-text-main text-sm font-bold">
          {m.admin_announcement_min_version_label()}
        </label>
        <Input
          id="ann-min-version"
          type="text"
          bind:value={annMinVersion}
          pattern="^(\d+\.\d+\.\d+)?$"
          placeholder="0.15.0"
          inputClass="font-mono"
        />
      </div>
      <div class="space-y-1.5">
        <label for="ann-max-version" class="text-text-main text-sm font-bold">
          {m.admin_announcement_max_version_label()}
        </label>
        <Input
          id="ann-max-version"
          type="text"
          bind:value={annMaxVersion}
          pattern="^(\d+\.\d+\.\d+)?$"
          placeholder="0.15.9"
          inputClass="font-mono"
        />
      </div>
    </div>
    <div class="flex items-center gap-1 text-xs">
      <span class="text-text-muted">{m.admin_announcement_audience_label()}</span>
      <InfoTip
        label={m.admin_announcement_audience_label()}
        text={m.admin_announcement_version_hint()}
      />
    </div>

    {#if announcementError}
      <p class="text-sm text-red-500" role="alert">{announcementError}</p>
    {/if}
    {#if announcementSaved}
      <p class="text-green-ok text-sm" role="status">{announcementSaved}</p>
    {/if}

    <div class="flex flex-wrap gap-2">
      <Button requiresServer type="submit" disabled={announcementSaving || !announcementComplete}>
        <Save size={16} />
        {announcementSaving ? m.common_saving_label() : m.admin_announcement_publish_button()}
      </Button>
      {#if announcement}
        <Button
          requiresServer
          variant="danger-outline"
          disabled={announcementSaving}
          onclick={() => void retireAnnouncement()}
        >
          <Trash2 size={16} />
          {m.admin_announcement_retire_button()}
        </Button>
      {/if}
    </div>
  </form>
</section>
