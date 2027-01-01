<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { uploadFailureText } from '$lib/utils/mediaRequestLimits';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import {
    Settings,
    Users,
    Shield,
    Trash2,
    LogOut,
    ShieldCheck,
    Upload,
    Loader,
    Link2,
    RotateCcwClock,
    QrCode,
    Pencil,
  } from '@lucide/svelte';
  import QrCodeModal from '../shared/QrCodeModal.svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { appendLog, globalChannels } from '$lib/stores/globalChatSingleton.svelte';
  import { sealRoleLabelsState } from '$lib/utils/graine/stateGestures';
  import { commitCommunityKick, committingDeviceId } from '$lib/utils/graine/commitRemoval';
  import SidePanel from '../shared/SidePanel.svelte';
  import UserAutocomplete from '../shared/UserAutocomplete.svelte';
  import GroupAvatar from '../shared/GroupAvatar.svelte';
  import Avatar from '../shared/Avatar.svelte';
  import UserName from '../shared/UserName.svelte';
  import CommunityRoleNames from './CommunityRoleNames.svelte';
  import CommunityRenameModal from './CommunityRenameModal.svelte';
  import PermissionGrid, {
    type PermissionGridRole,
    type PermissionGridOverride,
    type PermissionGridPermission,
  } from '../shared/PermissionGrid.svelte';
  import { MediaService } from '$lib/media';
  import { getToken } from '$lib/stores/auth';
  import { channelService, type WorkspaceInviteDto } from '$lib/services/ChannelService';
  import { describeCommunityRefusal } from '$lib/utils/chat/communityErrors';
  import {
    canonicalRoleOf,
    resolveRoleLabel,
    type CanonicalRole,
  } from '$lib/utils/chat/communityRoleLabel';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import {
    GRAINE_DEFAULT_HISTORY_VISIBILITY,
    type GraineHistoryVisibility,
  } from '$lib/crypto/graineConstants';
  import { m } from '$lib/paraglide/messages';
  import { composerDropZone } from '$lib/utils/composerDropZone';
  import { resolveUserDisplayName } from '$lib/utils/users/displayName';
  import { membersByFamilyName, removeControlDisabled } from '$lib/utils/users/memberOrder.svelte';
  import { userDisplayNames } from '$lib/utils/users/displayNames.svelte';
  import { Log } from '$lib/utils/Log';
  import { readCommunityRoles } from '$lib/utils/chat/communityRolesRead';
  import { confirmMemberRemoval } from '$lib/utils/users/memberRemovalConfirm';
  import { copyText } from '$lib/utils/clipboard';
  import Picker from '../ui/Picker.svelte';
  import type { PickerOption } from '../ui/picker';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import { communityInviteFragment } from '$lib/utils/chat/communityInviteName';

  interface ChannelItem {
    id: string;
    name: string;
  }

  interface ChannelWorkspace {
    id: string;
    name: string;
    imageMediaId?: string | null;
    workspaceDbId?: string;
    /** Server-authoritative: true when the current user holds MANAGE_WORKSPACE here. Gates admin controls. */
    viewerCanManage?: boolean;
    /** What this community lets a newcomer read, as the last backend listing said. */
    historyVisibility?: GraineHistoryVisibility;
    channels: ChannelItem[];
  }

  interface Props {
    /** Whether the panel is showing. */
    open: boolean;
    /** List of all available community workspaces. */
    workspaces: ChannelWorkspace[];
    /** ID of the workspace currently being administered. */
    selectedWorkspaceId: string;
    /** Callback to close the panel. */
    onClose: () => void;
    /** Callback to update the avatar image of the selected workspace. */
    onUpdateWorkspaceImage?: (workspaceDbId: string, mediaId: string) => void;
    /** Renames the selected workspace; rejects with the API error so the form can say why. */
    onRenameWorkspace?: (workspaceDbId: string, name: string) => Promise<void>;
    /** Callback fired when the current user leaves the selected workspace. */
    onLeaveWorkspace?: (workspaceDbId: string) => void;
    /** Callback fired when an admin deletes the selected workspace for every member. */
    onDeleteWorkspace?: (workspaceDbId: string, confirmationName: string) => void;
    /** Callback to send a community membership invitation with the given role. Rejects on key-distribution failure. */
    onInviteCommunityMember?: (
      memberId: string,
      roleName: 'member' | 'moderator' | 'admin'
    ) => Promise<void>;
  }

  let {
    open,
    workspaces,
    selectedWorkspaceId,
    onClose,
    onUpdateWorkspaceImage,
    onRenameWorkspace,
    onLeaveWorkspace,
    onDeleteWorkspace,
    onInviteCommunityMember,
  }: Props = $props();

  /** The rename form (administrators): a full-screen page on a phone. */
  let renameOpen = $state(false);

  let activeTab = $state<'overview' | 'roles' | 'members'>('overview');

  let selectedWorkspace = $derived(
    workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? workspaces[0]
  );

  /**
   * Whether the current user may manage this workspace, per the server-authoritative
   * MANAGE_WORKSPACE flag. Admin-only controls (image, roles, member management) stay hidden
   * until the backend listing confirms the permission (fail-closed).
   */
  let canManage = $derived(selectedWorkspace?.viewerCanManage ?? false);

  const mediaService = new MediaService();

  // ── Image / invite state ────────────────────────────────────────────────
  let imageUploading = $state(false);
  let imageUploadError = $state('');
  let inviteStatus = $state('');
  let inviteUserId = $state('');
  let inviteRole = $state<CanonicalRole>('member');
  let inviteLoading = $state(false);

  // ── RotateCcwClock visibility ────────────────────────────────────────────────────
  // Mirrored into local state rather than read straight off the workspace, because the sidebar
  // entry is only corrected when the server's `workspace.updated` broadcast comes back - and the
  // select must not snap back to its old value while that is in flight.
  let historyVisibility = $state<GraineHistoryVisibility>(GRAINE_DEFAULT_HISTORY_VISIBILITY);
  let historyVisibilitySaving = $state(false);
  let historyVisibilityError = $state('');

  // ── Members state ─────────────────────────────────────────────────────────
  let communityMembers = $state<Array<{ userId: string; role: CanonicalRole }>>([]);
  let membersLoading = $state(false);
  let membersError = $state('');
  let membersLoadToken = 0;
  let memberRoleSaving = $state<Record<string, boolean>>({});
  let memberRemoving = $state<Record<string, boolean>>({});
  // The rows are READ by family name (user, 2026-10-05); the order is frozen per member once their
  // profile settles, so a name landing late never moves a row (see `membersByFamilyName`).
  // THE NAMES THE REMOVE CONTROL ANNOUNCES: a screen reader heard "Retirer le membre" on every row.
  const memberNames = userDisplayNames(() => communityMembers.map((mem) => mem.userId));
  const memberOrder = membersByFamilyName(() => communityMembers.map((mem) => mem.userId));
  const orderedMembers = $derived.by(() => {
    const byId = new Map(communityMembers.map((mem) => [mem.userId, mem]));
    return memberOrder.current.flatMap((id) => byId.get(id) ?? []);
  });

  // ── Roles & permissions state ───────────────────────────────────────────
  let rolesLoading = $state(false);
  let rolesError = $state('');
  let workspaceRoles = $state<PermissionGridRole[]>([]);
  /**
   * What each role grants, and the grid's view of it - both DERIVED from the shared store.
   *
   * The panel used to own this state, so a role edited by another administrator while this grid was
   * open went on being drawn as it had been at load time - which is exactly what COMM-20 measured on
   * production. Held in `globalChannels`, an announcement reaches the table with nothing to refetch.
   */
  const roleBasePermissions = $derived(globalChannels.rolePermissions);
  const roleOverrides = $derived<PermissionGridOverride[]>(
    Object.entries(globalChannels.rolePermissions).flatMap(([roleId, perms]) =>
      perms.map((permission) => ({ roleId, permission, value: 'allow' as const }))
    )
  );
  let roleSaving = $state<Record<string, boolean>>({});

  // ── Shareable invite link ─────────────────────────────────────────────────
  // A community has exactly ONE live link. The two selects below bound the link about to be
  // MINTED; a link that already exists keeps whatever it was minted with, which is why its own
  // bounds are displayed as text rather than reflected back into the form.
  let shareLink = $state('');
  let shareInvite = $state<WorkspaceInviteDto | null>(null);
  let shareLoading = $state(false);
  let shareError = $state('');
  /** The QR code of the live invite link, shown in the shared modal. */
  let shareQrOpen = $state(false);
  /** Days until expiry for the next link; 0 means it never expires. */
  let shareExpiryDays = $state(0);
  /** Cap on accepted joins for the next link; 0 means unlimited. */
  let shareMaxUses = $state(0);
  const SHARE_EXPIRY_CHOICES = [0, 1, 7, 30];
  const SHARE_MAX_USES_CHOICES = [0, 1, 5, 25, 100];
  const shareExpiryOptions = $derived<PickerOption[]>(
    SHARE_EXPIRY_CHOICES.map((days) => ({
      value: String(days),
      label:
        days === 0
          ? m.chat_community_invite_expiry_never()
          : m.chat_community_invite_expiry_days({ days }),
    }))
  );
  const shareMaxUsesOptions = $derived<PickerOption[]>(
    SHARE_MAX_USES_CHOICES.map((count) => ({
      value: String(count),
      label:
        count === 0
          ? m.chat_community_invite_max_uses_unlimited()
          : m.chat_community_invite_max_uses_count({ count }),
    }))
  );

  /** The three roles a member can hold, in the order every role choice offers them. */
  const roleOptions = $derived<PickerOption[]>([
    { value: 'member', label: roleLabel('member') },
    { value: 'moderator', label: roleLabel('moderator') },
    { value: 'admin', label: roleLabel('admin') },
  ]);
  const historyVisibilityOptions = $derived<PickerOption[]>([
    { value: 'shared', label: m.chat_community_history_shared_option() },
    { value: 'joined', label: m.chat_community_history_joined_option() },
  ]);

  /** Narrows a picked value back to a role; the picker only offers `roleOptions`. */
  function asCanonicalRole(value: string): CanonicalRole | null {
    return value === 'member' || value === 'moderator' || value === 'admin' ? value : null;
  }

  /** The bordered box the panel's settings choices wear (history rule, invite link bounds). */
  const PANEL_PICKER_TRIGGER =
    'border-cn-border bg-cn-surface text-text-main flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-sm font-normal disabled:opacity-50';

  /**
   * All workspace-level permissions, editable per role in the grid.
   *
   * SIX ROWS, NOT EIGHT. `channel.access` and `channel.send` were shown here and enforced nowhere;
   * they were deleted on 2026-08-19 rather than wired up, because reading is already decided by
   * whether a salon is public or private, and writing by the salon's own `writePolicy` - which is
   * per salon and therefore strictly more expressive than one switch across the community. A row
   * that cannot change an outcome is worse than a missing one: it reads as a control.
   */
  const roleGridPermissions: PermissionGridPermission[] = [
    {
      key: 'channel.manage',
      label: m.chat_permission_manage_channel_label(),
      tooltip: m.chat_permission_manage_channel_tooltip(),
    },
    {
      key: 'channel.moderate',
      label: m.chat_permission_moderate_label(),
      tooltip: m.chat_permission_moderate_tooltip(),
    },
    {
      key: 'member.invite',
      label: m.chat_permission_invite_label(),
      tooltip: m.chat_permission_invite_tooltip(),
    },
    {
      key: 'member.kick',
      label: m.chat_permission_kick_label(),
      tooltip: m.chat_permission_kick_tooltip(),
    },
    {
      key: 'role.manage',
      label: m.chat_permission_manage_roles_label(),
      tooltip: m.chat_permission_manage_roles_tooltip(),
    },
    {
      key: 'workspace.manage',
      label: m.chat_permission_manage_workspace_label(),
      tooltip: m.chat_permission_manage_workspace_tooltip(),
    },
  ];

  /** Maps a canonical role to the workspace role name the backend stores. */
  function roleToBackendName(role: CanonicalRole): string {
    if (role === 'admin') return 'Administrateur';
    if (role === 'moderator') return 'Modérateur';
    return 'Membre';
  }

  /**
   * What this community calls a canonical role: its own name for it when it set one (live - the
   * store follows the server's announcement), the localized default otherwise. The ONE call that
   * puts a role name on this screen; the picked value and every permission stay canonical.
   */
  function roleLabel(role: CanonicalRole): string {
    const stored = [...workspaceRoles]
      .sort((a, b) => b.priority - a.priority)
      .find((r) => canonicalRoleOf(r.name) === role);
    return resolveRoleLabel(role, stored ? globalChannels.roleLabels[stored.id] : null);
  }

  /** What a listing of roles teaches this panel: which roles exist and the names they carry. */
  function applyListedRoles(
    listed: Array<{ id: string; name: string; displayLabel?: string | null; priority?: number }>
  ) {
    workspaceRoles = listed.map((r) => ({ id: r.id, name: r.name, priority: r.priority ?? 10 }));
    globalChannels.setRoleLabels(
      Object.fromEntries(listed.map((r) => [r.id, r.displayLabel ?? null]))
    );
  }

  function roleBadgeClass(role: CanonicalRole): string {
    if (role === 'admin') return 'bg-red-err/10 text-red-err';
    if (role === 'moderator') return 'bg-accent/10 text-accent-text';
    return 'bg-green-ok/10 text-green-ok';
  }

  /** Loads members + their highest role from the workspace listing (server-authoritative). */
  async function loadCommunityMembers() {
    if (!selectedWorkspace) return;
    const workspaceDbId = selectedWorkspace.workspaceDbId;
    if (!workspaceDbId) {
      Log.w('ADMIN', 'ERROR the community row holds no id: the members are not read');
      membersError = m.chat_community_load_members_error();
      return;
    }
    const loadToken = ++membersLoadToken;
    membersLoading = true;
    membersError = '';
    try {
      const wsData = (await channelService.getWorkspaceDetailById(workspaceDbId)) as {
        members?: Array<{ userId: string; roleIds?: string[] }>;
        roles?: Array<{
          id: string;
          name: string;
          displayLabel?: string | null;
          priority?: number;
        }>;
      };
      if (loadToken !== membersLoadToken) return;

      const roles = wsData.roles ?? [];
      applyListedRoles(roles);
      const members = (wsData.members ?? []).map((mem) => {
        const memberRoles = roles.filter((r) => (mem.roleIds ?? []).includes(r.id));
        const highest = memberRoles.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))[0];
        return { userId: mem.userId, role: canonicalRoleOf(highest?.name ?? 'member') };
      });
      // Display order is `memberOrder`'s job (family name), not the load's.
      communityMembers = members;
    } catch (e) {
      Log.d('communityAdmin.loadCommunityMembers failed', e);
      if (loadToken !== membersLoadToken) return;
      membersError = m.chat_community_load_members_error();
      communityMembers = [];
    } finally {
      if (loadToken === membersLoadToken) membersLoading = false;
    }
  }

  /** Loads workspace roles and their base permissions for the permission grid. */
  async function loadRolesAndPermissions() {
    if (!selectedWorkspace) return;
    const workspaceDbId = selectedWorkspace.workspaceDbId;
    if (!workspaceDbId) {
      Log.w('ADMIN', 'ERROR the community row holds no id: the roles are not read');
      rolesError = m.chat_community_roles_load_error();
      return;
    }
    rolesLoading = true;
    rolesError = '';
    try {
      // ONE READ FOR EVERY ROLE (`readCommunityRoles`): the workspace read carries each role's
      // permissions, where this used to ask once per role (5 to 15 distinct addresses). A role
      // WITHOUT its list is not a role that grants nothing (a Moderateur role drawn as emptied,
      // production 2026-11-10): the helper throws, and the whole load fails out loud, below.
      const { roles: listed, permissions } = await readCommunityRoles(workspaceDbId);
      applyListedRoles(listed);
      globalChannels.setRolePermissions(permissions);
    } catch (e) {
      Log.i('communityAdmin.loadRolesAndPermissions failed - the grid is not drawn', e);
      console.warn('[COMMUNITY] roles and permissions not loaded - the grid is not drawn', e);
      rolesError = m.chat_community_roles_load_error();
    } finally {
      rolesLoading = false;
    }
  }

  /**
   * Handles a workspace role permission toggle from the PermissionGrid.
   * With `disableDeny`, only `allow` and `neutral` are ever emitted; `deny` is kept
   * in the signature for type compatibility with the grid's callback type.
   */
  async function handleRolePermissionToggle(
    roleId: string,
    permissionKey: string,
    value: 'allow' | 'deny' | 'neutral'
  ) {
    Log.d('handleRolePermissionToggle', { roleId, permissionKey, value });
    roleSaving = { ...roleSaving, [roleId]: true };
    try {
      // SENT AS ONE CELL, AND THE ANSWER IS THE TRUTH. Sending the list this browser holds made two
      // administrators editing one role at the same moment erase each other's work, and left the
      // loser's grid showing a state the server had never had (COMM-20, production, 2026-08-20).
      // A base permission is either granted or not: only `allow` grants it, neutral revokes it.
      await channelService.setRolePermission(roleId, permissionKey, value === 'allow');
      // AND THE RESPONSE IS AN ACKNOWLEDGEMENT, NOT A STATE. Applying it here put this browser on a
      // second, unordered path into the same store: an announcement caused by somebody else's click
      // could land BEFORE our own response, which then overwrote it with a snapshot taken before
      // their change existed. Measured on production 2026-08-20, third run of COMM-20 - the stale
      // grid simply moved from one administrator to the other.
      //
      // The announcement is the only writer, for everyone including whoever clicked, so there is one
      // ordered path and nothing left to reconcile. A ledger merging the two would have been a
      // witness to the race, not a fix.
    } catch (e) {
      Log.d('communityAdmin.handleRolePermissionToggle failed', e);
      // A coded refusal is named - revoking `workspace.manage` from the last admins' role is
      // refused `WORKSPACE_WOULD_HAVE_NO_ADMIN` - and only an uncoded failure reads as a save error.
      rolesError = describeCommunityRefusal(refusalCode(e)) ?? m.common_save_error();
    } finally {
      const updated = { ...roleSaving };
      delete updated[roleId];
      roleSaving = updated;
    }
  }

  /**
   * The roles as the grid draws them: the stored name stays the identity, `label` is what is drawn
   * (the community's own name, or the localized default) and follows the store live.
   */
  const gridRoles = $derived<PermissionGridRole[]>(
    workspaceRoles.map((r) => ({
      ...r,
      label: resolveRoleLabel(canonicalRoleOf(r.name), globalChannels.roleLabels[r.id]),
    }))
  );

  /** The rows of the role-name editor: identity, priority and the saved custom name. */
  const roleNameRows = $derived(
    workspaceRoles.map((r) => ({ ...r, label: globalChannels.roleLabels[r.id] ?? null }))
  );

  /**
   * Persists a role's own name (null resets it) and applies the server's answer to the store. The
   * announcement of the same write says the same thing, so applying both is idempotent - and a
   * publish that never arrives cannot leave a saved name looking reverted.
   */
  async function handleRoleLabelSave(roleId: string, label: string | null) {
    Log.d('communityAdmin.handleRoleLabelSave', { roleId, reset: label === null });
    const saved = await channelService.setRoleLabel(roleId, label);
    globalChannels.setRoleLabel(roleId, saved.label);
    const workspaceDbId = selectedWorkspace?.workspaceDbId;
    if (workspaceDbId && typeof saved.plainRevRoles === 'number') {
      // Sealed as the label write answered: its labels and its revision, never the client's own copy.
      sealRoleLabelsState(workspaceDbId, saved.labels ?? {}, saved.plainRevRoles);
    }
  }

  /** Persists a member's new role via the workspace-scoped endpoint, then refreshes the list. */
  async function handleMemberRoleUpdate(userId: string, role: CanonicalRole) {
    const workspaceDbId = selectedWorkspace?.workspaceDbId;
    if (!workspaceDbId) return;
    memberRoleSaving = { ...memberRoleSaving, [userId]: true };
    try {
      await channelService.updateWorkspaceMemberRole(
        workspaceDbId,
        userId,
        roleToBackendName(role)
      );
      await loadCommunityMembers();
    } catch (e) {
      Log.d('communityAdmin.handleMemberRoleUpdate failed', e);
      // Demoting the last admin, a role beyond the actor or a member changed meanwhile each come
      // with a code, which names the reason; only an uncoded failure reads as a save error.
      membersError = describeCommunityRefusal(refusalCode(e)) ?? m.common_save_error();
    } finally {
      const updated = { ...memberRoleSaving };
      delete updated[userId];
      memberRoleSaving = updated;
    }
  }

  async function handleRemoveMember(userId: string) {
    const workspaceDbId = selectedWorkspace?.workspaceDbId;
    if (!workspaceDbId) return;
    if (!(await confirmMemberRemoval(userId, m.chat_community_remove_member_confirm))) {
      Log.d('communityAdmin.handleRemoveMember declined at its confirmation', { userId });
      return;
    }
    memberRemoving = { ...memberRemoving, [userId]: true };
    try {
      await channelService.kickFromWorkspace(workspaceDbId, userId, committingDeviceId());
      // Whoever removes somebody commits the Remove (channel-encryption section 10): from the
      // community's key group and from every private salon's this device holds. Not awaited and
      // never throws - the kick has already succeeded, every outcome is logged.
      void commitCommunityKick(channelService, workspaceDbId, userId, appendLog);
      communityMembers = communityMembers.filter((mem) => mem.userId !== userId);
    } catch (e) {
      Log.d('communityAdmin.handleRemoveMember failed', e);
      // Removing the last admin is refused with a code, which is what names the reason here - the
      // raw body would otherwise be printed at the user.
      const coded = describeCommunityRefusal(refusalCode(e));
      membersError = coded ?? m.common_save_error();
    } finally {
      const updated = { ...memberRemoving };
      delete updated[userId];
      memberRemoving = updated;
    }
  }

  async function handleGenerateInvitation() {
    const memberId = inviteUserId.trim();
    if (!selectedWorkspace?.name) {
      inviteStatus = m.chat_community_select_first_error();
      return;
    }
    if (!memberId) {
      inviteStatus = m.chat_community_select_user_error();
      return;
    }
    if (!onInviteCommunityMember) {
      inviteStatus = m.chat_community_invite_unavailable_error();
      return;
    }
    inviteLoading = true;
    inviteStatus = '';
    const savedId = inviteUserId;
    const savedRole = inviteRole;
    inviteUserId = '';
    inviteRole = 'member';
    try {
      await onInviteCommunityMember(savedId, savedRole);
      const resolvedName = await resolveUserDisplayName(savedId);
      const displayName = resolvedName ?? savedId;
      inviteStatus = m.chat_community_invite_sent_message({ savedId: displayName });
      setTimeout(() => (inviteStatus = ''), 4000);
      void loadCommunityMembers();
    } catch (e) {
      Log.d('communityAdmin.handleGenerateInvitation failed', e);
      // CLASSIFIED BY CODE FIRST. `ChannelApiError.message` is the RAW response body, so the two
      // refusals that matter here - the invitee has never installed Canari, and the key service
      // could not be asked - used to reach the admin as an English backend sentence or a JSON
      // blob. They are different situations with different remedies and now say so.
      const coded = describeCommunityRefusal(refusalCode(e));
      inviteStatus = coded ?? m.chat_community_key_distribution_error();
      inviteUserId = savedId;
      inviteRole = savedRole;
    } finally {
      inviteLoading = false;
    }
  }

  /**
   * Fetches the community's link, or replaces it when `rotate` is set.
   *
   * Rotating is the ONLY way to get a new token, so the plain call can be made freely: it returns
   * whatever link is already live rather than minting a fourth one nobody knows about, which is
   * what the old "generate" button did on every click.
   */
  async function loadShareLink(rotate: boolean) {
    const workspaceDbId = selectedWorkspace?.workspaceDbId;
    if (!workspaceDbId) return;
    shareLoading = true;
    shareError = '';
    // THE LINK IS MINTED ON THE TAP, so it is handed to `copyText` as a PROMISE, synchronously:
    // WebKit refuses a clipboard write after an awaited round trip. A refusal is toasted by the
    // helper; the link stays visible for a manual copy.
    const link = (async () => {
      const { publicAppUrl } = await import('$lib/utils/publicAppUrl');
      const invite = await channelService.createWorkspaceInvite(workspaceDbId, {
        rotate,
        expiresAt:
          shareExpiryDays > 0
            ? new Date(Date.now() + shareExpiryDays * 24 * 60 * 60 * 1000).toISOString()
            : null,
        maxUses: shareMaxUses > 0 ? shareMaxUses : null,
      });
      // THE FRAGMENT IS WHAT GIVES THE PAST (channel-encryption section 25): this device stands
      // behind the link with a key minted for this display, carried after the `#`, which no browser
      // sends to a server. A link without it still admits, with no past - so failing to mint it
      // fails the display rather than handing out the weaker link silently.
      const { mintInviteFragment } = await import('$lib/utils/graine/admissionIssue');
      const fragment = await mintInviteFragment(workspaceDbId, invite.expiresAt ?? null);
      shareInvite = invite;
      // The community's name, as THIS device shows it, rides in the fragment too once the writer is on.
      const named = communityInviteFragment(fragment, selectedWorkspace?.name ?? null);
      shareLink = `${publicAppUrl(`/c/join/${invite.token}`)}#${named}`;
      return shareLink;
    })();
    try {
      await copyText(link, { what: 'link' });
    } catch (e) {
      Log.d('communityAdmin.loadShareLink failed', e);
      shareError = m.chat_channel_invite_link_error();
    } finally {
      shareLoading = false;
    }
  }

  /** What the live link is bounded by, as one line - a token alone cannot say whether it expires. */
  const shareBounds = $derived.by(() => {
    if (!shareInvite) return '';
    const expiry = shareInvite.expiresAt
      ? m.chat_community_invite_bounds_expires({
          date: new Date(shareInvite.expiresAt).toLocaleDateString(),
        })
      : m.chat_community_invite_bounds_never();
    const uses =
      shareInvite.maxUses === null
        ? m.chat_community_invite_bounds_uses_unlimited({ uses: shareInvite.uses })
        : m.chat_community_invite_bounds_uses_capped({
            uses: shareInvite.uses,
            max: shareInvite.maxUses,
          });
    return `${expiry} - ${uses}`;
  });

  /** Confirms then leaves/removes the selected community, closing the panel on success. */
  async function leaveCommunity() {
    if (
      !(await showConfirm(
        m.chat_community_leave_confirm({ selectedWorkspace: selectedWorkspace?.name ?? '' }),
        { danger: true, confirmLabel: m.common_leave_button() }
      ))
    ) {
      return;
    }
    onLeaveWorkspace?.(selectedWorkspace?.workspaceDbId ?? '');
    onClose();
  }

  /**
   * Confirms then deletes the whole community for every member, irreversibly. Only rendered for
   * admins; the server re-checks MANAGE_WORKSPACE, so hiding the button is convenience, not the
   * gate - and it re-checks the typed name too, so neither is this dialog.
   */
  async function deleteCommunity() {
    const name = selectedWorkspace?.name ?? '';
    if (
      !(await showConfirm(m.chat_community_delete_confirm({ selectedWorkspace: name }), {
        danger: true,
        confirmLabel: m.common_delete_button(),
        requireText: name,
      }))
    ) {
      return;
    }
    onDeleteWorkspace?.(selectedWorkspace?.workspaceDbId ?? '', name);
    onClose();
  }

  async function handleImageFileChange(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    try {
      if (file) await uploadCommunityImage(file);
    } finally {
      input.value = '';
    }
  }

  /** True while an image is dragged over the community's avatar. */
  let avatarDropActive = $state(false);

  /** ONE community image, picked or dropped: the same format check, then the same upload. */
  async function uploadCommunityImage(file: File) {
    if (!selectedWorkspace?.id || imageUploading || !canManage) return;
    // The public avatar route decodes JPEG, PNG and WebP only; anything else would be a 400.
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      imageUploadError = m.chat_community_select_image_error();
      return;
    }
    imageUploading = true;
    imageUploadError = '';
    try {
      const token = await getToken();
      const mediaId = await mediaService.uploadRaw(file, token);
      const targetId = selectedWorkspace.workspaceDbId ?? selectedWorkspace.id;
      onUpdateWorkspaceImage?.(targetId, mediaId);
    } catch (e) {
      Log.d('communityAdmin.handleImageFileChange failed', e);
      imageUploadError = uploadFailureText(e, m.chat_community_upload_error());
    } finally {
      imageUploading = false;
    }
  }

  /**
   * Publishes the community's history rule.
   *
   * The value is applied locally only once the server has ACCEPTED it: this decides what every
   * member's device hands a newcomer, so an optimistic flip would show an admin a community closed
   * while every device kept opening it.
   */
  async function saveHistoryVisibility(next: GraineHistoryVisibility) {
    const workspaceDbId = selectedWorkspace?.workspaceDbId;
    if (!workspaceDbId || next === historyVisibility) return;
    historyVisibilitySaving = true;
    historyVisibilityError = '';
    try {
      const result = await channelService.updateWorkspaceHistoryVisibility(workspaceDbId, next);
      historyVisibility = result.historyVisibility;
      Log.d('CHANNEL', `history visibility set to ${result.historyVisibility}`);
    } catch (e) {
      Log.d('communityAdmin.saveHistoryVisibility failed', e);
      // Classified by the server's CODE, never by its sentence - the same contract every other
      // community refusal in this panel is read through.
      historyVisibilityError = describeCommunityRefusal(refusalCode(e)) ?? m.common_save_error();
    } finally {
      historyVisibilitySaving = false;
    }
  }

  // The selected community's rule, re-read whenever the panel opens on another one. Sourced from
  // the sidebar entry, which the server's broadcast keeps current on every member's device.
  $effect(() => {
    const declared = selectedWorkspace?.historyVisibility;
    historyVisibility = declared ?? GRAINE_DEFAULT_HISTORY_VISIBILITY;
  });

  // ANOTHER COMMUNITY'S ROLES AND NAMES ARE NEVER SHOWN IN THIS ONE: emptied whenever the selected
  // community changes (and only then), so a picker or badge drawn before the new listing lands shows
  // the localized defaults, not the previous community's names.
  $effect(() => {
    void selectedWorkspace?.workspaceDbId;
    workspaceRoles = [];
    globalChannels.setRoleLabels({});
  });

  // Load data lazily when a tab becomes active; reset transient state on close.
  $effect(() => {
    void selectedWorkspace?.id;
    if (open && activeTab === 'members') void loadCommunityMembers();
    if (open && activeTab === 'roles') void loadRolesAndPermissions();
    if (!open) {
      // Emptied so the next opening re-reads every member's name: `memberOrder` freezes a key for
      // as long as its id stays listed, and this panel stays mounted while closed.
      communityMembers = [];
      inviteStatus = '';
      inviteUserId = '';
      inviteRole = 'member';
      imageUploadError = '';
      historyVisibilityError = '';
      shareLink = '';
      shareInvite = null;
      activeTab = 'overview';
    }
  });
</script>

<!--
  ONE COLUMN, A TAB STRIP, AND ONE DANGER ZONE - the move `ChannelSettingsPanel` already made.

  The user reported this screen from a phone: *"Les parametres de communaute sur mobile ne sont pas
  du tout ergonomiques, beaucoup de texte, elements caches, modal... Au lieu de ca, on pourrait
  avoir quelque chose de similaire aux parametres des conversations."* Measured on the Mi 9T
  (#794), it was a 404x869 card floating in a 436x945 screen, with a `role="dialog"` and a
  backdrop; the conversation settings it was asked to resemble are a full-bleed side panel with
  neither. So it renders into that same shell rather than into a wider modal.

  THE 256px RAIL IS DELETED, NOT HIDDEN. A 28rem panel has one column, so the horizontal strip this
  file already drew for phones is the only layout there can be - keeping the `md:flex-row` form
  behind a query would leave markup no viewport could ever satisfy, which is the reasoning the
  channel settings wrote down when they made the same cut.

  AND THE DANGER ZONE IS ONE COPY. It was two: `md:block` in the rail and `md:hidden` at the foot of
  the content, the same two buttons written twice so that each layout had its own. One layout needs
  one copy, at the foot, where it is reachable from every tab.

  The roles tab stops buying extra window as well. It asked for `max-w-6xl` because
  `PermissionGrid` was a matrix as wide as its roles; it is one card per role since 2026-09-28, so
  its width is one row's, which is what makes a one-column panel possible at all.
-->
<SidePanel {open} {onClose} title={m.chat_community_settings_title()}>
  <div class="flex h-full min-h-0 flex-col">
    <!-- Tab strip: a real tab set, so a screen reader announces it as one (seen on the Mi 9T). -->
    <div
      class="bg-cn-surface shrink-0 border-b border-black/5 px-(--side-panel-inset) py-3 dark:border-white/10"
    >
      <SegmentedControl
        items={[
          { key: 'overview', label: m.chat_community_overview_tab(), icon: Settings },
          ...(canManage
            ? [{ key: 'roles' as const, label: m.chat_community_roles_tab_short(), icon: Shield }]
            : []),
          { key: 'members', label: m.common_members_label(), icon: Users },
        ]}
        value={activeTab}
        onSelect={(key) => (activeTab = key)}
        label={m.chat_community_settings_title()}
      />
    </div>

    <!-- Tab content. -->
    <div class="bg-cn-bg min-h-0 flex-1 overflow-y-auto px-(--side-panel-inset) py-4">
      {#if activeTab === 'overview'}
        <div class="max-w-2xl space-y-6">
          <h2 class="text-text-main text-xl font-bold">{m.chat_community_overview_tab()}</h2>

          <div class="flex items-center gap-6">
            <div
              class="relative shrink-0 rounded-full {avatarDropActive
                ? 'ring-accent-icon ring-4'
                : ''}"
              role="presentation"
              {@attach fromAction(composerDropZone, () => ({
                onFiles: (files) => void uploadCommunityImage(files[0]),
                onActiveChange: (v) => (avatarDropActive = v),
                disabled: !canManage || imageUploading,
              }))}
            >
              <div class="h-24 w-24 overflow-hidden rounded-full shadow-md">
                <GroupAvatar
                  id={selectedWorkspaceId}
                  imageMediaId={selectedWorkspace?.imageMediaId}
                  name={selectedWorkspace?.name ?? ''}
                  fill
                  shape="circle"
                />
              </div>
              {#if canManage}
                <label
                  class="bg-accent text-on-accent hover:bg-accent-hover absolute right-0 bottom-0 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full shadow transition-colors"
                  title={m.chat_community_change_image_title()}
                >
                  {#if imageUploading}
                    <Loader size={14} class="animate-spin" />
                  {:else}
                    <Upload size={14} />
                  {/if}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    class="sr-only"
                    disabled={imageUploading}
                    onchange={handleImageFileChange}
                  />
                </label>
              {/if}
            </div>
            <div class="flex-1 space-y-2">
              {#if imageUploadError}
                <p class="text-red-err text-xs">{imageUploadError}</p>
              {/if}
              <label class="text-text-muted text-xs font-bold" for="server-name">
                {m.chat_community_name_label()}
              </label>
              <Input
                id="server-name"
                class="w-full"
                value={selectedWorkspace ? selectedWorkspace.name : ''}
                readonly
              />
              {#if canManage && onRenameWorkspace}
                <Button variant="ghost" onclick={() => (renameOpen = true)}>
                  <Pencil size={14} />
                  {m.chat_community_rename_button()}
                </Button>
              {/if}
            </div>
          </div>

          <div
            class="border-cn-border bg-cn-surface text-text-main flex items-center gap-3 rounded-xl border p-4 text-sm shadow-sm"
          >
            <ShieldCheck size={24} class="text-green-ok" />
            <div class="flex-1">
              <span class="block font-bold">{m.chat_community_e2e_active_title()}</span>
              <span class="text-text-muted text-xs">{m.chat_community_e2e_description()}</span>
            </div>
          </div>

          {#if canManage}
            <div class="border-cn-border bg-cn-surface space-y-3 rounded-xl border p-4 shadow-sm">
              <p class="text-text-muted flex items-center gap-1.5 text-xs font-bold">
                <RotateCcwClock size={14} />
                {m.chat_community_history_visibility_label()}
              </p>
              <p class="text-text-muted text-sm">
                {m.chat_community_history_visibility_description()}
              </p>
              <Picker
                value={historyVisibility}
                options={historyVisibilityOptions}
                label={m.chat_community_history_visibility_label()}
                disabled={historyVisibilitySaving}
                triggerClass={PANEL_PICKER_TRIGGER}
                onValueChange={(v) => void saveHistoryVisibility(v as GraineHistoryVisibility)}
              />
              <p class="text-text-muted text-xs">
                {historyVisibility === 'shared'
                  ? m.chat_community_history_shared_note()
                  : m.chat_community_history_joined_note()}
              </p>
              {#if historyVisibilityError}
                <p class="text-red-err text-xs">{historyVisibilityError}</p>
              {/if}
            </div>
          {/if}
        </div>
      {/if}

      {#if activeTab === 'roles'}
        <div class="space-y-6">
          <div>
            <h2 class="text-text-main mb-1 text-xl font-bold">{m.chat_community_roles_tab()}</h2>
            <p class="text-text-muted text-sm">{m.chat_community_roles_description()}</p>
          </div>

          {#if rolesLoading}
            <div class="text-text-muted flex items-center gap-2 text-sm">
              <Loader size={16} class="animate-spin" />
              {m.common_loading_label()}
            </div>
          {:else if rolesError}
            <div class="bg-red-err/10 text-red-err border-red-err/30 rounded-xl border p-3 text-sm">
              {rolesError}
            </div>
          {:else if workspaceRoles.length > 0}
            <!-- The grid draws one card per role itself; a card around it would nest two. -->
            {#if canManage}
              <CommunityRoleNames roles={roleNameRows} onSave={handleRoleLabelSave} />
            {/if}
            <PermissionGrid
              roles={gridRoles}
              permissions={roleGridPermissions}
              overrides={roleOverrides}
              onToggle={handleRolePermissionToggle}
              disableDeny={true}
            />
          {/if}
        </div>
      {/if}

      {#if activeTab === 'members'}
        <div class="max-w-3xl space-y-6">
          <h2 class="text-text-main text-xl font-bold">{m.common_members_label()}</h2>
          <p class="text-text-muted text-sm">{m.chat_community_members_description()}</p>

          <div class="border-cn-border bg-cn-surface overflow-hidden rounded-xl border text-sm">
            <div class="border-cn-border bg-cn-bg flex items-center justify-between border-b p-4">
              <span class="text-text-main font-semibold">
                {m.chat_community_member_count_label({ count: communityMembers.length })}
              </span>
            </div>
            {#if canManage}
              <div class="border-cn-border bg-cn-bg space-y-2.5 border-b px-4 py-3">
                <!--
                  THE SEARCH HAS A ROW OF ITS OWN. Sharing one with the role select and the button
                  (`1fr auto auto`) left it the remainder, which at a phone's panel width was its
                  icon and one glyph (user, 2026-09-27).
                -->
                <div class="grid grid-cols-[1fr_auto] gap-2.5">
                  <!-- Members of this community are already here; inviting them again is not an action. -->
                  <div class="col-span-2">
                    <UserAutocomplete
                      value={inviteUserId}
                      onValueChange={(v) => (inviteUserId = v)}
                      placeholder={m.chat_community_search_user_placeholder()}
                      inputId="community-invite-autocomplete"
                      excludeIds={communityMembers.map((member) => member.userId)}
                    />
                  </div>
                  <Picker
                    value={inviteRole}
                    options={roleOptions}
                    label={m.chat_assign_role_label()}
                    triggerClass="bg-cn-surface text-text-main border-cn-border focus-visible:ring-accent/40 flex items-center justify-between gap-1 rounded-lg border px-3 py-2 text-left text-sm outline-none focus-visible:ring-2"
                    onValueChange={(v) => (inviteRole = asCanonicalRole(v) ?? inviteRole)}
                  />
                  <Button
                    size="compact"
                    onclick={handleGenerateInvitation}
                    disabled={inviteLoading}
                  >
                    {inviteLoading
                      ? m.common_sending_label()
                      : m.chat_community_generate_invite_button()}
                  </Button>
                </div>
              </div>
            {/if}
            {#if inviteStatus}
              <div class="border-cn-border text-text-muted border-b px-4 py-2 text-xs font-medium">
                {inviteStatus}
              </div>
            {/if}
            {#if membersLoading || (communityMembers.length > 0 && orderedMembers.length === 0)}
              <!-- Also while no member's name has settled: a list shown now would reorder itself. -->
              <div class="text-text-muted p-6 text-center">
                {m.chat_community_loading_members()}
              </div>
            {:else if membersError}
              <div class="text-red-err p-6 text-center">{membersError}</div>
            {:else if communityMembers.length === 0}
              <EmptyState layout="inline" titleLevel="p" title={m.chat_community_no_members()} />
            {:else}
              <div class="divide-cn-border/70 divide-y">
                {#each orderedMembers as member (member.userId)}
                  <div class="flex items-center justify-between gap-3 px-4 py-3">
                    <div class="flex min-w-0 items-center gap-2.5">
                      <Avatar userId={member.userId} size="sm" />
                      <UserName
                        userId={member.userId}
                        class="text-text-main text-fade font-medium"
                      />
                    </div>
                    {#if canManage}
                      <div class="flex shrink-0 items-center gap-1.5">
                        <div class="relative">
                          <Picker
                            value={member.role}
                            options={roleOptions}
                            label={m.chat_assign_role_label()}
                            disabled={memberRoleSaving[member.userId]}
                            triggerClass="bg-cn-surface text-text-main border-cn-border focus-visible:ring-accent/50 flex w-32 items-center justify-between gap-1 rounded-lg border px-2 py-1.5 text-left text-xs font-semibold outline-none focus-visible:ring-1 disabled:opacity-50"
                            onValueChange={(v) => {
                              const role = asCanonicalRole(v);
                              if (role) void handleMemberRoleUpdate(member.userId, role);
                            }}
                          />
                          {#if memberRoleSaving[member.userId]}
                            <span class="absolute top-1/2 right-1.5 -translate-y-1/2">
                              <Loader size={12} class="text-accent-icon animate-spin" />
                            </span>
                          {/if}
                        </div>
                        <!--
                          NOT LIVE WHILE A LOOKUP IS PENDING (`removeControlDisabled`). A member
                          whose profile lookup is in flight WILL be inserted at their place, moving
                          every row below it (1.7.0-alpha.9: a removal aimed at beta removed alpha,
                          4/4). This only NARROWS the window: rows still move when a newcomer
                          settles later, or when a member leaves or another admin removes one. The
                          GUARANTEE is the dialog, which names the member the tapped row carried.
                        -->
                        <Button
                          variant="bare"
                          type="button"
                          data-remove-member={member.userId}
                          onclick={() => handleRemoveMember(member.userId)}
                          disabled={removeControlDisabled(
                            memberRemoving[member.userId],
                            memberOrder.pending
                          )}
                          class="ui-icon-button text-red-err hover:bg-red-err/10 rounded-lg transition-all"
                          title={m.chat_community_remove_member_title()}
                          aria-label={m.chat_community_remove_member_label({
                            member: memberNames.get(member.userId) ?? member.userId,
                          })}
                        >
                          {#if memberRemoving[member.userId]}
                            <Loader size={16} class="animate-spin" />
                          {:else}
                            <Trash2 size={16} strokeWidth={2.25} />
                          {/if}
                        </Button>
                      </div>
                    {:else}
                      <span
                        class={`text-2xs inline-flex items-center rounded-full px-2.5 py-1 font-semibold ${roleBadgeClass(member.role)}`}
                      >
                        {roleLabel(member.role)}
                      </span>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
          </div>

          {#if canManage}
            <div class="border-cn-border bg-cn-surface space-y-3 rounded-xl border p-4 shadow-sm">
              <p class="text-text-muted flex items-center gap-1.5 text-xs font-bold">
                <Link2 size={14} />
                {m.chat_community_invite_link_label()}
              </p>
              <p class="text-text-muted text-sm">{m.chat_community_invite_link_description()}</p>
              <p class="text-text-muted text-sm">{m.chat_community_invite_single_link_note()}</p>

              <div class="flex flex-wrap gap-3">
                <div class="text-text-muted flex flex-col gap-1 text-xs font-semibold">
                  <label for="community-share-expiry">
                    {m.chat_community_invite_expiry_label()}
                  </label>
                  <Picker
                    id="community-share-expiry"
                    value={String(shareExpiryDays)}
                    options={shareExpiryOptions}
                    label={m.chat_community_invite_expiry_label()}
                    triggerClass={PANEL_PICKER_TRIGGER}
                    onValueChange={(v) => (shareExpiryDays = Number(v))}
                  />
                </div>
                <div class="text-text-muted flex flex-col gap-1 text-xs font-semibold">
                  <label for="community-share-max-uses">
                    {m.chat_community_invite_max_uses_label()}
                  </label>
                  <Picker
                    id="community-share-max-uses"
                    value={String(shareMaxUses)}
                    options={shareMaxUsesOptions}
                    label={m.chat_community_invite_max_uses_label()}
                    triggerClass={PANEL_PICKER_TRIGGER}
                    onValueChange={(v) => (shareMaxUses = Number(v))}
                  />
                </div>
              </div>

              {#if shareLink}
                <div class="flex items-center gap-2">
                  <Input type="text" readonly value={shareLink} class="min-w-0 flex-1" />
                  <Button
                    variant="secondary"
                    size="compact"
                    class="shrink-0"
                    onclick={() => void loadShareLink(true)}
                    disabled={shareLoading}
                  >
                    {m.chat_regenerate_link_button()}
                  </Button>
                  <Button
                    variant="secondary"
                    size="compact"
                    class="shrink-0"
                    onclick={() => (shareQrOpen = true)}
                    aria-label={m.qr_button()}
                  >
                    <QrCode size={14} />
                    {m.qr_button()}
                  </Button>
                </div>
                <p class="text-text-muted text-xs">{shareBounds}</p>
              {:else}
                <Button onclick={() => void loadShareLink(false)} disabled={shareLoading}>
                  {shareLoading ? m.common_loading_label() : m.chat_generate_invite_link_button()}
                </Button>
              {/if}
              {#if shareError}
                <p class="text-red-err text-xs font-medium">{shareError}</p>
              {/if}
            </div>
          {/if}
        </div>
      {/if}

      {#if shareQrOpen && shareLink}
        <QrCodeModal
          open
          url={shareLink}
          label={selectedWorkspace?.name ?? ''}
          intro={m.chat_community_invite_qr_intro()}
          onClose={() => (shareQrOpen = false)}
        />
      {/if}

      <!-- THE ONE COPY. It used to be two, one per layout; there is one layout now. -->
      <div class="border-cn-border/40 mt-8 space-y-2 border-t pt-4">
        <Button
          variant="bare"
          class="text-red-err bg-red-err/10 hover:bg-red-err/20 flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors"
          onclick={leaveCommunity}
        >
          <LogOut size={18} />
          {m.chat_community_leave_button()}
        </Button>
        {#if canManage}
          <Button
            variant="bare"
            class="text-red-err bg-red-err/10 hover:bg-red-err/20 flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors"
            onclick={deleteCommunity}
          >
            <Trash2 size={18} />
            {m.chat_community_delete_button()}
          </Button>
        {/if}
      </div>
    </div>
  </div>
</SidePanel>

{#if onRenameWorkspace && selectedWorkspace?.workspaceDbId}
  {const renameWorkspaceDbId = $derived(selectedWorkspace.workspaceDbId)}
  <CommunityRenameModal
    open={renameOpen && canManage}
    currentName={selectedWorkspace.name}
    onSave={(name) => onRenameWorkspace(renameWorkspaceDbId, name)}
    onClose={() => (renameOpen = false)}
  />
{/if}
