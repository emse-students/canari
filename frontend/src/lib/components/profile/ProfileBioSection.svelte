<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { Check, LoaderCircle, PenLine, UserRound } from '@lucide/svelte';
  import { fade, slide } from 'svelte/transition';
  import { Log } from '$lib/utils/Log';
  import type { UserProfile } from '$lib/stores/user';
  import { onBioSaved, owedBio, tapProfileBio } from '$lib/profile/profileBioWritesOwed';
  import { currentUserId } from '$lib/stores/userState.svelte';
  import { connectivity } from '$lib/stores/connectivity.svelte';
  import ProfileBioMarkdown from '$lib/components/profile/ProfileBioMarkdown.svelte';
  import MarkdownComposerField from '$lib/components/shared/MarkdownComposerField.svelte';
  import { trimComposerText } from '$lib/utils/markdown/composerText';
  import { m } from '$lib/paraglide/messages';
  import { showToast } from '$lib/stores/toast.svelte';
  import {
    clearLocalDraft,
    dropStaleLocalDraft,
    isDraftRecord,
    keepOrClearLocalDraft,
    loadLocalDraft,
  } from '$lib/utils/localDraft';
  import { onMount } from 'svelte';

  interface Props {
    profile: UserProfile;
    /** Hands the saved profile back to whoever owns it (the layout's model). */
    onSaved: (profile: UserProfile) => void;
  }

  let { profile, onSaved }: Props = $props();

  let editing = $state(false);
  let input = $state('');
  let saving = $state(false);
  let error = $state('');

  const BIO_DRAFT_KIND = 'profile-bio';

  // A bio typed and never saved (a failed save, a kill, no network) is kept on the device
  // (`$lib/utils/localDraft`, owner 2026-11-30) and opens again in the editor.
  // The server's answer to a bio write, whenever it comes (a replay after a kill included).
  onMount(() =>
    onBioSaved((saved) => {
      Log.d('profile.bio the server holds the owed bio');
      onSaved(saved);
    })
  );

  // A bio saved offline and not yet sent - maybe before a kill - is shown as the member left it.
  onMount(() => {
    const userId = currentUserId() ?? '';
    const owed = userId ? owedBio(userId) : null;
    if (owed === null || owed === (profile.bio || '')) return;
    Log.d('profile.bio an owed bio is laid over the served profile');
    onSaved({ ...profile, bio: owed });
    if (connectivity.isOffline) showToast(m.profile_bio_owed(), 'info');
  });

  onMount(() => {
    const kept = loadLocalDraft(BIO_DRAFT_KIND, '', (raw) =>
      isDraftRecord(raw) && typeof raw.bio === 'string' && typeof raw.base === 'string'
        ? { bio: raw.bio, base: raw.base }
        : null
    );
    if (kept === null) return;
    // Typed against a bio the server has since changed (another device): dropped, never laid over it.
    if (kept.base !== (profile.bio || '')) {
      dropStaleLocalDraft(BIO_DRAFT_KIND, '');
      return;
    }
    if (kept.bio === (profile.bio || '')) return;
    Log.d('profile.bio draft restored from the device');
    input = kept.bio;
    editing = true;
    showToast(m.local_draft_restored(), 'info');
  });

  $effect(() => {
    const typed = input;
    if (!editing) return;
    keepOrClearLocalDraft(
      BIO_DRAFT_KIND,
      '',
      { bio: typed, base: profile.bio || '' },
      typed !== (profile.bio || '')
    );
  });

  function startEdit() {
    input = profile.bio || '';
    editing = true;
  }

  function cancelEdit() {
    clearLocalDraft(BIO_DRAFT_KIND, '');
    editing = false;
    input = profile.bio || '';
  }

  async function save() {
    saving = true;
    error = '';
    try {
      input = trimComposerText(input);
      const userId = currentUserId() ?? '';
      const result = await tapProfileBio(userId, input);
      Log.d(`profile.saveBio ended ${result}`);
      if (result === 'dropped' || result === 'superseded') {
        // The server refused it (the handler told why, with the text) or a later save replaced it.
        if (result === 'dropped') error = m.profile_bio_save_error_fallback();
        return;
      }
      if (result === 'pending') {
        // Kept on the device and sent at the reconnect: shown as typed, and said to be waiting.
        onSaved({ ...profile, bio: input });
        showToast(m.profile_bio_owed(), 'info');
      }
      // `sent`: the listener above already handed the server's profile to the owner.
      clearLocalDraft(BIO_DRAFT_KIND, '');
      editing = false;
    } catch (err) {
      Log.d('profile.saveBio failed', err);
      error = m.profile_bio_save_error_fallback();
    } finally {
      saving = false;
    }
  }
</script>

<div
  class="border-cn-border animate-in fade-in slide-in-from-bottom-4 rounded-2xl border bg-(--cn-surface) p-6 shadow-sm duration-500 md:p-8"
>
  <div class="mb-4 flex items-center justify-between">
    <div class="flex items-center gap-3">
      <div class="bg-accent/10 text-cn-dark rounded-xl p-2.5">
        <UserRound size={22} strokeWidth={2.5} />
      </div>
      <h2 class="text-text-main text-lg font-bold">{m.profile_bio_heading()}</h2>
    </div>
    {#if !editing}
      <Button
        variant="bare"
        onclick={startEdit}
        class="text-text-muted hover:text-cn-dark focus-visible:ring-accent-icon inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-bold transition-all outline-none hover:bg-black/5 focus-visible:ring-2 active:scale-95 dark:hover:bg-white/10"
      >
        <PenLine size={16} strokeWidth={2.5} />
        {m.common_edit_label()}
      </Button>
    {/if}
  </div>

  {#if error}
    <p class="mb-3 text-sm font-medium text-red-600 dark:text-red-400" role="alert">{error}</p>
  {/if}

  {#if editing}
    <div transition:slide={{ duration: 200 }} class="space-y-3">
      <MarkdownComposerField
        bind:value={input}
        maxlength={500}
        minHeight="100px"
        class=" bg-cn-surface w-full min-w-0 overflow-hidden rounded-2xl border border-black/10 shadow-inner transition-all dark:border-white/10"
        editorClass="min-h-[100px] w-full max-w-full px-4 py-3 text-sm text-text-main leading-relaxed"
        placeholder={m.profile_bio_placeholder()}
      />
      <div class="flex items-center justify-between">
        <span
          class="text-text-muted pl-1 text-xs font-semibold {input.length >= 490
            ? 'text-orange-500'
            : ''}"
        >
          {input.length} / 500
        </span>
        <div class="flex gap-2">
          <Button
            variant="bare"
            onclick={cancelEdit}
            class="text-text-muted hover:text-text-main focus-visible:ring-text-muted rounded-xl px-4 py-2 text-sm font-bold transition-all outline-none hover:bg-black/5 focus-visible:ring-2 active:scale-95 dark:hover:bg-white/5"
          >
            {m.common_cancel_button()}
          </Button>
          <Button
            variant="primary"
            onclick={save}
            disabled={saving || input.trim() === profile.bio}
          >
            {#if saving}
              <LoaderCircle size={16} class="animate-spin" strokeWidth={3} />
              {m.common_saving_label()}
            {:else}
              <Check size={16} strokeWidth={3} /> {m.common_save_button()}
            {/if}
          </Button>
        </div>
      </div>
    </div>
  {:else}
    <div transition:fade={{ duration: 200 }} class="min-h-[3rem]">
      {#if profile.bio?.trim()}
        <ProfileBioMarkdown source={profile.bio} />
      {:else}
        <p class="text-text-main text-sm leading-relaxed opacity-90">{m.profile_bio_empty()}</p>
      {/if}
    </div>
  {/if}
</div>
