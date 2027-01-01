<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import { Log } from '$lib/utils/Log';
  import { confirmMemberRemoval } from '$lib/utils/users/memberRemovalConfirm';
  import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
  import {
    Settings,
    Trash2,
    LogOut,
    Check,
    Loader,
    Lock,
    Globe,
    MessageSquareText,
  } from '@lucide/svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import Avatar from '../shared/Avatar.svelte';
  import UserName from '../shared/UserName.svelte';
  import UserAutocomplete from '../shared/UserAutocomplete.svelte';
  import {
    channelService,
    type ChannelAccessState,
    type ChannelNotificationLevel,
    type ChannelWritePolicy,
  } from '$lib/services/ChannelService';
  import { m } from '$lib/paraglide/messages';
  import { describeCommunityRefusal } from '$lib/utils/chat/communityErrors';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import { noteSalonNotificationLevel } from '$lib/utils/chat/salonUnread';
  import Picker from '../ui/Picker.svelte';
  import NotificationLevelControl from './NotificationLevelControl.svelte';
  import type { PickerOption } from '../ui/picker';
  import { admitSalonGrantee } from '$lib/utils/graine/admitNewcomer';
  import { commitSalonRevoke, committingDeviceId } from '$lib/utils/graine/commitRemoval';
  import { untrack } from 'svelte';
  import { appendLog, globalChannels } from '$lib/stores/globalChatSingleton.svelte';
  import { summarizeWriterRoles } from '$lib/utils/chat/channelWritePolicy';

  interface ChannelSidebarItem {
    id: string;
    name: string;
    isPrivate?: boolean;
  }

  interface ChannelSidebarWorkspace {
    id: string;
    name: string;
    /** Real workspace UUID (the sidebar `id` is a slug-based local id). */
    workspaceDbId?: string | null;
    /** The server's verdict on whether this user may govern the community's salons. */
    viewerCanManageChannels?: boolean;
    channels: ChannelSidebarItem[];
  }

  interface Props {
    /** ID of the channel being configured. */
    selectedChannelId: string;
    /** List of workspaces and their channels, used to resolve the channel name. */
    channelWorkspaces: ChannelSidebarWorkspace[];
    /** Callback to rename the channel. */
    onRenameChannel?: (channelId: string, newName: string) => void;
    /** Callback to permanently delete the channel. */
    onDeleteChannel?: (channelId: string) => void;
    /** Callback fired when the current user leaves the channel. */
    onLeaveChannel?: (channelId: string) => void;
    /**
     * Dismisses the panel.
     *
     * NOT the close button - that lives in `ConversationSidePanel`'s header with every other
     * panel's. This is for the two actions that destroy the thing being configured: after leaving
     * or deleting a channel there is nothing left for this panel to show.
     */
    onClose: () => void;
  }

  let {
    selectedChannelId,
    channelWorkspaces,
    onRenameChannel,
    onDeleteChannel,
    onLeaveChannel,
    onClose,
  }: Props = $props();

  let activeTab = $state<'general' | 'access'>('general');

  let selectedWorkspace = $derived(
    channelWorkspaces.find((w) => w.channels.some((c) => c.id === selectedChannelId))
  );

  let selectedChannel = $derived(
    selectedWorkspace?.channels.find((c) => c.id === selectedChannelId)
  );

  /**
   * THE SERVER'S DECISION, NEVER A RULE RE-DERIVED HERE. Rename, delete, visibility, write policy
   * and the allowlist all refuse without `channel.manage` (or `workspace.manage`); this panel used
   * to offer every one of them to any member, who read the 403 behind the confirmation as a broken
   * app. The flag comes from the workspace listing and moves live with `workspace.role.changed`, so
   * a member demoted with the panel open loses the controls then. Absent means no.
   */
  let canManage = $derived(selectedWorkspace?.viewerCanManageChannels ?? false);

  let channelNameInput = $state('');

  // Ensure the input updates when switching channels.
  $effect(() => {
    if (selectedChannel) {
      channelNameInput = selectedChannel.name;
    }
  });

  // ── Access control state ─────────────────────────────────────────────────
  let accessLoading = $state(false);
  /** Only for the INITIAL load - it gates the whole card, below. */
  let accessError = $state('');
  /**
   * For a toggle or write-policy write that failed AFTER the card loaded - shown inline, like
   * `membersError` beside it, never in place of the form: the data on screen is still good, only
   * the last write was refused, and hiding the toggle behind the message would strand whoever
   * needs to retry it with nothing left to click.
   */
  let saveError = $state('');
  /** True while the privacy toggle's confirmed choice is being written to the server. */
  let privacySaving = $state(false);
  /** True while a write-policy pick is being written to the server. */
  let writePolicySaving = $state(false);
  let accessIsPrivate = $state(false);
  let accessAllowedUserIds = $state<string[]>([]);
  /** The channel whose access settings are on screen; '' until one has loaded. */
  let accessLoadedFor = $state('');
  let addingUserId = $state('');
  let memberAdding = $state(false);
  let writePolicy = $state<ChannelWritePolicy>('everyone');
  /** The server's lists of roles each restricted policy admits (by what they grant), from the read. */
  let writerRoles = $state<ChannelAccessState['writerRoles']>(undefined);
  /** Which roles the selected policy currently admits, and whether that is the admins alone. */
  const writerSummary = $derived(summarizeWriterRoles(writePolicy, writerRoles));

  /*
   * A ROLE EDIT WHILE THIS TAB IS OPEN RE-READS WHO QUALIFIES. `workspace.role.permissions` reaches
   * every member and lands in `globalChannels.rolePermissions` (a new object per event), so an admin
   * ticking "Modérer les messages" in the roles grid sees the warning here clear without reopening
   * the panel. Only the lists are re-read and applied: the access on screen is left alone, so this
   * never races an access write.
   */
  let seenRolePermissions = globalChannels.rolePermissions;
  $effect(() => {
    const current = globalChannels.rolePermissions;
    if (current === seenRolePermissions) return;
    seenRolePermissions = current;
    untrack(() => {
      if (activeTab === 'access' && accessLoadedFor === selectedChannelId) {
        void refreshWriterRoles(selectedChannelId);
      }
    });
  });

  /** Re-reads the roles each policy admits after a role edit; anything else on screen is kept. */
  async function refreshWriterRoles(channelId: string) {
    try {
      const state = await channelService.getChannelAccess(channelId);
      if (channelId !== selectedChannelId || !state.writerRoles) return;
      writerRoles = state.writerRoles;
      appendLog(`[CHANNEL] writer roles re-read after a role edit ${channelId.slice(0, 8)}`);
    } catch (e) {
      Log.i('channelSettings.refreshWriterRoles failed - the previous lists stay on screen', e);
    }
  }
  /**
   * The server's revision of the access on screen, sent as the BASE of every write here. The list
   * this panel holds is the one it read; a grant made since by someone else is absent from it, and
   * without a base the server read that absence as a removal and cut the grantee off, answering 200.
   */
  let accessRevision = $state(0);

  /** The three write policies, most open first. */
  const writePolicyOptions = $derived<PickerOption[]>([
    { value: 'everyone', label: m.chat_channel_write_everyone() },
    { value: 'admins_moderators', label: m.chat_channel_write_admins_mods() },
    { value: 'admins', label: m.chat_channel_write_admins() },
  ] satisfies { value: ChannelWritePolicy; label: string }[]);

  // ── Member access list (for removing users from private channel) ───────
  let membersLoading = $state(false);
  let membersError = $state('');
  let channelMembers = $state<
    Array<{ id: string; userId: string; role: string; joinedAt: string }>
  >([]);
  let memberRemoving = $state<Record<string, boolean>>({});

  /*
   * (Re)load the access settings whenever the tab is shown for a channel they were not loaded for.
   *
   * KEYED ON THE CHANNEL, because the panel is NOT remounted when the selected channel changes. The
   * reset that used to live here was guarded by `!open` - `window.open`, never false (see the
   * notification effect below) - so it never ran: switching salons with this tab open kept the
   * previous salon's allowlist on screen, and "Enregistrer" would have written it onto the new one.
   */
  $effect(() => {
    if (activeTab === 'access' && selectedChannelId && accessLoadedFor !== selectedChannelId) {
      void loadChannelAccess(selectedChannelId);
    }
  });

  /** Derived list of workspace member IDs for filtering the user autocomplete. */
  let workspaceMemberIds = $derived(channelMembers.map((m) => m.userId));

  async function loadChannelAccess(channelId: string) {
    Log.d('channelSettings.loadChannelAccess', channelId);
    accessLoadedFor = channelId;
    accessLoading = true;
    accessError = '';
    saveError = '';
    addingUserId = '';
    memberRemoving = {};
    try {
      const data = await channelService.getChannelAccess(channelId);
      if (channelId !== selectedChannelId) {
        Log.d('channelSettings.loadChannelAccess superseded', channelId);
        return;
      }
      applyAccess(data);
      // Always load the member list so the user autocomplete is scoped to workspace members.
      await loadMembers();
    } catch (e) {
      Log.d('channelSettings.loadChannelAccess failed', e);
      accessError = m.chat_channel_access_load_error();
    } finally {
      accessLoading = false;
    }
  }

  async function loadMembers() {
    membersLoading = true;
    membersError = '';
    try {
      // Workspace scope on purpose: this panel manages community membership, and the private
      // access picker has to offer people who are not in the channel yet.
      channelMembers = await channelService.listMembers(selectedChannelId, 'workspace');
    } catch (e) {
      Log.d('channelSettings.loadMembers failed', e);
      membersError = m.chat_channel_load_members_error();
    } finally {
      membersLoading = false;
    }
  }

  /**
   * What a failed access write tells the user - ONE mapping for every control that changes who
   * reads the salon (visibility, write policy, adding and removing a member). A coded refusal (someone
   * losing access holds more than the actor, the salon changed meanwhile) is named; anything else is the control's own generic error.
   */
  function accessWriteError(e: unknown, generic: string): string {
    return describeCommunityRefusal(refusalCode(e)) ?? generic;
  }

  /**
   * ONE ACCESS WRITE AT A TIME, across every gesture of this tab. Two of this panel's own writes in
   * flight would share one base revision, and the second would be refused as stale by the first -
   * a 409 the admin caused against nobody. Not reactive: it gates a click, it draws nothing.
   */
  let accessWriteInFlight = false;

  /** Takes the access-write slot for `gesture`, or logs and answers false when one is in flight. */
  function claimAccessWrite(gesture: string): boolean {
    if (accessWriteInFlight) {
      Log.d('channelSettings access write ignored, another one is in flight', gesture);
      return false;
    }
    accessWriteInFlight = true;
    return true;
  }

  /** Puts the server's answer on screen - visibility, allowlist, write policy and revision. */
  function applyAccess(state: ChannelAccessState) {
    accessIsPrivate = state.isPrivate;
    accessAllowedUserIds = state.allowedUsers ?? [];
    writePolicy = state.writePolicy ?? 'everyone';
    // Only the READ carries the lists; a write's answer leaves the ones on screen, which a write to
    // this salon's access does not change.
    if (state.writerRoles) writerRoles = state.writerRoles;
    accessRevision = state.accessRevision;
  }

  /**
   * Reads the access again, keeping every message on screen - the answer to a write refused because
   * the salon moved, and to a write that succeeded on top of somebody else's.
   */
  async function refreshAccess(channelId: string) {
    Log.d('channelSettings.refreshAccess', channelId);
    try {
      const data = await channelService.getChannelAccess(channelId);
      if (channelId !== selectedChannelId) {
        Log.d('channelSettings.refreshAccess superseded', channelId);
        return;
      }
      applyAccess(data);
    } catch (e) {
      // The list on screen is now known to be stale and could not be replaced: say so, rather than
      // leave a list the next write would be refused over anyway.
      console.warn('[CHANNEL] access re-read failed after a stale write', e);
      saveError = m.chat_channel_access_load_error();
    }
  }

  /**
   * After a successful write made at `base`: the answer is the panel's new state when it is the very
   * next revision - nobody else wrote in between, so the answer is this panel's own edit and nothing
   * more. Any other revision means another write landed too, and only a fresh read shows it.
   */
  async function afterAccessWrite(channelId: string, base: number, answer: ChannelAccessState) {
    if (channelId !== selectedChannelId) return;
    if (answer.accessRevision === base + 1) {
      applyAccess(answer);
      return;
    }
    Log.d('channelSettings.afterAccessWrite another write landed', {
      channelId,
      base,
      revision: answer.accessRevision,
    });
    await refreshAccess(channelId);
  }

  /**
   * What a refused access write leaves on screen. `CHANNEL_ACCESS_CHANGED` means the list shown is
   * stale, and `CHANNEL_GRANTEE_NOT_MEMBER` that someone it grants left the community meanwhile -
   * so in both it is read again BEFORE the refusal is named, and the admin decides on the real one.
   * A grantee who is not a member also takes the pick with them and refreshes the member list the
   * picker offers, so the person who left cannot be picked again from a stale list.
   */
  async function accessWriteRefused(channelId: string, e: unknown, generic: string) {
    const code = refusalCode(e);
    if (code === 'CHANNEL_ACCESS_CHANGED' || code === 'CHANNEL_GRANTEE_NOT_MEMBER') {
      Log.d('channelSettings.accessWriteRefused reading the access again', { channelId, code });
      await refreshAccess(channelId);
    }
    if (code === 'CHANNEL_GRANTEE_NOT_MEMBER' && channelId === selectedChannelId) {
      Log.d(
        'channelSettings.accessWriteRefused grantee not a member, reloading the picker',
        channelId
      );
      addingUserId = '';
      await loadMembers();
    }
    return accessWriteError(e, generic);
  }

  /**
   * Flips visibility ON THE SERVER, at once, behind a confirmation - the same shape as removing a
   * member (below): both change who can read the channel, and both used to be deferred to
   * "Enregistrer", which production went five hours without a single member ever pressing (see
   * `addAllowedUser`'s history). The button is gone; every control here is now final on its own.
   * `accessIsPrivate` is not flipped until the write succeeds, so it stays the server's truth at
   * every moment nothing is in flight - there is no separate "pending" toggle state to track.
   */
  async function handleSetPrivacy(next: boolean) {
    if (privacySaving || next === accessIsPrivate) return;
    const confirmed = await showConfirm(
      next ? m.chat_channel_make_private_confirm() : m.chat_channel_make_public_confirm(),
      { danger: !next }
    );
    if (!confirmed) return;
    if (!claimAccessWrite('privacy')) return;
    privacySaving = true;
    saveError = '';
    const channelId = selectedChannelId;
    const base = accessRevision;
    try {
      const answer = await channelService.updateChannelAccess(
        channelId,
        base,
        next,
        accessAllowedUserIds
      );
      // The answer, not `next`: going private also grants whoever flipped it (server-side).
      await afterAccessWrite(channelId, base, answer);
    } catch (e) {
      Log.d('channelSettings.handleSetPrivacy failed', e);
      saveError = await accessWriteRefused(channelId, e, m.chat_channel_access_save_error());
    } finally {
      privacySaving = false;
      accessWriteInFlight = false;
    }
  }

  /** Persists the chosen write policy optimistically, reverting on failure - same shape as `setNotifLevel`. */
  async function setWritePolicy(next: ChannelWritePolicy) {
    if (next === writePolicy || writePolicySaving) return;
    if (!claimAccessWrite('writePolicy')) return;
    const previous = writePolicy;
    writePolicy = next;
    writePolicySaving = true;
    saveError = '';
    const channelId = selectedChannelId;
    const base = accessRevision;
    try {
      const answer = await channelService.updateChannelAccess(
        channelId,
        base,
        accessIsPrivate,
        accessAllowedUserIds,
        next
      );
      await afterAccessWrite(channelId, base, answer);
    } catch (e) {
      Log.d('channelSettings.setWritePolicy failed', e);
      writePolicy = previous;
      saveError = await accessWriteRefused(channelId, e, m.chat_channel_access_save_error());
    } finally {
      writePolicySaving = false;
      accessWriteInFlight = false;
    }
  }

  /**
   * Grants one person access to the private salon, ON THE SERVER, at once.
   *
   * It used to append to a local list that only "Enregistrer" sent, while the trash beside each row
   * removed on the server immediately. Production received no save at all for a salon whose owner
   * had added a member and reloaded (2026-09-27): the two controls of one list disagreed about
   * whether a click was final. Every control on this tab is final now - visibility and write policy
   * included - so this sends `isPrivate` as the server already holds it, and no write policy at all.
   */
  async function addAllowedUser() {
    const uid = addingUserId.trim().toLowerCase();
    Log.d('channelSettings.addAllowedUser', { channelId: selectedChannelId, userId: uid });
    if (!uid || accessAllowedUserIds.includes(uid)) {
      addingUserId = '';
      return;
    }
    if (!claimAccessWrite('add')) return;
    memberAdding = true;
    accessError = '';
    const next = [...accessAllowedUserIds, uid];
    const channelId = selectedChannelId;
    const base = accessRevision;
    try {
      const answer = await channelService.updateChannelAccess(
        channelId,
        base,
        accessIsPrivate,
        next
      );
      addingUserId = '';
      await afterAccessWrite(channelId, base, answer);
      // Whoever admits a newcomer Welcomes them (channel-encryption section 20): the grantee's
      // phone may be shut, and only a device holding the salon's key group can add them to it.
      // Not awaited and never throws - the grant has already succeeded, every outcome is logged.
      if (answer.isPrivate) void admitSalonGrantee(channelId, uid, appendLog);
    } catch (e) {
      Log.d('channelSettings.addAllowedUser failed', e);
      membersError = await accessWriteRefused(channelId, e, m.chat_channel_add_access_error());
    } finally {
      memberAdding = false;
      accessWriteInFlight = false;
    }
  }

  async function handleRemoveMemberFromChannel(userId: string) {
    const confirmed = await confirmMemberRemoval(userId, m.chat_channel_remove_access_confirm);
    if (!confirmed) {
      Log.d('channelSettings.handleRemoveMemberFromChannel declined at its confirmation', {
        userId,
      });
      return;
    }
    if (!claimAccessWrite('remove')) return;
    memberRemoving = { ...memberRemoving, [userId]: true };
    const channelId = selectedChannelId;
    const base = accessRevision;
    try {
      const answer = await channelService.removeMemberFromChannel(
        channelId,
        userId,
        committingDeviceId()
      );
      // The per-member route needs no base (it removes exactly one name), but its answer moves the
      // revision, which this panel must follow to keep its next write valid.
      await afterAccessWrite(channelId, base, answer);
      // Whoever removes somebody commits the Remove (channel-encryption section 10): the server has
      // unrouted them, and only a holder of the salon's key group can take their leaves out of it.
      // Not awaited and never throws - the revoke has already succeeded, every outcome is logged.
      if (answer.isPrivate) void commitSalonRevoke(channelService, channelId, userId, appendLog);
      // Also remove from displayed member list
      channelMembers = channelMembers.filter((m) => m.userId !== userId);
    } catch (e) {
      Log.d('channelSettings.handleRemoveMemberFromChannel failed', e);
      membersError = await accessWriteRefused(channelId, e, m.chat_channel_remove_access_error());
    } finally {
      const updated = { ...memberRemoving };
      delete updated[userId];
      memberRemoving = updated;
      accessWriteInFlight = false;
    }
  }

  // Personal per-channel push notification level (all | mentions | none).
  //
  // `null` UNTIL THE SERVER HAS SAID, and it is not a formality. Seeded to `all`, this control
  // showed `all` checked from the instant the modal opened - and kept the PREVIOUS channel's value
  // across a reopen - so a member stored at `mentions` was shown `all`, and choosing `all` then
  // changed nothing (`level === notifLevel` returns early). The screen and the column disagreed and
  // nothing said so. `all` is the server's default for an unset channel; it is not this side's
  // answer to give.
  let notifLevel = $state<ChannelNotificationLevel | null>(null);
  let notifLoading = $state(false);
  let notifSaving = $state(false);
  let notifError = $state('');
  let notifLoadedFor = $state('');

  /*
   * (Re)load the notification level whenever the panel lands on a different channel.
   *
   * THE `open &&` GUARDS THAT WERE HERE WERE SILENTLY TRUE. `open` stopped being a prop when this
   * became panel content, and the identifier still resolved - to `window.open`, a function, which
   * is truthy. TypeScript caught it ("this condition will always return true since this function is
   * always defined"); nothing at runtime would have. The state they guarded is now the difference
   * between mounted and not.
   */
  $effect(() => {
    if (selectedChannelId && notifLoadedFor !== selectedChannelId) {
      notifLoadedFor = selectedChannelId;
      void loadNotifLevel();
    }
  });

  async function loadNotifLevel() {
    notifLoading = true;
    notifLevel = null;
    try {
      notifLevel = await channelService.getNotificationLevel(selectedChannelId);
      // The same answer feeds the level this device applies to a salon frame it raises itself.
      notificationPreferences.rememberChannelLevel(selectedChannelId, notifLevel);
      noteSalonNotificationLevel(selectedChannelId, notifLevel);
    } catch (e) {
      // A FAILED READ IS NOT THE VALUE `all`. It used to be, silently, which made a broken request
      // and a member who really is on `all` the same screen and different facts. Nothing is checked
      // instead: the choice stays offered, and a click writes an authoritative value.
      console.error('[CHANNEL] notification level unreadable - the control shows no level', e);
    } finally {
      notifLoading = false;
    }
  }

  /** Persists the chosen level optimistically, reverting on failure. */
  async function setNotifLevel(level: ChannelNotificationLevel) {
    if (level === notifLevel || notifSaving) return;
    const previous = notifLevel;
    notifLevel = level;
    notifSaving = true;
    notifError = '';
    try {
      await channelService.setNotificationLevel(selectedChannelId, level);
      notificationPreferences.rememberChannelLevel(selectedChannelId, level);
      noteSalonNotificationLevel(selectedChannelId, level);
    } catch (e) {
      console.warn('[CHANNEL] notification level refused - reverted', e);
      notifLevel = previous;
      notifError = m.chat_notif_level_save_error();
    } finally {
      notifSaving = false;
    }
  }

  function handleRenameChannel() {
    const trimmed = channelNameInput.trim();
    if (trimmed && trimmed !== selectedChannel?.name) {
      onRenameChannel?.(selectedChannelId, trimmed);
    }
  }

  async function handleDeleteChannel() {
    if (
      !(await showConfirm(m.chat_delete_channel_confirm({ channel: selectedChannel?.name ?? '' }), {
        danger: true,
        confirmLabel: m.common_delete_button(),
      }))
    )
      return;
    onDeleteChannel?.(selectedChannelId);
    onClose();
  }

  async function handleLeaveChannel() {
    if (
      !(await showConfirm(m.chat_leave_channel_confirm({ channel: selectedChannel?.name ?? '' }), {
        danger: true,
        confirmLabel: m.common_leave_button(),
      }))
    )
      return;
    onLeaveChannel?.(selectedChannelId);
    onClose();
  }
</script>

<!--
  CONTENT ONLY, AND THE STACKED LAYOUT IS NOW THE ONLY ONE. This was a `max-w-4xl` modal with a
  16rem tab rail beside its content from `md` up - a fourth way to show something about a
  conversation, over the conversation, in a shape nothing else in the app uses. It renders into
  `ConversationSidePanel` now, where there is one column, so the tab strip is the horizontal
  scroller this file already had for phones. The wide two-column form is deleted rather than kept
  behind a query: a panel 352px wide can never satisfy it, so it would have been dead markup.
-->
<div class="flex h-full min-h-0 flex-col">
  <!-- Tab strip: a real tab set, so a screen reader announces it as one (seen on the Mi 9T). -->
  <div
    class="bg-cn-surface shrink-0 border-b border-black/5 px-(--side-panel-inset) py-3 dark:border-white/10"
  >
    <SegmentedControl
      items={[
        { key: 'general', label: m.chat_channel_overview_tab(), icon: Settings },
        { key: 'access', label: m.chat_channel_access_tab(), icon: Lock },
      ]}
      value={activeTab}
      onSelect={(key) => (activeTab = key)}
      label={m.chat_channel_settings_title()}
    />
  </div>

  <!-- Contenu Principal -->
  <div class="flex-1 overflow-y-auto bg-transparent px-(--side-panel-inset) py-5 @md:py-8">
    <!-- ================= ONGLET : GÉNÉRAL ================= -->
    {#if activeTab === 'general'}
      <div class="max-w-2xl space-y-6">
        <h2 class="text-text-main text-xl font-bold">{m.chat_channel_overview_tab()}</h2>
        <div class="space-y-4">
          <div class="space-y-2">
            <label class="text-text-muted text-xs font-bold" for="channel-name">
              {m.chat_channel_name_label()}
            </label>
            <div class="flex gap-2">
              <Input
                id="channel-name"
                class="w-full"
                bind:value={channelNameInput}
                onkeydown={(e) => e.key === 'Enter' && handleRenameChannel()}
                placeholder={m.chat_channel_name_placeholder()}
                readonly={!canManage}
              />
            </div>
            {#if canManage}
              <Button
                onclick={handleRenameChannel}
                disabled={
                  !channelNameInput.trim() || channelNameInput.trim() === selectedChannel?.name
                }
              >
                {m.chat_rename_channel_button()}
              </Button>
            {/if}
          </div>
        </div>

        <!-- Notifications (personal per-channel level) -->
        <NotificationLevelControl
          level={notifLevel}
          loading={notifLoading}
          saving={notifSaving}
          description={m.chat_channel_notifications_description()}
          headingId="channel-notif-heading"
          error={notifError}
          onSelect={setNotifLevel}
        />

        <!--
          THE ONLY DANGER ZONE, AND IT IS UNCONDITIONAL NOW.

          A second copy of these two buttons lived in the tab strip behind `md:flex`, from when this
          panel was a modal with a 16rem tab RAIL beside its content. That rail was deleted when the
          panel moved into `ConversationSidePanel` - a single column - and the copy inside it was
          not: the strip is `flex-row overflow-x-auto`, so from 768px of WINDOW up, "leave" and
          "delete" were rendered as two more items of a horizontal tab bar, scrolled off its right
          end, while this block was hidden by the matching `md:hidden`. The destructive controls of
          a channel were reachable only by scrolling a row of tabs sideways.
        -->
        {#if selectedChannel?.isPrivate || canManage}
          <div class="space-y-3 border-t border-black/10 pt-6 dark:border-white/10">
            <h3 class="mb-2 px-1 text-xs font-bold text-red-500">
              {m.chat_danger_zone_label()}
            </h3>
            <!-- Only a private channel can be left: a public one is readable by every member of the
               community, so there is no per-member access to give up. Leaving is a community-level
               action there (the community panel's own "leave"). -->
            {#if selectedChannel?.isPrivate}
              <Button variant="danger-outline" class="w-full" onclick={handleLeaveChannel}>
                <LogOut size={18} strokeWidth={2.5} />
                {m.chat_leave_channel_button()}
              </Button>
            {/if}
            {#if canManage}
              <Button variant="danger-outline" class="w-full" onclick={handleDeleteChannel}>
                <Trash2 size={18} strokeWidth={2.5} />
                {m.chat_delete_channel_button()}
              </Button>
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    <!-- ================= ONGLET : ACCÈS ================= -->
    {#if activeTab === 'access'}
      <div class="animate-in fade-in slide-in-from-bottom-2 max-w-2xl space-y-6 duration-300">
        <div>
          <h2 class="text-text-main mb-1 text-xl font-bold">
            {m.chat_channel_access_title()}
          </h2>
          <p class="text-text-muted text-sm leading-relaxed font-medium">
            {m.chat_channel_access_description()}
          </p>
        </div>

        {#if accessLoading}
          <div class="text-text-muted flex items-center gap-2 text-sm">
            <Loader size={16} class="animate-spin" />
            {m.common_loading_label()}
          </div>
        {:else if accessError}
          <div class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-3 text-sm">
            {accessError}
          </div>
        {:else}
          <div
            class="bg-cn-surface space-y-5 rounded-2xl border border-black/5 p-5 shadow-sm dark:border-white/10"
          >
            {#if !canManage}
              <p class="text-text-muted text-xs">{m.chat_channel_settings_read_only_hint()}</p>
            {/if}
            {#if saveError}
              <div
                class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-3 text-sm"
                role="alert"
              >
                {saveError}
              </div>
            {/if}

            <!-- ═══ Visibility: a CHOICE between two states, never an on/off switch (2026-11-10) ═══
                 A switch drew "Canal public" with the track OFF, which read as "public is disabled". -->
            <div class="space-y-3" aria-busy={privacySaving}>
              {#if canManage}
                <SegmentedControl
                  label={m.chat_channel_access_title()}
                  items={[
                    { key: 'public', label: m.chat_channel_access_option_public(), icon: Globe },
                    {
                      key: 'restricted',
                      label: m.chat_channel_access_option_restricted(),
                      icon: Lock,
                    },
                  ]}
                  value={accessIsPrivate ? 'restricted' : 'public'}
                  activation="manual"
                  onSelect={(key) => void handleSetPrivacy(key === 'restricted')}
                  class={privacySaving ? 'pointer-events-none opacity-50' : ''}
                />
              {/if}
              <ul class="space-y-2" data-testid="channel-access-options">
                {#each
                  [
                    {
                      isPrivate: false,
                      label: m.chat_channel_access_option_public(),
                      description: m.chat_channel_public_description(),
                      icon: Globe,
                    },
                    {
                      isPrivate: true,
                      label: m.chat_channel_access_option_restricted(),
                      description: m.chat_channel_private_description(),
                      icon: Lock,
                    },
                  ] as option (option.isPrivate)
                }
                  {const current = $derived(option.isPrivate === accessIsPrivate)}
                  {const Icon = $derived(option.icon)}
                  <li
                    class="flex items-start gap-3 {current ? 'text-text-main' : 'text-text-muted'}"
                    aria-current={current ? 'true' : undefined}
                  >
                    <div
                      class="rounded-xl p-2 {current
                        ? 'bg-accent/15 text-accent-icon'
                        : 'bg-black/5 dark:bg-white/5'}"
                    >
                      <Icon size={18} strokeWidth={2.5} />
                    </div>
                    <div>
                      <p class="text-sm font-bold">
                        {option.label}
                        {#if privacySaving && current}
                          <Loader size={12} class="inline animate-spin" />
                        {/if}
                      </p>
                      <p class="text-text-muted text-xs">{option.description}</p>
                    </div>
                  </li>
                {/each}
              </ul>
            </div>

            <!-- ═══ Qui peut écrire ? ═══ -->
            <div class="space-y-2 border-t border-black/5 pt-4 dark:border-white/10">
              <div class="flex items-center gap-2">
                <MessageSquareText size={16} class="text-accent-icon" strokeWidth={2.5} />
                <p class="text-text-muted text-xs font-bold">
                  {m.chat_channel_who_can_write()}
                </p>
              </div>
              <div class="flex items-center gap-2">
                <Picker
                  label={m.chat_channel_who_can_write()}
                  value={writePolicy}
                  options={writePolicyOptions}
                  disabled={writePolicySaving || !canManage}
                  onValueChange={(v) => void setWritePolicy(v as ChannelWritePolicy)}
                  triggerClass="bg-cn-surface text-text-main flex w-full items-center justify-between gap-2 rounded-xl border border-black/10 px-4 py-3 text-left text-sm font-semibold transition-all outline-none focus:ring-2 focus:ring-accent/50 disabled:opacity-50 dark:border-white/10"
                />
                {#if writePolicySaving}
                  <Loader size={16} class="text-text-muted animate-spin" />
                {/if}
              </div>
              <!-- WHO THE POLICY ADMITS, BY ROLE: decided by what each role grants, never by its
                   name - "Admins and moderators" read as if a role called Moderateur counted. -->
              {#if writerSummary}
                <p class="text-text-muted text-xs">
                  {m.chat_channel_write_roles_qualifying({ roles: writerSummary.names.join(', ') })}
                </p>
                {#if writerSummary.onlyAdmins}
                  <p class="text-red-err text-xs font-medium" role="alert">
                    {m.chat_channel_write_no_moderator_role_warning({
                      permission: m.chat_permission_moderate_label(),
                    })}
                  </p>
                {/if}
              {/if}
            </div>

            <!-- ═══ Member allowlist (only once the SERVER holds the salon private) ═══ -->
            {#if accessIsPrivate}
              <div class="space-y-3 border-t border-black/5 pt-4 dark:border-white/10">
                <p class="text-text-muted flex items-center gap-1.5 text-xs font-bold">
                  <Lock size={13} />
                  {m.chat_allowed_members_label()}
                </p>
                <!-- Moved from under the write policy, which it says nothing about. -->
                <p class="text-text-muted text-xs">{m.chat_channel_admins_join_hint()}</p>
                {#if membersError}
                  <p class="text-red-err text-xs font-medium" role="alert">{membersError}</p>
                {/if}

                <!-- Existing allowed users -->
                {#if accessAllowedUserIds.length === 0}
                  <p class="text-text-muted text-sm italic">
                    {m.chat_no_allowed_members_warning()}
                  </p>
                {:else}
                  <ul class="space-y-1.5">
                    {#each accessAllowedUserIds as uid (uid)}
                      <li
                        class="flex items-center justify-between gap-2 rounded-xl bg-black/5 px-3 py-2 dark:bg-white/5"
                      >
                        <div class="flex min-w-0 items-center gap-2">
                          <Avatar userId={uid} size="sm" />
                          <UserName
                            userId={uid}
                            class="text-text-main truncate text-sm font-medium"
                          />
                        </div>
                        {#if canManage}
                          <Button
                            variant="bare"
                            type="button"
                            onclick={() => handleRemoveMemberFromChannel(uid)}
                            disabled={memberRemoving[uid]}
                            class="ui-icon-button text-red-err hover:bg-red-err/10 rounded-lg transition-all"
                            title={m.chat_channel_remove_access_title()}
                            aria-label={m.chat_channel_remove_access_title()}
                          >
                            {#if memberRemoving[uid]}
                              <Loader size={16} class="animate-spin" />
                            {:else}
                              <Trash2 size={16} strokeWidth={2.25} />
                            {/if}
                          </Button>
                        {/if}
                      </li>
                    {/each}
                  </ul>
                {/if}

                <!-- Add a user -->
                {#if canManage}
                  <div class="space-y-2 pt-1">
                    <p class="text-text-muted flex items-center gap-1.5 text-xs font-bold">
                      {m.chat_channel_add_user_label()}
                    </p>
                    <!-- Wraps rather than squeezing the search to a sliver on a phone-width panel. -->
                    <div class="flex flex-wrap items-start justify-end gap-2">
                      <div class="min-w-48 flex-1">
                        <!--
                          Already-granted users are not offered again. `addAllowedUser` deduped
                          them silently, so picking one looked like it worked and changed nothing.
                        -->
                        <UserAutocomplete
                          value={addingUserId}
                          onValueChange={(v) => (addingUserId = v)}
                          onSubmit={() => void addAllowedUser()}
                          placeholder={m.chat_search_user_placeholder()}
                          inputId="channel-access-autocomplete"
                          filterUserIds={workspaceMemberIds}
                          excludeIds={accessAllowedUserIds}
                        />
                      </div>
                      <Button
                        onclick={() => void addAllowedUser()}
                        disabled={!addingUserId.trim() || memberAdding}
                      >
                        {#if memberAdding}
                          <Loader size={14} class="animate-spin" />
                        {:else}
                          <Check size={14} strokeWidth={3} />
                        {/if}
                        {m.common_add_button()}
                      </Button>
                    </div>
                  </div>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>
