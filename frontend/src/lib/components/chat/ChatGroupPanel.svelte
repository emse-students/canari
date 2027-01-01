<script lang="ts">
  import type { SealedGroupPicture } from '$lib/utils/chat/groupActions';
  import Input from '$lib/components/ui/Input.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import NeedsConnectionNote from '$lib/components/ui/NeedsConnectionNote.svelte';
  import { uploadFailureText } from '$lib/utils/mediaRequestLimits';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { Log } from '$lib/utils/Log';
  import { copyText } from '$lib/utils/clipboard';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import { describeRefusalCode } from '$lib/utils/refusalCodes';
  import {
    Clock,
    Trash2,
    LogOut,
    UserMinus,
    Check,
    UserPlus,
    Users,
    X,
    PencilLine,
    Link2,
    Shield,
    Camera,
    Tag,
  } from '@lucide/svelte';
  import Avatar from '../shared/Avatar.svelte';
  import ProfileLink from '../shared/ProfileLink.svelte';
  import GroupAvatar from '../shared/GroupAvatar.svelte';
  import UserName from '../shared/UserName.svelte';
  import Modal from '../shared/Modal.svelte';
  import MultiUserSelector from '../shared/MultiUserSelector.svelte';
  import SquareImageCropper from '../associations/SquareImageCropper.svelte';
  import { fade } from 'svelte/transition';
  import { m } from '$lib/paraglide/messages';
  import { MediaService } from '$lib/media';
  import { getToken } from '$lib/stores/auth';
  import { userDisplayNames } from '$lib/utils/users/displayNames.svelte';
  import {
    joiningRows,
    membersByFamilyName,
    removeControlDisabled,
  } from '$lib/utils/users/memberOrder.svelte';
  import NotificationLevelControl from './NotificationLevelControl.svelte';
  import NicknamesPanel from './NicknamesPanel.svelte';
  import CallPermissionControl from './CallPermissionControl.svelte';
  import { callsAvailable } from '$lib/utils/callsAvailability';
  import { serverCallsMode } from '$lib/stores/appVersionCheck.svelte';
  import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
  import type { ConversationNotificationLevel } from '$lib/notifications/conversationLevel';

  /**
   * Props for the ChatGroupPanel component.
   * Renders the slide-in settings panel for a group or DM conversation, including
   * rename, member management, leave/delete actions, and the invite modal.
   */
  interface Props {
    /** Whether the panel is currently visible. */
    /** Display name shown in the panel identity card and used to seed the rename input. */
    effectiveDisplayName: string;
    /** Raw user/contact ID used for the DM avatar. */
    contactName: string;
    /** MLS group id (used to generate shareable invite links for group chats). */
    groupId?: string;
    /**
     * The group's name as its members dated it (`inviteLinkName`), carried in an invite link's
     * `#fragment` and never sent to the server; `null` for a group no frame has named.
     */
    inviteName?: string | null;
    /** Whether this is a group conversation (vs. a direct message). */
    isGroupConversation: boolean;
    /** Media-service id of the current group avatar; null when none is set. */
    imageMediaId?: string | null;
    /** A group with no name of its own: its avatar draws the members' faces. */
    unnamedGroup?: boolean;
    /** ID of the currently authenticated user (used to label "Toi" in the member list). */
    currentUserId: string;
    /** List of member user IDs in the group. */
    groupMembers: string[];
    /**
     * The members of `groupMembers` holding no active device in the group: listed, muted, with "aucun
     * appareil actif" (owner, 2026-11-19) - never hidden, never removed by the panel.
     */
    membersWithoutDevice?: string[];
    /** The members of `groupMembers` whose Add landed and whose device has not opened its Welcome yet. */
    membersJoining?: string[];
    /** User IDs with an invite currently in flight, shown as optimistic pending rows. */
    pendingInvites?: string[];
    /** Callback to close the panel (parent clears showPanel). */
    onClose: () => void;
    /** Callback to rename the group, receiving the new trimmed name. */
    onRename?: (name: string) => void;
    /** Callback to set the group avatar, receiving the uploaded media-service id. */
    onSetImage?: (picture: SealedGroupPicture) => void;
    /** Callback to remove a specific member from the group. */
    onRemoveMember?: (userId: string) => void;
    /** Callback to delete the group conversation. */
    onGroupDelete?: () => void;
    /** Callback fired when the current user leaves the group. */
    onGroupLeave?: () => void;
    /** Callback to invite new members by user ID array. */
    onInviteMembers?: (ids: string[]) => void;
    /**
     * Queues a `nickname` frame in this conversation ("Modifier les pseudos"); absent, the screen is
     * not offered. Its answer is whether the durable queue took the frame.
     */
    onSendNickname?: (userId: string, nickname: string | null, at: number) => Promise<boolean>;
  }

  let {
    effectiveDisplayName,
    contactName,
    groupId = '',
    inviteName = null,
    isGroupConversation,
    imageMediaId = null,
    unnamedGroup = false,
    currentUserId,
    groupMembers,
    membersWithoutDevice = [],
    membersJoining = [],
    pendingInvites = [],
    onClose,
    onRename,
    onSetImage,
    onRemoveMember,
    onGroupDelete,
    onGroupLeave,
    onInviteMembers,
    onSendNickname,
  }: Props = $props();

  // ── Nicknames ("Modifier les pseudos") ──────────────────────────────────────
  // A DM's two people are its members too: Messenger names both sides of a conversation.
  let showNicknames = $state(false);
  const nicknameMembers = $derived(
    isGroupConversation ? groupMembers : [currentUserId, contactName].filter(Boolean)
  );

  let confirmDelete = $state(false);
  let confirmLeave = $state(false);
  let showInviteModal = $state(false);
  let newMembers = $state<string[]>([]);
  let renameInput = $state('');

  // Optimistic rows: invitees still in flight and not yet in the authoritative member list.
  // THE NAMES THE REMOVE CONTROL ANNOUNCES. Every other cell of a member row renders a resolved
  // name; the control announced the raw id, which is the one surface that exists to be read out.
  const memberNames = userDisplayNames(
    () => groupMembers,
    () => groupId || null
  );
  // Read by family name (user, 2026-10-05), each row frozen in place once its profile settles.
  const memberOrder = membersByFamilyName(() => groupMembers);
  const orderedMembers = $derived(memberOrder.current);
  const withoutDevice = $derived(new Set(membersWithoutDevice));
  const joiningDevice = $derived(new Set(membersJoining));

  // Decided by what the list RENDERS, never by what the roster holds: see `joiningRows`.
  const pendingDisplay = $derived(joiningRows(pendingInvites, groupMembers, orderedMembers));

  // ── Group avatar upload ─────────────────────────────────────────────────────
  let imageUploading = $state(false);
  let imageUploadError = $state('');
  let showPhotoCropper = $state(false);
  const mediaService = new MediaService();

  /**
   * Encrypts the cropped square export on this device (the attachment path: a fresh key, the server
   * keeps only ciphertext) and reports its id AND key to the parent, which states them to the members
   * inside an MLS frame. Classed `archive`: a picture a group shows must outlive the idle sweep.
   */
  async function handlePhotoCropExport(blob: Blob) {
    showPhotoCropper = false;
    imageUploading = true;
    imageUploadError = '';
    try {
      const file = new File([blob], 'group-photo.jpg', { type: 'image/jpeg' });
      const token = await getToken();
      const ref = await mediaService.encryptAndUpload(file, token, undefined, 'archive');
      onSetImage?.({
        mediaId: ref.mediaId,
        ref: {
          key: ref.key,
          iv: ref.iv,
          mimeType: ref.mimeType,
          size: ref.size,
          ...(ref.width !== undefined ? { width: ref.width } : {}),
          ...(ref.height !== undefined ? { height: ref.height } : {}),
        },
      });
    } catch (e) {
      Log.d('chatGroupPanel.handlePhotoCropExport failed', e);
      imageUploadError = uploadFailureText(e, m.chat_group_image_upload_error());
    } finally {
      imageUploading = false;
    }
  }

  // ── Notification level (all | mentions | none), the salon's three for this conversation ──────
  //
  // The store mirrors the server's levels, loaded at sign-in. Until it has answered, nothing is
  // checked: `all` is the server's default for an unset conversation, not this side's answer to give
  // (the same rule `ChannelSettingsPanel` learnt). A failed read leaves the choice offered unchecked,
  // and a click writes an authoritative value.
  let levelLoading = $state(false);
  let levelError = $state('');
  let levelSaving = $state(false);
  const level = $derived<ConversationNotificationLevel | null>(
    notificationPreferences.loaded && groupId ? notificationPreferences.groupLevel(groupId) : null
  );

  // ONE READ PER OPENING OF THIS PANEL, whether or not sign-in's answered: a level changed on
  // another device reaches this one here (and at sign-in, and at a settings visit) - see
  // docs/wiki/services/chat-delivery.md for why that refresh is enough. Once per mount, so a failed
  // read never becomes a loop. Only a store that never answered shows "loading".
  let levelReadAsked = false;
  $effect(() => {
    if (!groupId || levelReadAsked) return;
    levelReadAsked = true;
    levelLoading = !notificationPreferences.loaded;
    void notificationPreferences.load().then((ok) => {
      levelLoading = false;
      if (!ok) console.error('[CHAT] notification levels unreadable - the control shows no level');
    });
  });

  /** Persists the chosen level; the store moves it at once and reverts a refused write. */
  async function setLevel(next: ConversationNotificationLevel) {
    if (!groupId || next === level || levelSaving) return;
    levelSaving = true;
    levelError = '';
    try {
      const ok = await notificationPreferences.setGroupLevel(groupId, next);
      if (ok) {
        Log.d(`chatGroupPanel.setLevel(${next}) saved`);
      } else {
        console.warn(`[CHAT] notification level ${next} refused for group=${groupId} - reverted`);
        levelError = m.chat_notif_level_save_error();
      }
    } finally {
      levelSaving = false;
    }
  }

  // ── Call permission (allowed | not allowed), its own setting beside the level ─────────────────
  //
  // Read in the same request as the level, so the same load above answers it and the same rule
  // holds: nothing is checked until the store has answered. Offered where a call can be placed -
  // a direct conversation of a build with calls on - and nowhere else.
  const callsControlShown = $derived(
    callsAvailable(serverCallsMode()) && !isGroupConversation && !!groupId
  );
  let callsError = $state('');
  let callsSaving = $state(false);
  const callsAllowed = $derived<boolean | null>(
    notificationPreferences.loaded && groupId ? notificationPreferences.callsAllowed(groupId) : null
  );

  /** Persists the call permission; the store moves it at once and reverts a refused write. */
  async function setCallsAllowed(next: boolean) {
    if (!groupId || next === callsAllowed || callsSaving) return;
    callsSaving = true;
    callsError = '';
    try {
      const ok = await notificationPreferences.setGroupCallsAllowed(groupId, next);
      if (ok) {
        Log.d(`chatGroupPanel.setCallsAllowed(${next}) saved`);
      } else {
        console.warn(`[CHAT] call permission ${next} refused for group=${groupId} - reverted`);
        callsError = m.chat_calls_permission_save_error();
      }
    } finally {
      callsSaving = false;
    }
  }

  // ── Shareable invite link ──────────────────────────────────────────────────
  let shareLink = $state('');
  let shareLoading = $state(false);
  let shareError = $state('');

  /** Generates a shareable group invite link and copies it to the clipboard. */
  async function generateShareLink() {
    if (!groupId) {
      shareError = m.chat_group_no_group_error();
      return;
    }
    shareLoading = true;
    shareError = '';
    const id = groupId;
    const name = inviteName;
    // THE LINK IS MINTED ON THE TAP, so it is handed to `copyText` as a PROMISE, synchronously:
    // WebKit refuses a clipboard write after an awaited round trip. A refusal is toasted by the
    // helper; the link stays visible for a manual copy.
    const link = (async () => {
      const { createGroupInvite } = await import('$lib/mls/groupInvites');
      const { publicAppUrl } = await import('$lib/utils/publicAppUrl');
      const { withInviteNameFragment } = await import('$lib/mls/groupInviteName');
      const { token } = await createGroupInvite(id);
      // The name rides in the fragment, which no request carries (sealed names, step 3).
      shareLink = withInviteNameFragment(publicAppUrl(`/g/join/${token}`), name);
      Log.d(`chatGroupPanel.generateShareLink minted named=${name !== null}`);
      return shareLink;
    })();
    try {
      await copyText(link, { what: 'link' });
    } catch (e) {
      Log.d('chatGroupPanel.generateShareLink failed', e);
      shareError = describeRefusalCode(refusalCode(e)) ?? m.chat_group_link_generation_error();
    } finally {
      shareLoading = false;
    }
  }

  // Reset internal state each time the panel is opened.
  //
  // THE SHARE-LINK FIELDS BELONG HERE AND WERE MISSING. This effect reset the rename input and the
  // two confirmations, so opening the panel on another conversation carried `shareLink` over - and
  // the panel then rendered the PREVIOUS group's join URL, with "Regenerer" and "Lien copie", under
  // the new group's name. A join link is a capability to enter one specific group, so the user who
  // copies what the panel shows hands out access to the group they just left, to an audience chosen
  // for the one they are looking at. Clearing is the whole fix: a link the panel did not generate
  // this session is a link it must not claim to have.
  $effect(() => {
    // Keyed on the conversation rather than on a `showPanel` flag: the panel is MOUNTED only while
    // it is showing now, so "opened" and "landed on another group" are the same event here.
    void groupId;
    renameInput = effectiveDisplayName;
    confirmDelete = false;
    confirmLeave = false;
    shareLink = '';
    shareError = '';
  });

  function submitRename() {
    const name = renameInput.trim();
    if (name && name !== effectiveDisplayName) {
      onRename?.(name);
    }
    onClose();
  }

  function handleRenameKey(e: KeyboardEvent) {
    if (e.key === 'Enter') submitRename();
    if (e.key === 'Escape') onClose();
  }

  function closePanel() {
    confirmDelete = false;
    confirmLeave = false;
    onClose();
  }

  function handleInviteMembers() {
    if (newMembers.length > 0 && onInviteMembers) {
      onInviteMembers(newMembers);
      newMembers = [];
      showInviteModal = false;
    }
  }
</script>

<!--
  CONTENT ONLY. This was the FOURTH mechanism for showing something about a conversation - a
  portalled `fixed inset-0` sheet with its own scrim, its own `role="dialog"`, its own header and
  its own 28rem width - reached from the same gear icon that opens the channel settings, which were
  a modal. Two buttons that mean "tell me about this conversation" drew themselves two different
  ways depending on whether it was a channel. `ConversationSidePanel` owns the shell; the subtitle
  that used to sit under the heading is gone with it, because the panel's title bar has one line.
-->
<div
  class="keyboard-aware-panel-scroll flex min-h-0 flex-1 flex-col gap-6 px-(--side-panel-inset) py-5 @md:py-6"
>
  <!-- Group/contact identity card -->
  <div
    class="bg-cn-surface flex items-center gap-4 rounded-2xl border border-black/5 px-4 py-4 shadow-sm dark:border-white/10"
  >
    {#if isGroupConversation}
      <Button
        variant="bare"
        type="button"
        onclick={() => (showPhotoCropper = true)}
        disabled={imageUploading}
        aria-label={m.chat_group_change_photo_label()}
        title={m.chat_group_change_photo_label()}
        class="group/avatar squircle focus-visible:ring-accent-icon relative h-[3.25rem] w-[3.25rem] shrink-0 overflow-hidden shadow-inner transition-transform outline-none focus-visible:ring-2 active:scale-95 disabled:opacity-60"
      >
        <GroupAvatar
          id={groupId}
          {imageMediaId}
          name={effectiveDisplayName}
          unnamed={unnamedGroup}
          fill
        />
        <span
          class="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 transition-opacity group-hover/avatar:opacity-100"
        >
          {#if imageUploading}
            <Clock size={18} class="animate-spin" strokeWidth={2.5} />
          {:else}
            <Camera size={18} strokeWidth={2.5} />
          {/if}
        </span>
      </Button>
    {:else}
      <Avatar userId={contactName} size="lg" fallbackLabel={effectiveDisplayName} />
    {/if}
    <div class="min-w-0 flex-1">
      <div class="text-text-main text-fade mb-1 text-base font-bold">
        <EmojiText text={effectiveDisplayName} />
      </div>
      <div class="text-text-muted text-2xs inline-flex items-center gap-1.5 font-bold">
        <!--
                UNCONDITIONAL, BECAUSE IT STATES A FACT ABOUT THE CONVERSATION AND NOT ABOUT THIS
                DEVICE. It used to fork on `isReady` and show an amber "not joined" line, which is
                the machinery the user asked to stop exposing: the conversation is end-to-end
                encrypted whether or not this device already holds a key for it, and whether it
                does is a transient the recovery ladder owns. The only progress a user may see is
                "en cours de reception".
              -->
        <Shield size={14} class="text-emerald-500" strokeWidth={2.5} />
        {m.chat_group_secured_sync_label()}
      </div>
    </div>
  </div>

  {#if imageUploadError}
    <p class="-mt-3 px-1 text-xs font-medium text-red-600 dark:text-red-400">
      {imageUploadError}
    </p>
  {/if}

  <!-- Rename section -->
  {#if isGroupConversation}
    <div
      class="bg-cn-surface flex flex-col gap-3 rounded-2xl border border-black/5 p-4 shadow-sm @md:p-5 dark:border-white/10"
    >
      <label
        for="group-rename-input"
        class="text-text-muted text-2xs mb-1 inline-flex items-center gap-2 font-bold"
      >
        <PencilLine size={14} />
        {m.chat_group_name_label()}
      </label>
      <div class="flex flex-col gap-3 @md:flex-row">
        <Input
          id="group-rename-input"
          type="text"
          bind:value={renameInput}
          onkeydown={handleRenameKey}
          class="min-w-0 flex-1"
        />
        <Button onclick={submitRename} aria-label={m.chat_group_validate_rename_label()}>
          <Check size={16} strokeWidth={3} />
          {m.common_validate_button()}
        </Button>
      </div>
    </div>
  {/if}

  <!-- Notifications: this account's level for this conversation, group or direct message. -->
  {#if groupId}
    <div
      class="bg-cn-surface flex flex-col rounded-2xl border border-black/5 p-4 shadow-sm @md:p-5 dark:border-white/10"
    >
      <NotificationLevelControl
        {level}
        loading={levelLoading}
        saving={levelSaving}
        description={
          isGroupConversation
            ? m.chat_group_notifications_description()
            : m.chat_dm_notifications_description()
        }
        headingId="group-notif-heading"
        error={levelError}
        onSelect={(next) => void setLevel(next)}
      />
      {#if callsControlShown}
        <CallPermissionControl
          allowed={callsAllowed}
          loading={levelLoading}
          saving={callsSaving}
          headingId="group-calls-heading"
          error={callsError}
          onSelect={(next) => void setCallsAllowed(next)}
        />
      {/if}
    </div>
  {/if}

  {#if groupId && onSendNickname}
    <Button
      variant="secondary"
      class="w-full justify-start"
      data-open-nicknames
      onclick={() => (showNicknames = true)}
    >
      <Tag size={16} />
      {m.chat_nicknames_open_button()}
    </Button>
  {/if}

  <!--
    Invite link section.

    A CARD, LIKE EVERY OTHER SECTION OF THIS PANEL. It was the one block with no surface under it -
    a label, a paragraph and a button lying directly on the panel between two cards - and each of
    its children carried `px-1` to imitate the inset of the card it did not have. The user read the
    result as the panel being broken, which it looked like. The rename card beside it is the shape
    copied: same radius, same border, same label row with an icon.
  -->
  {#if isGroupConversation && groupId}
    <div
      class="bg-cn-surface flex flex-col gap-3 rounded-2xl border border-black/5 p-4 shadow-sm @md:p-5 dark:border-white/10"
    >
      <span class="text-text-muted text-2xs inline-flex items-center gap-2 font-bold">
        <Link2 size={14} />
        {m.chat_group_invite_link_title()}
      </span>
      <p class="text-text-muted -mt-1 text-xs leading-relaxed">
        {m.chat_group_invite_link_description()}
      </p>
      {#if shareLink}
        <div class="flex items-center gap-2">
          <Input type="text" readonly value={shareLink} class="min-w-0 flex-1" />
          <Button variant="secondary" size="compact" class="shrink-0" onclick={generateShareLink}>
            {m.chat_group_regenerate_button()}
          </Button>
        </div>
      {:else}
        <Button
          variant="soft"
          size="compact"
          onclick={generateShareLink}
          disabled={shareLoading}
          class="self-start"
        >
          {shareLoading ? m.common_generating_label() : m.chat_group_generate_link_button()}
        </Button>
      {/if}
      {#if shareError}
        <p class="text-xs font-medium text-red-600 dark:text-red-400">{shareError}</p>
      {/if}
    </div>
  {/if}

  <!-- Members section -->
  {#if isGroupConversation}
    <div class="flex flex-col gap-3">
      <div class="flex items-center justify-between gap-2 px-1">
        <span class="text-text-muted text-2xs inline-flex items-center gap-2 font-bold">
          <Users size={14} />
          {m.chat_group_members_count_label({ count: groupMembers.length })}
        </span>
        <Button
          variant="soft"
          size="compact"
          onclick={() => {
            showInviteModal = true;
          }}
        >
          <UserPlus size={14} strokeWidth={2.5} />
          {m.common_add_button()}
        </Button>
      </div>

      {#if groupMembers.length > 0 || pendingDisplay.length > 0}
        <div
          class="bg-cn-surface overflow-hidden rounded-2xl border border-black/5 shadow-sm dark:border-white/10"
        >
          <ul class="flex max-h-[35dvh] flex-col overflow-y-auto">
            {#if groupMembers.length > 0 && orderedMembers.length === 0}
              <!-- No member's name has settled yet: a list shown now would reorder itself. -->
              <li class="text-text-muted px-4 py-3.5 text-center text-sm">
                {m.chat_community_loading_members()}
              </li>
            {/if}
            {#each orderedMembers as member, index (member)}
              <li
                class="flex items-center justify-between gap-3 px-4 py-3.5 {index !==
                  orderedMembers.length - 1 || pendingDisplay.length > 0
                  ? 'border-b border-black/5 dark:border-white/5'
                  : ''}"
              >
                <div class="flex min-w-0 items-center gap-3">
                  <ProfileLink userId={member}>
                    <span class={withoutDevice.has(member) ? 'opacity-60' : ''}>
                      <Avatar userId={member} size="sm" />
                    </span>
                  </ProfileLink>
                  <UserName
                    userId={member}
                    scope={groupId || null}
                    class={
                      withoutDevice.has(member)
                        ? 'text-text-muted text-fade text-sm font-semibold'
                        : 'text-text-main text-fade text-sm font-semibold'
                    }
                  />
                  {#if currentUserId && member.toLowerCase() === currentUserId.toLowerCase()}
                    <span
                      class="text-2xs bg-accent/10 text-accent-text shrink-0 rounded-md px-1.5 py-0.5 font-bold"
                    >
                      {m.common_you_label()}
                    </span>
                  {/if}
                  {#if withoutDevice.has(member)}
                    <span
                      id="member-state-{member}"
                      data-member-no-device={member}
                      class="text-text-muted text-2xs shrink-0 rounded-md bg-black/5 px-1.5 py-0.5 font-bold dark:bg-white/10"
                    >
                      {m.chat_group_member_no_device_label()}
                    </span>
                  {/if}
                  {#if joiningDevice.has(member)}
                    <span
                      id="member-state-{member}"
                      data-member-joining={member}
                      class="text-text-muted text-2xs shrink-0 rounded-md bg-black/5 px-1.5 py-0.5 font-bold dark:bg-white/10"
                    >
                      {m.chat_group_member_joining_label()}
                    </span>
                  {/if}
                </div>

                {#if
                  onRemoveMember &&
                  !(currentUserId && member.toLowerCase() === currentUserId.toLowerCase())
                }
                  <!--
                          Never offered on your own row: removing yourself is leaving the group, not
                          an admin action on a member.
                        -->
                  <!--
                          THE ACCESSIBLE NAME IS THE ONE SURFACE THAT EXISTS TO BE READ ALOUD, and it
                          was the only one saying the id: every other cell of this row renders a
                          resolved name (`UserName` right above), while the control announced
                          "Retirer <64 hex>". `data-remove-member` carries the id for the campaign,
                          which used to address members through the label - the same one-attribute
                          pattern `data-conversation-tile` and `data-channel-row` already use.
                        -->
                  <!--
                          NOT LIVE WHILE A LOOKUP IS PENDING (`removeControlDisabled`): a member
                          whose lookup is in flight will be inserted and move the rows below it.
                          This only NARROWS the window - rows still move when a newcomer settles
                          later, or a member leaves or is removed elsewhere. The GUARANTEE is the
                          confirmation, which names the member this row carries.
                        -->
                  <Button
                    variant="bare"
                    data-remove-member={member}
                    aria-describedby={
                      withoutDevice.has(member) || joiningDevice.has(member)
                        ? `member-state-${member}`
                        : undefined
                    }
                    disabled={removeControlDisabled(false, memberOrder.pending)}
                    onclick={() => onRemoveMember?.(member)}
                    aria-label={m.chat_group_remove_member_label({
                      member: memberNames.get(member) ?? member,
                    })}
                    title={m.chat_group_remove_member_title()}
                    class="ui-icon-button text-text-muted rounded-xl bg-black/5 transition-all outline-none hover:bg-red-500/10 hover:text-red-500 focus-visible:ring-2 focus-visible:ring-red-500 active:scale-95 disabled:opacity-40 dark:bg-white/5"
                  >
                    <UserMinus size={16} />
                  </Button>
                {/if}
              </li>
            {/each}
            {#each pendingDisplay as pending, index (pending)}
              <li
                class="flex items-center justify-between gap-3 px-4 py-3.5 opacity-70 {index !==
                pendingDisplay.length - 1
                  ? 'border-b border-black/5 dark:border-white/5'
                  : ''}"
              >
                <div class="flex min-w-0 items-center gap-3">
                  <Avatar userId={pending} size="sm" />
                  <UserName
                    userId={pending}
                    scope={groupId || null}
                    class="text-text-main text-fade text-sm font-semibold"
                  />
                </div>
                <span
                  class="text-2xs bg-accent/10 text-accent-text shrink-0 animate-pulse rounded-md px-2 py-0.5 font-bold"
                >
                  {m.chat_group_invite_pending_label()}
                </span>
              </li>
            {/each}
          </ul>
        </div>
      {:else}
        <EmptyState layout="inline" titleLevel="p" title={m.chat_group_no_members_label()} />
      {/if}
    </div>
  {/if}

  <!-- Leave / delete section (panel footer) -->
  {#if onGroupLeave || onGroupDelete}
    <div
      class="keyboard-aware-panel-footer bg-cn-surface mt-auto flex flex-col gap-3 border-t border-black/5 px-(--side-panel-inset) py-5 @md:py-6 dark:border-white/10"
    >
      <!-- A direct message has no group to leave: it is deleted, never left. -->
      {#if isGroupConversation && onGroupLeave && !confirmLeave && !confirmDelete}
        <Button
          variant="danger-outline"
          class="w-full"
          onclick={() => {
            confirmLeave = true;
          }}
        >
          <LogOut size={18} strokeWidth={2.5} />
          {m.chat_group_leave_button()}
        </Button>
      {/if}

      {#if confirmLeave}
        <div class="flex flex-col gap-3" transition:fade={{ duration: 150 }}>
          <p class="text-center text-xs font-bold text-orange-500">
            {m.chat_group_leave_confirm_question()}
          </p>
          <div class="flex gap-3">
            <Button
              variant="secondary"
              class="flex-1"
              onclick={() => {
                confirmLeave = false;
              }}
            >
              {m.common_cancel_button()}
            </Button>
            <Button
              variant="danger"
              onclick={() => {
                onGroupLeave?.();
                closePanel();
              }}
              class="flex-1"
            >
              {m.common_leave_button()}
            </Button>
          </div>
        </div>
      {/if}

      {#if onGroupDelete && !confirmLeave}
        {#if !confirmDelete}
          <Button
            variant="danger-outline"
            class="w-full"
            onclick={() => {
              confirmDelete = true;
            }}
          >
            <Trash2 size={18} strokeWidth={2.5} />
            {isGroupConversation
              ? m.chat_group_delete_group_button()
              : m.chat_group_delete_dm_button()}
          </Button>
        {:else}
          <div class="flex flex-col gap-3" transition:fade={{ duration: 150 }}>
            <p class="text-center text-xs font-bold text-red-500">
              {m.chat_group_delete_confirm_question()}
            </p>
            <div class="flex gap-3">
              <Button
                variant="secondary"
                class="flex-1"
                onclick={() => {
                  confirmDelete = false;
                }}
              >
                {m.common_cancel_button()}
              </Button>
              <Button
                variant="danger"
                class="flex-1"
                onclick={() => {
                  onGroupDelete?.();
                  closePanel();
                }}
              >
                {m.common_delete_button()}
              </Button>
            </div>
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</div>

{#if groupId && onSendNickname}
  <NicknamesPanel
    open={showNicknames}
    members={nicknameMembers}
    viewerId={currentUserId}
    place={{ kind: 'group', scope: groupId, send: onSendNickname }}
    onClose={() => (showNicknames = false)}
  />
{/if}

<!-- Group photo cropper -->
<Modal
  variant="form"
  open={showPhotoCropper}
  onClose={() => (showPhotoCropper = false)}
  title={m.chat_group_change_photo_label()}
  maxWidth="max-w-lg"
>
  <SquareImageCropper
    onExport={handlePhotoCropExport}
    onCancel={() => (showPhotoCropper = false)}
    outputFormat="jpeg"
  />
</Modal>

<!-- Invite modal -->
<Modal
  variant="form"
  open={showInviteModal}
  onClose={() => {
    showInviteModal = false;
    newMembers = [];
  }}
  title={m.chat_group_invite_modal_title()}
>
  <div class="space-y-5 px-1">
    <p class="text-text-muted text-sm leading-relaxed font-medium">
      {m.chat_group_invite_description_prefix()}
      <span class="text-text-main font-bold"><EmojiText text={effectiveDisplayName} /></span>
      {m.chat_group_invite_description_suffix()}
    </p>

    <!--
      YOU CANNOT INVITE SOMEONE WHO IS ALREADY HERE, AND THAT INCLUDES YOURSELF.
      All three lists were already in this component's props and simply were not wired, so the
      picker offered existing members and the current user. Picking one enabled the submit button,
      submitting closed the modal exactly like a real invitation, and the roster did not move - a
      success that did nothing. Excluding them at the source is the fix; refusing them afterwards
      would only move the silence one step later.
    -->
    <MultiUserSelector
      users={newMembers}
      excludeIds={[...groupMembers, ...pendingInvites, currentUserId]}
      onUsersChange={(users) => {
        newMembers = users;
      }}
    />

    <NeedsConnectionNote id="group-invite-needs-connection" />
    <Button
      class="mt-2 w-full"
      requiresServer
      aria-describedby="group-invite-needs-connection"
      onclick={handleInviteMembers}
      disabled={newMembers.length === 0}
    >
      {m.chat_group_send_invite_button()}{newMembers.length > 0 ? ` (${newMembers.length})` : ''}
    </Button>
  </div>
</Modal>
