<script lang="ts">
  /**
   * THE BODY OF A PROFILE, ONE COMPONENT FOR SOMEONE ELSE'S AND FOR YOUR OWN (owner, 2026-12-08:
   * *"Ma page profil est tres differente des autres ... avoir environ les memes champs, mais avec
   * des petits boutons pour editer"*). The same cards in the same order - about, associations,
   * career, sponsorship, information, publications - and the ONLY difference is `editHrefs`: when
   * the reader owns the profile, a small pencil beside a card's heading opens that field's existing
   * editor (`/profile/me/<section>`, never a second implementation of it). Absent `editHrefs`, no
   * pencil is drawn, so another person's profile can never offer an edit.
   *
   * Publications come from the same endpoint for both (`ProfilePostsSection`): the server's author
   * door lets an author read their own personal, non-anonymous, published, visible posts, whatever
   * audience they were given (anonymous, scheduled and moderation-hidden posts are not listed).
   */
  import { Building2, CalendarDays, GraduationCap, Pencil, Users } from '@lucide/svelte';
  import type { Component, Snippet } from 'svelte';
  import { intlLocale } from '$lib/utils/intlLocale';
  import Button from '$lib/components/ui/Button.svelte';
  import ProfileBioMarkdown from '$lib/components/profile/ProfileBioMarkdown.svelte';
  import ProfileAssociationsSection from '$lib/components/profile/ProfileAssociationsSection.svelte';
  import ProfileRoleHistorySection from '$lib/components/profile/ProfileRoleHistorySection.svelte';
  import ProfileParrainageSection from '$lib/components/profile/ProfileParrainageSection.svelte';
  import ProfilePostsSection from '$lib/components/profile/ProfilePostsSection.svelte';
  import { feedPostsOfferedTo } from '$lib/posts/feedAudience';
  import { PROFILE_POSTS_PREVIEW } from '$lib/posts/publishedBy';
  import { resolve } from '$app/paths';
  import { getSavedUserId, type UserProfile } from '$lib/stores/user';
  import type { SkyEntourage, UserMembershipRow, UserRoleHistoryRow } from '$lib/profile/api';
  import type { ProfileSection } from '$lib/profile/profileSections';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    profile: UserProfile;
    memberships: UserMembershipRow[];
    roleHistory: UserRoleHistoryRow[];
    parrainage: SkyEntourage | null;
    /** The extras are still arriving: their cards show a skeleton rather than disappearing. */
    extrasLoading: boolean;
    /** Own profile only: the editor route of each field the reader may change. */
    editHrefs?: Partial<Record<ProfileSection, string>>;
    /** The role history can be edited in place on the own profile. */
    onRoleHistoryChanged?: () => void;
  }

  let {
    profile,
    memberships,
    roleHistory,
    parrainage,
    extrasLoading,
    editHrefs,
    onRoleHistoryChanged,
  }: Props = $props();

  const own = $derived(editHrefs !== undefined);
  $effect(() => {
    Log.d(
      'ProfileView',
      `drawn for ${profile.id.slice(0, 8)}, ${own ? 'own (edit offered)' : 'read only'}`
    );
  });

  function formatYear(year: number | null): string {
    if (!year) return m.profile_promo_unknown();
    return m.profile_promo_value({ year });
  }

  const hasSponsorship = $derived(
    (parrainage?.parrains.length ?? 0) > 0 || (parrainage?.fillots.length ?? 0) > 0
  );
</script>

{#snippet card(
  heading: string,
  Icon: Component<{ size?: number }> | null,
  section: ProfileSection | null,
  body: Snippet
)}
  <div class="border-cn-border rounded-2xl border bg-(--cn-surface) p-6 shadow-sm md:p-8">
    <div class="mb-5 flex items-center justify-between gap-3">
      <h2 class="text-text-main flex min-w-0 items-center gap-2 text-lg font-bold">
        {#if Icon}<Icon size={20} />{/if}
        {heading}
      </h2>
      {#if section && editHrefs?.[section]}
        <Button
          variant="ghost"
          size="compact"
          icon
          href={editHrefs[section]}
          aria-label={m.profile_own_edit_section({ section: heading })}
          data-edit-field={section}
        >
          <Pencil size={16} />
        </Button>
      {/if}
    </div>
    {@render body()}
  </div>
{/snippet}

{#snippet bioBody()}
  {#if profile.bio}
    <ProfileBioMarkdown source={profile.bio} />
  {:else}
    <p class="text-text-muted text-sm">{m.profile_bio_empty()}</p>
  {/if}
{/snippet}
{#snippet associationsBody()}
  <ProfileAssociationsSection {memberships} loading={extrasLoading} />
{/snippet}
{#snippet careerBody()}
  <ProfileRoleHistorySection
    entries={roleHistory}
    editable={own}
    onChanged={() => onRoleHistoryChanged?.()}
  />
{/snippet}
{#snippet sponsorshipBody()}
  <ProfileParrainageSection
    parrains={parrainage?.parrains ?? []}
    fillots={parrainage?.fillots ?? []}
    loading={extrasLoading}
  />
{/snippet}
{#snippet infoBody()}
  <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
    <div
      class="bg-cn-surface flex items-center gap-3.5 rounded-2xl border border-black/5 p-4 shadow-sm dark:border-white/5"
    >
      <div class="text-text-muted rounded-xl bg-black/5 p-2.5 dark:bg-black/40">
        <GraduationCap size={20} strokeWidth={2.5} />
      </div>
      <div class="min-w-0">
        <p class="text-text-muted text-2xs mb-0.5 font-bold">{m.profile_promo_label()}</p>
        <p class="text-text-main truncate text-sm font-bold">
          {profile.cursus?.length
            ? profile.cursus.map((e) => formatYear(e.promo)).join(' · ')
            : formatYear(null)}
        </p>
      </div>
    </div>
    <div
      class="bg-cn-surface flex items-center gap-3.5 rounded-2xl border border-black/5 p-4 shadow-sm dark:border-white/5"
    >
      <div class="text-text-muted rounded-xl bg-black/5 p-2.5 dark:bg-black/40">
        <CalendarDays size={20} strokeWidth={2.5} />
      </div>
      <div class="min-w-0">
        <p class="text-text-muted text-2xs mb-0.5 font-bold">{m.profile_member_since_label()}</p>
        <p class="text-text-main text-sm font-bold capitalize">
          {new Date(profile.createdAt).toLocaleDateString(intlLocale(), {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          })}
        </p>
      </div>
    </div>
  </div>
{/snippet}

<!--
  About, associations and career: always on one's own profile (the pencil and the section's own
  empty-state line are how a first entry is added, their hub rows being dropped), only when filled
  on another's.
-->
{#if profile.bio || own}
  {@render card(m.profile_public_about_heading(), null, 'bio', bioBody)}
{/if}

{#if own || memberships.length > 0 || extrasLoading}
  {@render card(m.assoc_list_heading(), Building2, 'associations', associationsBody)}
{/if}

{#if own || roleHistory.length > 0 || extrasLoading}
  {@render card(m.profile_public_career_heading(), null, 'career', careerBody)}
{/if}

{#if hasSponsorship || extrasLoading}
  {@render card(m.profile_public_sponsorship_heading(), Users, 'sponsorship', sponsorshipBody)}
{/if}

{@render card(m.profile_public_info_heading(), null, 'info', infoBody)}

<!--
  THE PUBLICATIONS: a person's personal, non-anonymous posts this reader may see, newest first.
  Not offered to a reader the remembered verdict places outside the feed audience (the read's 403).
-->
{#if feedPostsOfferedTo(getSavedUserId())}
  <ProfilePostsSection
    publisher={{ kind: 'person', id: profile.id }}
    previewLimit={PROFILE_POSTS_PREVIEW}
    allHref={resolve('/profile/[id]/posts', { id: encodeURIComponent(profile.id) })}
  />
{/if}
