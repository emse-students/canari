<script lang="ts">
  /**
   * "PHOTO DE PROFIL": THE MEMBER CHOOSES THEIR OWN (owner, 2026-12-06). The photos are the ones
   * MiGallery recognises the member in - already moderated, so a member never uploads an image and
   * nothing here needs a moderator. They pick one, cut a square that always holds their face, or
   * choose NO photo (initials, and the automatic pick never returns), or go back to the automatic one.
   * The list is theirs alone: the server reads the signed-in member's id from the session, so no one
   * else's candidates can be asked for. docs/wiki/services/core-service.md, "The avatar choice".
   */
  import { onDestroy } from 'svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import AvatarCropper from '$lib/components/profile/AvatarCropper.svelte';
  import { m } from '$lib/paraglide/messages';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import { describeRefusalCode } from '$lib/utils/refusalCodes';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import { openProfilePhotoPage } from '$lib/utils/profilePhotoLink';
  import {
    loadAvatarCandidates,
    loadAvatarChoice,
    loadCandidateImage,
    resetAvatarChoice,
    saveAvatarChoice,
    type AvatarCandidate,
    type AvatarChoice,
  } from '$lib/avatarChoice/api';
  import type { Square } from '$lib/avatarChoice/crop';

  interface Props {
    open: boolean;
    onClose: () => void;
    /** The choice was saved: the caller refreshes the faces it draws. */
    onChanged: () => void;
  }

  let { open, onClose, onChanged }: Props = $props();

  /** At most this many thumbnails are being fetched at once: the list can hold 60 photos. */
  const THUMB_PARALLEL = 6;

  let choice = $state<AvatarChoice | null>(null);
  let candidates = $state<AvatarCandidate[] | null>(null);
  let failed = $state(false);
  let thumbs = $state<Record<string, string>>({});
  let picked = $state<AvatarCandidate | null>(null);
  let previewUrl = $state<string | null>(null);
  let square = $state<Square | null>(null);
  let saving = $state(false);
  // Not reactive: a ledger of URLs to revoke, read by nothing that draws.
  // oxlint-disable-next-line svelte/prefer-svelte-reactivity
  const owned = new Set<string>();
  let loadedOnce = false;

  function track(url: string): string {
    owned.add(url);
    return url;
  }

  function revokeAll() {
    for (const url of owned) URL.revokeObjectURL(url);
    owned.clear();
  }

  onDestroy(revokeAll);

  async function load() {
    Log.d('AvatarChoiceModal', 'loading the choice and the candidates');
    failed = false;
    candidates = null;
    try {
      const [c, list] = await Promise.all([loadAvatarChoice(), loadAvatarCandidates()]);
      choice = c;
      candidates = list;
      void fillThumbs(list);
    } catch (e) {
      // Worded in the body (`avatar_choice_load_error`); the cause is the line.
      Log.w('AvatarChoiceModal', `could not read the choice or the candidates: ${String(e)}`);
      failed = true;
    }
  }

  /** Fetches the thumbnails through a small pool; one that fails stays a blank tile and is logged. */
  async function fillThumbs(list: AvatarCandidate[]) {
    const queue = [...list];
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const url = track(await loadCandidateImage(next.assetId, 'thumbnail'));
          thumbs = { ...thumbs, [next.assetId]: url };
        } catch (e) {
          Log.w('AvatarChoiceModal', `a thumbnail could not be read: ${String(e)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(THUMB_PARALLEL, list.length) }, worker));
  }

  $effect(() => {
    if (open && !loadedOnce) {
      loadedOnce = true;
      void load();
    }
    if (!open) {
      loadedOnce = false;
      picked = null;
      revokeAll();
      thumbs = {};
      previewUrl = null;
    }
  });

  async function pick(candidate: AvatarCandidate) {
    Log.d('AvatarChoiceModal', 'a photo is picked, its preview is loaded');
    try {
      previewUrl = track(await loadCandidateImage(candidate.assetId, 'preview'));
      picked = candidate;
      square = null;
    } catch (e) {
      Log.w('AvatarChoiceModal', `the preview could not be read: ${String(e)}`);
      showToast(describeRefusalCode(refusalCode(e)) ?? m.avatar_choice_load_error());
    }
  }

  async function commit(
    request: Parameters<typeof saveAvatarChoice>[0] | 'auto',
    doneText: string
  ): Promise<void> {
    if (saving) return;
    saving = true;
    try {
      choice = request === 'auto' ? await resetAvatarChoice() : await saveAvatarChoice(request);
      Log.d('AvatarChoiceModal', 'the choice is saved');
      showToast(doneText, 'info');
      onChanged();
      onClose();
    } catch (e) {
      Log.w('AvatarChoiceModal', `the choice was refused: ${String(e)}`);
      showToast(describeRefusalCode(refusalCode(e)) ?? m.avatar_choice_save_error());
    } finally {
      saving = false;
    }
  }

  function saveSquare() {
    if (!picked || !square) return;
    void commit({ mode: 'photo', assetId: picked.assetId, crop: square }, m.avatar_choice_saved());
  }

  const currentAsset = $derived(choice?.mode === 'photo' ? choice.assetId : null);
  const lapsed = $derived(choice?.mode === 'photo' && choice.lapsed);
</script>

<Modal {open} title={m.avatar_choice_title()} {onClose} maxWidth="max-w-lg">
  {#if picked && previewUrl}
    <AvatarCropper
      src={previewUrl}
      face={picked.face}
      initial={choice?.mode === 'photo' && choice.assetId === picked.assetId ? choice.crop : null}
      onchange={(next) => (square = next)}
    />
  {:else}
    <div class="flex flex-col gap-4" data-testid="avatar-choice-list">
      <p class="text-text-muted text-sm">{m.avatar_choice_intro()}</p>
      {#if lapsed}
        <p class="text-text-main bg-cn-surface-alt rounded-2xl p-3 text-sm" role="status">
          {m.avatar_choice_lapsed()}
        </p>
      {/if}

      {#if failed}
        <div class="flex flex-col items-start gap-2">
          <p class="text-text-main text-sm">{m.avatar_choice_load_error()}</p>
          <Button variant="secondary" size="compact" onclick={() => load()}>
            {m.avatar_choice_retry()}
          </Button>
        </div>
      {:else if candidates === null}
        <p class="text-text-muted text-sm" role="status">{m.avatar_choice_loading()}</p>
      {:else if candidates.length === 0}
        <div class="flex flex-col items-start gap-2" data-testid="avatar-choice-empty">
          <p class="text-text-main text-sm">{m.avatar_choice_empty()}</p>
          <Button variant="link" onclick={openProfilePhotoPage}>
            {m.avatar_choice_migallery_see()}
          </Button>
        </div>
      {:else}
        <ul
          class="grid grid-cols-3 gap-2 sm:grid-cols-4"
          aria-label={m.avatar_choice_photos_label()}
        >
          {#each candidates as candidate, i (candidate.assetId)}
            <li>
              <Button
                variant="bare"
                data-asset={candidate.assetId}
                aria-label={m.avatar_choice_photo_label({ n: i + 1, total: candidates.length })}
                aria-current={currentAsset === candidate.assetId ? 'true' : undefined}
                onclick={() => pick(candidate)}
                class="bg-cn-surface-alt relative block aspect-square w-full overflow-hidden rounded-2xl {currentAsset ===
                candidate.assetId
                  ? 'ring-accent ring-4'
                  : ''}"
              >
                {#if thumbs[candidate.assetId]}
                  <img
                    src={thumbs[candidate.assetId]}
                    alt=""
                    class="h-full w-full object-cover"
                    draggable="false"
                  />
                {/if}
              </Button>
            </li>
          {/each}
        </ul>
      {/if}

      <div class="flex flex-col gap-2">
        <Button
          variant={choice?.mode === 'none' ? 'primary' : 'secondary'}
          data-testid="avatar-choice-none"
          loading={saving}
          onclick={() => commit({ mode: 'none' }, m.avatar_choice_saved_none())}
        >
          {m.avatar_choice_none()}
        </Button>
        <p class="text-text-muted -mt-1 text-xs">{m.avatar_choice_none_hint()}</p>
        {#if choice && choice.mode !== 'auto'}
          <Button
            variant="secondary"
            data-testid="avatar-choice-auto"
            loading={saving}
            onclick={() => commit('auto', m.avatar_choice_saved_auto())}
          >
            {m.avatar_choice_auto()}
          </Button>
          <p class="text-text-muted -mt-1 text-xs">{m.avatar_choice_auto_hint()}</p>
        {/if}
        <Button variant="link" class="self-start" onclick={openProfilePhotoPage}>
          {m.avatar_choice_migallery()}
        </Button>
      </div>
    </div>
  {/if}

  {#snippet footer()}
    {#if picked}
      <Button variant="secondary" onclick={() => (picked = null)}>{m.avatar_choice_back()}</Button>
      <Button
        data-testid="avatar-choice-save"
        loading={saving}
        disabled={!square}
        onclick={saveSquare}
      >
        {m.avatar_choice_save()}
      </Button>
    {:else}
      <Button variant="secondary" onclick={onClose}>{m.avatar_choice_close()}</Button>
    {/if}
  {/snippet}
</Modal>
