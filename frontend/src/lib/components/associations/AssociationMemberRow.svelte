<script lang="ts">
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import type { Association, AssociationMember } from '$lib/associations/api';
  import {
    AssociationPermissionFlag,
    BDE_ONLY_FLAGS,
    hasPermissionFlag,
    mayRemoveMember,
    offersBdeOnlyFlag,
  } from '$lib/associations/api';
  import { kindOffersFlag } from '$lib/associations/editSections';
  import { Trash2, ChevronDown } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    member: AssociationMember;
    displayName: string;
    /** When true, shows role editor and remove (association admins). */
    manage?: boolean;
    /**
     * Whether the entity governs a space: with `kind`, decides which BDE-only flag is offered
     * (`offersBdeOnlyFlag` - MODERATE on every institution, the others only where honoured).
     */
    isBDE?: boolean;
    /**
     * The kind of entity the member belongs to: the editor offers only the rights its sections
     * need (`kindOffersFlag`). A bit the kind does not offer is neither shown nor sent cleared by a
     * toggle (a toggle edits its own bit alone); the SERVER strips the shop and payout rights from
     * any bitmask it writes for a list or an institution (`writablePermissions`), so one already
     * stored stays as it was until the next save of that member, and opens nothing meanwhile.
     */
    kind?: Association['type'];
    /**
     * The flags the viewer may grant or revoke (`grantableFlags`). Any other box is NOT DRAWN
     * (owner, 2026-12-01: hidden rather than greyed): the server refuses a write that changes it
     * either way (`MEMBER_FLAGS_BEYOND_GRANTER`). The summary button still counts what the member
     * HOLDS across every flag the kind offers, hidden ones included, so it stays truthful. When no
     * box is drawn the summary is plain text, never a button opening an empty panel. Defaults to
     * none, so a caller that forgets it offers nothing.
     */
    grantable?: number;
    /** `permissions` is omitted for a role-only rename, which leaves the bitmask untouched. */
    onRoleChange?: (userId: string, role: string, permissions?: number) => void | Promise<void>;
    onRemove?: (userId: string) => void | Promise<void>;
  }

  let {
    member,
    displayName,
    manage = false,
    isBDE = false,
    kind = 'association',
    grantable = 0,
    onRoleChange,
    onRemove,
  }: Props = $props();

  /**
   * Human-readable labels for each applicable permission flag, reactive across locale changes.
   *
   * EVERY flag the enum defines appears here. `MANAGE_PARTNERSHIPS` was missing, and this list is
   * the only screen that grants or revokes a flag - so a right that gates eight endpoints, and that
   * the admin preset hands out on creation, could never afterwards be seen or taken away.
   */
  const FLAG_LABELS = $derived<{ flag: AssociationPermissionFlag; label: string }[]>(
    [
      { flag: AssociationPermissionFlag.POST_AS_ASSO, label: m.asso_flag_post_as() },
      { flag: AssociationPermissionFlag.PROPOSE_EVENT, label: m.asso_flag_propose_event() },
      { flag: AssociationPermissionFlag.MANAGE_MEMBERS, label: m.asso_flag_manage_members() },
      { flag: AssociationPermissionFlag.EDIT_PROFILE, label: m.asso_flag_edit_profile() },
      { flag: AssociationPermissionFlag.MANAGE_DOCUMENTS, label: m.asso_flag_manage_documents() },
      { flag: AssociationPermissionFlag.MANAGE_FORMS, label: m.asso_flag_manage_forms() },
      { flag: AssociationPermissionFlag.MANAGE_PRODUCTS, label: m.asso_flag_manage_products() },
      {
        flag: AssociationPermissionFlag.MANAGE_PARTNERSHIPS,
        label: m.asso_flag_manage_partnerships(),
      },
      { flag: AssociationPermissionFlag.MANAGE_BOOKINGS, label: m.asso_flag_manage_bookings() },
      {
        flag: AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT,
        label: m.asso_flag_manage_payout_account(),
      },
      { flag: AssociationPermissionFlag.VALIDATE_EVENTS, label: m.asso_flag_validate_events() },
      { flag: AssociationPermissionFlag.MANAGE_ASSO, label: m.asso_flag_manage_asso() },
      { flag: AssociationPermissionFlag.MODERATE, label: m.asso_flag_moderate() },
    ]
      .filter(({ flag }) => !BDE_ONLY_FLAGS.has(flag) || offersBdeOnlyFlag(kind, isBDE, flag))
      .filter(({ flag }) => BDE_ONLY_FLAGS.has(flag) || kindOffersFlag(kind, flag))
  );

  /**
   * The bitmask as the SERVER sent it, or undefined when it withheld it - `listMembers` returns it
   * only to a caller holding `MANAGE_MEMBERS` (plus every caller's own row).
   *
   * There is deliberately NO fallback. The `member.isAdmin ? ALL_CORE_FLAGS : 0` guess that stood
   * here was WRITTEN BACK by `toggleFlag`, so ticking one box on a member whose bitmask had been
   * withheld granted them all seven core flags. `manage` is only ever set by a caller holding
   * `MANAGE_MEMBERS`, which is exactly the caller the server sends the bitmask to: undefined here
   * means the two disagree, and that is reported, not repaired.
   */
  const permissions = $derived(member.permissions);
  const canEditPermissions = $derived(manage && permissions !== undefined);

  $effect(() => {
    if (manage && permissions === undefined) {
      console.error(
        `[ASSO] member ${member.userId} is shown as manageable but the server withheld its permission bitmask - the flag editor stays closed`
      );
    }
  });

  /** The boxes the viewer may toggle: the only ones drawn. The summary below counts them all. */
  const toggleableFlags = $derived(
    FLAG_LABELS.filter(({ flag }) => hasPermissionFlag(grantable, flag))
  );
  /** An expand control is worth showing only when the panel has a box to tick. */
  const canOpenPanel = $derived(canEditPermissions && toggleableFlags.length > 0);

  const permissionsCount = $derived(
    FLAG_LABELS.reduce((n, { flag }) => n + (hasPermissionFlag(permissions ?? 0, flag) ? 1 : 0), 0)
  );

  /** Whether the member can manage the space, in plain words: nothing, everything, or how much. */
  const accessSummary = $derived(
    permissionsCount === 0
      ? m.asso_member_access_none()
      : permissionsCount === FLAG_LABELS.length
        ? m.asso_member_access_all()
        : m.asso_member_access_some({ count: permissionsCount, total: FLAG_LABELS.length })
  );

  let showPermissions = $state(false);

  function toggleFlag(flag: AssociationPermissionFlag): void {
    if (permissions === undefined || !hasPermissionFlag(grantable, flag)) return;
    const next = hasPermissionFlag(permissions, flag) ? permissions & ~flag : permissions | flag;
    onRoleChange?.(member.userId, member.role, next);
  }
</script>

<div
  class="border-cn-border/70 bg-cn-bg flex flex-col gap-3 rounded-2xl border px-4 py-3 transition-colors hover:bg-black/5 dark:hover:bg-white/10"
>
  <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
    <div class="flex min-w-0 flex-1 items-center gap-3">
      <a
        href="/profile/{encodeURIComponent(member.userId)}"
        class="hover:ring-accent/40 shrink-0 rounded-full ring-2 ring-transparent transition-shadow"
        title={m.asso_member_view_profile_title()}
      >
        <Avatar userId={member.userId} size="lg" shape="circle" fallbackLabel={displayName} />
      </a>
      <div class="min-w-0">
        <a
          href="/profile/{encodeURIComponent(member.userId)}"
          class="text-text-main block truncate font-semibold hover:underline"
        >
          {displayName}
        </a>
        <!-- The role is shown ONCE: as plain text for a reader, as the field itself for an editor. -->
        {#if !manage}
          <span
            class="bg-cn-border/50 text-text-muted mt-1 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold"
          >
            {member.role}
          </span>
        {/if}
      </div>
    </div>

    {#if manage && onRoleChange && onRemove}
      <div class="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
        <input
          type="text"
          value={member.role}
          aria-label={m.asso_member_role_label()}
          onchange={(e) =>
            onRoleChange(member.userId, (e.target as HTMLInputElement).value, permissions)}
          class="border-cn-border w-full rounded-xl border bg-(--cn-surface) px-3 py-2 text-sm sm:w-36"
        />
        {#if canOpenPanel || !canEditPermissions}
          <button
            type="button"
            disabled={!canOpenPanel}
            onclick={() => (showPermissions = !showPermissions)}
            class="border-cn-border text-text-main hover:border-accent/60 inline-flex flex-1 items-center justify-between gap-1.5 rounded-xl border bg-(--cn-surface) px-3 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:w-44 sm:flex-none {showPermissions
              ? 'border-accent/60 bg-accent/5'
              : ''}"
            aria-expanded={showPermissions}
          >
            {accessSummary}
            <ChevronDown
              size={14}
              class="transition-transform {showPermissions ? 'rotate-180' : ''}"
            />
          </button>
        {:else}
          <span class="text-text-muted flex-1 px-1 py-2 text-sm sm:w-44 sm:flex-none">
            {accessSummary}
          </span>
        {/if}
        {#if mayRemoveMember(permissions ?? 0, grantable)}
          <button
            type="button"
            onclick={() => onRemove(member.userId)}
            class="ui-icon-button border-red-err/30 bg-red-err/10 text-red-err hover:bg-red-err/20 rounded-xl border transition-colors"
            title={m.asso_member_remove_title()}
          >
            <Trash2 size={16} />
          </button>
        {/if}
      </div>
    {/if}
  </div>

  {#if canOpenPanel && showPermissions}
    <div
      class="border-cn-border/40 grid grid-cols-1 gap-x-4 gap-y-2.5 border-t pt-3 sm:grid-cols-2 lg:grid-cols-3"
    >
      {#each toggleableFlags as { flag, label } (flag)}
        <label class="group flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={hasPermissionFlag(permissions ?? 0, flag)}
            onchange={() => toggleFlag(flag)}
            class="border-cn-border accent-accent h-4 w-4 cursor-pointer rounded"
          />
          <span class="text-text-main group-hover:text-cn-dark text-sm transition-colors"
            >{label}</span
          >
        </label>
      {/each}
    </div>
  {/if}
</div>
