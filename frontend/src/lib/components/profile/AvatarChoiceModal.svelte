<script lang="ts">
  /**
   * "PHOTO DE PROFIL" (owner, 2026-12-06). The photo is chosen at MiGallery, whose own picker lists the
   * member's face-matched photos to the member alone and crops around their face; Canari lists nothing.
   * What this screen adds is the one thing MiGallery cannot say: "Aucune photo" (initials, and the
   * gallery is no longer asked), and the way back. docs/wiki/services/core-service-avatars.md, "The avatar choice".
   */
  import Modal from '$lib/components/shared/Modal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import { openProfilePhotoPage } from '$lib/utils/profilePhotoLink';
  import { openEcosystemSite } from '$lib/navigation/openEcosystemSite';
  import {
    chooseNoPhoto,
    loadAvatarChoice,
    resetAvatarChoice,
    type AvatarChoice,
  } from '$lib/avatarChoice/api';

  interface Props {
    open: boolean;
    onClose: () => void;
    /** "Aucune photo" or the way back was saved: the caller refreshes the faces it draws. */
    onChanged: () => void;
    /** MiGallery's picker was opened: the caller watches for the member's return. */
    onGalleryOpened: () => void;
  }

  let { open, onClose, onChanged, onGalleryOpened }: Props = $props();

  let choice = $state<AvatarChoice | null>(null);
  let saving = $state(false);
  let loadedOnce = false;

  $effect(() => {
    if (open && !loadedOnce) {
      loadedOnce = true;
      Log.d('AvatarChoiceModal', 'reading the choice');
      loadAvatarChoice()
        .then((c) => (choice = c))
        // Unknown: both actions stay offered, the server decides.
        .catch((e) => Log.w('AvatarChoiceModal', `could not read the choice: ${String(e)}`));
    }
    if (!open) loadedOnce = false;
  });

  function chooseOnGallery() {
    Log.d('AvatarChoiceModal', 'opening the MiGallery picker');
    openProfilePhotoPage();
    onGalleryOpened();
    onClose();
  }

  async function commit(save: () => Promise<AvatarChoice>, doneText: string) {
    if (saving) return;
    saving = true;
    try {
      choice = await save();
      showToast(doneText, 'info');
      onChanged();
      onClose();
    } catch (e) {
      Log.w('AvatarChoiceModal', `the choice was refused: ${String(e)}`);
      showToast(m.avatar_choice_save_error());
    } finally {
      saving = false;
    }
  }
</script>

<Modal {open} title={m.avatar_choice_title()} {onClose} maxWidth="max-w-md">
  <div class="flex flex-col gap-4" data-testid="avatar-choice">
    <p class="text-text-muted text-sm">{m.avatar_choice_intro()}</p>

    <div class="flex flex-col gap-1">
      <Button data-testid="avatar-choice-gallery" onclick={chooseOnGallery}>
        {m.avatar_choice_migallery()}
      </Button>
      <p class="text-text-muted text-xs">{m.avatar_choice_migallery_hint()}</p>
      <Button variant="link" class="self-start" onclick={() => openEcosystemSite('migallery')}>
        {m.avatar_choice_migallery_see()}
      </Button>
    </div>

    <div class="flex flex-col gap-1">
      {#if choice?.mode === 'none'}
        <Button
          variant="secondary"
          data-testid="avatar-choice-auto"
          loading={saving}
          onclick={() => commit(resetAvatarChoice, m.avatar_choice_saved_auto())}
        >
          {m.avatar_choice_auto()}
        </Button>
        <p class="text-text-muted text-xs">{m.avatar_choice_auto_hint()}</p>
      {:else}
        <Button
          variant="secondary"
          data-testid="avatar-choice-none"
          loading={saving}
          onclick={() => commit(chooseNoPhoto, m.avatar_choice_saved_none())}
        >
          {m.avatar_choice_none()}
        </Button>
        <p class="text-text-muted text-xs">{m.avatar_choice_none_hint()}</p>
      {/if}
    </div>
  </div>

  {#snippet footer()}
    <Button variant="secondary" onclick={onClose}>{m.avatar_choice_close()}</Button>
  {/snippet}
</Modal>
