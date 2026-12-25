<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { updateAssociation, deleteAssociation, type Association } from '$lib/associations/api';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Building2, Trash2 } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { wordingFor, type AssociationKind } from '$lib/associations/kindWording';
  import { dependencyRefusalMessage } from '$lib/associations/dependencies';
  import { audienceRefusalMessage } from '$lib/associations/audienceRefusal';
  import { SocialApiError } from '$lib/associations/api';
  import { LYDIA_CASHIER_SOCIAL_REFUSAL } from '$lib/associations/lydiaCashierCodes';
  import { Log } from '$lib/utils/Log';
  import { isGlobalAdmin } from '$lib/stores/user';

  interface Props {
    asso: Association;
    /** Called with the refreshed association after archive/unarchive. */
    onUpdated: (a: Association) => void;
    /** Called after the association is deleted (parent navigates away). */
    onDeleted: () => void;
    /** The noun the panel speaks in (see `kindWording`); defaults to association. */
    kind?: AssociationKind;
    /**
     * Whether to offer the irreversible half of this panel.
     *
     * The two cards below are rights the SERVER separates and the client used to conflate: archive
     * is `PATCH :id { archived }`, admitted at `MANAGE_MEMBERS`, so an association's own admin and
     * a BDE `MANAGE_ASSO` super-admin both hold it; delete is `DELETE :id` behind a bare
     * `GlobalAdminGuard`. Gating the whole panel on the stricter of the two is what hid archiving
     * from everybody entitled to it, so the tier the panel cannot infer is passed in.
     *
     * Defaults to `false`: a destructive control is offered on an explicit grant, never by
     * omission.
     */
    canDelete?: boolean;
  }

  let { asso, onUpdated, onDeleted, kind = 'association', canDelete = false }: Props = $props();

  const words = $derived(wordingFor(kind).danger);

  let archiving = $state(false);
  let error = $state('');

  async function handleToggleArchive() {
    const next = !asso.archived;
    if (
      next &&
      !(await showConfirm(words.archiveConfirm(), {
        confirmLabel: m.asso_danger_archive_confirm_button(),
      }))
    )
      return;
    archiving = true;
    error = '';
    try {
      onUpdated(await updateAssociation(asso.id, { archived: next }));
    } catch (err) {
      Log.d('asso.danger.archive failed', err);
      // Unarchiving can be refused as "name taken": the sentence says so.
      error = audienceRefusalMessage(err) ?? m.common_save_error();
    } finally {
      archiving = false;
    }
  }

  async function handleDelete() {
    if (
      !(await showConfirm(words.deleteConfirm(), {
        danger: true,
        confirmLabel: m.common_delete_button(),
      }))
    )
      return;
    try {
      await deleteAssociation(asso.id);
      onDeleted();
    } catch (err) {
      Log.d('asso.danger.delete failed', err);
      if (
        err instanceof SocialApiError &&
        err.code === LYDIA_CASHIER_SOCIAL_REFUSAL.LIVE_ON_DELETE &&
        isGlobalAdmin()
      ) {
        await handleDeleteOverride();
        return;
      }
      // A BDE with dependents is the platform admin's to delete (`DEPENDENCY_DELETE_ADMIN_ONLY`).
      // A Lydia Business that still lists cashiers to remove (`LYDIA_CASHIERS_LIVE`): remove them first.
      error =
        dependencyRefusalMessage(err) ??
        (err instanceof SocialApiError && err.code === LYDIA_CASHIER_SOCIAL_REFUSAL.LIVE_ON_DELETE
          ? m.asso_lydia_cashiers_live_on_delete()
          : err instanceof SocialApiError && err.code === LYDIA_CASHIER_SOCIAL_REFUSAL.IN_FLIGHT
            ? m.asso_lydia_cashier_err_in_flight()
            : m.common_delete_error());
    }
  }

  /**
   * A platform admin met `LYDIA_CASHIERS_LIVE`: offers "delete anyway" once, after a
   * confirmation dialog. The server lifts the refusal only when every owed number is already flagged not
   * confirmed at Lydia, and writes one [AUDIT] ERROR per number left; otherwise the 409 comes back.
   */
  async function handleDeleteOverride() {
    Log.d('asso.danger.delete: offering the cashier override to a platform admin');
    if (
      !(await showConfirm(m.asso_lydia_cashiers_override_confirm(), {
        danger: true,
        confirmLabel: m.asso_lydia_cashiers_override_button(),
      }))
    ) {
      error = m.asso_lydia_cashiers_live_on_delete();
      return;
    }
    try {
      await deleteAssociation(asso.id, true);
      onDeleted();
    } catch (err) {
      Log.d('asso.danger.delete override refused', err);
      error =
        err instanceof SocialApiError && err.code === LYDIA_CASHIER_SOCIAL_REFUSAL.LIVE_ON_DELETE
          ? m.asso_lydia_cashiers_override_refused()
          : m.common_delete_error();
    }
  }
</script>

<div class="space-y-6">
  {#if error}
    <div class="bg-red-err/10 border-red-err/30 text-red-err rounded-xl border p-4 text-sm">
      {error}
    </div>
  {/if}

  <div class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-6 shadow-sm">
    <h2 class="text-text-main flex items-center gap-2 text-base font-bold">
      <Building2 size={18} />
      {asso.archived ? words.archiveTitleArchived() : words.archiveTitle()}
    </h2>
    <p class="text-text-muted text-sm">
      {asso.archived ? words.archivedDesc() : words.unarchivedDesc()}
    </p>
    <Button variant="secondary" onclick={handleToggleArchive} disabled={archiving}>
      {archiving ? '…' : asso.archived ? words.reactivate() : words.archive()}
    </Button>
  </div>

  {#if canDelete}
    <div class="border-red-err/30 bg-red-err/10 space-y-3 rounded-2xl border p-6">
      <h2 class="text-red-err flex items-center gap-2 text-base font-bold">
        <Trash2 size={18} />
        {m.asso_danger_title()}
      </h2>
      <p class="text-red-err text-sm">
        {words.deleteDesc()}
      </p>
      <Button variant="danger-outline" onclick={handleDelete}>
        {words.delete()}
      </Button>
    </div>
  {/if}
</div>
