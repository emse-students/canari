<script lang="ts">
  import { Camera, Pencil } from '@lucide/svelte';
  import ProfileHeader from '$lib/components/profile/ProfileHeader.svelte';
  import SectionHub from '$lib/components/navigation/SectionHub.svelte';
  import ProfileSummaryLine from '$lib/components/profile/ProfileSummaryLine.svelte';
  import ProfileMinesweeperBadge from '$lib/components/profile/ProfileMinesweeperBadge.svelte';
  import ProfileMinesweeperAchievementCount from '$lib/components/profile/ProfileMinesweeperAchievementCount.svelte';
  import ProfileMinesweeperMedalStrip from '$lib/components/profile/ProfileMinesweeperMedalStrip.svelte';
  import { useMyProfile } from '$lib/profile/myProfileModel.svelte';
  import { profileHubRows } from '$lib/profile/profileSections';
  import ProfileView from '$lib/components/profile/ProfileView.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { OWN_PROFILE_EDIT_HREFS, ownHubRows } from '$lib/profile/ownProfileView';
  import { m } from '$lib/paraglide/messages';
  import AvatarChoiceModal from '$lib/components/profile/AvatarChoiceModal.svelte';
  import { refreshOwnAvatarOnServer } from '$lib/avatarChoice/api';
  import { afterOwnPhotoChange } from '$lib/avatarChoice/ownPhotoChanged';
  import { watchReturnFromGallery } from '$lib/avatarChoice/galleryReturn';
  import { Log } from '$lib/utils/Log';

  // The identity block plus one row per section (`/profile/me/<section>`). The layout has loaded the
  // profile before this page renders, and owns the loading, error and sign-in handling.
  const model = useMyProfile();
  const profile = $derived(model.profile);

  // The camera opens Canari's own chooser (owner, 2026-12-06), which links on to MiGallery.
  let choosingPhoto = $state(false);
  // Re-keys the header so its face is drawn again from what the server now answers.
  let avatarEpoch = $state(0);
  const changeProfilePhoto = () => (choosingPhoto = true);
  // EVERY change of the own photo ends here (the choices and the return from MiGallery): the browser's
  // cached avatar answer is replaced, this device's copy forgotten, then the header redraws.
  async function photoChanged() {
    if (profile) await afterOwnPhotoChange(profile.id);
    avatarEpoch += 1;
  }
  // Back from MiGallery's picker (an event, not a timer): the server drops its cached copy of the
  // member's photo (1 h image, 10 min absence), then this device forgets its own and redraws.
  async function returnedFromGallery() {
    try {
      await refreshOwnAvatarOnServer();
    } catch (e) {
      Log.w('ProfileMe', `the server kept its cached photo: ${String(e)}`);
    }
    await photoChanged();
  }

  // Fallback display name when displayName is empty.
  const displayFallbackName = $derived(profile?.displayName || m.profile_default_name());

  // A count only once its list has arrived, so the row never says "0" for a list still loading.
  // What the shared view does not draw (birthday, followers, subscriptions, the app's settings).
  const rows = $derived(
    ownHubRows(
      profileHubRows({
        memberships: model.membershipsLoading ? null : model.memberships,
        careerCount: model.roleHistoryLoading ? null : model.roleHistory.length,
        hasSponsorship: model.hasSponsorship,
      })
    )
  );
</script>

{#if profile}
  <!--
    THE SAME HEADER AS SOMEONE ELSE'S PROFILE (`ProfileHeader`), with the own profile's actions. The
    settings link was a corner icon, then a button of the action row; it is now the LAST ROW of
    the list below (owner, 2026-11-14), so the header carries no action. The centred stacked column on a phone is the owner's
    (2026-09-14: *"tu pourrais centrer la photo, la formation et le nom"*).
  -->
  {#key avatarEpoch}
    <ProfileHeader userId={profile.id} name={displayFallbackName}>
      {#snippet avatarBadge()}
        <button
          type="button"
          onclick={changeProfilePhoto}
          title={m.profile_photo_change_label()}
          aria-label={m.profile_photo_change_label()}
          class="tap-target bg-accent hover:bg-accent-hover text-on-accent shadow-accent/30 absolute right-0 bottom-0 z-10 flex h-8
 w-8 items-center justify-center
 rounded-full shadow-md ring-2 ring-white transition-all
 active:scale-95 dark:ring-(--cn-bg)"
        >
          <Camera size={15} strokeWidth={2.5} />
        </button>
      {/snippet}
      {#snippet details()}
        <ProfileSummaryLine userId={profile!.id} {profile} self />
        <ProfileMinesweeperBadge userId={profile!.id} />
        <ProfileMinesweeperAchievementCount userId={profile!.id} self />
        <ProfileMinesweeperMedalStrip userId={profile!.id} self />
      {/snippet}
      {#snippet actions()}
        <!-- The one own action, in the slot "Suivre" and "Message" hold on someone else's profile. -->
        <Button href={OWN_PROFILE_EDIT_HREFS.bio} class="flex-1 sm:flex-none" data-profile-edit>
          <Pencil size={16} class="shrink-0" />
          <span class="whitespace-nowrap">{m.profile_edit_action()}</span>
        </Button>
      {/snippet}
    </ProfileHeader>
  {/key}
  <AvatarChoiceModal
    open={choosingPhoto}
    onClose={() => (choosingPhoto = false)}
    onChanged={photoChanged}
    onGalleryOpened={() => watchReturnFromGallery(returnedFromGallery)}
  />

  <ProfileView
    {profile}
    memberships={model.memberships}
    roleHistory={model.roleHistory}
    parrainage={model.parrainage}
    extrasLoading={model.membershipsLoading || model.roleHistoryLoading || model.parrainageLoading}
    editHrefs={OWN_PROFILE_EDIT_HREFS}
    onRoleHistoryChanged={() => model.reloadRoleHistory()}
  />

  <SectionHub {rows} label={m.profile_hub_label()} />
{/if}
