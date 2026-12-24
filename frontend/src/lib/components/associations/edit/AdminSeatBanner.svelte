<script lang="ts">
  import { addMember, updateMemberRole, type Association } from '$lib/associations/api';
  import { adminElevationMessage } from '$lib/associations/adminElevationRefusal';
  import { adminPresetFor } from '$lib/associations/editSections';
  import { currentUserId } from '$lib/stores/user';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import { ShieldPlus } from '@lucide/svelte';

  /**
   * THE "AJOUTE-TOI A L'ASSOCIATION" HINT (owner, 2026-12-24). A platform admin who is not a member
   * does not act inside an association: the server refuses their writes (typed 403
   * `PLATFORM_ADMIN_ELEVATION_REQUIRED`) and this page hides what it would refuse. What they keep
   * without a seat is archiving, Lydia and seating a member - so this card is how they seat
   * THEMSELVES: with the kind's admin preset, visible on the roster and journaled by the server.
   * The roster editor then narrows the rights they hold, as for anyone.
   */
  interface Props {
    asso: Pick<Association, 'id' | 'type'>;
    /**
     * The admin's own row when they ARE a member but lack the right the page needs: the banner
     * then raises that row (`updateMemberRole`, a self-seat the server always allows) instead of
     * adding one.
     */
    ownPermissions?: number | null;
    /** Called once the seat exists, so the page reads its rights again. */
    onSeated: () => void | Promise<void>;
  }

  let { asso, ownPermissions = null, onSeated }: Props = $props();
  const isMember = $derived(ownPermissions !== null);

  let busy = $state(false);
  let failed = $state(false);
  let failedText = $state('');

  async function seatMyself() {
    const userId = currentUserId();
    if (!userId || busy) return;
    busy = true;
    failed = false;
    failedText = '';
    Log.d(`asso.edit.seatSelf ${asso.id} member=${isMember}`);
    try {
      const preset = adminPresetFor(asso.type);
      if (ownPermissions !== null) {
        // Raising one's own row keeps its role label and adds the preset to what it holds.
        await updateMemberRole(asso.id, userId, undefined, ownPermissions | preset);
      } else {
        await addMember(asso.id, userId, m.asso_members_role_member(), preset);
      }
      await onSeated();
    } catch (err) {
      failed = true;
      failedText = adminElevationMessage(err) ?? '';
      Log.d('asso.edit.seatSelf failed', err);
    } finally {
      busy = false;
    }
  }
</script>

<section
  class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-4"
  data-testid="admin-seat-banner"
>
  <div class="flex items-start gap-3">
    <ShieldPlus class="text-cn-dark mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
    <div class="space-y-1">
      <h2 class="text-cn-dark text-sm font-semibold">
        {isMember ? m.asso_admin_raise_title() : m.asso_admin_seat_title()}
      </h2>
      <p class="text-text-muted text-xs">{m.asso_admin_seat_body()}</p>
    </div>
  </div>
  <Button variant="primary" onclick={seatMyself} disabled={busy}>
    {isMember ? m.asso_admin_raise_action() : m.asso_admin_seat_action()}
  </Button>
  {#if failed}
    <p class="text-red-err text-xs" role="alert">{failedText || m.asso_admin_seat_error()}</p>
  {/if}
</section>
