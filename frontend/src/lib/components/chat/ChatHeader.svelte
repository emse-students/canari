<script lang="ts">
  import type { SealedGroupPicture } from '$lib/utils/chat/groupActions';
  import { fromAction } from 'svelte/attachments';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import {
    ArrowLeft,
    LockKeyhole,
    Settings,
    Search,
    Users,
    Phone,
    Video,
    Images,
    Hash,
    Ellipsis,
    Trash2,
  } from '@lucide/svelte';
  import GlassMenuButton, {
    type GlassMenuItem,
  } from '$lib/components/shared/GlassMenuButton.svelte';
  import { usesGlassChrome } from '$lib/mobile/glassChrome';
  import { nativeGlassPiece } from '$lib/mobile/nativeGlassPiece.svelte';
  import Avatar from '../shared/Avatar.svelte';
  import GroupAvatar from '../shared/GroupAvatar.svelte';
  import { presenceMap, watchUsers, unwatchUsers } from '$lib/stores/presenceStore';
  import { selfConversationTitle } from '$lib/utils/chat/conversations';
  import { userDisplayName } from '$lib/utils/users/displayNames.svelte';
  import { openProfile } from '$lib/utils/users/profileHref';
  import { isAbsentUser } from '$lib/utils/users/absentUsers';
  import ProfileLink from '../shared/ProfileLink.svelte';
  import { m } from '$lib/paraglide/messages';
  import { askProbeWhileBlocked, needsConnectionNow } from '$lib/utils/needsConnection';
  import Button from '$lib/components/ui/Button.svelte';
  import BackArrow from '$lib/components/layout/BackArrow.svelte';
  import { Log } from '$lib/utils/Log';

  interface Props {
    /** Raw contact/user ID used for presence lookup and avatar resolution. */
    contactName: string;
    /** MLS group id of the conversation (used to generate shareable invite links). */
    groupId?: string;
    /** Human-readable name displayed in the header. */
    displayName: string;
    /** A group with no name of its own: the avatar draws its members' faces (phone pill and desktop alike). */
    unnamedGroup?: boolean;
    /** Whether the MLS session is fully established. */
    isReady: boolean;
    /** Whether the conversation is a group (vs. a direct message). */
    isGroupConversation?: boolean;
    /** Whether the conversation is a community channel. */
    isChannel?: boolean;
    /**
     * Whether the conversation is "Mes notes", this account's conversation with itself: drawn with
     * the bookmark and the line saying where it is visible, and offering no call, no profile and no
     * settings - there is nobody else in it.
     */
    isSelfConversation?: boolean;
    /** Optional media ID for the group avatar image. Ignored for channels (name only, no avatar). */
    imageMediaId?: string | null;
    /** Callback to invite one or more members by user ID. */
    onInviteMembers?: (ids: string[]) => void;
    /** Callback to navigate back to the conversation list on mobile. */
    onBack?: () => void;
    /** Callback to open the settings modal (for channels). */
    onOpenSettings?: () => void;
    // Group management
    /** List of member user IDs in the current group conversation. */
    groupMembers?: string[];
    /** User IDs with an invite currently in flight (optimistic pending rows). */
    pendingInvites?: string[];
    /** ID of the currently authenticated user. */
    currentUserId?: string;
    /** Callback to rename the group. */
    onGroupRename?: (name: string) => void;
    /** Callback to set the group avatar (uploaded media-service id). */
    onGroupSetImage?: (picture: SealedGroupPicture) => void;
    /** Callback to delete the group conversation. */
    onGroupDelete?: () => void;
    /**
     * Deletes "Mes notes" (it asks first): the one control a self conversation offers in place of
     * the settings it does not have.
     */
    onDeleteSelfConversation?: () => void;
    /** Callback fired when the current user leaves the group. */
    onGroupLeave?: () => void;
    /** Callback to remove a specific member from the group. */
    onGroupRemoveMember?: (userId: string) => void;
    /** Callback to open the shared media/links/files panel. */
    onOpenMedia?: () => void;
    /** Callback to toggle the in-conversation search bar. */
    onToggleSearch?: () => void;
    /** Whether the search bar is currently active. */
    searchActive?: boolean;
    /** Callback to toggle the channel members sidebar (drawer on mobile, collapsible panel on desktop). */
    onOpenMembers?: () => void;
    /** Whether the channel members panel is currently open (desktop toggle active state). */
    membersActive?: boolean;
    /** Callback to start an audio-only call. */
    onStartAudioCall?: () => void;
    /** Callback to start a video call. */
    onStartVideoCall?: () => void;
  }

  let {
    contactName,
    groupId = '',
    displayName,
    unnamedGroup = false,
    isReady,
    isGroupConversation = true,
    isChannel = false,
    isSelfConversation = false,
    imageMediaId = null,
    onInviteMembers,
    onBack,
    groupMembers = [],
    pendingInvites = [],
    currentUserId = '',
    onGroupRename,
    onGroupSetImage,
    onGroupDelete,
    onDeleteSelfConversation,
    onGroupLeave,
    onGroupRemoveMember,
    onOpenSettings,
    onOpenMedia,
    onToggleSearch,
    searchActive = false,
    onOpenMembers,
    membersActive = false,
    onStartAudioCall,
    onStartVideoCall,
  }: Props = $props();

  const showCallButtons = $derived(
    Boolean((onStartAudioCall || onStartVideoCall) && !isChannel && !isSelfConversation && isReady)
  );

  /** The phone apps draw the glass header; the website keeps the classic one (`usesGlassChrome`). */
  const glass = usesGlassChrome();

  /** A call needs a live peer and the server: offline, the buttons say so before the tap. */
  const callBlockedTitle = $derived(needsConnectionNow() ? m.needs_connection_note() : undefined);
  // The call controls are disabled by the verdict, so they must be able to lift it (see
  // askProbeWhileBlocked): one probe run is asked when they are shown blocked.
  $effect(() => {
    if (callBlockedTitle !== undefined) askProbeWhileBlocked('chat header call controls');
  });

  const settingsLabel = $derived(
    isChannel
      ? m.chat_channel_settings_label()
      : isGroupConversation
        ? m.chat_group_settings_label()
        : m.chat_dm_settings_label()
  );

  /**
   * WHERE THE PEER'S AVATAR AND NAME LEAD, in a direct conversation only (user, 2026-11-01: reach
   * the profile of the person you are talking to from the header). A group or a channel has no one
   * profile, and an account the server says is gone has no page worth opening: both keep the old
   * behaviour of the phone pill (the settings). The settings stay one tap away in every case - the
   * desktop gear, the phone menu's "Settings" entry.
   */
  const peerLinked = $derived(
    !isGroupConversation &&
      !isChannel &&
      !isSelfConversation &&
      !!contactName.trim() &&
      !isAbsentUser(contactName)
  );

  /** What the phone pill does: the peer's profile in a DM, the conversation's settings otherwise. */
  function openPill() {
    if (peerLinked) {
      Log.d('chatHeader.openPill -> peer profile');
      void openProfile(contactName);
    } else {
      onOpenSettings?.();
    }
  }

  /**
   * THE ACTIONS THE PHONE HEADER'S MENU GROWS INTO - the same ones, under the same conditions, as the
   * desktop header's row of icons below, so the two cannot offer different things (user, 2026-09-30:
   * a back and a menu button that grows to show the other options).
   */
  const menuItems = $derived.by((): GlassMenuItem[] => {
    const items: GlassMenuItem[] = [];
    if (showCallButtons && onStartAudioCall) {
      items.push({
        id: 'audio',
        label: m.chat_audio_call_label(),
        icon: Phone,
        onSelect: onStartAudioCall,
        disabledReason: callBlockedTitle,
      });
    }
    if (showCallButtons && onStartVideoCall) {
      items.push({
        id: 'video',
        label: m.chat_video_call_label(),
        icon: Video,
        onSelect: onStartVideoCall,
        disabledReason: callBlockedTitle,
      });
    }
    if (onOpenMembers) {
      items.push({
        id: 'members',
        label: m.common_members_label(),
        icon: Users,
        onSelect: onOpenMembers,
        active: membersActive,
      });
    }
    if (onOpenMedia) {
      items.push({
        id: 'media',
        label: m.chat_media_links_files_label(),
        icon: Images,
        onSelect: onOpenMedia,
      });
    }
    if (onToggleSearch) {
      items.push({
        id: 'search',
        label: m.chat_search_title(),
        icon: Search,
        onSelect: onToggleSearch,
        active: searchActive,
      });
    }
    // "Mes notes" has no settings to open: no peer to block or report, no one to name it for. Its
    // one action of that kind is its delete.
    if (!isSelfConversation) {
      items.push({
        id: 'settings',
        label: m.chat_settings_title(),
        icon: Settings,
        onSelect: () => onOpenSettings?.(),
      });
    } else if (onDeleteSelfConversation) {
      items.push({
        id: 'delete-self',
        label: m.conversation_self_delete_label(),
        icon: Trash2,
        onSelect: onDeleteSelfConversation,
      });
    }
    return items;
  });

  let searchToggleEl = $state<HTMLButtonElement | null>(null);
  /** Hands the keyboard focus back to the magnifier when the search bar closes. */
  export function focusSearchToggle() {
    searchToggleEl?.focus();
  }

  let isOnline = $derived($presenceMap[contactName] || false);
  /**
   * A DM is titled with its peer's name - the ONE resolver's, read with this conversation's scope so a
   * nickname set here titles it (`getUserDisplayNameSync`). A group or a salon is titled with its own
   * name, and its `contactName` is no user id, so nothing is resolved for it (an empty id asks
   * nobody).
   */
  const peerName = userDisplayName(
    () => (!isGroupConversation && !isChannel && !isSelfConversation ? contactName : ''),
    () => displayName,
    () => groupId
  );

  /** "Mes notes" is titled with the own name, read reactively like a peer's (late or renamed). */
  const ownName = userDisplayName(() => (isSelfConversation ? currentUserId : ''));

  const effectiveDisplayName = $derived(
    isSelfConversation
      ? selfConversationTitle(ownName.current, currentUserId)
      : !isGroupConversation && !isChannel
        ? peerName.current
        : displayName
  );

  const pillLabel = $derived(
    peerLinked ? m.chat_open_profile_label({ name: effectiveDisplayName }) : settingsLabel
  );

  /**
   * A DM watches its peer's presence. The teardown names the peer through `watched`, captured here,
   * and NEVER through the prop: a derived read in a teardown is re-run with the stale values and
   * keeps that run's dependencies. Reading `contactName` there walked the parent's props back to
   * `currentConvo`, re-ran it with the conversation being LEFT, and the pane of the conversation
   * opened next stopped receiving its messages (TOK-3 / OFF-2, 2026-10-27; frontend/architecture,
   * "A teardown sees the values its effect saw").
   */
  $effect(() => {
    if (contactName && !isGroupConversation && !isChannel) {
      const watched = contactName;
      Log.d(`chatHeader.presence watch ${watched}`);
      watchUsers([watched]);
      return () => unwatchUsers([watched]);
    }
  });
</script>

<!--
  IN THE PHONE APPS THE HEADER IS THREE PIECES OF GLASS FLOATING OVER THE CONVERSATION (user,
  2026-09-30) - back, the conversation in a centre pill, and a menu that grows into the actions. It
  draws no bar of its own: `ChatArea` floats it over the messages and reserves its height, so the
  thread scrolls under the glass. The website keeps the header below, at every width.
  THE TITLE PILL FITS ITS CONTENT, centred (owner, 2026-11-10: the full-width pill of 1.6.9 was
  reverted); a long name is truncated by `min-w-0` + `max-w-full`.
-->
{#if glass}
  <div class="chat-header-phone flex items-center gap-2 px-(--chat-side-inset) py-2 md:hidden">
    {#if onBack}
      <BackArrow
        variant="bare"
        iconSize={22}
        strokeWidth={2.25}
        onclick={onBack}
        label={m.chat_back_label()}
        title={m.chat_back_label()}
        {@attach fromAction(nativeGlassPiece, () => ({
          id: 'chat-back',
          label: m.chat_back_label(),
          icon: ArrowLeft,
          onClick: onBack,
        }))}
        class="glass-chrome ui-icon-button text-text-main focus-visible:ring-accent-icon rounded-full transition-transform outline-none focus-visible:ring-2 active:scale-95"
      />
    {/if}

    <div class="flex min-w-0 flex-1 justify-center">
      <Button
        variant="bare"
        type="button"
        onclick={openPill}
        aria-label={pillLabel}
        {@attach fromAction(nativeGlassPiece, () => ({
          id: 'chat-title',
          label: pillLabel,
          title: effectiveDisplayName,
          avatar: true,
          onClick: openPill,
        }))}
        class="glass-chrome focus-visible:ring-accent-icon flex max-w-full min-w-0 items-center gap-2 rounded-full py-1 pr-4 pl-1 transition-transform outline-none focus-visible:ring-2 active:scale-[0.98]"
      >
        {#if isChannel}
          <span
            data-glass-avatar
            class="text-text-muted flex h-8 w-8 shrink-0 items-center justify-center"
          >
            <Hash size={18} strokeWidth={2.5} />
          </span>
        {:else if isSelfConversation}
          <span data-glass-avatar class="flex h-8 w-8 shrink-0 items-center justify-center">
            <Avatar userId={currentUserId} size="md" fallbackLabel={displayName} />
          </span>
        {:else if isGroupConversation}
          <span data-glass-avatar class="flex h-8 w-8 shrink-0 items-center justify-center">
            <GroupAvatar
              id={groupId}
              {imageMediaId}
              name={displayName}
              size="md"
              shape="circle"
              unnamed={unnamedGroup}
            />
          </span>
        {:else}
          <span
            data-glass-avatar
            class="relative flex h-8 w-8 shrink-0 items-center justify-center"
          >
            <Avatar userId={contactName} size="md" fallbackLabel={effectiveDisplayName} />
            {#if isOnline}
              <span
                data-presence-dot
                class="absolute right-0 bottom-0 block h-2.5 w-2.5 rounded-full bg-green-500 ring-2 ring-white dark:ring-zinc-900"
              ></span>
            {/if}
          </span>
        {/if}
        <span data-glass-title class="text-text-main text-fade min-w-0 text-sm font-bold">
          <EmojiText text={effectiveDisplayName} />
        </span>
      </Button>
    </div>

    <span
      class="inline-flex shrink-0"
      {@attach fromAction(nativeGlassPiece, () => ({
        id: 'chat-menu',
        label: m.chat_more_actions_label(),
        icon: Ellipsis,
        items: menuItems,
      }))}
    >
      <GlassMenuButton
        icon={Ellipsis}
        label={m.chat_more_actions_label()}
        items={menuItems}
        alignEnd
      />
    </span>
  </div>
{/if}

<!-- The classic header: the website at every width, and the apps from `md` up. -->
<header
  class="bg-cn-surface relative z-20 items-center gap-3 border-b border-black/5 px-3 py-3 md:flex md:gap-4 md:px-6 dark:border-white/10 {glass
    ? 'hidden'
    : 'flex'}"
>
  <!-- Back button (mobile) - fixed width so the avatar stays centered -->
  <div class="flex w-8 shrink-0 items-center justify-start md:hidden">
    {#if onBack}
      <BackArrow
        variant="bare"
        iconSize={24}
        onclick={onBack}
        label={m.chat_back_label()}
        class="ui-icon-button text-text-muted hover:text-text-main focus-visible:ring-accent-icon rounded-xl transition-all outline-none hover:bg-black/5 focus-visible:ring-2 active:scale-95 dark:hover:bg-white/10"
      />
    {/if}
  </div>

  <!-- Conversation icon: ONE 40px box and the avatar fills it, so no avatar overflows a smaller wrapper. Groups draw the squircle, DMs the circle (design-reference 6.4). -->
  {#if isChannel}
    <div class="text-text-muted flex h-10 w-10 shrink-0 items-center justify-center">
      <Hash size={22} strokeWidth={2.5} />
    </div>
  {:else if isSelfConversation}
    <div class="flex h-10 w-10 shrink-0 items-center justify-center">
      <Avatar userId={currentUserId} fill fallbackLabel={displayName} />
    </div>
  {:else if isGroupConversation}
    <div class="flex h-10 w-10 shrink-0 items-center justify-center">
      <GroupAvatar id={groupId} {imageMediaId} name={displayName} unnamed={unnamedGroup} fill />
    </div>
  {:else}
    <div class="relative flex h-10 w-10 shrink-0 items-center justify-center">
      <ProfileLink userId={contactName} class="block h-10 w-10">
        <Avatar userId={contactName} fill fallbackLabel={effectiveDisplayName} />
      </ProfileLink>
      {#if isOnline}
        <span
          class="absolute right-0 bottom-0 block h-3.5 w-3.5 rounded-full bg-green-500 shadow-sm ring-2 ring-white dark:ring-zinc-900"
        ></span>
      {/if}
    </div>
  {/if}

  <!-- Info (name, status) -->
  <div class="flex min-w-0 flex-1 flex-col justify-center">
    <h2
      class="font-display text-text-main text-fade mb-0.5 text-base leading-tight font-bold md:text-base"
    >
      {#if peerLinked}
        <ProfileLink userId={contactName} class="hover:underline">
          <EmojiText text={effectiveDisplayName} />
        </ProfileLink>
      {:else}
        <EmojiText text={effectiveDisplayName} />
      {/if}
    </h2>

    {#if isChannel}
      <span class="text-text-muted text-2xs inline-flex items-center font-semibold md:text-xs">
        {m.chat_community_channel_label()}
      </span>
    {:else if isSelfConversation}
      <span
        class="text-text-muted text-2xs inline-flex items-center gap-1 font-semibold md:text-xs"
        data-self-conversation-subtitle
      >
        <LockKeyhole
          size={12}
          strokeWidth={2.5}
          class="text-emerald-600 dark:text-emerald-400"
          title={m.chat_e2e_verified_title()}
        />
        {m.conversation_self_subtitle()}
      </span>
    {:else}
      <!--
        ONE LOCK, ONE COLOUR, ONE TITLE - AND IT IS ABOUT THE CONVERSATION, NOT ABOUT THIS DEVICE.
        It forked on `isReady` (`lifecycle === 'active'`, i.e. this device holds MLS state) and
        turned amber with a "not joined" title, which told the user about a transient the recovery
        ladder owns and can close by itself: a device holding a roster seat nobody owes a Welcome
        for joins by external commit with no member involved. The conversation is end-to-end
        encrypted either way, so the lock states that and nothing else.
      -->
      <LockKeyhole
        size={12}
        strokeWidth={2.5}
        class="text-emerald-600 dark:text-emerald-400"
        title={m.chat_e2e_verified_title()}
      />
    {/if}
  </div>

  <!-- Actions (calls, members, search, settings) -->
  <div class="flex shrink-0 items-center gap-1">
    {#if showCallButtons}
      {#if callBlockedTitle !== undefined}
        <span id="chat-call-blocked-reason" class="sr-only">{callBlockedTitle}</span>
      {/if}
      {#if onStartAudioCall}
        <Button
          variant="bare"
          onclick={onStartAudioCall}
          disabled={callBlockedTitle !== undefined}
          aria-label={m.chat_audio_call_label()}
          title={callBlockedTitle ?? m.chat_audio_call_label()}
          aria-describedby={callBlockedTitle === undefined ? undefined : 'chat-call-blocked-reason'}
          class="ui-icon-button text-text-muted hover:text-text-main focus-visible:ring-accent-icon rounded-xl transition-all outline-none hover:bg-black/5 focus-visible:ring-2 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10"
        >
          <Phone size={20} strokeWidth={2.5} />
        </Button>
      {/if}
      {#if onStartVideoCall}
        <Button
          variant="bare"
          onclick={onStartVideoCall}
          disabled={callBlockedTitle !== undefined}
          aria-label={m.chat_video_call_label()}
          title={callBlockedTitle ?? m.chat_video_call_label()}
          aria-describedby={callBlockedTitle === undefined ? undefined : 'chat-call-blocked-reason'}
          class="ui-icon-button text-text-muted hover:text-text-main focus-visible:ring-accent-icon rounded-xl transition-all outline-none hover:bg-black/5 focus-visible:ring-2 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10"
        >
          <Video size={20} strokeWidth={2.5} />
        </Button>
      {/if}
    {/if}

    {#if onOpenMembers}
      <Button
        variant="bare"
        onclick={onOpenMembers}
        aria-label={m.chat_channel_members_title()}
        title={m.common_members_label()}
        aria-pressed={membersActive}
        class="ui-icon-button focus-visible:ring-accent-icon rounded-xl transition-all outline-none focus-visible:ring-2 active:scale-95 {membersActive
          ? 'bg-accent/10 text-accent-text'
          : 'text-text-muted hover:text-text-main hover:bg-black/5 dark:hover:bg-white/10'}"
      >
        <Users size={20} strokeWidth={2.5} />
      </Button>
    {/if}

    {#if onOpenMedia}
      <Button
        variant="bare"
        onclick={onOpenMedia}
        aria-label={m.chat_media_links_files_label()}
        title={m.chat_media_links_files_label()}
        class="ui-icon-button text-text-muted hover:text-text-main focus-visible:ring-accent-icon rounded-xl transition-all outline-none hover:bg-black/5 focus-visible:ring-2 active:scale-95 dark:hover:bg-white/10"
      >
        <Images size={20} strokeWidth={2.5} />
      </Button>
    {/if}

    {#if onToggleSearch}
      <Button
        variant="bare"
        bind:el={searchToggleEl}
        onclick={onToggleSearch}
        aria-label={m.chat_search_in_conversation_label()}
        title={m.chat_search_title()}
        class="ui-icon-button focus-visible:ring-accent-icon rounded-xl transition-all outline-none focus-visible:ring-2 active:scale-95 {searchActive
          ? 'bg-accent/10 text-accent-text'
          : 'text-text-muted hover:text-text-main hover:bg-black/5 dark:hover:bg-white/10'}"
      >
        <Search size={20} strokeWidth={2.5} />
      </Button>
    {/if}

    <!--
      ONE HANDLER, ALWAYS THE PARENT'S. This used to fall back to a local `showPanel` when
      `onOpenSettings` was absent, and that fallback WAS the divergence: a channel's settings went
      up to the page and opened a modal, while a group's stayed here and opened a portalled sheet
      this component mounted itself. The page decides which panel now, so there is nothing to fall
      back to.
    -->
    {#if !isSelfConversation}
      <Button
        variant="bare"
        onclick={onOpenSettings}
        aria-label={
          isChannel
            ? m.chat_channel_settings_label()
            : isGroupConversation
              ? m.chat_group_settings_label()
              : m.chat_dm_settings_label()
        }
        class="ui-icon-button text-text-muted hover:text-text-main focus-visible:ring-accent-icon rounded-xl transition-all outline-none hover:bg-black/5 focus-visible:ring-2 active:scale-95 dark:hover:bg-white/10"
        title={m.chat_settings_title()}
      >
        <Settings size={20} strokeWidth={2.5} />
      </Button>
    {:else if onDeleteSelfConversation}
      <Button
        variant="ghost"
        icon
        onclick={onDeleteSelfConversation}
        aria-label={m.conversation_self_delete_label()}
        title={m.conversation_self_delete_label()}
        data-self-conversation-delete
      >
        <Trash2 size={20} strokeWidth={2.5} />
      </Button>
    {/if}
  </div>
</header>
